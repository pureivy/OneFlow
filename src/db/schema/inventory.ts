import { sql } from "drizzle-orm";
import {
  bigint,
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
  uuid,
} from "drizzle-orm/pg-core";
import { amount, appUser, employee, item, qty, timestamps, warehouse } from "./master";
// production.ts 와 서로 import 한다(lot.work_order_id ↔ production_result.lot_id). workOrder 는 테이블 설정 콜백 안에서만 쓴다.
import { workOrder } from "./production";

/**
 * M4 재고 원장.
 *
 * - 현재고는 저장하지 않는다. `stock_ledger` 의 qty 합계가 현재고다(품목·LOT·창고별).
 * - 원장에 쓰는 코드는 `modules/inventory/service.ts` 의 `postMovement(tx, …)` 하나뿐이다.
 * - `stock_ledger` 는 추가 전용이다. UPDATE·DELETE 는 DB 트리거(수기 마이그레이션 `stock_ledger_append_only`)가 거부한다.
 *   잘못 넣은 이동은 반대 부호의 조정(adjust) 행으로 바로잡는다.
 */

export const LOT_STATUSES = ["quarantine", "released", "hold", "rejected"] as const;
/** quarantine = 격리(검사 전), released = 출고 가능, hold = 보류, rejected = 부적합(폐기 대상). 가용재고는 released 이면서 미만료. */
export type LotStatus = (typeof LOT_STATUSES)[number];

export const LOT_ORIGINS = ["opening", "purchase", "production", "return"] as const;
/** opening = 기초재고, purchase = 구매 입고, production = 생산, return = 반품 재입고 */
export type LotOrigin = (typeof LOT_ORIGINS)[number];

/**
 * 원장 이동 유형과 qty 부호(부호는 postMovement 가 검사한다. DB 는 0 만 막는다).
 *   입고(+): opening 기초재고 / purchase_receipt 구매 입고 / production_receipt 생산 입고 / sales_return 반품 재입고 / transfer_in 창고 이동 입고
 *   출고(−): production_issue 자재 출고 / shipment_issue 출고 / transfer_out 창고 이동 출고 / scrap 폐기
 *   양쪽:   adjust 재고 조정(실사 차이 등, 사유 필수)
 */
export const MOVE_TYPES = [
  "opening",
  "purchase_receipt",
  "production_receipt",
  "sales_return",
  "transfer_in",
  "production_issue",
  "shipment_issue",
  "transfer_out",
  "scrap",
  "adjust",
] as const;
export type MoveType = (typeof MOVE_TYPES)[number];

/**
 * 원천 문서가 있는 이동 유형과 그 줄 단위 테이블(원장의 ref_table 값). ref_id 는 그 테이블의 id(integer)다.
 * 이 짝이 아닌 (move_type, ref_table) 은 DB 가 거부한다(`stock_ledger_ref_table_check`). 여기 없는 이동 유형
 * (기초재고·조정·폐기·창고 이동)은 ref 를 비운다. 한 줄 행은 원장 한 줄과 1:1 이다(`stock_ledger_ref_uq`).
 */
export const LEDGER_REF_TABLES = {
  production_issue: "material_consumption",
  production_receipt: "production_result",
  shipment_issue: "shipment_pick",
  purchase_receipt: "purchase_receipt",
  sales_return: "sales_return_line",
} as const satisfies Partial<Record<MoveType, string>>;
export type LedgerRefMoveType = keyof typeof LEDGER_REF_TABLES;

/**
 * LOT. 모든 품목을 LOT 로 관리한다.
 * - lot_no: 사람이 읽는 번호(품목 안에서 유니크).
 * - label_barcode: 라벨에 찍는 값(숫자만, 전체 LOT 에서 유니크). 스캔은 이 값으로 LOT 을 찾는다.
 * - 만료는 상태가 아니다(expires_on < asOf 로 계산).
 * - unit_cost: 기초재고·구매는 입고 단가, 생산은 지시 완료 때 1회 확정.
 * - work_order_id: 생산 LOT 이면 그 생산지시. 생산 LOT 은 (생산지시, 제조일자)당 1개다(`lot_work_order_day_uq`).
 *   같은 지시·같은 제조일자의 실적은 같은 LOT 에 쌓는다.
 */
