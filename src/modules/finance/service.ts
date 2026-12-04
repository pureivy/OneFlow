import { and, eq, inArray, sql } from "drizzle-orm";
import {
  lot,
  partner,
  payment,
  purchaseInvoice,
  purchaseReceipt,
  salesInvoice,
  salesOrder,
  type PaymentDirection,
  type ReturnDisposition,
  type SalesInvoiceLine,
  type SalesReturnKind,
  type ShipmentKind,
  type StatementSnapshot,
} from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { isDateString } from "@/lib/dates";
import type { Tx } from "@/lib/db";
import { dec, formatAmount, formatQty, parseDecimal, toAmount, toQty } from "@/lib/decimal";
import { nextDocNo } from "@/lib/docno";
import { UserError } from "@/lib/errors";

/**
 * 재무(M10)의 쓰기 로직: 매출(출고 확정·반품 검수), 매입(구매 입고), 입금·지급.
 *
 * - 이 파일은 `shipping/service`·`inventory/operations` 를 import 하지 않는다(그쪽이 이 파일을 부른다).
 *   출고·입고의 잠금(발주 → 출고 → 품목, 구매발주 → 품목)은 부르는 쪽이 이미 잡고 있다.
 * - 매출·매입은 만든 뒤 고치지 않는다. 되돌림은 반품 매출(음수 행)뿐이다.
 * - 금액 기준: 손익은 공급가(`supply_amount_krw`)·원가(`cost_amount`), 거래처 잔액은 합계(`total_amount_krw`, 매입은 `total_amount`).
 */
type Actor = { id: number; actingEmployeeId?: number | null };

/** 부가세율(거래명세서와 같다). 해외 거래처는 영세율. */
const VAT_RATE = "0.1";
/** 금액 컬럼(numeric(16,2))이 담을 수 있는 한도: 이 값 미만 */
const MAX_AMOUNT = "100000000000000";

const zero = () => dec(0);
/** 부호를 뒤집되 0 은 0 으로 둔다("-0.00" 이 저장되지 않게). */
const negate = (value: ReturnType<typeof dec>) => (value.eq(0) ? zero() : value.times(-1));

// ───────────────────────── 매출 ─────────────────────────

export type SaleInvoiceArgs = {
  actor: Actor;
  shipment: { id: number; kind: ShipmentKind; partnerId: number; salesOrderId: number | null; shipmentNo: string };
  /** 같은 트랜잭션에서 방금 만든 거래명세서 스냅샷. 금액은 이것을 그대로 쓴다 */
  snapshot: StatementSnapshot;
  /** 출고 줄(스캔 수량 포함). 스냅샷의 줄은 이 중 스캔 수량이 0 보다 큰 것과 같은 순서다 */
  lines: readonly { id: number; salesOrderLineId: number | null; itemId: number; itemCode: string; itemName: string; unit: string; picked: string }[];
  /** 스캔 실적(수량 > 0) */
  picks: readonly { shipmentLineId: number; lotId: number; pickedQty: string }[];
  /** 매출 인식일 = 출고 확정일(서울) */
  recognizedOn: string;
  today: string;
  now: Date;
};

/**
 * 출고 확정의 매출 1건(kind = sale). `confirmShipment` 가 명세서를 만든 직후 같은 트랜잭션에서 부른다.
 * - 발주 출고(normal)만 만든다. 교환·샘플 출고는 null 을 돌려준다.
 * - 문서 통화 금액(공급가·부가세·합계)은 명세서 스냅샷 그대로. 원화 환산은 줄마다 `× 환율`(소수 둘째 자리 반올림)한 것의 합이다.
 * - 매출원가 = Σ 스캔 수량 × 그 LOT 의 `lot.unit_cost`. 단가 없는 LOT 은 0 원으로 세고 `uncostedQty`·`has_uncosted` 에 남긴다.
 *   LOT 별 단가는 `lines[].lots` 에 얼린다(나중에 LOT 단가가 채워져도 이 매출은 바뀌지 않는다).
 * - 이미 그 출고의 매출이 있으면 새로 만들지 않고 그것을 돌려준다(출고당 1건 — 부분 유니크가 2차 방어).
 */
