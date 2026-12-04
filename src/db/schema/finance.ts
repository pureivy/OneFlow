import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { lot } from "./inventory";
import { amount, appUser, employee, item, partner, qty, timestamps, warehouse } from "./master";
import { salesReturn, shipment } from "./shipping";

/**
 * 재무(M10·M11). 구매 입고(purchase_receipt)는 M8 에서 먼저 만들었고 나머지는 4단계 스키마 차선(0009)에서 더했다.
 *
 * 금액 기준(4단계 정본)
 * - 손익(매출·매출원가·이익)은 **공급가(부가세 제외)**, 거래처 잔액(미수금·미지급금)과 입금·지급은 **합계(부가세 포함)** 로 센다.
 * - 원화가 아닌 것은 매출뿐이다(발주의 통화·환율을 따른다). 매출은 문서 통화 금액과 원화 환산 금액을 둘 다 저장하고,
 *   손익·잔액은 원화 환산(`*_krw`)으로 센다. 구매발주·매입·입금·지급·기타비용은 원화만 있다.
 * - 거래처 잔액 = Σ 매출(매입) 합계 − Σ 입금(지급). 입금·지급은 거래처 단위이고 건별 배분은 없다.
 * - 이 파일의 문서는 고쳐 쓰지 않는다: 매출·매입은 만들어진 뒤 금액을 바꾸지 않고(되돌림은 반품 매출 = 음수 행),
 *   매출이 생성된 확정 출고는 취소하지 않고 반품으로 처리한다(그래서 매출에 "무효" 상태가 없다).
 */

export const SALES_INVOICE_KINDS = ["sale", "return", "cancel"] as const;
/** sale = 출고 확정으로 생긴 매출(금액 ≥ 0), return = 반품 검수로 생긴 음수 매출(금액 ≤ 0), cancel = 매출 취소(2026-12-04: 확정 출고 취소와 함께 원 매출을 음수로 뒤집은 행, 출고당 1건) */
export type SalesInvoiceKind = (typeof SALES_INVOICE_KINDS)[number];

export const PURCHASE_INVOICE_KINDS = ["purchase", "reversal"] as const;
/** purchase = 매입(금액 ≥ 0), reversal = 입고 취소·단가 정정으로 원 매입을 되돌린 음수 행(금액 ≤ 0, reverses_id 필수) */
export type PurchaseInvoiceKind = (typeof PURCHASE_INVOICE_KINDS)[number];

export const PURCHASE_ORDER_STATUSES = ["open", "closed", "cancelled"] as const;
/** open = 진행 중(입고를 받는다), closed = 종결(입고 완료 또는 사람이 마감), cancelled = 취소 */
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export const PAYMENT_DIRECTIONS = ["in", "out"] as const;
/** in = 입금(매출처에게서 받음. 미수금을 줄인다), out = 지급(공급처에 줌. 미지급금을 줄인다) */
export type PaymentDirection = (typeof PAYMENT_DIRECTIONS)[number];

/**
 * 매출의 줄 스냅샷(품목별). 제품별·거래처별 수익성은 이것을 읽는다.
 * 거래명세서 스냅샷에는 품목 id·원가·원화 환산이 없고 반품에는 명세서가 없으며, lot.unit_cost 는 출고 뒤에도
 * 비어 있던 값이 채워질 수 있어(단가 미입력 입고) 출고 실적 × LOT 조인은 얼어 있지 않다. 그래서 매출을 만들 때 여기에 얼린다.
 * 금액·수량은 문자열. 반품 매출은 qty 는 양수(되돌아온 수량), 금액은 음수(또는 0)다.
 */
export type SalesInvoiceLine = {
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  /** 출고 줄(매출)·발주 줄. 교차 확인용이고 계산에 쓰지 않는다 */
  shipmentLineId: number | null;
  salesOrderLineId: number | null;
  /** 매출 = 출고(피킹) 수량, 반품 = 반품 수량(재입고 + 폐기) */
  qty: string;
  /** 문서 통화 단가 */
  unitPrice: string;
  /** 공급가·부가세(문서 통화) */
  supplyAmount: string;
  vatAmount: string;
  /** 공급가의 원화 환산(손익의 매출) */
  supplyAmountKrw: string;
  /** 매출원가(원화) = Σ 출고 LOT 의 unit_cost × 수량. 단가 없는 LOT 은 0 으로 센다. 반품은 재입고분만 음수로 환입한다(폐기 처분은 0) */
  costAmount: string;
  /** 단가 없는 LOT(lot.unit_cost null)에서 나간 수량. 0 보다 크면 이 줄의 원가는 "원가 미확정 포함"이다 */
  uncostedQty: string;
  /**
   * LOT 별 수량과 **그때 얼린 단가**(M10 에서 더함. 컬럼이 아니라 jsonb 안의 값이라 마이그레이션이 없다).
   * 매출: 출고(피킹)한 LOT. 반품: 재입고한 LOT(폐기 처분은 넣지 않는다).
   * 반품 매출의 원가 환입은 지금의 lot.unit_cost 가 아니라 원 매출의 이 단가로 한다(매출 뒤에 LOT 단가가 채워져도 환입이 매출원가를 넘지 않게).
   */
  lots: { lotId: number; qty: string; unitCost: string | null }[];
};

