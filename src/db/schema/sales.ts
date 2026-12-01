import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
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
import { amount, appUser, item, partner, position, qty, timestamps, type PartnerRegion } from "./master";

/**
 * M5 발주(받은 주문). 화면 용어는 "발주", 코드는 sales_order.
 *
 * - 초안 상태는 없다. 등록하면 바로 확정(confirmed)이고, 그 뒤의 모든 수정은 사유와 함께 `sales_order_change` 에 남는다.
 * - 국내/해외는 거래처(`partner.region`)에서 읽는다. 발주에는 통화와 환율만 둔다.
 * - 출고 수량·잔량·줄 상태(출고대기·생산필요 …)·납기 지연은 저장하지 않는다(shipment_pick·원장에서 파생, asOf 쿼리).
 */

export const SALES_ORDER_STATUSES = ["confirmed", "cancelled", "closed"] as const;
/** confirmed = 확정(진행 중), cancelled = 취소(집계 제외), closed = 종결(전 줄 출고 완료 또는 잔량 종결) */
export type SalesOrderStatus = (typeof SALES_ORDER_STATUSES)[number];

export const SALES_ORDER_CHANGE_TYPES = ["update", "line_add", "line_cancel", "order_cancel", "close", "reopen"] as const;
/**
 * update = 머리·줄 값 변경(수량·단가·납기·배송지 …), line_add = 줄 추가, line_cancel = 줄 취소,
 * order_cancel = 발주 취소, close = 사람이 잔량을 남긴 채 종결, reopen = 사람이 종결 해제.
 *
 * 종결 판정 함수(출고 확정·수량 변경 뒤 "전 줄 출고 완료"면 status 를 closed 로, 아니면 confirmed 로 맞추는 것)가 바꾼 상태는
 * **이력 행을 쓰지 않는다**(audit_log 에만 남긴다). 이 표는 사람이 사유를 적고 한 변경의 기록이다 —
 * docs/plan.md 5절 8단계의 "320 → 316 변경 → 이력 2건, 발주 종결"이 이 규칙을 전제로 한다.
 */
export type SalesOrderChangeType = (typeof SALES_ORDER_CHANGE_TYPES)[number];

export const SALES_LEAD_STAGES = ["lead", "contact", "quote", "negotiation", "won", "lost"] as const;
/** lead = 발굴, contact = 접촉, quote = 견적, negotiation = 협상, won = 성사, lost = 중단 */
export type SalesLeadStage = (typeof SALES_LEAD_STAGES)[number];