export async function createSalesInvoiceForShipment(tx: Tx, args: SaleInvoiceArgs): Promise<{ id: number; invoiceNo: string; replayed: boolean } | null> {
  const { actor, shipment: head, snapshot, now } = args;
  if (head.kind !== "normal") return null;
  const [existing] = await tx.select({ id: salesInvoice.id, invoiceNo: salesInvoice.invoiceNo }).from(salesInvoice).where(eq(salesInvoice.shipmentId, head.id)).limit(1);
  if (existing) return { ...existing, replayed: true };

  let exchangeRate = "1";
  if (head.salesOrderId !== null) {
    const [order] = await tx.select({ exchangeRate: salesOrder.exchangeRate }).from(salesOrder).where(eq(salesOrder.id, head.salesOrderId)).limit(1);
    if (order) exchangeRate = order.exchangeRate;
  }
  if (snapshot.currency === "KRW") exchangeRate = "1";

  const shipped = args.lines.filter((l) => dec(l.picked).gt(0));
  if (shipped.length !== snapshot.lines.length) throw new Error(`출고 ${head.shipmentNo}: 명세서 줄 수(${snapshot.lines.length})와 출고 줄 수(${shipped.length})가 다릅니다.`);
  const lotIds = [...new Set(args.picks.map((p) => p.lotId))];
  const costs = new Map((lotIds.length > 0 ? await tx.select({ id: lot.id, unitCost: lot.unitCost }).from(lot).where(inArray(lot.id, lotIds)) : []).map((l) => [l.id, l.unitCost]));

  let supplyKrw = zero();
  let vatKrw = zero();
  let cost = zero();
  const lines: SalesInvoiceLine[] = shipped.map((line, index) => {
    const snap = snapshot.lines[index];
    if (snap.itemCode !== line.itemCode || !dec(snap.qty).eq(line.picked)) throw new Error(`출고 ${head.shipmentNo}: 명세서 ${index + 1}번째 줄이 출고 줄과 맞지 않습니다.`);
    const lots = args.picks.filter((p) => p.shipmentLineId === line.id).map((p) => ({ lotId: p.lotId, qty: toQty(p.pickedQty), unitCost: costs.get(p.lotId) ?? null }));
    let lineCost = zero();
    let uncosted = zero();
    for (const l of lots) {
      if (l.unitCost === null) uncosted = uncosted.plus(l.qty);
      else lineCost = lineCost.plus(dec(l.qty).times(l.unitCost));
    }
    lineCost = lineCost.round(2, 1);
    const lineSupplyKrw = dec(snap.supplyAmount).times(exchangeRate).round(2, 1);
    supplyKrw = supplyKrw.plus(lineSupplyKrw);
    vatKrw = vatKrw.plus(dec(snap.vatAmount).times(exchangeRate).round(2, 1));
    cost = cost.plus(lineCost);
    return {
      itemId: line.itemId,
      itemCode: line.itemCode,
      itemName: line.itemName,
      unit: line.unit,
      shipmentLineId: line.id,
      salesOrderLineId: line.salesOrderLineId,
      qty: toQty(line.picked),
      unitPrice: snap.unitPrice,
      supplyAmount: snap.supplyAmount,
      vatAmount: snap.vatAmount,
      supplyAmountKrw: toAmount(lineSupplyKrw),
      costAmount: toAmount(lineCost),
      uncostedQty: toQty(uncosted),
      lots,
    };
  });

  const invoiceNo = await nextDocNo(tx, "SI", args.today);
  const [created] = await tx
    .insert(salesInvoice)
    .values({
      invoiceNo,
      kind: "sale",
      shipmentId: head.id,
      partnerId: head.partnerId,
      recognizedOn: args.recognizedOn,
      currency: snapshot.currency,
      exchangeRate,
      supplyAmount: snapshot.supplyAmount,
      vatAmount: snapshot.vatAmount,
      totalAmount: snapshot.totalAmount,
      supplyAmountKrw: toAmount(supplyKrw),
      vatAmountKrw: toAmount(vatKrw),
      totalAmountKrw: toAmount(supplyKrw.plus(vatKrw)),
      costAmount: toAmount(cost),
      hasUncosted: lines.some((l) => dec(l.uncostedQty).gt(0)),
      lines,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: salesInvoice.id });
  await writeAudit(tx, {
    actor,
    action: "create",
    entityTable: "sales_invoice",
    entityId: created.id,
    after: { invoiceNo, kind: "sale", shipmentId: head.id, partnerId: head.partnerId, recognizedOn: args.recognizedOn, currency: snapshot.currency, exchangeRate, totalAmount: snapshot.totalAmount, totalAmountKrw: toAmount(supplyKrw.plus(vatKrw)), costAmount: toAmount(cost) },
  });
  return { id: created.id, invoiceNo, replayed: false };
}

