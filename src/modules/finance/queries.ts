import { and, asc, desc, eq, gte, inArray, isNull, lte, sql, type SQL } from "drizzle-orm";
import {
  appUser,
  employee,
  item,
  lot,
  partner,
  payment,
  purchaseInvoice,
  purchaseOrder,
  purchaseOrderLine,
  purchaseReceipt,
  salesInvoice,
  salesReturn,
  shipment,
  type PaymentDirection,
  type PurchaseOrderStatus,
  type SalesInvoiceKind,
  type PurchaseInvoiceKind,
} from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";
import { dec, toAmount, toQty } from "@/lib/decimal";
import { receivedByLine } from "./purchase-service";

/**
 * 재무(M10)의 조회. 날짜가 들어가는 계산은 `asOf` 를 받는다(DB 의 now()·current_date 를 쓰지 않는다).
 *
 * **금액은 `options.includeAmount`(= can(user, "view_amount"))일 때만 돌려준다.** false 면 금액 칸은 null 이고,
 * 금액이 곧 내용인 조회(거래처 잔액·원장·요약의 금액)는 통째로 null 이다. 화면에서 숨기는 것으로 끝내지 않는다.
 *
 * 금액 기준: 손익(매출)은 공급가 원화 환산(`supply_amount_krw`), 거래처 잔액은 합계(`total_amount_krw`, 매입은 `total_amount`).
 */
export type AmountOptions = { includeAmount: boolean };

/** 화면 목록은 200건 안팎을 넘기고, 내보내기(M11)는 `EXPORT_ROW_LIMIT` 을 넘겨 기간 안의 전부를 읽는다. */
export const EXPORT_ROW_LIMIT = 200_000;
const clampLimit = (value: number | undefined, fallback: number) => Math.min(Math.max(value ?? fallback, 1), EXPORT_ROW_LIMIT);

// ───────────────────────── 매출 ─────────────────────────

export type SalesInvoiceRow = {
  id: number;
  invoiceNo: string;
  kind: SalesInvoiceKind;
  recognizedOn: string;
  partnerId: number;
  partnerName: string;
  /** 출고번호(매출) 또는 반품번호(반품 매출) */
  sourceNo: string | null;
  shipmentId: number | null;
  currency: string;
  lines: { itemName: string; qty: string; unit: string }[];
  /** 공급가·부가세·합계(원화 환산), 문서 통화 합계, 매출원가. 금액 권한이 없으면 모두 null */
  supplyAmountKrw: string | null;
  vatAmountKrw: string | null;
  totalAmountKrw: string | null;
  totalAmount: string | null;
  costAmount: string | null;
  /** 단가 없는 LOT 이 섞여 원가가 덜 잡힌 매출 */
  hasUncosted: boolean;
};

/** 목록 조건(기간·거래처). 쪽 나누기(2026-12-04)의 목록·합계가 같은 조건을 쓴다. */
export type FinanceListFilter = { from?: string | null; to?: string | null; partnerId?: number | null };
type Paged = { limit?: number; offset?: number };

/** 조건 전체의 건수와 합계. 금액 권한이 없으면 금액은 null(건수만). 매출은 원화 환산, 반품(음수)도 그대로 더한다. */
export type ListSummary = { count: number; supply: string | null; vat: string | null; total: string | null };
export type PaymentSummary = { count: number; receivedTotal: string | null; paidTotal: string | null };

function salesInvoiceWhere(filter: FinanceListFilter): SQL | undefined {
  const where: SQL[] = [];
  if (filter.from) where.push(gte(salesInvoice.recognizedOn, filter.from));
  if (filter.to) where.push(lte(salesInvoice.recognizedOn, filter.to));
  if (filter.partnerId) where.push(eq(salesInvoice.partnerId, filter.partnerId));
  return where.length > 0 ? and(...where) : undefined;
}

export async function summarizeSalesInvoices(filter: FinanceListFilter, options: AmountOptions, db: DbOrTx = getDb()): Promise<ListSummary> {
  const [r] = await db
    .select({
      count: sql<number>`count(*)::int`,
      supply: sql<string>`coalesce(sum(${salesInvoice.supplyAmountKrw}), 0)::text`,
      vat: sql<string>`coalesce(sum(${salesInvoice.vatAmountKrw}), 0)::text`,
      total: sql<string>`coalesce(sum(${salesInvoice.totalAmountKrw}), 0)::text`,
    })
    .from(salesInvoice)
    .where(salesInvoiceWhere(filter));
  const show = options.includeAmount;
  return { count: r.count, supply: show ? toAmount(r.supply) : null, vat: show ? toAmount(r.vat) : null, total: show ? toAmount(r.total) : null };
}