export const salesOrder = pgTable(
  "sales_order",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /** 문서번호 SO-YYMM-0001 (nextDocNo(tx, "SO", today)) */
    orderNo: text("order_no").notNull().unique(),
    partnerId: integer("partner_id")
      .notNull()
      .references(() => partner.id),
    /** ISO 4217. 등록할 때 거래처의 통화를 옮겨 적는다(이후 거래처 통화가 바뀌어도 발주는 그대로). */
    currency: text("currency").notNull().default("KRW"),
    /** 1 통화 = 원화 얼마. KRW 는 항상 1 */
    exchangeRate: numeric("exchange_rate", { precision: 18, scale: 6 }).notNull().default("1"),
    /** 발주일 */
    orderedOn: date("ordered_on", { mode: "string" }).notNull(),
    /** 납기일(줄에 따로 적지 않은 줄의 납기) */
    dueOn: date("due_on", { mode: "string" }).notNull(),
    status: text("status").$type<SalesOrderStatus>().notNull().default("confirmed"),
    /** 배송지(자유 입력) */
    shipTo: text("ship_to"),
    /** 거래처가 준 발주번호(있으면) */
    partnerOrderRef: text("partner_order_ref"),
    note: text("note"),
    /** 확정 뒤 변경할 때마다 1 씩 늘린다. sales_order_change.revision 과 짝이다. */
    revision: integer("revision").notNull().default(0),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("sales_order_status_check", sql`${t.status} in ('confirmed','cancelled','closed')`),
    check("sales_order_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("sales_order_exchange_rate_check", sql`${t.exchangeRate} > 0 and (${t.currency} <> 'KRW' or ${t.exchangeRate} = 1)`),
    check("sales_order_due_on_check", sql`${t.dueOn} >= ${t.orderedOn}`),
    check("sales_order_revision_check", sql`${t.revision} >= 0`),
    check("sales_order_cancelled_check", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)`),
    check("sales_order_closed_check", sql`(${t.status} = 'closed') = (${t.closedAt} is not null)`),
    index("sales_order_partner_idx").on(t.partnerId),
    index("sales_order_status_due_idx").on(t.status, t.dueOn),
  ],
);

/**
 * 발주 줄. 수량은 품목의 재고 단위, 단가는 발주 통화 기준.
 * - due_on 이 비어 있으면 머리의 납기를 따른다.
 * - 취소된 줄(is_cancelled)은 잔량·필요수량·금액 집계에서 뺀다. 줄을 지우지 않는다.
 */
export const salesOrderLine = pgTable(
  "sales_order_line",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    salesOrderId: integer("sales_order_id")
      .notNull()
      .references(() => salesOrder.id),
    lineNo: integer("line_no").notNull(),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id),
    qty: qty("qty").notNull(),
    unitPrice: amount("unit_price").notNull(),
    /** 줄 납기(선택) */
    dueOn: date("due_on", { mode: "string" }),
    isCancelled: boolean("is_cancelled").notNull().default(false),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("sales_order_line_no_uq").on(t.salesOrderId, t.lineNo),
    // shipment_line 의 (sales_order_line_id, item_id) 복합 FK 가 가리키는 키: 출고 줄의 품목이 발주 줄의 품목과 어긋날 수 없다.
    unique("sales_order_line_id_item_uq").on(t.id, t.itemId),
    check("sales_order_line_no_check", sql`${t.lineNo} >= 1`),
    check("sales_order_line_qty_check", sql`${t.qty} > 0`),
    check("sales_order_line_unit_price_check", sql`${t.unitPrice} >= 0`),
    index("sales_order_line_item_idx").on(t.itemId),
  ],
);

/**
 * 발주 변경·취소 이력(추가 전용. UPDATE·DELETE 는 수기 마이그레이션의 트리거 `sales_order_change_append_only` 가 거부한다).
 * - 화면의 "변경 이력"이 읽는 도메인 기록이다(audit_log 는 전 테이블 대상 기술 추적이라 따로 둔다).
 * - before / after: 바뀐 값만 담은 객체(예: { qty: "300.000" } → { qty: "320.000" }). 줄 추가는 before 가, 줄 취소는 after 가 비어도 된다.
 * - 한 번의 저장이 여러 줄을 바꾸면 줄마다 한 행씩 쓰거나(sales_order_line_id 를 채움) 머리 행 하나에 모아 쓴다 — M5 가 정한다.
 */
export const salesOrderChange = pgTable(
  "sales_order_change",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    salesOrderId: integer("sales_order_id")
      .notNull()
      .references(() => salesOrder.id),
    /** 줄 단위 변경이면 그 줄 */
    salesOrderLineId: integer("sales_order_line_id").references(() => salesOrderLine.id),
    /** 이 변경으로 발주가 갖게 된 revision */
    revision: integer("revision").notNull(),
    changeType: text("change_type").$type<SalesOrderChangeType>().notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    reason: text("reason").notNull(),
    changedBy: integer("changed_by").references(() => appUser.id),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check(
      "sales_order_change_type_check",
      sql`${t.changeType} in ('update','line_add','line_cancel','order_cancel','close','reopen')`,
    ),
    check("sales_order_change_reason_check", sql`btrim(${t.reason}) <> ''`),
    check("sales_order_change_revision_check", sql`${t.revision} >= 1`),
    check("sales_order_change_values_check", sql`${t.before} is not null or ${t.after} is not null`),
    index("sales_order_change_order_idx").on(t.salesOrderId, t.changedAt),
    index("sales_order_change_line_idx").on(t.salesOrderLineId),
  ],
);

/** 거래처별 품목 판매 단가(거래처 통화 기준). 발주 줄을 넣을 때 기본 단가로 제안한다. */
export const partnerItemPrice = pgTable(
  "partner_item_price",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    partnerId: integer("partner_id")
      .notNull()
      .references(() => partner.id),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id),
    unitPrice: amount("unit_price").notNull(),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("partner_item_price_uq").on(t.partnerId, t.itemId),
    check("partner_item_price_unit_price_check", sql`${t.unitPrice} >= 0`),
    index("partner_item_price_item_idx").on(t.itemId),
  ],
);

/**
 * 국내외 영업 진행(`/orders` 의 "영업 진행" 탭). 발주 전 단계의 상담·견적을 한 줄씩 적는다.
 * - 기존 거래처면 partner_id, 아직 거래처가 아니면 prospect_name. 둘 중 정확히 하나만 채운다.
 * - region 은 거래처가 있어도 여기 값을 쓴다(잠재 거래처에는 partner.region 이 없다).
 * - 담당은 사람이 아니라 직무(owner_position_id)다.
 */
export const salesLead = pgTable(
  "sales_lead",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    partnerId: integer("partner_id").references(() => partner.id),
    prospectName: text("prospect_name"),
    region: text("region").$type<PartnerRegion>().notNull().default("domestic"),
    stage: text("stage").$type<SalesLeadStage>().notNull().default("lead"),
    /** 예상 금액(currency 기준). view_amount 권한자에게만 반환한다. */
    expectedAmount: amount("expected_amount"),
    currency: text("currency").notNull().default("KRW"),
    note: text("note"),
    ownerPositionId: integer("owner_position_id").references(() => position.id),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("sales_lead_target_check", sql`num_nonnulls(${t.partnerId}, ${t.prospectName}) = 1`),
    check("sales_lead_prospect_name_check", sql`${t.prospectName} is null or btrim(${t.prospectName}) <> ''`),
    check("sales_lead_region_check", sql`${t.region} in ('domestic','overseas')`),
    check("sales_lead_stage_check", sql`${t.stage} in ('lead','contact','quote','negotiation','won','lost')`),
    check("sales_lead_expected_amount_check", sql`${t.expectedAmount} is null or ${t.expectedAmount} >= 0`),
    check("sales_lead_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    index("sales_lead_partner_idx").on(t.partnerId),
    index("sales_lead_stage_idx").on(t.stage),
    index("sales_lead_owner_idx").on(t.ownerPositionId),
  ],
);
