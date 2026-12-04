import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
// inventory.ts 와 서로 import 한다(lot.work_order_id ↔ production_result.lot_id). 두 파일 모두 상대 테이블을
// 콜백(references(() => …), 테이블 설정 콜백) 안에서만 쓰므로 순환 import 가 문제 되지 않는다. 최상위에서 꺼내 쓰지 않는다.
import { bom, lot } from "./inventory";
import { amount, appUser, employee, item, qty, timestamps, warehouse } from "./master";
import { salesOrderLine } from "./sales";

/**
 * M6 생산계획·지시, M7 패드 생산 실적·품질 기록.
 *
 * - 계획과 지시는 한 테이블이다(`work_order`). planned 가 계획, released 가 지시.
 * - 실적 1건(`production_result`) 등록 = 한 트랜잭션에서 자재 출고(−, material_consumption 줄마다)와 완제품 입고(+).
 *   지시 "완료"는 상태 전이와 원가 확정만 하고 원장을 쓰지 않는다.
 * - 생산 LOT 은 (생산지시, 제조일자)당 1개(`lot.work_order_id` + 부분 유니크). 완료 전까지 격리(quarantine),
 *   완료 때 미해결 품질 부적합이 있으면 보류(hold), 없으면 출고 가능(released).
 * - 패드 재전송 멱등은 이 표들에 컬럼을 두지 않고 `pad_request`(withPadRequest)로 한다.
 */

export const WORK_ORDER_STATUSES = ["planned", "released", "in_progress", "completed", "cancelled"] as const;
/** planned = 계획, released = 지시(현장에 내려감), in_progress = 작업 중, completed = 완료, cancelled = 취소. 생산예정 = planned·released·in_progress 의 계획 수량 합계 */
export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];

export const QC_CHECK_TYPES = ["range", "yes_no", "text"] as const;
/** range = 숫자 범위(최소·최대), yes_no = 예/아니오, text = 자유 기록 */
export type QcCheckType = (typeof QC_CHECK_TYPES)[number];

/**
 * 생산계획·지시.
 * - bom_id 는 지시를 만들 때의 사용 중 BOM 버전(그 품목의 BOM 이어야 한다 — 복합 FK).
 * - sales_order_line_id 는 "이 발주를 보고 만들었다"는 참고 표시다. 필요수량 계산에는 쓰지 않는다.
 * - 확정 원가(완료 때 1회): material_cost = Σ 투입 수량 × 투입 LOT 단가, labor_minutes = 작업 분 합계,
 *   labor_cost = 작업 시간 × 표준 가공비 단가, unit_cost = (material_cost + labor_cost) ÷ 양품 합계(양품 0 이면 비움).
 *   unit_cost 는 그 지시의 생산 LOT(lot.unit_cost)에도 적는다. 금액이므로 view_amount 권한자에게만 반환한다.
 */