export async function listSalesInvoices(
  filter: FinanceListFilter & Paged,
  options: AmountOptions,
  db: DbOrTx = getDb(),
): Promise<SalesInvoiceRow[]> {
  const rows = await db
    .select({
      id: salesInvoice.id,
      invoiceNo: salesInvoice.invoiceNo,
      kind: salesInvoice.kind,
      recognizedOn: salesInvoice.recognizedOn,
      partnerId: salesInvoice.partnerId,
      partnerName: partner.name,
      shipmentNo: shipment.shipmentNo,
      returnNo: salesReturn.returnNo,
      shipmentId: sql<number | null>`coalesce(${salesInvoice.shipmentId}, ${salesReturn.shipmentId})`,
      currency: salesInvoice.currency,
      lines: salesInvoice.lines,
      supplyAmountKrw: salesInvoice.supplyAmountKrw,
      vatAmountKrw: salesInvoice.vatAmountKrw,
      totalAmountKrw: salesInvoice.totalAmountKrw,
      totalAmount: salesInvoice.totalAmount,
      costAmount: salesInvoice.costAmount,
      hasUncosted: salesInvoice.hasUncosted,
    })
    .from(salesInvoice)
    .innerJoin(partner, eq(partner.id, salesInvoice.partnerId))
    .leftJoin(shipment, eq(shipment.id, salesInvoice.shipmentId))
    .leftJoin(salesReturn, eq(salesReturn.id, salesInvoice.salesReturnId))
    .where(salesInvoiceWhere(filter))
    .orderBy(desc(salesInvoice.recognizedOn), desc(salesInvoice.id))
    .limit(clampLimit(filter.limit, 200))
    .offset(filter.offset ?? 0);
  const show = options.includeAmount;
  return rows.map((r) => ({
    id: r.id,
    invoiceNo: r.invoiceNo,
    kind: r.kind,
    recognizedOn: r.recognizedOn,
    partnerId: r.partnerId,
    partnerName: r.partnerName,
    sourceNo: r.shipmentNo ?? r.returnNo,
    shipmentId: r.shipmentId,
    currency: r.currency,
    lines: r.lines.map((l) => ({ itemName: l.itemName, qty: l.qty, unit: l.unit })),
    supplyAmountKrw: show ? r.supplyAmountKrw : null,
    vatAmountKrw: show ? r.vatAmountKrw : null,
    totalAmountKrw: show ? r.totalAmountKrw : null,
    totalAmount: show ? r.totalAmount : null,
    costAmount: show ? r.costAmount : null,
    hasUncosted: r.hasUncosted,
  }));
}

// ───────────────────────── 매입 ─────────────────────────

export type PurchaseInvoiceRow = {
  id: number;
  invoicedOn: string;
  receiptNo: string;
  partnerId: number;
  partnerName: string;
  itemName: string;
  unit: string;
  qty: string;
  poNo: string | null;
  unitPrice: string | null;
  /** purchase = 매입, reversal = 입고 취소·단가 정정의 되돌림(음수) */
  kind: PurchaseInvoiceKind;
  receiptId: number;
  /** 단가 정정할 수 있는 행(되돌려지지 않은 매입이고 입고가 취소되지 않음) */
  live: boolean;
  supplyAmount: string | null;
  vatAmount: string | null;
  totalAmount: string | null;
};

function purchaseInvoiceWhere(filter: FinanceListFilter): SQL | undefined {
  const where: SQL[] = [];
  if (filter.from) where.push(gte(purchaseInvoice.invoicedOn, filter.from));
  if (filter.to) where.push(lte(purchaseInvoice.invoicedOn, filter.to));
  if (filter.partnerId) where.push(eq(purchaseInvoice.partnerId, filter.partnerId));
  return where.length > 0 ? and(...where) : undefined;
}

export async function summarizePurchaseInvoices(filter: FinanceListFilter, options: AmountOptions, db: DbOrTx = getDb()): Promise<ListSummary> {
  const [r] = await db
    .select({
      count: sql<number>`count(*)::int`,
      supply: sql<string>`coalesce(sum(${purchaseInvoice.supplyAmount}), 0)::text`,
      vat: sql<string>`coalesce(sum(${purchaseInvoice.vatAmount}), 0)::text`,
      total: sql<string>`coalesce(sum(${purchaseInvoice.totalAmount}), 0)::text`,
    })
    .from(purchaseInvoice)
    .where(purchaseInvoiceWhere(filter));
  const show = options.includeAmount;
  return { count: r.count, supply: show ? toAmount(r.supply) : null, vat: show ? toAmount(r.vat) : null, total: show ? toAmount(r.total) : null };
}

