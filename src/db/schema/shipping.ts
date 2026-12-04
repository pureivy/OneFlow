import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { lot } from "./inventory";
import { appUser, employee, item, partner, qty, timestamps, warehouse } from "./master";
import { salesOrder, salesOrderLine } from "./sales";

/**
 * M9 출고·물류.
 *
 * - 출고계획을 만들 때 선입선출로 `shipment_pick` 에 할당 수량을 적고, 스캔 실적(picked_qty)이 같은 행에 쌓인다.
 *   "다른 출고에 잡힌 수량" = 미확정(planned·picking) 출고의 Σ(allocated_qty − picked_qty) 중 양수분.
 * - 출고 확정 한 트랜잭션: 스캔 실적만큼 원장 차감(shipment_issue, ref = shipment_pick.id) + 거래명세서 스냅샷 + 발주 종결 판정.
 * - 과출고 검사: 확정 출고의 Σ picked_qty + 미확정 출고의 Σ planned_qty ≤ 발주 줄 수량.
 * - 반품은 원 출고의 스캔 실적(`shipment_pick`) 한도 안에서만 받는다. 교환품은 kind = 'exchange' 출고로 내보낸다.
 */

export const SHIPMENT_KINDS = ["normal", "exchange", "sample"] as const;
/** normal = 발주 출고, exchange = 교환 출고(반품에 딸림), sample = 샘플 출고. exchange·sample 은 발주 잔량·매출과 무관하다(명세서 금액 0) */
export type ShipmentKind = (typeof SHIPMENT_KINDS)[number];

export const SHIPMENT_STATUSES = ["planned", "picking", "confirmed", "cancelled"] as const;
/** planned = 출고계획, picking = 스캔 시작(피킹 중), confirmed = 출고 확정(재고 차감됨), cancelled = 취소. 미확정 = planned·picking */
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export const DELIVERY_METHODS = ["direct", "courier", "freight", "pickup"] as const;
/** direct = 직접 배송(자사 차량), courier = 택배, freight = 화물, pickup = 방문 수령 */
export type DeliveryMethod = (typeof DELIVERY_METHODS)[number];

export const DELIVERY_STATUSES = ["preparing", "in_transit", "delivered"] as const;
/** preparing = 배송 준비, in_transit = 배송 중, delivered = 배송 완료 */
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const SALES_RETURN_KINDS = ["return", "exchange"] as const;
/** return = 반품, exchange = 교환(반품 + 교환 출고) */
export type SalesReturnKind = (typeof SALES_RETURN_KINDS)[number];

export const SALES_RETURN_STATUSES = ["requested", "received", "inspected"] as const;
/** requested = 접수, received = 입고(물건 도착), inspected = 검수완료(줄마다 재입고·폐기 처분 확정) */
export type SalesReturnStatus = (typeof SALES_RETURN_STATUSES)[number];

export const RETURN_DISPOSITIONS = ["restock", "scrap"] as const;
/** restock = 재입고(원장 sales_return +), scrap = 폐기(재고로 들이지 않는다. 원장 기록 없음) */
export type ReturnDisposition = (typeof RETURN_DISPOSITIONS)[number];

/** 거래명세서 스냅샷(발행 시점의 값을 그대로 얼린다. 이후 거래처·품목·단가가 바뀌어도 명세서는 그대로). 금액·수량은 문자열. */
export type StatementSnapshot = {
  /** 공급자(우리 회사) */
  supplier: { name: string; bizRegNo: string | null; ceoName: string | null; address: string | null; phone: string | null };
  /** 공급받는자(거래처) */
  customer: { partnerId: number; name: string; bizRegNo: string | null; ceoName: string | null; address: string | null };
  /** 출고 확정일 "YYYY-MM-DD" */
  issuedOn: string;
  shipmentNo: string;
  orderNo: string | null;
  currency: string;
  lines: {
    itemCode: string;
    itemName: string;
    spec: string | null;
    unit: string;
    qty: string;
    unitPrice: string;
    supplyAmount: string;
    vatAmount: string;
  }[];
  /** 공급가 합계 */
  supplyAmount: string;
  /** 부가세 합계 */
  vatAmount: string;
  /** 합계(공급가 + 부가세) */
  totalAmount: string;
};

