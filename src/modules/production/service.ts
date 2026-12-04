import { and, asc, eq, isNull } from "drizzle-orm";
import { item, productionResult, productionWorker, salesOrder, salesOrderLine, workOrder, type WorkOrderStatus } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import type { Tx } from "@/lib/db";
import { toQty } from "@/lib/decimal";
import { nextDocNo } from "@/lib/docno";
import { UserError } from "@/lib/errors";
import { explodeBom } from "@/modules/inventory/queries";
import { EDITABLE_WORK_ORDER_STATUSES, WORK_ORDER_STATUS_LABELS } from "./labels";
import type { CancelWorkOrderInput, CreateWorkOrderInput, ReleaseWorkOrderInput, UpdateWorkOrderInput } from "./validators";

/**
 * 생산계획·지시의 쓰기 로직(M6). 원장은 쓰지 않는다 — 자재 출고·완제품 입고는 실적 등록(M7)의 일이다.
 *
 * - 계획과 지시는 한 행이다. 등록하면 planned(계획), "지시 확정"하면 released. 생산예정에는 둘 다 든다.
 * - 수정·확정·취소는 `work_order` 행을 FOR UPDATE 로 잠근 뒤 상태와 화면이 연 시점의 버전(updated_at)을 다시 본다.
 *   작업을 시작한 지시(in_progress)부터는 여기서 고칠 수 없다. 취소는 실적이 한 건도 없을 때만 된다(M7).
 * - bom_id 는 지시를 만들 때의 사용 중 BOM 버전이고 그 뒤 바꾸지 않는다(BOM 을 고쳐도 이미 만든 지시의 소요량은 그대로).
 * - sales_order_line_id 는 "이 발주를 보고 만들었다"는 참고 표시다. 필요수량·줄 상태 계산에는 쓰지 않는다.
 */
type Actor = { id: number; actingEmployeeId?: number | null };

const STALE_MESSAGE = "다른 사람이 이 생산지시를 먼저 바꿨습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.";

/** 행 버전(updated_at)은 시계가 멈춰 있어도(E2E 의 test_now) 고칠 때마다 반드시 커진다. */
function nextRowVersion(previous: Date, now: Date): Date {
  return now.getTime() > previous.getTime() ? now : new Date(previous.getTime() + 1);
}

async function lockWorkOrder(tx: Tx, id: number) {
  const [row] = await tx
    .select({
      id: workOrder.id,
      woNo: workOrder.woNo,
      itemId: workOrder.itemId,
      plannedQty: workOrder.plannedQty,
      plannedOn: workOrder.plannedOn,
      status: workOrder.status,
      salesOrderLineId: workOrder.salesOrderLineId,
      note: workOrder.note,
      updatedAt: workOrder.updatedAt,
    })
    .from(workOrder)
    .where(eq(workOrder.id, id))
    .for("update")
    .limit(1);
  return row ?? null;
}

function assertEditable(row: { status: WorkOrderStatus; updatedAt: Date }, version: number, verb: string): void {
  if (!EDITABLE_WORK_ORDER_STATUSES.includes(row.status)) {
    throw new UserError(`${WORK_ORDER_STATUS_LABELS[row.status]} 상태의 생산지시는 ${verb}할 수 없습니다.`);
  }
  if (row.updatedAt.getTime() !== version) throw new UserError(STALE_MESSAGE);
}

/** 연결할 발주 줄: 같은 품목이고, 취소되지 않았고, 진행 중(확정)인 발주의 줄이어야 한다. */
async function assertLinkableLine(tx: Tx, lineId: number, itemId: number): Promise<void> {
  const [line] = await tx
    .select({ itemId: salesOrderLine.itemId, isCancelled: salesOrderLine.isCancelled, status: salesOrder.status })
    .from(salesOrderLine)
    .innerJoin(salesOrder, eq(salesOrder.id, salesOrderLine.salesOrderId))
    .where(eq(salesOrderLine.id, lineId))
    .limit(1);
  if (!line) throw new UserError("연결할 발주를 찾을 수 없습니다.");
  if (line.itemId !== itemId) throw new UserError("연결한 발주의 품목이 생산할 품목과 다릅니다.");
  if (line.isCancelled || line.status !== "confirmed") throw new UserError("취소됐거나 종결된 발주에는 연결할 수 없습니다.");
}

// ───────────────────────── 등록 ─────────────────────────