export async function listPurchaseInvoices(
  filter: FinanceListFilter & Paged,
  options: AmountOptions,
  db: DbOrTx = getDb(),
): Promise<PurchaseInvoiceRow[]> {
  const rows = await db
    .select({
      id: purchaseInvoice.id,
      invoicedOn: purchaseInvoice.invoicedOn,
      receiptNo: purchaseReceipt.receiptNo,
      partnerId: purchaseInvoice.partnerId,
      partnerName: partner.name,
      itemName: item.name,
      unit: item.unit,
      qty: purchaseReceipt.qty,
      poNo: purchaseOrder.poNo,
      unitPrice: sql<string | null>`coalesce(${purchaseInvoice.unitPrice}, ${purchaseReceipt.unitPrice})`,
      kind: purchaseInvoice.kind,
      receiptId: purchaseReceipt.id,
      live: sql<boolean>`(${purchaseInvoice.kind} = 'purchase' and ${purchaseReceipt.cancelledAt} is null and not exists (select 1 from purchase_invoice r where r.reverses_id = ${purchaseInvoice.id}))`,
      supplyAmount: purchaseInvoice.supplyAmount,
      vatAmount: purchaseInvoice.vatAmount,
      totalAmount: purchaseInvoice.totalAmount,
    })
    .from(purchaseInvoice)
    .innerJoin(purchaseReceipt, eq(purchaseReceipt.id, purchaseInvoice.purchaseReceiptId))
    .innerJoin(partner, eq(partner.id, purchaseInvoice.partnerId))
    .innerJoin(item, eq(item.id, purchaseReceipt.itemId))
    .leftJoin(purchaseOrderLine, eq(purchaseOrderLine.id, purchaseReceipt.purchaseOrderLineId))
    .leftJoin(purchaseOrder, eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId))
    .where(purchaseInvoiceWhere(filter))
    .orderBy(desc(purchaseInvoice.invoicedOn), desc(purchaseInvoice.id))
    .limit(clampLimit(filter.limit, 200))
    .offset(filter.offset ?? 0);
  const show = options.includeAmount;
  return rows.map((r) => ({ ...r, unitPrice: show ? r.unitPrice : null, supplyAmount: show ? r.supplyAmount : null, vatAmount: show ? r.vatAmount : null, totalAmount: show ? r.totalAmount : null }));
}

// ───────────────────────── 구매발주 ─────────────────────────

export const PURCHASE_ORDER_FILTERS = ["open", "all"] as const;
export type PurchaseOrderFilter = (typeof PURCHASE_ORDER_FILTERS)[number];

export type PurchaseOrderLineView = {
  id: number;
  lineNo: number;
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  qty: string;
  receivedQty: string;
  /** max(0, 발주 − 입고). 취소된 줄은 0 */
  remainingQty: string;
  /** 금액 권한이 없으면 null */
  unitPrice: string | null;
  /** 단가가 정해졌는가(값은 알려 주지 않는다). 없으면 그 줄의 입고는 "단가 미입력 입고"가 된다 */
  hasPrice: boolean;
  isCancelled: boolean;
  note: string | null;
};

export type PurchaseOrderView = {
  id: number;
  poNo: string;
  partnerId: number;
  partnerName: string;
  orderedOn: string;
  expectedOn: string | null;
  status: PurchaseOrderStatus;
  note: string | null;
  /** 수정 폼이 같이 보내는 버전(updated_at epoch ms) */
  version: number;
  /** 입고 예정일이 지났는데 아직 다 들어오지 않았다(asOf 기준) */
  isLate: boolean;
  lines: PurchaseOrderLineView[];
  /** 발주 금액(공급가 = Σ 수량 × 단가, 취소 줄 제외). 금액 권한이 없으면 null */
  supplyAmount: string | null;
};

