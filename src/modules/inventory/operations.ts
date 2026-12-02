import { eq, inArray } from "drizzle-orm";
import { lot, partner, purchaseReceipt, warehouse } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { isDateString } from "@/lib/clock";
import type { DbOrTx, Tx } from "@/lib/db";
import { dec, formatQty, parseDecimal, toAmount, toQty } from "@/lib/decimal";
import { nextDocNo } from "@/lib/docno";
import { UserError } from "@/lib/errors";
import { setSetting } from "@/lib/settings";
import { checkReceiptAgainstOrders, lockPurchaseOrdersForLines, recomputePurchaseOrderClosure, type ReceiptOrderLink } from "@/modules/finance/purchase-service";
import { createPurchaseInvoiceForReceipt } from "@/modules/finance/service";
import { verifyApproverPin, type VerifyApproverResult } from "@/modules/org/approver-pin";
import { withPadRequest } from "./pad-request";
import { EXPIRY_WARNING_DAYS_KEY, getInventorySettings, LONG_TERM_DAYS_KEY } from "./queries";
import { lotLabelValue } from "./scan";
import { balanceKey, lockItems, postMovement, readBalances, receiveStock, scrapStock, type MovementLine } from "./service";

/**
 * 재고 운영(M8)의 쓰기 로직: 구매 입고, 실사 조정, 패드 폐기(승인자 PIN), 재고 기준 일수.
 * 원장에는 직접 쓰지 않는다. 모두 `service.ts` 의 `postMovement`(또는 그것을 부르는 `receiveStock`·`scrapStock`)를 거친다.
 */
type Actor = { id: number; actingEmployeeId?: number | null };

// ───────────────────────── 구매 입고 ─────────────────────────

export type PurchaseLine = {
  itemId: number;
  warehouseId: number;
  /** 0 보다 큰 수량 */
  qty: string;
  /** 포장재처럼 날짜를 모르는 품목은 비운다 */
  manufacturedOn?: string | null;
  /** 비우면 제조일 + 품목의 소비기한 기준일수 */
  expiresOn?: string | null;
  supplierLotNo?: string | null;
  /** 입고 단가(원). `canSetPrice` 가 false 면 버린다. 구매발주 줄에 단가가 있으면 그 단가가 이긴다 */
  unitPrice?: string | null;
  /** 구매발주 줄(선택). 진행 중인 발주의 줄이고 공급처·품목이 같아야 한다 */
  purchaseOrderLineId?: number | null;
};

export type PurchaseReceiptResult = {
  receiptNo: string;
  lines: { receiptId: number; itemId: number; lotId: number; lotNo: string; labelBarcode: string; expiresOn: string | null; qty: string }[];
};

/**
 * 구매 입고 확정: 줄마다 purchase_receipt 1행 + LOT 1개 + 원장 구매 입고(+) 1줄. 한 트랜잭션.
 *
 * 순서(바꾸지 않는다)
 *  1. 공급처 확인(사용 중인 매입처).
 *  2. 구매발주 줄이 걸렸으면 그 **구매발주 행을 먼저 잠근다**(id 오름차순. 발주 수정·취소·종결과 같은 잠금 — M10).
 *  3. 모든 줄의 품목을 `lockItems` 로 잠근다. purchase_receipt·lot 의 품목 FK 가 KEY SHARE 를 잡기 전에 잠가야 교착하지 않는다.
 *  4. 줄 검증(수량·창고·날짜) + 발주 줄 검증(진행 중·공급처·품목·잔량 안) → 문서번호 RC-YYMM-0001 → purchase_receipt INSERT(lot_id 비움).
 *  5. `receiveStock({ kind: "purchase", ref = 그 행 })` 이 LOT 을 만들고 원장에 쓴다.
 *  6. purchase_receipt.lot_id 를 채운다.
 *  7. 단가가 있는 줄은 매입(purchase_invoice)을 만들고, 발주가 다 들어왔으면 자동 종결한다(M10).
 *
 * 단가(M10): ① 구매발주 줄의 단가가 있으면 그것(입력자가 금액을 볼 수 없어도 서버가 읽어 적는다. 화면에는 보이지 않는다)
 * ② 없으면 금액 권한자(`canSetPrice` = can(user, "view_amount"))가 넣은 값 ③ 둘 다 없으면 비운다 — 매입을 만들지 않고
 * "단가 미입력 입고"로 남는다(`setPurchaseReceiptPrice`). 정해진 단가는 LOT 의 단가(`lot.unit_cost`)도 된다.
 * 재전송 멱등은 호출하는 쪽이 `withPadRequest` 로 감싼다(패드·사무 화면 모두 요청 번호를 보낸다).
 */