export type ReturnInvoiceArgs = {
  actor: Actor;
  salesReturn: { id: number; kind: SalesReturnKind; shipmentId: number; returnNo: string };
  /** 검수로 처분이 정해진 반품 줄 */
  lines: readonly { shipmentLineId: number; lotId: number; qty: string; disposition: ReturnDisposition }[];
  /** 반품 매출 인식일 = 검수완료일(서울) */
  recognizedOn: string;
  today: string;
  now: Date;
};

/**
 * 반품 검수완료의 음수 매출 1건(kind = return). `inspectReturn` 이 같은 트랜잭션에서 부른다.
 * - **일반 반품(kind = return)** 이고 원 출고에 매출이 있을 때만 만든다. 교환으로 접수한 반품은 같은 물건이 교환 출고(매출 없음)로
 *   다시 나가므로 매출을 되돌리지 않는다. 교환·샘플 출고의 반품도 되돌릴 매출이 없다. 그때는 null.
 * - 단가·통화·환율·영세율 여부는 지금의 발주·거래처가 아니라 **원 매출**의 값을 쓴다.
 * - 매출은 반품 수량 전부(재입고 + 폐기)를 되돌리고, 매출원가는 **재입고분만** 원 매출이 얼린 LOT 단가로 환입한다
 *   (폐기 처분은 물건이 돌아오지 않은 것과 같아 원가는 그대로 비용이다. 원 매출에서 단가가 없던 LOT 은 환입도 0 이다).
 */