export async function listPurchaseOrders(
  filter: { status?: PurchaseOrderFilter; includeId?: number | null; limit?: number },
  asOf: string,
  options: AmountOptions,
  db: DbOrTx = getDb(),
): Promise<PurchaseOrderView[]> {
  const status = filter.status ?? "open";
  const condition = status === "open" ? (filter.includeId ? sql`(${purchaseOrder.status} = 'open' or ${purchaseOrder.id} = ${filter.includeId})` : eq(purchaseOrder.status, "open")) : undefined;
  const heads = await db
    .select({ id: purchaseOrder.id, poNo: purchaseOrder.poNo, partnerId: purchaseOrder.partnerId, partnerName: partner.name, orderedOn: purchaseOrder.orderedOn, expectedOn: purchaseOrder.expectedOn, status: purchaseOrder.status, note: purchaseOrder.note, updatedAt: purchaseOrder.updatedAt })
    .from(purchaseOrder)
    .innerJoin(partner, eq(partner.id, purchaseOrder.partnerId))
    .where(condition)
    .orderBy(desc(purchaseOrder.id))
    .limit(clampLimit(filter.limit, 200));
  if (heads.length === 0) return [];
  const lines = await db
    .select({ id: purchaseOrderLine.id, orderId: purchaseOrderLine.purchaseOrderId, lineNo: purchaseOrderLine.lineNo, itemId: purchaseOrderLine.itemId, itemCode: item.code, itemName: item.name, unit: item.unit, qty: purchaseOrderLine.qty, unitPrice: purchaseOrderLine.unitPrice, isCancelled: purchaseOrderLine.isCancelled, note: purchaseOrderLine.note })
    .from(purchaseOrderLine)
    .innerJoin(item, eq(item.id, purchaseOrderLine.itemId))
    .where(inArray(purchaseOrderLine.purchaseOrderId, heads.map((h) => h.id)))
    .orderBy(asc(purchaseOrderLine.purchaseOrderId), asc(purchaseOrderLine.lineNo));
  const received = await receivedByLine(db, lines.map((l) => l.id));
  return heads.map((h) => {
    const mine = lines
      .filter((l) => l.orderId === h.id)
      .map((l): PurchaseOrderLineView => {
        const got = dec(received.get(l.id) ?? "0");
        const remaining = l.isCancelled || got.gte(l.qty) ? dec(0) : dec(l.qty).minus(got);
        return { id: l.id, lineNo: l.lineNo, itemId: l.itemId, itemCode: l.itemCode, itemName: l.itemName, unit: l.unit, qty: l.qty, receivedQty: toQty(got), remainingQty: toQty(remaining), unitPrice: options.includeAmount ? l.unitPrice : null, hasPrice: l.unitPrice !== null, isCancelled: l.isCancelled, note: l.note };
      });
    const supply = lines.filter((l) => l.orderId === h.id && !l.isCancelled).reduce((s, l) => s.plus(dec(l.qty).times(l.unitPrice ?? "0")), dec(0));
    return {
      id: h.id,
      poNo: h.poNo,
      partnerId: h.partnerId,
      partnerName: h.partnerName,
      orderedOn: h.orderedOn,
      expectedOn: h.expectedOn,
      status: h.status,
      note: h.note,
      version: h.updatedAt.getTime(),
      isLate: h.status === "open" && h.expectedOn !== null && h.expectedOn < asOf && mine.some((l) => dec(l.remainingQty).gt(0)),
      lines: mine,
      supplyAmount: options.includeAmount ? toAmount(supply.round(0, 1)) : null,
    };
  });
}

/**
 * 입고 화면(사무·패드)에서 고르는 "진행 중인 구매발주의 남은 줄". **단가는 싣지 않는다**(패드와 금액 권한이 없는 사람도 본다).
 * 단가는 입고할 때 서버가 발주 줄에서 읽는다.
 */
export type OpenPurchaseLine = {
  lineId: number;
  poNo: string;
  partnerId: number;
  partnerName: string;
  expectedOn: string | null;
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  remainingQty: string;
  hasPrice: boolean;
};

export async function listOpenPurchaseLines(db: DbOrTx = getDb()): Promise<OpenPurchaseLine[]> {
  const rows = await db
    .select({ lineId: purchaseOrderLine.id, poNo: purchaseOrder.poNo, partnerId: purchaseOrder.partnerId, partnerName: partner.name, expectedOn: purchaseOrder.expectedOn, itemId: purchaseOrderLine.itemId, itemCode: item.code, itemName: item.name, unit: item.unit, qty: purchaseOrderLine.qty, hasPrice: sql<boolean>`${purchaseOrderLine.unitPrice} is not null` })
    .from(purchaseOrderLine)
    .innerJoin(purchaseOrder, eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId))
    .innerJoin(partner, eq(partner.id, purchaseOrder.partnerId))
    .innerJoin(item, eq(item.id, purchaseOrderLine.itemId))
    .where(and(eq(purchaseOrder.status, "open"), eq(purchaseOrderLine.isCancelled, false)))
    .orderBy(asc(purchaseOrder.id), asc(purchaseOrderLine.lineNo));
  const received = await receivedByLine(db, rows.map((r) => r.lineId));
  return rows
    .map(({ qty, ...r }) => ({ ...r, remainingQty: toQty(dec(qty).minus(received.get(r.lineId) ?? "0")) }))
    .filter((r) => dec(r.remainingQty).gt(0));
}