export const lot = pgTable(
  "lot",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id),
    lotNo: text("lot_no").notNull(),
    labelBarcode: text("label_barcode").unique(),
    /** 제조일자(구매품은 제조사 표기, 모르면 비움) */
    manufacturedOn: date("manufactured_on", { mode: "string" }),
    /** 소비기한 */
    expiresOn: date("expires_on", { mode: "string" }),
    status: text("status").$type<LotStatus>().notNull(),
    unitCost: amount("unit_cost"),
    origin: text("origin").$type<LotOrigin>().notNull(),
    /** 공급처가 붙인 LOT 번호 */
    supplierLotNo: text("supplier_lot_no"),
    note: text("note"),
    workOrderId: integer("work_order_id"),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "lot_work_order_fk", columns: [t.workOrderId], foreignColumns: [workOrder.id] }),
    uniqueIndex("lot_work_order_day_uq")
      .on(t.workOrderId, t.manufacturedOn)
      .where(sql`${t.workOrderId} is not null`),
    check(
      "lot_work_order_check",
      sql`${t.workOrderId} is null or (${t.origin} = 'production' and ${t.manufacturedOn} is not null)`,
    ),
    uniqueIndex("lot_item_lot_no_uq").on(t.itemId, t.lotNo),
    // stock_ledger 의 (lot_id, item_id) 복합 FK 가 가리키는 키: 원장의 품목과 LOT 의 품목이 어긋날 수 없다.
    unique("lot_id_item_uq").on(t.id, t.itemId),
    check("lot_label_barcode_digits_check", sql`${t.labelBarcode} ~ '^[0-9]+$'`),
    check("lot_status_check", sql`${t.status} in ('quarantine','released','hold','rejected')`),
    check("lot_origin_check", sql`${t.origin} in ('opening','purchase','production','return')`),
    check(
      "lot_expiry_check",
      sql`${t.manufacturedOn} is null or ${t.expiresOn} is null or ${t.expiresOn} >= ${t.manufacturedOn}`,
    ),
    check("lot_unit_cost_check", sql`${t.unitCost} is null or ${t.unitCost} >= 0`),
    index("lot_item_status_idx").on(t.itemId, t.status),
    index("lot_expires_on_idx").on(t.expiresOn),
  ],
);

/**
 * 재고 원장(추가 전용).
 * - qty 는 부호가 있다(입고 +, 출고 −). 0 은 넣을 수 없다.
 * - 원천 문서가 있는 이동은 (ref_table, ref_id) 로 줄 단위 행을 가리키고, (move_type, ref_table, ref_id) 유니크가
 *   같은 문서 줄의 이중 기록을 막는다. 기초재고·조정·폐기·창고 이동처럼 원천 문서가 없는 이동은 둘 다 비운다.
 * - 행위자: actor_user_id(로그인 계정) + acting_employee_id(패드에서 PIN 으로 확인된 작업자).
 */