export const workOrder = pgTable(
  "work_order",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /** 문서번호 WO-YYMM-0001 */
    woNo: text("wo_no").notNull().unique(),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id),
    bomId: integer("bom_id").notNull(),
    plannedQty: qty("planned_qty").notNull(),
    /** 생산 예정일 */
    plannedOn: date("planned_on", { mode: "string" }).notNull(),
    status: text("status").$type<WorkOrderStatus>().notNull().default("planned"),
    salesOrderLineId: integer("sales_order_line_id").references(() => salesOrderLine.id),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    /** 취소 사유(취소된 지시에만. M5~M9 통합 때 0008 로 추가 — 그 전에 취소된 행은 비어 있고 사유는 audit_log.reason 에 있다) */
    cancelReason: text("cancel_reason"),
    materialCost: amount("material_cost"),
    laborMinutes: integer("labor_minutes"),
    laborCost: amount("labor_cost"),
    unitCost: amount("unit_cost"),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "work_order_bom_item_fk", columns: [t.bomId, t.itemId], foreignColumns: [bom.id, bom.itemId] }),
    check("work_order_status_check", sql`${t.status} in ('planned','released','in_progress','completed','cancelled')`),
    check("work_order_planned_qty_check", sql`${t.plannedQty} > 0`),
    check("work_order_started_check", sql`${t.status} not in ('in_progress','completed') or ${t.startedAt} is not null`),
    check("work_order_completed_check", sql`(${t.status} = 'completed') = (${t.completedAt} is not null)`),
    check("work_order_cancelled_check", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)`),
    check("work_order_cancel_reason_check", sql`${t.cancelReason} is null or (${t.status} = 'cancelled' and btrim(${t.cancelReason}) <> '')`),
    check(
      "work_order_cost_check",
      sql`(${t.status} = 'completed' or num_nonnulls(${t.materialCost}, ${t.laborMinutes}, ${t.laborCost}, ${t.unitCost}) = 0)
          and coalesce(${t.materialCost}, 0) >= 0 and coalesce(${t.laborMinutes}, 0) >= 0
          and coalesce(${t.laborCost}, 0) >= 0 and coalesce(${t.unitCost}, 0) >= 0`,
    ),
    index("work_order_item_status_idx").on(t.itemId, t.status),
    index("work_order_planned_on_idx").on(t.plannedOn),
    index("work_order_sales_order_line_idx").on(t.salesOrderLineId),
  ],
);

/**
 * 생산 실적(지시 1건에 여러 번 등록할 수 있다). 원장의 생산 입고(production_receipt)는 이 행의 id 를 ref_id 로 쓴다.
 * - 양품이 있으면 그 수량이 lot_id 의 LOT·warehouse_id 창고로 입고된다. 양품 0(전량 불량·로스)이면 LOT·창고를 비울 수 있다.
 * - 로스는 제품 단위의 공정 손실이다. 원재료를 더 쓴 것은 여기가 아니라 "자재 차이"(투입 합계 − BOM 소요량)로 본다.
 * - recorded_by_employee_id: 등록 작업자(패드는 PIN 으로 확인된 작업자, 사무 등록은 그 계정의 직원).
 */
export const productionResult = pgTable(
  "production_result",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    workOrderId: integer("work_order_id")
      .notNull()
      .references(() => workOrder.id),
    lotId: integer("lot_id").references(() => lot.id),
    warehouseId: integer("warehouse_id").references(() => warehouse.id),
    goodQty: qty("good_qty").notNull().default("0"),
    defectQty: qty("defect_qty").notNull().default("0"),
    lossQty: qty("loss_qty").notNull().default("0"),
    defectReason: text("defect_reason"),
    lossReason: text("loss_reason"),
    /** 제조일자(생산 LOT 의 제조일자와 같다) */
    manufacturedOn: date("manufactured_on", { mode: "string" }).notNull(),
    recordedByEmployeeId: integer("recorded_by_employee_id").references(() => employee.id),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    /** 등록 시각(업무 시계) */
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** 실적 취소(2026-12-04, 작업 중인 지시에서만). 원장은 adjust 로 되돌리고 이 행은 남긴다. 취소된 실적은 합계·원가에 넣지 않는다 */
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledBy: integer("cancelled_by").references(() => appUser.id),
    cancelReason: text("cancel_reason"),
  },
  (t) => [
    check("production_result_cancel_check", sql`(${t.cancelledAt} is null) = (${t.cancelReason} is null)`),
    check(
      "production_result_qty_check",
      sql`${t.goodQty} >= 0 and ${t.defectQty} >= 0 and ${t.lossQty} >= 0 and ${t.goodQty} + ${t.defectQty} + ${t.lossQty} > 0`,
    ),
    check("production_result_lot_check", sql`${t.goodQty} = 0 or ${t.lotId} is not null`),
    check("production_result_warehouse_check", sql`(${t.lotId} is null) = (${t.warehouseId} is null)`),
    index("production_result_work_order_idx").on(t.workOrderId),
    index("production_result_lot_idx").on(t.lotId),
  ],
);

/**
 * 자재 투입(실적 1건에 딸린 줄). 원장의 자재 출고(production_issue)는 이 행의 id 를 ref_id 로 쓴다.
 * 한 실적 안에서 (LOT, 창고)당 1행이라 원장 줄과 1:1 로 맞물린다. (lot_id, item_id) 복합 FK 로 품목과 LOT 이 어긋나지 않는다.
 */
export const materialConsumption = pgTable(
  "material_consumption",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    productionResultId: integer("production_result_id").notNull(),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id),
    lotId: integer("lot_id").notNull(),
    warehouseId: integer("warehouse_id")
      .notNull()
      .references(() => warehouse.id),
    qty: qty("qty").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // 자동으로 붙는 FK 이름은 63자를 넘어 PostgreSQL 이 자르므로 이름을 직접 준다.
    foreignKey({ name: "material_consumption_result_fk", columns: [t.productionResultId], foreignColumns: [productionResult.id] }),
    foreignKey({ name: "material_consumption_lot_item_fk", columns: [t.lotId, t.itemId], foreignColumns: [lot.id, lot.itemId] }),
    uniqueIndex("material_consumption_result_lot_uq").on(t.productionResultId, t.lotId, t.warehouseId),
    check("material_consumption_qty_check", sql`${t.qty} > 0`),
    index("material_consumption_item_idx").on(t.itemId),
    index("material_consumption_lot_idx").on(t.lotId),
  ],
);

/**
 * 작업자·작업시간(지시 단위. 원가의 가공비 = 작업 분 합계 × 표준 가공비 단가).
 * 두 가지 방식으로 적는다.
 *  - 직접 입력: work_minutes 만 채운다(예: 2명 × 4시간 = 240분짜리 행 2개).
 *  - 구간: started_at 으로 시작하고 끝날 때 ended_at 을 채운다(분은 두 시각에서 계산. work_minutes 에 확정값을 함께 적어도 된다).
 * 끝나지 않은 구간(ended_at·work_minutes 가 모두 빈 행)은 (지시, 작업자)당 1개다.
 */
export const productionWorker = pgTable(
  "production_worker",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    workOrderId: integer("work_order_id")
      .notNull()
      .references(() => workOrder.id),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employee.id),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    workMinutes: integer("work_minutes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("production_worker_time_check", sql`${t.startedAt} is not null or ${t.workMinutes} is not null`),
    check(
      "production_worker_period_check",
      sql`${t.endedAt} is null or (${t.startedAt} is not null and ${t.endedAt} > ${t.startedAt})`,
    ),
    check("production_worker_minutes_check", sql`${t.workMinutes} is null or ${t.workMinutes} > 0`),
    uniqueIndex("production_worker_open_uq")
      .on(t.workOrderId, t.employeeId)
      .where(sql`${t.endedAt} is null and ${t.workMinutes} is null`),
    index("production_worker_work_order_idx").on(t.workOrderId),
    index("production_worker_employee_idx").on(t.employeeId),
  ],
);

/**
 * 품질 점검 항목(생산 때 패드에서 기록할 것). item_id 가 비어 있으면 전 품목 공통.
 * 온도·위생처럼 생산과 무관한 주기 점검은 여기가 아니라 정기업무로 등록한다.
 */
export const qcCheck = pgTable(
  "qc_check",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    itemId: integer("item_id").references(() => item.id),
    label: text("label").notNull(),
    checkType: text("check_type").$type<QcCheckType>().notNull(),
    /** range 일 때의 허용 범위(둘 중 하나만 적어도 된다). 값의 단위는 unit */
    minValue: numeric("min_value", { precision: 14, scale: 3 }),
    maxValue: numeric("max_value", { precision: 14, scale: 3 }),
    unit: text("unit"),
    /**
     * 필수 표시. 패드가 이 항목의 기록을 어떻게 요구할지(완료를 막을지, 경고만 할지)는 M7 이 정한다.
     * 정본의 패드 필수 흐름은 "시작 → 양품·불량·로스 입력 → 완료"이므로, 막더라도 그 흐름 안에서 받는다.
     */
    isRequired: boolean("is_required").notNull().default(true),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    check("qc_check_type_check", sql`${t.checkType} in ('range','yes_no','text')`),
    check(
      "qc_check_range_check",
      sql`case when ${t.checkType} = 'range'
            then num_nonnulls(${t.minValue}, ${t.maxValue}) >= 1 and (${t.minValue} is null or ${t.maxValue} is null or ${t.minValue} <= ${t.maxValue})
            else num_nonnulls(${t.minValue}, ${t.maxValue}) = 0 end`,
    ),
    index("qc_check_item_idx").on(t.itemId),
  ],
);

/**
 * 품질 점검 기록. 생산지시 또는 LOT(둘 다도 가능) 중 하나 이상에 붙는다.
 * - value: range 는 숫자 문자열, yes_no 는 'yes' | 'no', text 는 적은 글. 적합 여부(is_pass)는 등록할 때 service 가 판정해 저장한다.
 * - 확인(verified_by·verified_at)은 부서장이 한다. 부적합 기록을 확인하려면 조치 메모(action_note)가 있어야 한다.
 * - **미해결 부적합** = `is_pass = false and verified_at is null`. 지시 완료 때 이것이 있으면 생산 LOT 을 보류로 둔다.
 */
export const qcRecord = pgTable(
  "qc_record",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    qcCheckId: integer("qc_check_id")
      .notNull()
      .references(() => qcCheck.id),
    workOrderId: integer("work_order_id").references(() => workOrder.id),
    lotId: integer("lot_id").references(() => lot.id),
    value: text("value").notNull(),
    isPass: boolean("is_pass").notNull(),
    /** 기록자(패드는 PIN 으로 확인된 작업자) */
    recordedByEmployeeId: integer("recorded_by_employee_id").references(() => employee.id),
    createdBy: integer("created_by").references(() => appUser.id),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    /** 확인자(부서장 계정)·확인 시각 */
    verifiedBy: integer("verified_by").references(() => appUser.id),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /** 부적합 조치 메모 */
    actionNote: text("action_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("qc_record_target_check", sql`num_nonnulls(${t.workOrderId}, ${t.lotId}) >= 1`),
    check("qc_record_verified_check", sql`(${t.verifiedBy} is null) = (${t.verifiedAt} is null)`),
    check(
      "qc_record_action_note_check",
      sql`${t.isPass} or ${t.verifiedAt} is null or btrim(coalesce(${t.actionNote}, '')) <> ''`,
    ),
    index("qc_record_check_idx").on(t.qcCheckId),
    index("qc_record_work_order_idx").on(t.workOrderId),
    index("qc_record_lot_idx").on(t.lotId),
    index("qc_record_open_fail_idx")
      .on(t.workOrderId)
      .where(sql`not ${t.isPass} and ${t.verifiedAt} is null`),
  ],
);