// ───────────────────────── 입금·지급 ─────────────────────────

export type PaymentRow = { id: number; paidOn: string; direction: PaymentDirection; partnerId: number; partnerName: string; amount: string | null; method: string | null; note: string | null; createdByName: string | null };

function paymentWhere(filter: FinanceListFilter): SQL | undefined {
  const where: SQL[] = [];
  if (filter.partnerId) where.push(eq(payment.partnerId, filter.partnerId));
  if (filter.from) where.push(gte(payment.paidOn, filter.from));
  if (filter.to) where.push(lte(payment.paidOn, filter.to));
  return where.length > 0 ? and(...where) : undefined;
}

export async function summarizePayments(filter: FinanceListFilter, options: AmountOptions, db: DbOrTx = getDb()): Promise<PaymentSummary> {
  const [r] = await db
    .select({
      count: sql<number>`count(*)::int`,
      received: sql<string>`coalesce(sum(${payment.amount}) filter (where ${payment.direction} = 'in'), 0)::text`,
      paid: sql<string>`coalesce(sum(${payment.amount}) filter (where ${payment.direction} = 'out'), 0)::text`,
    })
    .from(payment)
    .where(paymentWhere(filter));
  const show = options.includeAmount;
  return { count: r.count, receivedTotal: show ? toAmount(r.received) : null, paidTotal: show ? toAmount(r.paid) : null };
}

export async function listPayments(filter: FinanceListFilter & Paged, options: AmountOptions, db: DbOrTx = getDb()): Promise<PaymentRow[]> {
  const rows = await db
    .select({
      id: payment.id,
      paidOn: payment.paidOn,
      direction: payment.direction,
      partnerId: payment.partnerId,
      partnerName: partner.name,
      amount: payment.amount,
      method: payment.method,
      note: payment.note,
      createdByName: sql<string | null>`coalesce(${employee.name}, ${appUser.displayName}, ${appUser.loginId})`,
    })
    .from(payment)
    .innerJoin(partner, eq(partner.id, payment.partnerId))
    .leftJoin(appUser, eq(appUser.id, payment.createdBy))
    .leftJoin(employee, eq(employee.id, appUser.employeeId))
    .where(paymentWhere(filter))
    .orderBy(desc(payment.paidOn), desc(payment.id))
    .limit(clampLimit(filter.limit, 200))
    .offset(filter.offset ?? 0);
  return rows.map((r) => ({ ...r, amount: options.includeAmount ? r.amount : null }));
}

/** 입금·지급을 등록할 수 있는 거래처(사용 중). 매출처에는 입금, 매입처에는 지급. */
export async function listPaymentPartners(db: DbOrTx = getDb()): Promise<{ id: number; code: string; name: string; isCustomer: boolean; isSupplier: boolean }[]> {
  return db.select({ id: partner.id, code: partner.code, name: partner.name, isCustomer: partner.isCustomer, isSupplier: partner.isSupplier }).from(partner).where(eq(partner.isActive, true)).orderBy(asc(partner.code));
}

// ───────────────────────── 거래처 잔액·원장 ─────────────────────────

export type PartnerBalanceRow = {
  partnerId: number;
  code: string;
  name: string;
  /** 매출 합계(부가세 포함, 원화 환산. 반품 매출은 음수로 들어 있다) */
  salesTotal: string;
  received: string;
  /** 미수금 = 매출 합계 − 입금 */
  receivable: string;
  /** 매입 합계(부가세 포함) */
  purchaseTotal: string;
  paid: string;
  /** 미지급금 = 매입 합계 − 지급 */
  payable: string;
};
export type PartnerBalances = { rows: PartnerBalanceRow[]; receivable: string; payable: string };

/**
 * 거래처 잔액표(asOf 까지). 미수금 = Σ 매출 합계 − Σ 입금, 미지급금 = Σ 매입 합계 − Σ 지급(모두 부가세 포함, 원화).
 * 움직임이 한 번이라도 있는 거래처만 나온다. 금액 권한이 없으면 null.
 */