/**
 * 매출. 출고 확정과 같은 트랜잭션에서 거래명세서 스냅샷의 금액을 그대로 옮겨 1건 만든다(kind = sale, 출고당 1건).
 * 교환·샘플 출고는 매출을 만들지 않는다. 반품은 검수완료 때 음수 매출 1건(kind = return, 반품당 1건)으로 반영한다.
 * - recognized_on: 매출 인식일 = 출고 확정일(서울 날짜). 반품 매출은 검수완료일.
 * - currency·exchange_rate: 발주의 값(원화는 환율 1). 해외 거래처는 영세율이라 vat_amount = 0 이다(service 가 정한다).
 * - supply/vat/total_amount 는 문서 통화, `*_krw` 는 환율로 환산한 원화(소수 둘째 자리 반올림). 손익은 supply_amount_krw,
 *   미수금은 total_amount_krw 로 센다. 합계 = 공급가 + 부가세(두 통화 모두 CHECK).
 * - cost_amount: 매출원가(원화). **만들 때 계산해 저장한다**(lines[].costAmount 의 합). 출고 뒤에 LOT 단가가 채워져도 다시 계산하지 않는다.
 *   부호는 매출과 묶지 않는다: 폐기 처분된 반품은 매출만 되돌리고 원가는 0 이다. sale ≥ 0, return ≤ 0.
 * - has_uncosted: 단가 없는 LOT 이 섞여 원가가 덜 잡힌 매출(= lines 중 uncostedQty > 0 이 있다). 목록 표시·필터용.
 */
export const salesInvoice = pgTable(
  "sales_invoice",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /** 문서번호 SI-YYMM-0001 */
    invoiceNo: text("invoice_no").notNull().unique(),
    kind: text("kind").$type<SalesInvoiceKind>().notNull().default("sale"),
    /** kind = sale 일 때만(출고당 1건) */
    shipmentId: integer("shipment_id").references(() => shipment.id),
    /** kind = return 일 때만(반품당 1건). 원 출고는 sales_return.shipment_id */
    salesReturnId: integer("sales_return_id").references(() => salesReturn.id),
    partnerId: integer("partner_id")
      .notNull()
      .references(() => partner.id),
    recognizedOn: date("recognized_on", { mode: "string" }).notNull(),
    currency: text("currency").notNull().default("KRW"),
    exchangeRate: numeric("exchange_rate", { precision: 18, scale: 6 }).notNull().default("1"),
    supplyAmount: amount("supply_amount").notNull(),
    vatAmount: amount("vat_amount").notNull().default("0"),
    totalAmount: amount("total_amount").notNull(),
    supplyAmountKrw: amount("supply_amount_krw").notNull(),
    vatAmountKrw: amount("vat_amount_krw").notNull().default("0"),
    totalAmountKrw: amount("total_amount_krw").notNull(),
    costAmount: amount("cost_amount").notNull().default("0"),
    hasUncosted: boolean("has_uncosted").notNull().default(false),
    lines: jsonb("lines").$type<SalesInvoiceLine[]>().notNull(),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("sales_invoice_kind_check", sql`${t.kind} in ('sale','return','cancel')`),
    check(
      "sales_invoice_source_check",
      sql`(${t.kind} in ('sale','cancel') and ${t.shipmentId} is not null and ${t.salesReturnId} is null) or (${t.kind} = 'return' and ${t.salesReturnId} is not null and ${t.shipmentId} is null)`,
    ),
    check("sales_invoice_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("sales_invoice_exchange_rate_check", sql`${t.exchangeRate} > 0 and (${t.currency} <> 'KRW' or ${t.exchangeRate} = 1)`),
    check(
      "sales_invoice_total_check",
      sql`${t.totalAmount} = ${t.supplyAmount} + ${t.vatAmount} and ${t.totalAmountKrw} = ${t.supplyAmountKrw} + ${t.vatAmountKrw}`,
    ),
    check(
      "sales_invoice_sign_check",
      sql`(${t.kind} = 'sale' and ${t.supplyAmount} >= 0 and ${t.vatAmount} >= 0 and ${t.supplyAmountKrw} >= 0 and ${t.vatAmountKrw} >= 0 and ${t.costAmount} >= 0) or (${t.kind} in ('return','cancel') and ${t.supplyAmount} <= 0 and ${t.vatAmount} <= 0 and ${t.supplyAmountKrw} <= 0 and ${t.vatAmountKrw} <= 0 and ${t.costAmount} <= 0)`,
    ),
    check("sales_invoice_lines_check", sql`jsonb_typeof(${t.lines}) = 'array'`),
    uniqueIndex("sales_invoice_shipment_uq")
      .on(t.shipmentId)
      .where(sql`${t.kind} = 'sale'`),
    uniqueIndex("sales_invoice_cancel_uq")
      .on(t.shipmentId)
      .where(sql`${t.kind} = 'cancel'`),
    uniqueIndex("sales_invoice_return_uq")
      .on(t.salesReturnId)
      .where(sql`${t.salesReturnId} is not null`),
    index("sales_invoice_partner_idx").on(t.partnerId, t.recognizedOn),
    index("sales_invoice_recognized_idx").on(t.recognizedOn),
  ],
);

