import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { lot, qcRecord, workOrder, type WorkOrderStatus } from "@/db/schema";
import { parseDecimal, toAmount, toQty } from "@/lib/decimal";
import { getDb, type DbOrTx } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { LABOR_RATE_KEY } from "./result-labels";

/**
 * 생산 조회. 생산계획·지시 화면은 M6 이 만든다. 여기에는 발주(M5)의 필요수량·알림이 먼저 쓰는 것만 있다.
 */

/** 완료되지 않은(= 생산예정에 드는) 지시 상태 */
export const OPEN_WORK_ORDER_STATUSES: readonly WorkOrderStatus[] = ["planned", "released", "in_progress"];

/**
 * 품목별 생산예정 = 완료되지 않은 생산지시(planned·released·in_progress)의 계획 수량 합계.
 * 그 지시가 이미 만든 LOT 은 완료 전까지 격리 상태라 가용재고에 들지 않으므로 이중으로 세지 않는다(CLAUDE.md 보충 정의).
 * 지시가 없는 품목도 "0.000" 으로 채워 돌려준다.
 */
export async function getScheduledProductionQty(itemIds: readonly number[], db: DbOrTx = getDb()): Promise<Map<number, string>> {
  const out = new Map<number, string>(itemIds.map((id) => [id, toQty(0)]));
  if (itemIds.length === 0) return out;
  const rows = await db
    .select({ itemId: workOrder.itemId, qty: sql<string>`sum(${workOrder.plannedQty})::numeric(14,3)::text` })
    .from(workOrder)
    .where(and(inArray(workOrder.itemId, [...itemIds]), inArray(workOrder.status, [...OPEN_WORK_ORDER_STATUSES])))
    .groupBy(workOrder.itemId);
  for (const r of rows) out.set(r.itemId, r.qty);
  return out;
}

/** 이 품목들의 완료되지 않은 생산지시(발주 변경 알림의 수신자를 찾는 데 쓴다). */
export async function listOpenWorkOrders(itemIds: readonly number[], db: DbOrTx = getDb()) {
  if (itemIds.length === 0) return [];
  return db
    .select({ id: workOrder.id, woNo: workOrder.woNo, itemId: workOrder.itemId, createdBy: workOrder.createdBy })
    .from(workOrder)
    .where(and(inArray(workOrder.itemId, [...itemIds]), inArray(workOrder.status, [...OPEN_WORK_ORDER_STATUSES])))
    .orderBy(workOrder.id);
}

// ───────────────────────── M7: 표준 가공비 단가·미해결 부적합 ─────────────────────────

/**
 * 표준 가공비 단가(원/시간, 금액 문자열). 설정이 없거나 숫자가 아니면 "0.00".
 * 금액이므로 화면에는 `can(user, "view_amount")` 일 때만 보여 준다. 원가 확정(service)은 권한과 무관하게 읽는다.
 */
export async function getLaborRate(db: DbOrTx = getDb()): Promise<string> {
  const parsed = parseDecimal(await getSetting<unknown>(LABOR_RATE_KEY, db));
  return toAmount(parsed !== null && parsed.gte(0) ? parsed : 0);
}

/**
 * 이 LOT 들 가운데 **미해결 품질 부적합**(`is_pass = false and verified_at is null`)이 걸린 LOT 의 id.
 * 부적합 기록은 LOT 에 직접 붙거나(`qc_record.lot_id`) 그 LOT 을 만든 생산지시에 붙는다(`qc_record.work_order_id = lot.work_order_id`).
 *
 * 재고 쪽의 LOT 해제(`changeLotStatus` → released)가 "미해결 부적합이 남은 LOT 은 해제할 수 없다"를 강제할 때 쓰는 조회다
 * (CLAUDE.md "품질 보류 LOT 의 해제". 붙이는 일은 M7·M8 통합 때 한다). 이 파일은 잎 파일이라 발주 조회를 import 하지 않는다.
 */
export async function listLotsWithOpenNonconformance(lotIds: readonly number[], db: DbOrTx = getDb()): Promise<Set<number>> {
  const ids = [...new Set(lotIds)];
  if (ids.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ lotId: lot.id })
    .from(lot)
    .innerJoin(qcRecord, or(eq(qcRecord.lotId, lot.id), and(isNotNull(lot.workOrderId), eq(qcRecord.workOrderId, lot.workOrderId))))
    .where(and(inArray(lot.id, ids), eq(qcRecord.isPass, false), isNull(qcRecord.verifiedAt)));
  return new Set(rows.map((r) => r.lotId));
}

/**
 * 이 LOT 을 만든 생산지시가 **아직 완료되지 않았으면** 그 지시를 돌려준다(생산 LOT 이 아니거나 지시가 완료됐으면 null).
 * 재고 쪽의 `changeLotStatus` 가 "완료 전 생산 LOT 은 출고 가능으로 바꿀 수 없다"를 강제할 때 쓴다(잎 조회).
 * 생산 LOT 의 격리 해제는 `completeWorkOrder` 한 길뿐이다(미해결 부적합이 있으면 보류, 없으면 출고 가능 + 원가 확정).
 */
export async function getIncompleteWorkOrderOfLot(lotId: number, db: DbOrTx = getDb()): Promise<{ id: number; woNo: string; status: WorkOrderStatus } | null> {
  const [row] = await db
    .select({ id: workOrder.id, woNo: workOrder.woNo, status: workOrder.status })
    .from(lot)
    .innerJoin(workOrder, eq(workOrder.id, lot.workOrderId))
    .where(eq(lot.id, lotId))
    .limit(1);
  if (!row || row.status === "completed") return null;
  return { id: row.id, woNo: row.woNo, status: row.status as WorkOrderStatus };
}