export async function getPartnerBalances(asOf: string, options: AmountOptions, db: DbOrTx = getDb()): Promise<PartnerBalances | null> {
  if (!options.includeAmount) return null;
  // 차례로 읽는다(트랜잭션을 받아도 한 커넥션에 질의를 겹쳐 보내지 않는다).
  const sales = await db.select({ partnerId: salesInvoice.partnerId, total: sql<string>`sum(${salesInvoice.totalAmountKrw})::text` }).from(salesInvoice).where(lte(salesInvoice.recognizedOn, asOf)).groupBy(salesInvoice.partnerId);
  const purchases = await db.select({ partnerId: purchaseInvoice.partnerId, total: sql<string>`sum(${purchaseInvoice.totalAmount})::text` }).from(purchaseInvoice).where(lte(purchaseInvoice.invoicedOn, asOf)).groupBy(purchaseInvoice.partnerId);
  const payments = await db.select({ partnerId: payment.partnerId, direction: payment.direction, total: sql<string>`sum(${payment.amount})::text` }).from(payment).where(lte(payment.paidOn, asOf)).groupBy(payment.partnerId, payment.direction);
  const ids = [...new Set([...sales.map((r) => r.partnerId), ...purchases.map((r) => r.partnerId), ...payments.map((r) => r.partnerId)])];
  if (ids.length === 0) return { rows: [], receivable: toAmount(0), payable: toAmount(0) };
  const partners = await db.select({ id: partner.id, code: partner.code, name: partner.name }).from(partner).where(inArray(partner.id, ids)).orderBy(asc(partner.code));
  const rows = partners.map((p): PartnerBalanceRow => {
    const salesTotal = dec(sales.find((r) => r.partnerId === p.id)?.total ?? "0");
    const purchaseTotal = dec(purchases.find((r) => r.partnerId === p.id)?.total ?? "0");
    const received = dec(payments.find((r) => r.partnerId === p.id && r.direction === "in")?.total ?? "0");
    const paid = dec(payments.find((r) => r.partnerId === p.id && r.direction === "out")?.total ?? "0");
    return { partnerId: p.id, code: p.code, name: p.name, salesTotal: toAmount(salesTotal), received: toAmount(received), receivable: toAmount(salesTotal.minus(received)), purchaseTotal: toAmount(purchaseTotal), paid: toAmount(paid), payable: toAmount(purchaseTotal.minus(paid)) };
  });
  return {
    rows,
    receivable: toAmount(rows.reduce((s, r) => s.plus(r.receivable), dec(0))),
    payable: toAmount(rows.reduce((s, r) => s.plus(r.payable), dec(0))),
  };
}

export type LedgerEntryKind = "sale" | "return" | "cancel" | "receipt_in" | "purchase" | "payment_out";
export type PartnerLedgerEntry = {
  key: string;
  date: string;
  kind: LedgerEntryKind;
  /** 문서번호(매출·반품 매출번호, 입고번호) 또는 입금·지급 수단 */
  ref: string | null;
  note: string | null;
  /** 미수금 쪽 증감(매출 +, 반품 −, 입금 −). 해당 없으면 null */
  receivableDelta: string | null;
  /** 미지급금 쪽 증감(매입 +, 지급 −). 해당 없으면 null */
  payableDelta: string | null;
  /** 이 줄까지의 누계 */
  receivable: string;
  payable: string;
};
export type PartnerLedger = { partnerId: number; code: string; name: string; entries: PartnerLedgerEntry[]; receivable: string; payable: string };

/**
 * 거래처별 원장(asOf 까지): 매출·반품 매출·입금·매입·지급을 날짜순(같은 날은 매출·매입 → 입금·지급, 그 안에서는 등록순)으로 늘어놓고
 * 미수금·미지급금 누계를 붙인다. 금액 권한이 없으면 null.
 */