/**
 * 구매발주(넣는 주문. 화면 용어 "구매"). 원화만 있다.
 * - 초안 없이 등록 즉시 open. 종결·취소 시각은 상태와 함께 움직인다(CHECK).
 * - 입고 수량·잔량은 저장하지 않는다(purchase_receipt 를 발주 줄로 합산해 파생).
 */
export const purchaseOrder = pgTable(
  "purchase_order",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /** 문서번호 PO-YYMM-0001 */
    poNo: text("po_no").notNull().unique(),
    /** 공급처 */
    partnerId: integer("partner_id")
      .notNull()
      .references(() => partner.id),
    orderedOn: date("ordered_on", { mode: "string" }).notNull(),
    /** 입고 예정일(선택) */
    expectedOn: date("expected_on", { mode: "string" }),
    status: text("status").$type<PurchaseOrderStatus>().notNull().default("open"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("purchase_order_status_check", sql`${t.status} in ('open','closed','cancelled')`),
    check("purchase_order_expected_on_check", sql`${t.expectedOn} is null or ${t.expectedOn} >= ${t.orderedOn}`),
    check("purchase_order_closed_check", sql`(${t.status} = 'closed') = (${t.closedAt} is not null)`),
    check("purchase_order_cancelled_check", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)`),
    index("purchase_order_partner_idx").on(t.partnerId, t.orderedOn),
    index("purchase_order_status_idx").on(t.status, t.expectedOn),
  ],
);

/**
 * 구매발주 줄.
 * - unit_price: 발주 단가(원화, 부가세 제외). **nullable** — 구매발주를 등록하는 사람(purchase.edit)이 금액을 볼 수 없으면
 *   (생산·물류) 비워 두고 view_amount 권한자가 채운다. 비어 있는 줄로 받은 입고는 "단가 미입력 입고"가 된다.
 * - 줄 삭제는 없고 취소(is_cancelled)만 있다. 입고가 걸린 줄은 취소하지 못한다(service).
 */
export const purchaseOrderLine = pgTable(
  "purchase_order_line",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    purchaseOrderId: integer("purchase_order_id")
      .notNull()
      .references(() => purchaseOrder.id),
    lineNo: integer("line_no").notNull(),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id),
    qty: qty("qty").notNull(),
    unitPrice: amount("unit_price"),
    isCancelled: boolean("is_cancelled").notNull().default(false),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    // purchase_receipt 의 (purchase_order_line_id, item_id) 복합 FK 가 가리키는 키
    unique("purchase_order_line_id_item_uq").on(t.id, t.itemId),
    uniqueIndex("purchase_order_line_no_uq").on(t.purchaseOrderId, t.lineNo),
    check("purchase_order_line_no_check", sql`${t.lineNo} >= 1`),
    check("purchase_order_line_qty_check", sql`${t.qty} > 0`),
    check("purchase_order_line_unit_price_check", sql`${t.unitPrice} is null or ${t.unitPrice} >= 0`),
    index("purchase_order_line_item_idx").on(t.itemId),
  ],
);

/**
 * 구매 입고(줄 단위: 품목 1개·LOT 1개·창고 1개). 원장의 구매 입고(purchase_receipt)는 이 행의 id 를 ref_id 로 쓴다.
 * - receipt_no: 문서번호 RC-YYMM-0001. 한 번에 여러 품목을 받으면 같은 번호를 여러 행이 함께 쓴다(유니크 아님).
 * - lot_id: 이 입고로 만든 LOT. `receiveStock` 은 원천 문서 줄(이 행의 id)을 먼저 받고 LOT 을 만들기 때문에,
 *   같은 트랜잭션에서 "행 INSERT(lot_id 비움) → receiveStock(ref = 이 행) → lot_id 채움" 순서로 쓴다(DB 는 강제하지 않는다. service 가 채운다).
 * - unit_price: 입고 단가(원화, 부가세 제외). view_amount 권한자만 넣고 본다. 출처는 ① 구매발주 줄의 단가 ② 권한자의 직접 입력.
 *   비어 있으면(패드 입고 등) 매입(purchase_invoice)을 만들지 않고 "단가 미입력 입고" 목록에 남는다.
 *   권한자가 나중에 채우면 그때 매입이 생기고, lot.unit_cost 는 비어 있을 때만 채운다.
 * - purchase_order_line_id: 구매발주 줄(선택). (줄, 품목) 복합 FK 로 발주 줄의 품목과 입고 품목이 같아야 한다.
 *   발주 없이 받는 입고는 비운다. 한 발주 줄에 입고가 여러 번 올 수 있다(분할 입고).
 * - acting_employee_id: 패드에서 PIN 으로 확인된 작업자.
 */
export const purchaseReceipt = pgTable(
  "purchase_receipt",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    receiptNo: text("receipt_no").notNull(),
    /** 공급처 */
    partnerId: integer("partner_id")
      .notNull()
      .references(() => partner.id),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id),
    lotId: integer("lot_id"),
    purchaseOrderLineId: integer("purchase_order_line_id"),
    warehouseId: integer("warehouse_id")
      .notNull()
      .references(() => warehouse.id),
    qty: qty("qty").notNull(),
    unitPrice: amount("unit_price"),
    /** 공급처가 붙인 LOT 번호(선택) */
    supplierLotNo: text("supplier_lot_no"),
    /** 입고일 */
    receivedOn: date("received_on", { mode: "string" }).notNull(),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    actingEmployeeId: integer("acting_employee_id").references(() => employee.id),
    /** 입고 취소(2026-12-04, 그 LOT 에 다른 이동이 없을 때만). 재고는 adjust −, 매입은 되돌림 행. 이 행은 남기고 누계·목록에서 뺀다 */
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledBy: integer("cancelled_by").references(() => appUser.id),
    cancelReason: text("cancel_reason"),
    ...timestamps,
  },
  (t) => [
    check("purchase_receipt_cancel_check", sql`(${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
    foreignKey({ name: "purchase_receipt_lot_item_fk", columns: [t.lotId, t.itemId], foreignColumns: [lot.id, lot.itemId] }),
    foreignKey({
      name: "purchase_receipt_po_line_item_fk",
      columns: [t.purchaseOrderLineId, t.itemId],
      foreignColumns: [purchaseOrderLine.id, purchaseOrderLine.itemId],
    }),
    check("purchase_receipt_qty_check", sql`${t.qty} > 0`),
    check("purchase_receipt_unit_price_check", sql`${t.unitPrice} is null or ${t.unitPrice} >= 0`),
    index("purchase_receipt_no_idx").on(t.receiptNo),
    index("purchase_receipt_partner_idx").on(t.partnerId, t.receivedOn),
    index("purchase_receipt_item_idx").on(t.itemId),
    index("purchase_receipt_lot_idx").on(t.lotId),
    index("purchase_receipt_po_line_idx").on(t.purchaseOrderLineId),
  ],
);

/**
 * 매입. 단가가 있는 구매 입고 1건(줄)당 1건이고, 입고 확정(또는 나중의 단가 입력)과 같은 트랜잭션에서 만든다. 원화만 있다.
 * - invoiced_on: 매입일 = 입고일(purchase_receipt.received_on). 단가를 나중에 넣어도 입고일로 적는다.
 * - supply_amount = 수량 × 단가(원 단위 반올림 — 거래명세서의 원화와 같다), vat_amount = 국내 공급처 10%(원 단위 반올림)·해외 공급처 0, total = 둘의 합(CHECK).
 *   미지급금은 total_amount 로 센다.
 * - 만든 뒤 금액을 고치지 않는다(입고 단가는 한 번 정하면 고정).
 */
export const purchaseInvoice = pgTable(
  "purchase_invoice",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    purchaseReceiptId: integer("purchase_receipt_id")
      .notNull()
      .references(() => purchaseReceipt.id),
    /**
     * purchase = 매입, reversal = 되돌림(2026-12-04: 입고 취소·단가 정정. 원 매입의 금액을 음수로, 날짜는 되돌린 날).
     * 입고당 "되돌려지지 않은 purchase" 는 하나다(service 가 입고 행 잠금으로 지킨다).
     */
    kind: text("kind").$type<PurchaseInvoiceKind>().notNull().default("purchase"),
    /** reversal 이 되돌린 매입(그 매입당 1건) */
    reversesId: integer("reverses_id").references((): AnyPgColumn => purchaseInvoice.id),
    /** 이 매입을 만들 때의 단가(단가 정정 뒤에도 원 행의 단가가 남도록. 0016 이전 행은 입고의 단가로 채웠다) */
    unitPrice: amount("unit_price"),
    /** 공급처(입고의 공급처와 같다. 잔액 집계를 조인 없이 하려고 옮겨 적는다) */
    partnerId: integer("partner_id")
      .notNull()
      .references(() => partner.id),
    invoicedOn: date("invoiced_on", { mode: "string" }).notNull(),
    supplyAmount: amount("supply_amount").notNull(),
    vatAmount: amount("vat_amount").notNull().default("0"),
    totalAmount: amount("total_amount").notNull(),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("purchase_invoice_kind_check", sql`${t.kind} in ('purchase','reversal')`),
    check(
      "purchase_invoice_amount_check",
      sql`(${t.kind} = 'purchase' and ${t.reversesId} is null and ${t.supplyAmount} >= 0 and ${t.vatAmount} >= 0) or (${t.kind} = 'reversal' and ${t.reversesId} is not null and ${t.supplyAmount} <= 0 and ${t.vatAmount} <= 0)`,
    ),
    uniqueIndex("purchase_invoice_reverses_uq").on(t.reversesId),
    index("purchase_invoice_receipt_idx").on(t.purchaseReceiptId),
    check("purchase_invoice_total_check", sql`${t.totalAmount} = ${t.supplyAmount} + ${t.vatAmount}`),
    index("purchase_invoice_partner_idx").on(t.partnerId, t.invoicedOn),
    index("purchase_invoice_invoiced_idx").on(t.invoicedOn),
  ],
);

/**
 * 입금·지급(거래처 단위. 매출·매입 건별 배분은 하지 않는다). 원화, 부가세 포함 금액.
 * - direction: in = 입금(미수금 −), out = 지급(미지급금 −).
 * - method: 수단(자유 입력. 예: 계좌이체·어음·현금). 선택.
 * - 잘못 넣은 건은 삭제한다(금액 수정 없음. service 가 audit_log 의 before 에 지운 행을 남긴다).
 */
export const payment = pgTable(
  "payment",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    partnerId: integer("partner_id")
      .notNull()
      .references(() => partner.id),
    direction: text("direction").$type<PaymentDirection>().notNull(),
    amount: amount("amount").notNull(),
    /** 입금·지급일 */
    paidOn: date("paid_on", { mode: "string" }).notNull(),
    method: text("method"),
    note: text("note"),
    /** 등록자 */
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("payment_direction_check", sql`${t.direction} in ('in','out')`),
    check("payment_amount_check", sql`${t.amount} > 0`),
    index("payment_partner_idx").on(t.partnerId, t.direction, t.paidOn),
    index("payment_paid_on_idx").on(t.paidOn),
  ],
);

/**
 * 월 손익의 기타비용(사람이 넣는 값). 영업이익 = 매출총이익 − Σ 이 달의 amount.
 * - period_month: 그 달의 1일(CHECK). label: 항목명(예: 인건비·임차료). (월, 항목)당 1행이고 같은 항목을 다시 저장하면 금액을 바꾼다.
 */
export const periodCostInput = pgTable(
  "period_cost_input",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    periodMonth: date("period_month", { mode: "string" }).notNull(),
    label: text("label").notNull(),
    amount: amount("amount").notNull(),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("period_cost_input_month_label_uq").on(t.periodMonth, t.label),
    check("period_cost_input_month_check", sql`extract(day from ${t.periodMonth}) = 1`),
    check("period_cost_input_label_check", sql`btrim(${t.label}) <> ''`),
    check("period_cost_input_amount_check", sql`${t.amount} >= 0`),
  ],
);