export async function createSalesInvoiceForReturn(tx: Tx, args: ReturnInvoiceArgs): Promise<{ id: number; invoiceNo: string; replayed: boolean } | null> {
  const { actor, salesReturn: head, now } = args;
  if (head.kind !== "return") return null;
  const [existing] = await tx.select({ id: salesInvoice.id, invoiceNo: salesInvoice.invoiceNo }).from(salesInvoice).where(eq(salesInvoice.salesReturnId, head.id)).limit(1);
  if (existing) return { ...existing, replayed: true };
  const [sale] = await tx.select().from(salesInvoice).where(and(eq(salesInvoice.shipmentId, head.shipmentId), eq(salesInvoice.kind, "sale"))).limit(1);
  if (!sale) return null;

  const scale = sale.currency === "KRW" ? 0 : 2;
  const lineIds = [...new Set(args.lines.map((l) => l.shipmentLineId))];
  let supply = zero();
  let vat = zero();
  let supplyKrw = zero();
  let vatKrw = zero();
  let cost = zero();
  const lines: SalesInvoiceLine[] = lineIds.map((shipmentLineId) => {
    const origin = sale.lines.find((l) => l.shipmentLineId === shipmentLineId);
    if (!origin) throw new Error(`반품 ${head.returnNo}: 원 매출 ${sale.invoiceNo} 에 없는 출고 줄입니다.`);
    const mine = args.lines.filter((l) => l.shipmentLineId === shipmentLineId);
    const qty = mine.reduce((s, l) => s.plus(l.qty), zero());
    const lineSupply = qty.times(origin.unitPrice).round(scale, 1);
    const lineVat = dec(origin.vatAmount).eq(0) ? zero() : lineSupply.times(VAT_RATE).round(scale, 1);
    const lineSupplyKrw = lineSupply.times(sale.exchangeRate).round(2, 1);
    const lineVatKrw = lineVat.times(sale.exchangeRate).round(2, 1);
    let lineCost = zero();
    let uncosted = zero();
    const lots: SalesInvoiceLine["lots"] = [];
    for (const l of mine) {
      if (l.disposition !== "restock") continue;
      const frozen = origin.lots.find((o) => o.lotId === l.lotId)?.unitCost ?? null;
      lots.push({ lotId: l.lotId, qty: toQty(l.qty), unitCost: frozen });
      if (frozen === null) uncosted = uncosted.plus(l.qty);
      else lineCost = lineCost.plus(dec(l.qty).times(frozen));
    }
    lineCost = lineCost.round(2, 1);
    supply = supply.plus(lineSupply);
    vat = vat.plus(lineVat);
    supplyKrw = supplyKrw.plus(lineSupplyKrw);
    vatKrw = vatKrw.plus(lineVatKrw);
    cost = cost.plus(lineCost);
    return {
      itemId: origin.itemId,
      itemCode: origin.itemCode,
      itemName: origin.itemName,
      unit: origin.unit,
      shipmentLineId,
      salesOrderLineId: origin.salesOrderLineId,
      qty: toQty(qty),
      unitPrice: origin.unitPrice,
      supplyAmount: toAmount(negate(lineSupply)),
      vatAmount: toAmount(negate(lineVat)),
      supplyAmountKrw: toAmount(negate(lineSupplyKrw)),
      costAmount: toAmount(negate(lineCost)),
      uncostedQty: toQty(uncosted),
      lots,
    };
  });

  const invoiceNo = await nextDocNo(tx, "SI", args.today);
  const [created] = await tx
    .insert(salesInvoice)
    .values({
      invoiceNo,
      kind: "return",
      salesReturnId: head.id,
      partnerId: sale.partnerId,
      recognizedOn: args.recognizedOn,
      currency: sale.currency,
      exchangeRate: sale.exchangeRate,
      supplyAmount: toAmount(negate(supply)),
      vatAmount: toAmount(negate(vat)),
      totalAmount: toAmount(negate(supply.plus(vat))),
      supplyAmountKrw: toAmount(negate(supplyKrw)),
      vatAmountKrw: toAmount(negate(vatKrw)),
      totalAmountKrw: toAmount(negate(supplyKrw.plus(vatKrw))),
      costAmount: toAmount(negate(cost)),
      hasUncosted: lines.some((l) => dec(l.uncostedQty).gt(0)),
      lines,
      note: `반품 ${head.returnNo}`,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: salesInvoice.id });
  await writeAudit(tx, {
    actor,
    action: "create",
    entityTable: "sales_invoice",
    entityId: created.id,
    after: { invoiceNo, kind: "return", salesReturnId: head.id, originInvoiceNo: sale.invoiceNo, partnerId: sale.partnerId, recognizedOn: args.recognizedOn, totalAmountKrw: toAmount(negate(supplyKrw.plus(vatKrw))), costAmount: toAmount(negate(cost)) },
  });
  return { id: created.id, invoiceNo, replayed: false };
}

/** 그 출고에 (취소되지 않은) 매출이 있는가(확정 출고 취소 차단에 쓴다). */
export async function hasSalesInvoiceForShipment(tx: Tx, shipmentId: number): Promise<boolean> {
  const rows = await tx.select({ kind: salesInvoice.kind }).from(salesInvoice).where(eq(salesInvoice.shipmentId, shipmentId));
  return rows.some((r) => r.kind === "sale") && !rows.some((r) => r.kind === "cancel");
}

/**
 * 매출 취소(2026-12-04): 확정 출고를 취소할 때 같은 트랜잭션에서 그 출고의 매출을 음수로 뒤집은 cancel 행 1건을 만든다.
 * 금액·원가·줄 스냅샷을 그대로 뒤집는다(재고는 원 LOT·원 창고로 전량 돌아오므로 원가도 전부 되돌린다). 날짜는 취소한 날이라
 * 지난 달의 매출·손익은 바뀌지 않는다. 출고당 1건(sales_invoice_cancel_uq). 매출이 없는 출고(교환·샘플)는 null.
 */