export const stockLedger = pgTable(
  "stock_ledger",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id),
    lotId: integer("lot_id").notNull(),
    warehouseId: integer("warehouse_id")
      .notNull()
      .references(() => warehouse.id),
    qty: qty("qty").notNull(),
    moveType: text("move_type").$type<MoveType>().notNull(),
    refTable: text("ref_table"),
    refId: integer("ref_id"),
    /** 사유(조정·폐기는 필수 — service 가 검사) */
    reason: text("reason"),
    actorUserId: integer("actor_user_id").references(() => appUser.id),
    actingEmployeeId: integer("acting_employee_id").references(() => employee.id),
    /** 이동이 일어난 시각(업무 시계) */
    movedAt: timestamp("moved_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "stock_ledger_lot_item_fk",
      columns: [t.lotId, t.itemId],
      foreignColumns: [lot.id, lot.itemId],
    }),
    check("stock_ledger_qty_check", sql`${t.qty} <> 0`),
    check(
      "stock_ledger_move_type_check",
      sql`${t.moveType} in ('opening','purchase_receipt','production_receipt','sales_return','transfer_in','production_issue','shipment_issue','transfer_out','scrap','adjust')`,
    ),
    check("stock_ledger_ref_check", sql`(${t.refTable} is null) = (${t.refId} is null)`),
    // LEDGER_REF_TABLES 와 같은 짝만 허용한다.
    check(
      "stock_ledger_ref_table_check",
      sql`${t.refTable} is null or (${t.moveType}, ${t.refTable}) in (('production_issue','material_consumption'),('production_receipt','production_result'),('shipment_issue','shipment_pick'),('purchase_receipt','purchase_receipt'),('sales_return','sales_return_line'))`,
    ),
    uniqueIndex("stock_ledger_ref_uq")
      .on(t.moveType, t.refTable, t.refId)
      .where(sql`${t.refId} is not null`),
    index("stock_ledger_item_idx").on(t.itemId, t.lotId, t.warehouseId),
    index("stock_ledger_lot_idx").on(t.lotId),
    index("stock_ledger_moved_at_idx").on(t.movedAt),
  ],
);

/**
 * BOM 머리. 완제품·반제품 품목의 자재 구성(버전별).
 * base_qty: 기준 수량(이 수량을 만들 때의 소요량을 bom_line 에 적는다. 예: 1박스).
 * 품목당 is_active 인 버전은 하나다(생산지시가 쓰는 버전).
 */
export const bom = pgTable(
  "bom",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id),
    versionNo: integer("version_no").notNull().default(1),
    baseQty: qty("base_qty").notNull().default("1"),
    isActive: boolean("is_active").notNull().default(true),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("bom_item_version_uq").on(t.itemId, t.versionNo),
    // work_order 의 (bom_id, item_id) 복합 FK 가 가리키는 키: 생산지시의 BOM 은 그 품목의 BOM 이어야 한다.
    unique("bom_id_item_uq").on(t.id, t.itemId),
    uniqueIndex("bom_active_per_item_uq")
      .on(t.itemId)
      .where(sql`${t.isActive}`),
    check("bom_version_no_check", sql`${t.versionNo} >= 1`),
    check("bom_base_qty_check", sql`${t.baseQty} > 0`),
  ],
);

/** BOM 줄. 기준 수량(bom.base_qty)을 만드는 데 드는 자재 품목과 소요량(자재의 재고 단위). */
export const bomLine = pgTable(
  "bom_line",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    bomId: integer("bom_id")
      .notNull()
      .references(() => bom.id, { onDelete: "cascade" }),
    componentItemId: integer("component_item_id")
      .notNull()
      .references(() => item.id),
    qty: qty("qty").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    note: text("note"),
  },
  (t) => [
    uniqueIndex("bom_line_component_uq").on(t.bomId, t.componentItemId),
    check("bom_line_qty_check", sql`${t.qty} > 0`),
  ],
);

/**
 * 패드 요청 멱등 기록. 서버가 폼에 request_id 를 발급하고, 패드 Server Action 은 업무 처리와 같은 트랜잭션에서
 * 이 행을 먼저 INSERT 한다. 같은 request_id 가 다시 오면(재전송) PK 충돌이 나고, 저장된 result 를 그대로 돌려준다.
 * result 는 처리가 끝날 때 같은 트랜잭션에서 채운다.
 */
export const padRequest = pgTable("pad_request", {
  requestId: uuid("request_id").primaryKey(),
  /** 요청 종류(예: production_result, receive, ship_scan) */
  kind: text("kind").notNull(),
  result: jsonb("result"),
  userId: integer("user_id").references(() => appUser.id),
  actingEmployeeId: integer("acting_employee_id").references(() => employee.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