export async function receivePurchase(
  tx: Tx,
  args: { actor: Actor; partnerId: number; lines: readonly PurchaseLine[]; canSetPrice: boolean; note?: string | null; today: string; now: Date },
): Promise<PurchaseReceiptResult> {
  const { actor, lines, today, now } = args;
  if (lines.length === 0) throw new UserError("입고할 줄이 없습니다.");

  const [supplier] = await tx
    .select({ id: partner.id, name: partner.name, isSupplier: partner.isSupplier, isActive: partner.isActive })
    .from(partner)
    .where(eq(partner.id, args.partnerId))
    .limit(1);
  if (!supplier) throw new UserError("공급처를 찾을 수 없습니다.");
  if (!supplier.isSupplier) throw new UserError(`${supplier.name} 은(는) 매입처로 등록된 거래처가 아닙니다.`);
  if (!supplier.isActive) throw new UserError(`${supplier.name} 은(는) 사용 중지된 거래처입니다.`);

  const linked = lines.filter((l): l is PurchaseLine & { purchaseOrderLineId: number } => l.purchaseOrderLineId != null);
  await lockPurchaseOrdersForLines(tx, linked.map((l) => l.purchaseOrderLineId));
  const items = await lockItems(tx, lines.map((l) => l.itemId));
  // 잠금 뒤의 새 문장: 발주 상태·입고 누계
  const orderLinks: Map<number, ReceiptOrderLink> = await checkReceiptAgainstOrders(tx, { partnerId: supplier.id, lines: linked });
  const warehouseIds = [...new Set(lines.map((l) => l.warehouseId))];
  const warehouses = await tx.select({ id: warehouse.id, name: warehouse.name, isActive: warehouse.isActive }).from(warehouse).where(inArray(warehouse.id, warehouseIds));
  const warehouseById = new Map(warehouses.map((w) => [w.id, w]));

  const checked = lines.map((line) => {
    const itemRow = items.get(line.itemId)!;
    if (!itemRow.isActive) throw new UserError(`${itemRow.name} 은(는) 사용 중지된 품목입니다.`);
    const wh = warehouseById.get(line.warehouseId);
    if (!wh) throw new UserError("창고를 찾을 수 없습니다.");
    if (!wh.isActive) throw new UserError(`${wh.name} 은(는) 사용 중지된 창고입니다.`);
    const qty = parseDecimal(line.qty);
    if (qty === null || qty.lte(0)) throw new UserError(`${itemRow.name}: 수량은 0 보다 큰 숫자로 입력해 주세요.`);
    if (!qty.round(3, 0).eq(qty)) throw new UserError(`${itemRow.name}: 수량은 소수 셋째 자리까지 입력할 수 있습니다.`);
    const manufacturedOn = line.manufacturedOn || null;
    if (manufacturedOn !== null && !isDateString(manufacturedOn)) throw new UserError(`${itemRow.name}: 제조일자 형식이 맞지 않습니다.`);
    if (manufacturedOn !== null && manufacturedOn > today) throw new UserError(`${itemRow.name}: 제조일자는 오늘보다 늦을 수 없습니다.`);
    let unitPrice: string | null = null;
    if (args.canSetPrice && line.unitPrice !== undefined && line.unitPrice !== null && line.unitPrice !== "") {
      const parsed = parseDecimal(line.unitPrice);
      if (parsed === null || parsed.lt(0)) throw new UserError(`${itemRow.name}: 단가는 0 이상의 숫자로 입력해 주세요.`);
      unitPrice = toAmount(parsed);
    }
    const purchaseOrderLineId = line.purchaseOrderLineId ?? null;
    const orderPrice = purchaseOrderLineId === null ? null : (orderLinks.get(purchaseOrderLineId)?.unitPrice ?? null);
    if (orderPrice !== null) unitPrice = orderPrice;
    return { ...line, purchaseOrderLineId, qty: toQty(qty), manufacturedOn, expiresOn: line.expiresOn || undefined, supplierLotNo: line.supplierLotNo?.trim() || null, unitPrice };
  });

  const receiptNo = await nextDocNo(tx, "RC", today);
  const note = args.note?.trim() || null;
  const rows = await tx
    .insert(purchaseReceipt)
    .values(
      checked.map((l) => ({
        receiptNo,
        partnerId: supplier.id,
        itemId: l.itemId,
        warehouseId: l.warehouseId,
        purchaseOrderLineId: l.purchaseOrderLineId,
        qty: l.qty,
        unitPrice: l.unitPrice,
        supplierLotNo: l.supplierLotNo,
        receivedOn: today,
        note,
        createdBy: actor.id,
        actingEmployeeId: actor.actingEmployeeId ?? null,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .returning({ id: purchaseReceipt.id });

  const received = await receiveStock(tx, {
    actor,
    kind: "purchase",
    lines: checked.map((l, index) => ({
      itemId: l.itemId,
      warehouseId: l.warehouseId,
      qty: l.qty,
      manufacturedOn: l.manufacturedOn,
      expiresOn: l.expiresOn,
      unitCost: l.unitPrice,
      supplierLotNo: l.supplierLotNo,
      ref: { table: "purchase_receipt", id: rows[index].id },
    })),
    today,
    now,
  });

  const out: PurchaseReceiptResult["lines"] = [];
  for (const [index, r] of received.entries()) {
    // 방금 만든 행의 ref 이므로 재전송으로 돌아올 수 없다. 돌아왔다면 번호가 꼬인 것이다.
    if (r.replayed || r.lotNo === null) throw new Error(`purchase_receipt ${rows[index].id} 가 이미 원장에 기록돼 있습니다.`);
    await tx.update(purchaseReceipt).set({ lotId: r.lotId }).where(eq(purchaseReceipt.id, rows[index].id));
    out.push({ receiptId: rows[index].id, itemId: checked[index].itemId, lotId: r.lotId, lotNo: r.lotNo, labelBarcode: lotLabelValue(r.lotId), expiresOn: r.expiresOn, qty: checked[index].qty });
  }
  await writeAudit(tx, {
    actor,
    action: "create",
    entityTable: "purchase_receipt",
    entityId: rows[0].id,
    after: { receiptNo, partnerId: supplier.id, receivedOn: today, note, lines: out.map((l, i) => ({ ...l, warehouseId: checked[i].warehouseId, supplierLotNo: checked[i].supplierLotNo, unitPrice: checked[i].unitPrice, purchaseOrderLineId: checked[i].purchaseOrderLineId })) },
  });
  // 매입: 단가가 정해진 줄만. 단가 없는 줄은 "단가 미입력 입고"로 남는다.
  for (const [index, l] of checked.entries()) {
    if (l.unitPrice !== null) await createPurchaseInvoiceForReceipt(tx, { actor, receiptId: rows[index].id, now });
  }
  for (const orderId of [...new Set([...orderLinks.values()].map((o) => o.purchaseOrderId))].sort((a, b) => a - b)) {
    await recomputePurchaseOrderClosure(tx, { orderId, actor, now });
  }
  return { receiptNo, lines: out };
}

/**
 * 단가 미입력 입고에 단가를 넣는다(M10. 금액 권한자만 — 액션이 `finance.edit` + `view_amount` 를 확인한다).
 * 한 트랜잭션에서 purchase_receipt.unit_price 를 채우고, lot.unit_cost 는 **비어 있을 때만** 채우고, 매입을 만든다(매입일 = 입고일).
 * 이미 단가가 있는 입고는 거부한다(입고 단가는 한 번 정하면 고정이고 매입도 고치지 않는다).
 * 그 LOT 을 이미 투입한 생산지시의 확정 원가는 다시 계산하지 않는다(정본: 지시 완료 시 1회 확정).
 */
export async function setPurchaseReceiptPrice(tx: Tx, args: { actor: Actor; receiptId: number; unitPrice: string; now: Date }): Promise<{ receiptNo: string; totalAmount: string; lotCostSet: boolean }> {
  const parsed = parseDecimal(args.unitPrice);
  if (parsed === null || parsed.lt(0)) throw new UserError("단가는 0 이상의 숫자로 입력해 주세요.");
  if (!parsed.round(2, 0).eq(parsed)) throw new UserError("단가는 소수 둘째 자리까지 입력할 수 있습니다.");
  const unitPrice = toAmount(parsed);
  const [peek] = await tx.select({ itemId: purchaseReceipt.itemId }).from(purchaseReceipt).where(eq(purchaseReceipt.id, args.receiptId)).limit(1);
  if (!peek) throw new UserError("구매 입고를 찾을 수 없습니다.");
  await lockItems(tx, [peek.itemId]);
  const [receipt] = await tx.select().from(purchaseReceipt).where(eq(purchaseReceipt.id, args.receiptId)).for("update").limit(1);
  if (receipt.unitPrice !== null) throw new UserError("이미 단가가 들어 있는 입고입니다. 화면을 새로 고쳐 주세요.");
  await tx.update(purchaseReceipt).set({ unitPrice, updatedAt: args.now }).where(eq(purchaseReceipt.id, receipt.id));
  let lotCostSet = false;
  if (receipt.lotId !== null) {
    const [lotRow] = await tx.select({ id: lot.id, unitCost: lot.unitCost }).from(lot).where(eq(lot.id, receipt.lotId)).for("update").limit(1);
    if (lotRow && lotRow.unitCost === null) {
      await tx.update(lot).set({ unitCost: unitPrice, updatedAt: args.now }).where(eq(lot.id, lotRow.id));
      lotCostSet = true;
    }
  }
  await writeAudit(tx, { actor: args.actor, action: "update", entityTable: "purchase_receipt", entityId: receipt.id, before: { unitPrice: null }, after: { unitPrice, lotId: receipt.lotId, lotCostSet } });
  const invoice = await createPurchaseInvoiceForReceipt(tx, { actor: args.actor, receiptId: receipt.id, now: args.now });
  if (!invoice) throw new Error(`구매 입고 ${receipt.id} 의 매입을 만들지 못했습니다.`);
  return { receiptNo: receipt.receiptNo, totalAmount: invoice.totalAmount, lotCostSet };
}

// ───────────────────────── 실사 조정 ─────────────────────────

export type StocktakeLine = { lotId: number; warehouseId: number; countedQty: string };

export type StocktakeResult = {
  /** 차이가 있어 조정 줄을 쓴 것 */
  adjusted: { lotId: number; warehouseId: number; systemQty: string; countedQty: string; delta: string; ledgerId: number }[];
  /** 실사 수량이 시스템 수량과 같아 아무것도 쓰지 않은 줄 수 */
  unchanged: number;
};

/**
 * 실사 조정: (LOT, 창고)별 실사 수량을 받아 **지금의 시스템 수량과의 차이만** 조정(adjust) 줄로 쓴다.
 *
 * 화면이 보여 준 시스템 수량은 받지 않는다(받아도 쓰지 않는다). 세는 동안 출고·이동이 끼어들 수 있으므로,
 * 품목 잠금을 얻은 뒤의 새 문장으로 현재고를 다시 읽어 그 값과 비교한다(critique-integrity B6).
 * 여러 줄을 한 번에 처리한다: 품목을 한 번에 id 순으로 잠그고, 조정 줄을 `postMovement` 한 번에 넘긴다.
 */
export async function applyStocktake(
  tx: Tx,
  args: { actor: Actor; lines: readonly StocktakeLine[]; reason: string; now: Date },
): Promise<StocktakeResult> {
  const reason = args.reason?.trim() ?? "";
  if (reason === "") throw new UserError("사유를 입력해 주세요.");
  if (args.lines.length === 0) throw new UserError("실사 수량을 입력한 줄이 없습니다.");

  const seen = new Set<string>();
  const counted = args.lines.map((line) => {
    const key = balanceKey(line.lotId, line.warehouseId);
    if (seen.has(key)) throw new UserError("같은 LOT·창고가 두 번 들어 있습니다.");
    seen.add(key);
    const qty = parseDecimal(line.countedQty);
    if (qty === null) throw new UserError("실사 수량을 숫자로 입력해 주세요.");
    if (qty.lt(0)) throw new UserError("실사 수량은 0 이상이어야 합니다.");
    if (!qty.round(3, 0).eq(qty)) throw new UserError("실사 수량은 소수 셋째 자리까지 입력할 수 있습니다.");
    return { ...line, qty };
  });

  const lotIds = [...new Set(counted.map((l) => l.lotId))];
  const lots = await tx.select({ id: lot.id, itemId: lot.itemId }).from(lot).where(inArray(lot.id, lotIds));
  if (lots.length !== lotIds.length) throw new UserError("LOT 을 찾을 수 없습니다.");
  const itemByLot = new Map(lots.map((l) => [l.id, l.itemId]));

  await lockItems(tx, lots.map((l) => l.itemId));
  // 잠금 뒤의 새 문장: 그 사이 커밋된 입출고가 반영된 현재고
  const balances = await readBalances(tx, lotIds);

  const diffs = counted
    .map((line) => {
      const system = dec(balances.get(balanceKey(line.lotId, line.warehouseId)) ?? "0");
      return { ...line, system, delta: line.qty.minus(system) };
    })
    .filter((d) => !d.delta.eq(0));
  if (diffs.length === 0) return { adjusted: [], unchanged: counted.length };

  const movements: MovementLine[] = diffs.map((d) => ({
    itemId: itemByLot.get(d.lotId)!,
    lotId: d.lotId,
    warehouseId: d.warehouseId,
    qty: d.delta.toString(),
    moveType: "adjust",
    reason,
  }));
  const posted = await postMovement(tx, { actor: args.actor, lines: movements, movedAt: args.now });
  const adjusted = diffs.map((d, i) => ({
    lotId: d.lotId,
    warehouseId: d.warehouseId,
    systemQty: toQty(d.system),
    countedQty: toQty(d.qty),
    delta: toQty(d.delta),
    ledgerId: posted[i].id,
  }));
  await writeAudit(tx, { actor: args.actor, action: "stocktake", entityTable: "stock_ledger", entityId: posted[0].id, after: { adjusted, unchanged: counted.length - diffs.length }, reason });
  return { adjusted, unchanged: counted.length - diffs.length };
}

// ───────────────────────── 패드 폐기(승인자 PIN) ─────────────────────────

export const SCRAP_APPROVE_PERMISSION = "inventory.scrap.approve" as const;

export const SELF_APPROVAL_MESSAGE = "본인이 등록한 폐기는 다른 승인자가 확인해야 합니다.";

export type PadScrapResult =
  | { ok: true; replayed: boolean; ledgerId: number; approverName: string }
  | { ok: false; pin: Exclude<VerifyApproverResult, { ok: true }> };

/**
 * 패드 폐기: 현장 작업자가 등록하고, 같은 요청에서 승인자(부서장 이상)의 PIN 을 확인한다.
 *
 * - PIN 확인은 `withPadRequest` **밖**에서 먼저 한다. PIN 이 틀리면 던지지 않고 `{ ok: false }` 를 돌려준다
 *   (실패 횟수가 커밋돼야 하고, 요청 번호가 "실패 결과"로 굳으면 안 된다).
 * - 승인자가 등록하는 작업자 본인이면 PIN 을 보기 전에 거부한다(두 사람 확인. 승인자 타일 목록에서도 현재 작업자를 뺀다).
 * - PIN 이 맞고 그 직원의 계정이 `inventory.scrap.approve` 를 가질 때만 `scrapStock` 을 부른다.
 * - 승인 사실은 감사 로그에 `action: "override"`(사유, `after` 에 승인자 직원·계정 id)로 폐기와 같은 트랜잭션에 남긴다.
 *
 * `systemNow` 는 PIN 잠금 계산용 실제 시각, `now` 는 원장에 적는 업무 시각이다.
 */
export async function scrapOnPad(
  tx: Tx,
  args: {
    actor: Actor;
    requestId: string;
    approverEmployeeId: number;
    approverPin: string;
    lotId: number;
    warehouseId: number;
    qty: string;
    reason: string;
    now: Date;
    systemNow: Date;
  },
): Promise<PadScrapResult> {
  if ((args.reason?.trim() ?? "") === "") throw new UserError("사유를 입력해 주세요.");
  // 두 사람 확인: 등록하는 작업자 본인은 승인자가 될 수 없다. PIN 확인 전에 막아 실패 횟수를 건드리지 않는다.
  if (args.actor.actingEmployeeId != null && args.approverEmployeeId === args.actor.actingEmployeeId) throw new UserError(SELF_APPROVAL_MESSAGE);
  const verified = await verifyApproverPin(tx, {
    actor: args.actor,
    employeeId: args.approverEmployeeId,
    pin: args.approverPin,
    permission: SCRAP_APPROVE_PERMISSION,
    now: args.systemNow,
  });
  if (!verified.ok) return { ok: false, pin: verified };

  const { result, replayed } = await withPadRequest(
    tx,
    args.requestId,
    "floor.scrap",
    async () => {
      const posted = await scrapStock(tx, { actor: args.actor, lotId: args.lotId, warehouseId: args.warehouseId, qty: args.qty, reason: args.reason, now: args.now });
      await writeAudit(tx, {
        actor: args.actor,
        action: "override",
        entityTable: "stock_ledger",
        entityId: posted.id,
        after: {
          kind: "scrap_approval",
          approverEmployeeId: verified.approver.employeeId,
          approverUserId: verified.approver.userId,
          lotId: args.lotId,
          warehouseId: args.warehouseId,
          qty: formatQty(dec(posted.qty).abs()),
        },
        reason: args.reason.trim(),
      });
      return { ledgerId: posted.id, approverName: verified.approver.name };
    },
    { userId: args.actor.id, actingEmployeeId: args.actor.actingEmployeeId ?? null },
  );
  return { ok: true, replayed, ...result };
}

// ───────────────────────── 재고 기준 일수 ─────────────────────────

export const MAX_INVENTORY_DAYS = 3650;

/** 소비기한 임박·장기재고 기준 일수(전역 설정, app_setting). 1~3650 일. */
export async function saveInventorySettings(
  tx: Tx,
  args: { actor: Actor; expiryWarningDays: number; longTermDays: number },
): Promise<void> {
  for (const [label, value] of [["소비기한 임박 기준", args.expiryWarningDays], ["장기재고 기준", args.longTermDays]] as const) {
    if (!Number.isInteger(value) || value < 1 || value > MAX_INVENTORY_DAYS) throw new UserError(`${label}은 1~${MAX_INVENTORY_DAYS} 사이의 정수(일)로 입력해 주세요.`);
  }
  const before = await getInventorySettings(tx as DbOrTx);
  if (before.expiryWarningDays === args.expiryWarningDays && before.longTermDays === args.longTermDays) return;
  await setSetting(tx, EXPIRY_WARNING_DAYS_KEY, args.expiryWarningDays);
  await setSetting(tx, LONG_TERM_DAYS_KEY, args.longTermDays);
  await writeAudit(tx, {
    actor: args.actor,
    action: "update",
    entityTable: "app_setting",
    entityId: "inventory_days",
    before,
    after: { expiryWarningDays: args.expiryWarningDays, longTermDays: args.longTermDays },
  });
}