export async function createSalesInvoiceCancelForShipment(
  tx: Tx,
  args: { actor: Actor; shipmentId: number; shipmentNo: string; reason: string; recognizedOn: string; today: string; now: Date },
): Promise<{ id: number; invoiceNo: string; originInvoiceNo: string } | null> {
  const [sale] = await tx.select().from(salesInvoice).where(and(eq(salesInvoice.shipmentId, args.shipmentId), eq(salesInvoice.kind, "sale"))).limit(1);
  if (!sale) return null;
  const neg = (v: string) => toAmount(dec(v).times(-1));
  const lines: SalesInvoiceLine[] = sale.lines.map((l) => ({ ...l, qty: toQty(dec(l.qty).times(-1)), supplyAmount: neg(l.supplyAmount), vatAmount: neg(l.vatAmount), supplyAmountKrw: neg(l.supplyAmountKrw), costAmount: neg(l.costAmount) }));
  const invoiceNo = await nextDocNo(tx, "SI", args.today);
  const values = {
    supplyAmount: neg(sale.supplyAmount),
    vatAmount: neg(sale.vatAmount),
    totalAmount: neg(sale.totalAmount),
    supplyAmountKrw: neg(sale.supplyAmountKrw),
    vatAmountKrw: neg(sale.vatAmountKrw),
    totalAmountKrw: neg(sale.totalAmountKrw),
    costAmount: neg(sale.costAmount),
  };
  const [created] = await tx
    .insert(salesInvoice)
    .values({
      invoiceNo,
      kind: "cancel",
      shipmentId: args.shipmentId,
      partnerId: sale.partnerId,
      recognizedOn: args.recognizedOn,
      currency: sale.currency,
      exchangeRate: sale.exchangeRate,
      ...values,
      hasUncosted: sale.hasUncosted,
      lines,
      note: `매출 취소 ${sale.invoiceNo}(출고 ${args.shipmentNo}): ${args.reason}`,
      createdBy: args.actor.id,
      createdAt: args.now,
      updatedAt: args.now,
    })
    .returning({ id: salesInvoice.id });
  await writeAudit(tx, {
    actor: args.actor,
    action: "create",
    entityTable: "sales_invoice",
    entityId: created.id,
    after: { invoiceNo, kind: "cancel", shipmentId: args.shipmentId, originInvoiceNo: sale.invoiceNo, partnerId: sale.partnerId, recognizedOn: args.recognizedOn, totalAmountKrw: values.totalAmountKrw, costAmount: values.costAmount },
    reason: args.reason,
  });
  return { id: created.id, invoiceNo, originInvoiceNo: sale.invoiceNo };
}

// ───────────────────────── 매입 ─────────────────────────

/**
 * 구매 입고 1건(줄)의 매입. 입고 확정(`receivePurchase`) 또는 나중의 단가 입력(`setPurchaseReceiptPrice`)이 같은 트랜잭션에서 부른다.
 * - 입고에 단가가 없으면 만들지 않는다(null). 이미 있으면 그것을 돌려준다(입고당 1건 — 유니크가 2차 방어).
 * - 공급가 = 수량 × 단가(원 단위 반올림), 부가세 = 국내 공급처 10%(원 단위 반올림)·해외 공급처 0. 매입일 = 입고일.
 */