/**
 * 생산계획 등록. 사용 중인 완제품·반제품이고 사용 중 BOM 이 있어야 한다(BOM 이 없으면 자재 소요를 알 수 없다).
 * 자재가 부족해도 등록은 된다 — 부족은 화면이 경고로 보여 주고, 실제 차감은 실적 등록 때 한다.
 */
export async function createWorkOrder(
  tx: Tx,
  args: { actor: Actor; input: CreateWorkOrderInput; today: string; now: Date },
): Promise<{ id: number; woNo: string }> {
  const { actor, input, today, now } = args;
  const [product] = await tx
    .select({ id: item.id, name: item.name, itemType: item.itemType, isActive: item.isActive })
    .from(item)
    .where(eq(item.id, input.itemId))
    .limit(1);
  if (!product) throw new UserError("생산할 품목을 찾을 수 없습니다.");
  if (!product.isActive) throw new UserError("사용 중지된 품목은 생산지시를 만들 수 없습니다.");
  if (product.itemType !== "finished" && product.itemType !== "semi") throw new UserError("완제품·반제품만 생산지시를 만들 수 있습니다.");
  if (input.plannedOn < today) throw new UserError("생산 예정일은 오늘 이후로 입력해 주세요.");

  const explosion = await explodeBom(product.id, input.plannedQty, tx);
  if (!explosion) throw new UserError(`${product.name} 의 BOM 이 없습니다. 재고 화면의 BOM 탭에서 먼저 등록해 주세요.`);
  if (input.salesOrderLineId !== null) await assertLinkableLine(tx, input.salesOrderLineId, product.id);

  const woNo = await nextDocNo(tx, "WO", today);
  const values = {
    woNo,
    itemId: product.id,
    bomId: explosion.bomId,
    plannedQty: toQty(input.plannedQty),
    plannedOn: input.plannedOn,
    status: "planned" as const,
    salesOrderLineId: input.salesOrderLineId,
    note: input.note,
  };
  const [created] = await tx
    .insert(workOrder)
    .values({ ...values, createdBy: actor.id, createdAt: now, updatedAt: now })
    .returning({ id: workOrder.id });
  await writeAudit(tx, { actor, action: "create", entityTable: "work_order", entityId: created.id, after: values });
  return { id: created.id, woNo };
}

// ───────────────────────── 수정 ─────────────────────────

/** 계획 수량·예정일·연결 발주·메모 수정(계획·지시 확정 상태에서만). 바뀐 것이 없으면 저장하지 않는다. */
export async function updateWorkOrder(
  tx: Tx,
  args: { actor: Actor; input: UpdateWorkOrderInput; today: string; now: Date },
): Promise<{ id: number; changed: boolean }> {
  const { actor, input, today, now } = args;
  const row = await lockWorkOrder(tx, input.id);
  if (!row) throw new UserError("생산지시를 찾을 수 없습니다.");
  assertEditable(row, input.version, "수정");

  const before = { plannedQty: row.plannedQty, plannedOn: row.plannedOn, salesOrderLineId: row.salesOrderLineId, note: row.note };
  const after = { plannedQty: toQty(input.plannedQty), plannedOn: input.plannedOn, salesOrderLineId: input.salesOrderLineId, note: input.note };
  const changed =
    before.plannedQty !== after.plannedQty || before.plannedOn !== after.plannedOn || before.salesOrderLineId !== after.salesOrderLineId || before.note !== after.note;
  if (!changed) return { id: row.id, changed: false };

  // 날짜를 옮길 때만 "오늘 이후"를 요구한다(예정일이 지난 지시의 수량·메모는 그대로 고칠 수 있다).
  if (after.plannedOn !== before.plannedOn && after.plannedOn < today) throw new UserError("생산 예정일은 오늘 이후로 입력해 주세요.");
  if (after.salesOrderLineId !== null && after.salesOrderLineId !== before.salesOrderLineId) await assertLinkableLine(tx, after.salesOrderLineId, row.itemId);

  await tx
    .update(workOrder)
    .set({ ...after, updatedAt: nextRowVersion(row.updatedAt, now) })
    .where(eq(workOrder.id, row.id));
  await writeAudit(tx, { actor, action: "update", entityTable: "work_order", entityId: row.id, before, after });
  return { id: row.id, changed: true };
}

// ───────────────────────── 지시 확정 ─────────────────────────