export async function getPartnerLedger(partnerId: number, asOf: string, options: AmountOptions, db: DbOrTx = getDb()): Promise<PartnerLedger | null> {
  if (!options.includeAmount) return null;
  const [head] = await db.select({ id: partner.id, code: partner.code, name: partner.name }).from(partner).where(eq(partner.id, partnerId)).limit(1);
  if (!head) return null;
  // 차례로 읽는다(트랜잭션을 받아도 한 커넥션에 질의를 겹쳐 보내지 않는다).
  const sales = await db.select({ id: salesInvoice.id, date: salesInvoice.recognizedOn, kind: salesInvoice.kind, ref: salesInvoice.invoiceNo, note: salesInvoice.note, total: salesInvoice.totalAmountKrw }).from(salesInvoice).where(and(eq(salesInvoice.partnerId, partnerId), lte(salesInvoice.recognizedOn, asOf)));
  const purchases = await db
    .select({ id: purchaseInvoice.id, date: purchaseInvoice.invoicedOn, kind: purchaseInvoice.kind, ref: purchaseReceipt.receiptNo, itemName: item.name, total: purchaseInvoice.totalAmount })
    .from(purchaseInvoice)
    .innerJoin(purchaseReceipt, eq(purchaseReceipt.id, purchaseInvoice.purchaseReceiptId))
    .innerJoin(item, eq(item.id, purchaseReceipt.itemId))
    .where(and(eq(purchaseInvoice.partnerId, partnerId), lte(purchaseInvoice.invoicedOn, asOf)));
  const payments = await db.select({ id: payment.id, date: payment.paidOn, direction: payment.direction, method: payment.method, note: payment.note, amount: payment.amount }).from(payment).where(and(eq(payment.partnerId, partnerId), lte(payment.paidOn, asOf)));
  type Raw = Omit<PartnerLedgerEntry, "receivable" | "payable"> & { order: number; id: number };
  const raw: Raw[] = [
    ...sales.map((s): Raw => ({ key: `s${s.id}`, id: s.id, order: 0, date: s.date, kind: s.kind, ref: s.ref, note: s.note, receivableDelta: s.total, payableDelta: null })),
    ...purchases.map((p): Raw => ({ key: `p${p.id}`, id: p.id, order: 1, date: p.date, kind: "purchase", ref: p.ref, note: p.kind === "reversal" ? `${p.itemName} (되돌림)` : p.itemName, receivableDelta: null, payableDelta: p.total })),
    ...payments.map((p): Raw =>
      p.direction === "in"
        ? { key: `m${p.id}`, id: p.id, order: 2, date: p.date, kind: "receipt_in", ref: p.method, note: p.note, receivableDelta: toAmount(dec(p.amount).times(-1)), payableDelta: null }
        : { key: `m${p.id}`, id: p.id, order: 2, date: p.date, kind: "payment_out", ref: p.method, note: p.note, receivableDelta: null, payableDelta: toAmount(dec(p.amount).times(-1)) },
    ),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order || a.id - b.id);
  let receivable = dec(0);
  let payable = dec(0);
  const entries = raw.map(({ order: _order, id: _id, ...e }): PartnerLedgerEntry => {
    void _order;
    void _id;
    if (e.receivableDelta !== null) receivable = receivable.plus(e.receivableDelta);
    if (e.payableDelta !== null) payable = payable.plus(e.payableDelta);
    return { ...e, receivable: toAmount(receivable), payable: toAmount(payable) };
  });
  return { partnerId: head.id, code: head.code, name: head.name, entries, receivable: toAmount(receivable), payable: toAmount(payable) };
}

// ───────────────────────── 단가 미입력 입고 ─────────────────────────

export type UnpricedReceiptRow = { id: number; receiptNo: string; receivedOn: string; partnerName: string; itemCode: string; itemName: string; unit: string; qty: string; lotNo: string | null; poNo: string | null; actorName: string | null };

/** 단가가 없어 매입이 만들어지지 않은 구매 입고(패드 입고, 금액 권한 없는 사람의 입고, 단가 없는 발주 줄로 받은 입고). 오래된 것부터. */
export async function listUnpricedReceipts(db: DbOrTx = getDb()): Promise<UnpricedReceiptRow[]> {
  return db
    .select({
      id: purchaseReceipt.id,
      receiptNo: purchaseReceipt.receiptNo,
      receivedOn: purchaseReceipt.receivedOn,
      partnerName: partner.name,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      qty: purchaseReceipt.qty,
      lotNo: lot.lotNo,
      poNo: purchaseOrder.poNo,
      actorName: sql<string | null>`coalesce(${employee.name}, ${appUser.displayName}, ${appUser.loginId})`,
    })
    .from(purchaseReceipt)
    .innerJoin(partner, eq(partner.id, purchaseReceipt.partnerId))
    .innerJoin(item, eq(item.id, purchaseReceipt.itemId))
    .leftJoin(lot, eq(lot.id, purchaseReceipt.lotId))
    .leftJoin(purchaseOrderLine, eq(purchaseOrderLine.id, purchaseReceipt.purchaseOrderLineId))
    .leftJoin(purchaseOrder, eq(purchaseOrder.id, purchaseOrderLine.purchaseOrderId))
    .leftJoin(appUser, eq(appUser.id, purchaseReceipt.createdBy))
    .leftJoin(employee, sql`${employee.id} = coalesce(${purchaseReceipt.actingEmployeeId}, ${appUser.employeeId})`)
    .where(and(isNull(purchaseReceipt.unitPrice), isNull(purchaseReceipt.cancelledAt)))
    .orderBy(asc(purchaseReceipt.receivedOn), asc(purchaseReceipt.id))
    .limit(500);
}

export async function countUnpricedReceipts(db: DbOrTx = getDb()): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(purchaseReceipt).where(and(isNull(purchaseReceipt.unitPrice), isNull(purchaseReceipt.cancelledAt)));
  return row?.n ?? 0;
}

// ───────────────────────── 현황판 요약 ─────────────────────────