/** 입고의 살아 있는 매입(kind = purchase 이고 되돌림 행이 없는 것). 입고당 하나다. */
async function livePurchaseInvoice(tx: Tx, receiptId: number) {
  const [row] = await tx
    .select({ id: purchaseInvoice.id, partnerId: purchaseInvoice.partnerId, supplyAmount: purchaseInvoice.supplyAmount, vatAmount: purchaseInvoice.vatAmount, totalAmount: purchaseInvoice.totalAmount, unitPrice: purchaseInvoice.unitPrice })
    .from(purchaseInvoice)
    .where(
      and(
        eq(purchaseInvoice.purchaseReceiptId, receiptId),
        eq(purchaseInvoice.kind, "purchase"),
        sql`not exists (select 1 from purchase_invoice r where r.reverses_id = ${purchaseInvoice.id})`,
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * 입고의 살아 있는 매입을 되돌린다(2026-12-04: 입고 취소·단가 정정). 원 매입은 그대로 두고 금액을 음수로 뒤집은 reversal 1행을 더한다.
 * 날짜는 되돌린 날(지난 달의 매입·미지급금은 바뀌지 않는다). 살아 있는 매입이 없으면(단가 미입력 입고) null.
 * 호출하는 쪽이 입고 행을 FOR UPDATE 로 잠근 뒤 부른다.
 */
export async function reversePurchaseInvoiceForReceipt(
  tx: Tx,
  args: { actor: Actor; receiptId: number; invoicedOn: string; reason: string; now: Date },
): Promise<{ id: number; reversedId: number; totalAmount: string } | null> {
  const live = await livePurchaseInvoice(tx, args.receiptId);
  if (!live) return null;
  const neg = (v: string) => toAmount(dec(v).times(-1));
  const values = { supplyAmount: neg(live.supplyAmount), vatAmount: neg(live.vatAmount), totalAmount: neg(live.totalAmount) };
  const [created] = await tx
    .insert(purchaseInvoice)
    .values({ purchaseReceiptId: args.receiptId, partnerId: live.partnerId, kind: "reversal", reversesId: live.id, unitPrice: live.unitPrice, invoicedOn: args.invoicedOn, ...values, createdBy: args.actor.id, createdAt: args.now, updatedAt: args.now })
    .returning({ id: purchaseInvoice.id });
  await writeAudit(tx, {
    actor: args.actor,
    action: "create",
    entityTable: "purchase_invoice",
    entityId: created.id,
    after: { kind: "reversal", reversesId: live.id, purchaseReceiptId: args.receiptId, invoicedOn: args.invoicedOn, ...values },
    reason: args.reason,
  });
  return { id: created.id, reversedId: live.id, totalAmount: values.totalAmount };
}

export async function createPurchaseInvoiceForReceipt(
  tx: Tx,
  args: { actor: Actor; receiptId: number; now: Date; /** 매입일(기본: 입고일). 단가 정정의 새 매입은 정정한 날 */ invoicedOn?: string },
): Promise<{ id: number; totalAmount: string; replayed: boolean } | null> {
  const [receipt] = await tx
    .select({ id: purchaseReceipt.id, partnerId: purchaseReceipt.partnerId, qty: purchaseReceipt.qty, unitPrice: purchaseReceipt.unitPrice, receivedOn: purchaseReceipt.receivedOn, receiptNo: purchaseReceipt.receiptNo, region: partner.region })
    .from(purchaseReceipt)
    .innerJoin(partner, eq(partner.id, purchaseReceipt.partnerId))
    .where(eq(purchaseReceipt.id, args.receiptId))
    .limit(1);
  if (!receipt) throw new Error(`구매 입고 ${args.receiptId} 를 찾을 수 없습니다.`);
  if (receipt.unitPrice === null) return null;
  const existing = await livePurchaseInvoice(tx, receipt.id);
  if (existing) return { id: existing.id, totalAmount: existing.totalAmount, replayed: true };
  const invoicedOn = args.invoicedOn ?? receipt.receivedOn;

  const supply = dec(receipt.qty).times(receipt.unitPrice).round(0, 1);
  const vat = receipt.region === "overseas" ? zero() : supply.times(VAT_RATE).round(0, 1);
  // 금액 컬럼은 numeric(16,2)다. 넘으면 DB 오류(원인을 알 수 없는 일반 오류)가 되므로 먼저 문구로 거부한다.
  if (supply.plus(vat).gte(MAX_AMOUNT)) throw new UserError(`금액이 너무 큽니다(수량 ${formatQty(receipt.qty)} × 단가 ${formatAmount(receipt.unitPrice)}). 수량과 단가를 확인해 주세요.`);
  const values = { supplyAmount: toAmount(supply), vatAmount: toAmount(vat), totalAmount: toAmount(supply.plus(vat)) };
  const [created] = await tx
    .insert(purchaseInvoice)
    .values({ purchaseReceiptId: receipt.id, partnerId: receipt.partnerId, kind: "purchase", unitPrice: receipt.unitPrice, invoicedOn, ...values, createdBy: args.actor.id, createdAt: args.now, updatedAt: args.now })
    .returning({ id: purchaseInvoice.id });
  await writeAudit(tx, {
    actor: args.actor,
    action: "create",
    entityTable: "purchase_invoice",
    entityId: created.id,
    after: { purchaseReceiptId: receipt.id, receiptNo: receipt.receiptNo, partnerId: receipt.partnerId, invoicedOn, unitPrice: receipt.unitPrice, ...values },
  });
  return { id: created.id, totalAmount: values.totalAmount, replayed: false };
}

// ───────────────────────── 입금·지급 ─────────────────────────

export type PaymentInput = { partnerId: number; direction: PaymentDirection; amount: string; paidOn: string; method?: string | null; note?: string | null };

/**
 * 입금(in)·지급(out) 등록. 거래처 단위이고 매출·매입 건별 배분은 없다. 원화, 부가세 포함 금액.
 * 입금은 매출처, 지급은 매입처로 표시된 거래처에만 받는다. 날짜는 오늘까지(앞날의 입금·지급은 적지 않는다).
 */
export async function createPayment(tx: Tx, args: { actor: Actor; input: PaymentInput; today: string; now: Date }): Promise<{ id: number }> {
  const { actor, input, now } = args;
  const amount = parseDecimal(input.amount);
  if (amount === null || amount.lte(0)) throw new UserError("금액은 0 보다 큰 숫자로 입력해 주세요.");
  if (!amount.round(2, 0).eq(amount)) throw new UserError("금액은 소수 둘째 자리까지 입력할 수 있습니다.");
  if (!isDateString(input.paidOn)) throw new UserError("날짜 형식이 맞지 않습니다.");
  if (input.paidOn > args.today) throw new UserError(input.direction === "in" ? "입금일은 오늘보다 늦을 수 없습니다." : "지급일은 오늘보다 늦을 수 없습니다.");
  const [target] = await tx.select({ id: partner.id, name: partner.name, isCustomer: partner.isCustomer, isSupplier: partner.isSupplier }).from(partner).where(eq(partner.id, input.partnerId)).limit(1);
  if (!target) throw new UserError("거래처를 찾을 수 없습니다.");
  if (input.direction === "in" && !target.isCustomer) throw new UserError(`${target.name} 은(는) 매출처가 아니라 입금을 등록할 수 없습니다.`);
  if (input.direction === "out" && !target.isSupplier) throw new UserError(`${target.name} 은(는) 매입처가 아니라 지급을 등록할 수 없습니다.`);
  const [created] = await tx
    .insert(payment)
    .values({ partnerId: target.id, direction: input.direction, amount: toAmount(amount), paidOn: input.paidOn, method: input.method?.trim() || null, note: input.note?.trim() || null, createdBy: actor.id, createdAt: now, updatedAt: now })
    .returning();
  await writeAudit(tx, { actor, action: "create", entityTable: "payment", entityId: created.id, after: created });
  return { id: created.id };
}

/** 잘못 넣은 입금·지급을 지운다(금액 수정은 없다). 사유 필수, 지운 행은 감사 로그의 before 에 남는다. */
export async function deletePayment(tx: Tx, args: { actor: Actor; id: number; reason: string }): Promise<void> {
  const reason = args.reason?.trim() ?? "";
  if (reason === "") throw new UserError("사유를 입력해 주세요.");
  const [before] = await tx.select().from(payment).where(eq(payment.id, args.id)).for("update").limit(1);
  if (!before) throw new UserError("입금·지급 기록을 찾을 수 없습니다. 이미 지웠을 수 있습니다.");
  await tx.delete(payment).where(eq(payment.id, before.id));
  await writeAudit(tx, { actor: args.actor, action: "delete", entityTable: "payment", entityId: before.id, before, reason });
}