/**
 * 출고(계획 → 피킹 → 확정).
 * - normal 은 발주 1건에 딸린다(sales_order_id 필수). exchange·sample 은 발주가 없다.
 * - 교환 출고는 sales_return_id 로 반품과 이어진다.
 * - 배송 정보(방식·운송사·송장·상태·완료일)는 같은 행에 둔다. 배송 진행은 확정된 출고에서만 바뀐다.
 * - is_partial: 스캔 수량이 계획에 못 미친 채 "부분출고"를 명시적으로 골라 확정한 출고.
 * - confirmed_by 는 계정, confirmed_by_employee_id 는 패드에서 PIN 으로 확인된 작업자.
 */
export const shipment = pgTable(
  "shipment",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /** 문서번호 SH-YYMM-0001 */
    shipmentNo: text("shipment_no").notNull().unique(),
    partnerId: integer("partner_id")
      .notNull()
      .references(() => partner.id),
    salesOrderId: integer("sales_order_id").references(() => salesOrder.id),
    kind: text("kind").$type<ShipmentKind>().notNull().default("normal"),
    salesReturnId: integer("sales_return_id").references((): AnyPgColumn => salesReturn.id),
    /** 출고 예정일 */
    plannedOn: date("planned_on", { mode: "string" }).notNull(),
    status: text("status").$type<ShipmentStatus>().notNull().default("planned"),
    /** 배송지(자유 입력. 발주의 배송지를 옮겨 적는다) */
    shipTo: text("ship_to"),
    deliveryMethod: text("delivery_method").$type<DeliveryMethod>(),
    carrier: text("carrier"),
    trackingNo: text("tracking_no"),
    deliveryStatus: text("delivery_status").$type<DeliveryStatus>().notNull().default("preparing"),
    deliveredOn: date("delivered_on", { mode: "string" }),
    isPartial: boolean("is_partial").notNull().default(false),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    confirmedBy: integer("confirmed_by").references(() => appUser.id),
    confirmedByEmployeeId: integer("confirmed_by_employee_id").references(() => employee.id),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    /** 사무 PC 출고 확정(2026-12-04)의 사유. 패드에서 LOT 을 찍지 않고 저장된 할당대로 확정한 출고에만 있다 */
    officeConfirmReason: text("office_confirm_reason"),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("shipment_kind_check", sql`${t.kind} in ('normal','exchange','sample')`),
    check("shipment_status_check", sql`${t.status} in ('planned','picking','confirmed','cancelled')`),
    check("shipment_sales_order_check", sql`(${t.kind} = 'normal') = (${t.salesOrderId} is not null)`),
    check("shipment_sales_return_check", sql`${t.salesReturnId} is null or ${t.kind} = 'exchange'`),
    check(
      "shipment_delivery_method_check",
      sql`${t.deliveryMethod} is null or ${t.deliveryMethod} in ('direct','courier','freight','pickup')`,
    ),
    check(
      "shipment_delivery_status_check",
      sql`${t.deliveryStatus} in ('preparing','in_transit','delivered') and (${t.deliveryStatus} = 'preparing' or ${t.status} = 'confirmed')`,
    ),
    check("shipment_delivered_check", sql`(${t.deliveryStatus} = 'delivered') = (${t.deliveredOn} is not null)`),
    check("shipment_confirmed_check", sql`(${t.status} = 'confirmed') = (${t.confirmedAt} is not null)`),
    check("shipment_cancelled_check", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)`),
    check("shipment_partial_check", sql`not ${t.isPartial} or ${t.status} = 'confirmed'`),
    index("shipment_partner_idx").on(t.partnerId),
    index("shipment_sales_order_idx").on(t.salesOrderId),
    index("shipment_sales_return_idx").on(t.salesReturnId),
    index("shipment_status_planned_idx").on(t.status, t.plannedOn),
  ],
);

/**
 * 출고 줄(품목별 계획 수량).
 * - 발주 출고는 발주 줄을 가리키고, (sales_order_line_id, item_id) 복합 FK 로 품목이 발주 줄의 품목과 같아야 한다.
 * - 한 출고 안에서 발주 줄당 1줄, 발주 줄이 없는 줄(교환·샘플)은 품목당 1줄.
 */
export const shipmentLine = pgTable(
  "shipment_line",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    shipmentId: integer("shipment_id")
      .notNull()
      .references(() => shipment.id),
    salesOrderLineId: integer("sales_order_line_id"),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id),
    plannedQty: qty("planned_qty").notNull(),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "shipment_line_order_line_item_fk",
      columns: [t.salesOrderLineId, t.itemId],
      foreignColumns: [salesOrderLine.id, salesOrderLine.itemId],
    }),
    // shipment_pick 의 (shipment_line_id, item_id) 복합 FK 가 가리키는 키
    unique("shipment_line_id_item_uq").on(t.id, t.itemId),
    uniqueIndex("shipment_line_order_line_uq")
      .on(t.shipmentId, t.salesOrderLineId)
      .where(sql`${t.salesOrderLineId} is not null`),
    uniqueIndex("shipment_line_item_uq")
      .on(t.shipmentId, t.itemId)
      .where(sql`${t.salesOrderLineId} is null`),
    check("shipment_line_planned_qty_check", sql`${t.plannedQty} > 0`),
    // 위의 두 유니크는 부분 인덱스라 "이 출고의 줄 전부" 조회에 쓰이지 않는다.
    index("shipment_line_shipment_idx").on(t.shipmentId),
    index("shipment_line_order_line_idx").on(t.salesOrderLineId),
    index("shipment_line_item_idx").on(t.itemId),
  ],
);

/**
 * 출고 할당·스캔 실적. 출고 줄의 (LOT, 창고)당 1행이고, 원장의 출고(shipment_issue)는 이 행의 id 를 ref_id 로 쓴다.
 * - allocated_qty: 출고계획 때 선입선출로 잡은 수량. picked_qty: 스캔으로 확인한 수량(같은 LOT 을 여러 번 스캔하면 더한다).
 *   할당하지 않은 LOT 을 스캔하면 allocated_qty = 0 인 행이 생기고, 쓰지 않은 할당은 0 으로 풀 수 있다. 그래서 둘 다 0 이상이다.
 * - item_id 는 출고 줄의 품목과 같아야 하고(복합 FK), LOT 도 그 품목의 LOT 이어야 한다(복합 FK).
 *   다른 품목의 LOT 을 스캔한 행은 DB 에 들어가지 않는다.
 */
export const shipmentPick = pgTable(
  "shipment_pick",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    shipmentLineId: integer("shipment_line_id").notNull(),
    itemId: integer("item_id").notNull(),
    lotId: integer("lot_id").notNull(),
    warehouseId: integer("warehouse_id")
      .notNull()
      .references(() => warehouse.id),
    allocatedQty: qty("allocated_qty").notNull().default("0"),
    pickedQty: qty("picked_qty").notNull().default("0"),
    /** 마지막 스캔 시각·작업자 */
    scannedAt: timestamp("scanned_at", { withTimezone: true }),
    scannedByEmployeeId: integer("scanned_by_employee_id").references(() => employee.id),
    ...timestamps,
  },
  (t) => [
    foreignKey({
      name: "shipment_pick_line_item_fk",
      columns: [t.shipmentLineId, t.itemId],
      foreignColumns: [shipmentLine.id, shipmentLine.itemId],
    }),
    foreignKey({ name: "shipment_pick_lot_item_fk", columns: [t.lotId, t.itemId], foreignColumns: [lot.id, lot.itemId] }),
    uniqueIndex("shipment_pick_line_lot_uq").on(t.shipmentLineId, t.lotId, t.warehouseId),
    check("shipment_pick_allocated_qty_check", sql`${t.allocatedQty} >= 0`),
    check("shipment_pick_picked_qty_check", sql`${t.pickedQty} >= 0`),
    index("shipment_pick_lot_idx").on(t.lotId, t.warehouseId),
  ],
);

/** 거래명세서. 출고 확정 때 자동으로 1건 만든다(출고당 1건). 내용은 snapshot 에 얼린다. 열람은 view_amount 권한자만. */
export const transactionStatement = pgTable("transaction_statement", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  shipmentId: integer("shipment_id")
    .notNull()
    .unique()
    .references(() => shipment.id),
  /** 문서번호 TS-YYMM-0001 */
  statementNo: text("statement_no").notNull().unique(),
  snapshot: jsonb("snapshot").$type<StatementSnapshot>().notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
  issuedBy: integer("issued_by").references(() => appUser.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * 반품·교환(원 출고 1건에 대해).
 * 접수(requested) → 입고(received, received_at) → 검수완료(inspected, inspected_at. 줄마다 처분을 확정하고 재입고분을 원장에 쓴다).
 */
export const salesReturn = pgTable(
  "sales_return",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /** 문서번호 RT-YYMM-0001 */
    returnNo: text("return_no").notNull().unique(),
    shipmentId: integer("shipment_id")
      .notNull()
      .references((): AnyPgColumn => shipment.id),
    kind: text("kind").$type<SalesReturnKind>().notNull().default("return"),
    reason: text("reason").notNull(),
    status: text("status").$type<SalesReturnStatus>().notNull().default("requested"),
    receivedAt: timestamp("received_at", { withTimezone: true }),
    inspectedAt: timestamp("inspected_at", { withTimezone: true }),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("sales_return_kind_check", sql`${t.kind} in ('return','exchange')`),
    check("sales_return_status_check", sql`${t.status} in ('requested','received','inspected')`),
    check("sales_return_reason_check", sql`btrim(${t.reason}) <> ''`),
    check("sales_return_received_check", sql`(${t.status} = 'requested') = (${t.receivedAt} is null)`),
    check("sales_return_inspected_check", sql`(${t.status} = 'inspected') = (${t.inspectedAt} is not null)`),
    index("sales_return_shipment_idx").on(t.shipmentId),
    index("sales_return_status_idx").on(t.status),
  ],
);

/**
 * 반품 줄. 원 출고의 스캔 실적 행(shipment_pick)을 가리키므로 LOT·창고·품목은 거기서 읽는다(원 LOT 으로만 되돌린다).
 * - 한도(service 가 품목 잠금 아래에서 검사): 같은 shipment_pick 의 Σ qty ≤ picked_qty.
 * - 처분(disposition)은 검수 때 정한다(그 전에는 비어 있다). 재입고는 warehouse_id 창고로 원장 `sales_return`(+)을 쓰고
 *   이 행의 id 가 ref_id 다. 폐기는 재고로 들이지 않으므로 원장을 쓰지 않는다(warehouse_id 도 비운다).
 */
export const salesReturnLine = pgTable(
  "sales_return_line",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    salesReturnId: integer("sales_return_id")
      .notNull()
      .references(() => salesReturn.id),
    shipmentPickId: integer("shipment_pick_id")
      .notNull()
      .references(() => shipmentPick.id),
    qty: qty("qty").notNull(),
    disposition: text("disposition").$type<ReturnDisposition>(),
    /** 재입고 창고 */
    warehouseId: integer("warehouse_id").references(() => warehouse.id),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("sales_return_line_pick_uq").on(t.salesReturnId, t.shipmentPickId),
    check("sales_return_line_qty_check", sql`${t.qty} > 0`),
    check("sales_return_line_disposition_check", sql`${t.disposition} is null or ${t.disposition} in ('restock','scrap')`),
    check(
      "sales_return_line_warehouse_check",
      sql`(${t.disposition} is not distinct from 'restock') = (${t.warehouseId} is not null)`,
    ),
    index("sales_return_line_pick_idx").on(t.shipmentPickId),
  ],
);