export type FinanceSummary = {
  /** 매출(공급가, 원화 환산. 반품 매출을 뺀 순액): 오늘·이번 달(1일 ~ asOf) */
  salesToday: string;
  salesMonth: string;
  /** 이번 달 매출 건수(반품 매출 제외) */
  salesMonthCount: number;
  /** 미수금·미지급금(asOf 까지, 부가세 포함) */
  receivable: string;
  payable: string;
  /** 이번 달 매출 상위 5 */
  byPartner: { partnerId: number; name: string; amountKrw: string }[];
  byItem: { itemId: number; name: string; qty: string; unit: string; amountKrw: string }[];
};

/**
 * 기간 안 매출 건수: sale 행 중 같은 기간 안에 취소(cancel) 행이 있는 것을 뺀다(2026-12-04). 다른 달 매출을 이번 달에 취소한 행은
 * 세지 않는다(금액은 음수 행이 이번 달에서 상쇄하지만 건수가 음수가 되지 않게). 지난 달의 건수는 바뀌지 않는다.
 */
export function countLiveSales(rows: { kind: string; shipmentId: number | null }[]): number {
  const cancelled = new Set(rows.filter((r) => r.kind === "cancel").map((r) => r.shipmentId));
  return rows.filter((r) => r.kind === "sale" && !cancelled.has(r.shipmentId)).length;
}

/** 현황판의 매출·미수금·미지급금. 매출은 sales_invoice 의 인식일(= 출고 확정일, 반품은 검수완료일) 기준이다. 금액 권한이 없으면 null. */
export async function getFinanceSummary(asOf: string, options: AmountOptions, db: DbOrTx = getDb()): Promise<FinanceSummary | null> {
  if (!options.includeAmount) return null;
  const monthFrom = `${asOf.slice(0, 7)}-01`;
  const invoices = await db
    .select({ kind: salesInvoice.kind, shipmentId: salesInvoice.shipmentId, recognizedOn: salesInvoice.recognizedOn, partnerId: salesInvoice.partnerId, partnerName: partner.name, supplyAmountKrw: salesInvoice.supplyAmountKrw, lines: salesInvoice.lines })
    .from(salesInvoice)
    .innerJoin(partner, eq(partner.id, salesInvoice.partnerId))
    .where(and(gte(salesInvoice.recognizedOn, monthFrom), lte(salesInvoice.recognizedOn, asOf)))
    .orderBy(asc(salesInvoice.id));
  const balances = (await getPartnerBalances(asOf, options, db))!;
  const total = (rows: typeof invoices) => rows.reduce((s, r) => s.plus(r.supplyAmountKrw), dec(0));
  // id 로 모은다(이름이 같은 거래처·품목을 합치지 않는다). 품목 이름은 줄 스냅샷의 것이라 바뀌었을 수 있어 가장 최근 매출의 이름을 쓴다.
  const partners = new Map<number, { name: string; amount: ReturnType<typeof dec> }>();
  const items = new Map<number, { name: string; amount: ReturnType<typeof dec>; qty: ReturnType<typeof dec>; unit: string }>();
  for (const inv of invoices) {
    partners.set(inv.partnerId, { name: inv.partnerName, amount: (partners.get(inv.partnerId)?.amount ?? dec(0)).plus(inv.supplyAmountKrw) });
    for (const l of inv.lines) {
      const g = items.get(l.itemId) ?? { name: l.itemName, amount: dec(0), qty: dec(0), unit: l.unit };
      g.name = l.itemName;
      g.unit = l.unit;
      g.amount = g.amount.plus(l.supplyAmountKrw);
      g.qty = inv.kind === "return" ? g.qty.minus(l.qty) : g.qty.plus(l.qty);
      items.set(l.itemId, g);
    }
  }
  return {
    salesToday: toAmount(total(invoices.filter((r) => r.recognizedOn === asOf))),
    salesMonth: toAmount(total(invoices)),
    salesMonthCount: countLiveSales(invoices),
    receivable: balances.receivable,
    payable: balances.payable,
    byPartner: [...partners.entries()].filter(([, g]) => g.amount.gt(0)).sort((a, b) => b[1].amount.cmp(a[1].amount) || a[0] - b[0]).slice(0, 5).map(([partnerId, g]) => ({ partnerId, name: g.name, amountKrw: toAmount(g.amount) })),
    byItem: [...items.entries()].filter(([, g]) => g.amount.gt(0)).sort((a, b) => b[1].amount.cmp(a[1].amount) || a[0] - b[0]).slice(0, 5).map(([itemId, g]) => ({ itemId, name: g.name, qty: toQty(g.qty), unit: g.unit, amountKrw: toAmount(g.amount) })),
  };
}