/** 계획(planned) → 지시 확정(released). 현장에 내려가는 지시가 된다. 생산예정 수량은 달라지지 않는다. */
export async function releaseWorkOrder(tx: Tx, args: { actor: Actor; input: ReleaseWorkOrderInput; now: Date }): Promise<{ id: number; woNo: string }> {
  const { actor, input, now } = args;
  const row = await lockWorkOrder(tx, input.id);
  if (!row) throw new UserError("생산지시를 찾을 수 없습니다.");
  if (row.status === "released") throw new UserError("이미 확정된 생산지시입니다.");
  assertEditable(row, input.version, "확정");

  await tx
    .update(workOrder)
    .set({ status: "released", updatedAt: nextRowVersion(row.updatedAt, now) })
    .where(and(eq(workOrder.id, row.id), eq(workOrder.status, "planned")));
  await writeAudit(tx, { actor, action: "status", entityTable: "work_order", entityId: row.id, before: { status: row.status }, after: { status: "released" } });
  return { id: row.id, woNo: row.woNo };
}

// ───────────────────────── 취소 ─────────────────────────

/**
 * 생산지시 취소(사유 필수). 취소한 지시는 생산예정에서 빠지므로 그만큼 필요수량이 되살아난다. 취소 사유는 `work_order.cancel_reason`과 감사 로그에 남는다.
 *
 * - 계획·지시 확정 상태는 언제든 취소할 수 있다.
 * - 작업 중(in_progress)인 지시는 **실적이 한 건도 없을 때만** 취소할 수 있다(패드에서 잘못 시작한 지시를 닫는 길).
 *   실적이 있으면 자재가 이미 나갔고 LOT 이 생겼으므로 취소하지 못하고 완료로만 닫는다.
 */
export async function cancelWorkOrder(tx: Tx, args: { actor: Actor; input: CancelWorkOrderInput; now: Date }): Promise<{ id: number; woNo: string }> {
  const { actor, input, now } = args;
  const row = await lockWorkOrder(tx, input.id);
  if (!row) throw new UserError("생산지시를 찾을 수 없습니다.");
  if (row.status === "cancelled") throw new UserError("이미 취소된 생산지시입니다.");
  if (row.status === "in_progress") {
    const recorded = await tx.select({ id: productionResult.id }).from(productionResult).where(and(eq(productionResult.workOrderId, row.id), isNull(productionResult.cancelledAt))).limit(1);
    if (recorded.length > 0) throw new UserError("실적이 등록된 생산지시는 취소할 수 없습니다. 현장에서 완료 처리해 주세요.");
    if (row.updatedAt.getTime() !== input.version) throw new UserError(STALE_MESSAGE);
  } else {
    assertEditable(row, input.version, "취소");
  }

  // 작업 중에 취소하면 시작 때 연 작업 구간(끝·분이 모두 빈 행)을 닫는다. 열린 채 남으면 취소된 지시가 계속 "작업 중인 사람"을 가진다.
  // 분은 경과 시간(최소 1분 — CHECK work_minutes > 0), 끝 시각은 시작보다 늦을 때만 적는다(완료 처리와 같은 규칙).
  const closedWorkers: { employeeId: number; minutes: number }[] = [];
  if (row.status === "in_progress") {
    const open = await tx
      .select({ id: productionWorker.id, employeeId: productionWorker.employeeId, startedAt: productionWorker.startedAt })
      .from(productionWorker)
      .where(and(eq(productionWorker.workOrderId, row.id), isNull(productionWorker.endedAt), isNull(productionWorker.workMinutes)))
      .orderBy(asc(productionWorker.id));
    for (const w of open) {
      const elapsedMs = w.startedAt ? now.getTime() - w.startedAt.getTime() : 0;
      const minutes = Math.max(1, Math.round(elapsedMs / 60_000));
      const endedAt = w.startedAt && now.getTime() > w.startedAt.getTime() ? now : null;
      await tx.update(productionWorker).set({ workMinutes: minutes, endedAt }).where(eq(productionWorker.id, w.id));
      closedWorkers.push({ employeeId: w.employeeId, minutes });
    }
  }

  await tx
    .update(workOrder)
    .set({ status: "cancelled", cancelledAt: now, cancelReason: input.reason, updatedAt: nextRowVersion(row.updatedAt, now) })
    .where(eq(workOrder.id, row.id));
  await writeAudit(tx, {
    actor,
    action: "status",
    entityTable: "work_order",
    entityId: row.id,
    before: { status: row.status },
    after: closedWorkers.length > 0 ? { status: "cancelled", closedWorkers } : { status: "cancelled" },
    reason: input.reason,
  });
  return { id: row.id, woNo: row.woNo };
}
