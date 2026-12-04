import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { bomLine, employee, item, lot, materialConsumption, productionResult, productionWorker, qcCheck, qcRecord, warehouse, workOrder, type WorkOrderStatus } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import type { Tx } from "@/lib/db";
import { dec, toAmount, toQty } from "@/lib/decimal";
import { UserError } from "@/lib/errors";
import { setSetting } from "@/lib/settings";
import { LOT_STATUS_LABELS } from "@/modules/inventory/labels";
import { isExpiredOn } from "@/modules/inventory/scan";
import { changeLotStatus, createLot, lockItems, postMovement, setLotUnitCost, type MovementLine } from "@/modules/inventory/service";
import { WORK_ORDER_STATUS_LABELS } from "./labels";
import { getLaborRate } from "./queries";
import { judgeQc, LABOR_RATE_KEY } from "./result-labels";
import type { ProductionResultInput, QcCheckInput, QcEntryInput, WorkMinutesInput } from "./result-validators";

/**
 * 생산 실적·품질·완료의 쓰기 로직(M7).
 *
 * - 실적 1건 등록(`registerProductionResult`) = 한 트랜잭션에서 자재 출고(−, material_consumption 줄마다)와 완제품 입고(+).
 *   원장은 `postMovement` 한 번의 호출로만 쓴다. 지시 "완료"(`completeWorkOrder`)는 상태 전이·작업시간·원가 확정만 하고 원장을 쓰지 않는다
 *   (자재를 완료 때 다시 빼면 이중 차감이다 — critique-integrity B1).
 * - 생산 LOT 은 (생산지시, 제조일자)당 1개다. 같은 날의 추가 실적은 같은 LOT 에 쌓인다. 완료 전까지 격리(quarantine)라 가용재고가 아니다.
 *   완료 때 그 지시에 미해결 부적합(qc_record: is_pass = false, verified_at 없음)이 있으면 보류(hold), 없으면 출고 가능(released).
 * - 투입 LOT 은 출고 가능(released)이고 만료되지 않은 것만 받는다. BOM 에 없는 자재는 사유가 있어야 한다(B5).
 *
 * **잠금 순서(바꾸지 않는다): work_order(FOR UPDATE) → 품목(lockItems, 제품과 모든 투입 품목을 한 번에) → LOT.**
 * 완료가 부르는 `changeLotStatus` 가 품목 → LOT 순서라, 지시와 품목을 반대로 잡는 함수가 생기면 교착한다.
 * 패드 재전송 멱등은 호출하는 쪽(패드 액션)이 `withPadRequest` 로 감싼다.
 */
type Actor = { id: number; actingEmployeeId?: number | null };

function nextRowVersion(previous: Date, now: Date): Date {
  return now.getTime() > previous.getTime() ? now : new Date(previous.getTime() + 1);
}

async function lockWorkOrder(tx: Tx, id: number) {
  const [row] = await tx
    .select({
      id: workOrder.id,
      woNo: workOrder.woNo,
      itemId: workOrder.itemId,
      bomId: workOrder.bomId,
      plannedQty: workOrder.plannedQty,
      status: workOrder.status,
      startedAt: workOrder.startedAt,
      updatedAt: workOrder.updatedAt,
    })
    .from(workOrder)
    .where(eq(workOrder.id, id))
    .for("update")
    .limit(1);
  if (!row) throw new UserError("생산지시를 찾을 수 없습니다.");
  return row;
}

function assertInProgress(row: { status: WorkOrderStatus }, verb: string): void {
  if (row.status === "in_progress") return;
  if (row.status === "released") throw new UserError(`작업을 시작한 뒤에 ${verb}할 수 있습니다.`);
  throw new UserError(`${WORK_ORDER_STATUS_LABELS[row.status]} 상태의 생산지시는 ${verb}할 수 없습니다.`);
}

// ───────────────────────── 작업 시작 ─────────────────────────

export type StartWorkOrderResult = { id: number; woNo: string; started: boolean; workerIds: number[] };

/**
 * 작업 시작: 지시 확정(released) → 작업 중(in_progress). 작업자마다 작업시간 구간(production_worker.started_at)을 연다.
 * 이미 작업 중인 지시에 부르면 상태는 그대로 두고 아직 구간이 없는 작업자만 더한다(중간에 합류한 작업자).
 * 작업자는 재직 중인 현장 작업자여야 한다. 패드는 PIN 으로 확인된 작업자를 맨 앞에 넣어 부른다.
 */
export async function startWorkOrder(
  tx: Tx,
  args: { actor: Actor; workOrderId: number; workerEmployeeIds: readonly number[]; now: Date },
): Promise<StartWorkOrderResult> {
  const { actor, now } = args;
  const row = await lockWorkOrder(tx, args.workOrderId);
  if (row.status === "planned") throw new UserError("아직 확정되지 않은 계획입니다. 사무실에서 지시 확정을 한 뒤 시작할 수 있습니다.");
  if (row.status !== "released" && row.status !== "in_progress") {
    throw new UserError(`${WORK_ORDER_STATUS_LABELS[row.status]} 상태의 생산지시는 시작할 수 없습니다.`);
  }
  const workerIds = [...new Set(args.workerEmployeeIds)];
  if (workerIds.length === 0) throw new UserError("작업자를 한 명 이상 골라 주세요.");
  const workers = await tx
    .select({ id: employee.id, name: employee.name, status: employee.status, isFieldWorker: employee.isFieldWorker })
    .from(employee)
    .where(inArray(employee.id, workerIds));
  if (workers.length !== workerIds.length) throw new UserError("작업자를 찾을 수 없습니다.");
  for (const w of workers) {
    if (w.status !== "active" || !w.isFieldWorker) throw new UserError(`${w.name} 은(는) 지금 현장 작업자로 지정돼 있지 않습니다.`);
  }

  const started = row.status === "released";
  if (started) {
    await tx
      .update(workOrder)
      .set({ status: "in_progress", startedAt: now, updatedAt: nextRowVersion(row.updatedAt, now) })
      .where(eq(workOrder.id, row.id));
  }
  // 이미 이 지시에 이름이 올라 있는 작업자는 다시 넣지 않는다(구간이 열려 있든 닫혔든).
  const existing = await tx.select({ employeeId: productionWorker.employeeId }).from(productionWorker).where(eq(productionWorker.workOrderId, row.id));
  const known = new Set(existing.map((e) => e.employeeId));
  const added = workerIds.filter((id) => !known.has(id));
  if (added.length > 0) {
    await tx.insert(productionWorker).values(added.map((employeeId) => ({ workOrderId: row.id, employeeId, startedAt: now, createdAt: now })));
  }
  if (started || added.length > 0) {
    await writeAudit(tx, {
      actor,
      action: started ? "status" : "update",
      entityTable: "work_order",
      entityId: row.id,
      before: { status: row.status },
      after: { status: "in_progress", startedAt: started ? now : row.startedAt, addedWorkerIds: added },
    });
  }
  return { id: row.id, woNo: row.woNo, started, workerIds: added };
}

// ───────────────────────── 실적 등록 ─────────────────────────

export type RegisteredResult = {
  resultId: number;
  woNo: string;
  /** 양품이 0 이면 LOT 이 없다 */
  lotId: number | null;
  lotNo: string | null;
  labelBarcode: string | null;
  goodQty: string;
  defectQty: string;
  lossQty: string;
  consumptionIds: number[];
};

/**
 * 생산 실적 1건 등록. **한 트랜잭션에서** production_result 1행 + material_consumption 줄들 + 원장(자재 − / 양품 +).
 * 어느 한 곳이라도 실패하면(예: 둘째 자재의 재고 부족) 호출한 트랜잭션이 통째로 되돌아가 실적·투입·LOT·원장이 모두 남지 않는다.
 *
 * 순서
 *  1. 지시 잠금, "작업 중" 확인.
 *  2. 투입 LOT 의 품목을 알아낸 뒤 제품과 모든 투입 품목을 `lockItems` 로 한 번에 잠근다(LOT INSERT 보다 먼저).
 *  3. (새 문장) 투입 LOT 을 다시 읽어 검사: 출고 가능 상태, 미만료(소비기한 당일까지 허용), 이 지시의 제품이 아닐 것, BOM 에 없으면 사유.
 *  4. 양품이 있으면 (지시, 제조일자 = today)의 LOT 을 찾고 없으면 격리 상태로 만든다.
 *  5. 실적·투입 행 INSERT → `postMovement` 한 번에 전 줄(투입 줄의 ref = material_consumption.id, 입고 줄의 ref = production_result.id).
 *
 * 양품 0(전량 불량·로스)이면 LOT·창고·입고 줄이 없다. 자재를 넣지 않은 실적(추가 양품만 기록)도 받는다.
 */
export async function registerProductionResult(
  tx: Tx,
  args: { actor: Actor; input: ProductionResultInput; today: string; now: Date },
): Promise<RegisteredResult> {
  const { actor, input, today, now } = args;
  const order = await lockWorkOrder(tx, input.workOrderId);
  assertInProgress(order, "실적을 입력");

  const good = dec(input.goodQty);
  const defect = dec(input.defectQty);
  const loss = dec(input.lossQty);
  if (good.lt(0) || defect.lt(0) || loss.lt(0)) throw new UserError("수량은 0 이상이어야 합니다.");
  if (good.plus(defect).plus(loss).lte(0)) throw new UserError("양품·불량·로스 가운데 하나는 0 보다 커야 합니다.");
  const defectReason = input.defectReason?.trim() || null;
  const lossReason = input.lossReason?.trim() || null;
  if (defect.gt(0) && defectReason === null) throw new UserError("불량 사유를 골라 주세요.");
  if (loss.gt(0) && lossReason === null) throw new UserError("로스 사유를 골라 주세요.");

  // 같은 (LOT, 창고)가 두 줄로 오면 합친다(실적 안에서 (LOT, 창고)당 1행).
  const merged = new Map<string, { lotId: number; warehouseId: number; qty: ReturnType<typeof dec> }>();
  for (const line of input.consumptions) {
    const qty = dec(line.qty);
    if (qty.lte(0)) throw new UserError("투입 수량은 0 보다 커야 합니다.");
    const key = `${line.lotId}:${line.warehouseId}`;
    const prev = merged.get(key);
    merged.set(key, { lotId: line.lotId, warehouseId: line.warehouseId, qty: prev ? prev.qty.plus(qty) : qty });
  }
  const consumptions = [...merged.values()];
  const lotIds = [...new Set(consumptions.map((c) => c.lotId))];

  // 2. 품목 잠금. LOT 의 품목은 바뀌지 않으므로 잠금 전에 읽어도 된다.
  const preview = lotIds.length === 0 ? [] : await tx.select({ id: lot.id, itemId: lot.itemId }).from(lot).where(inArray(lot.id, lotIds));
  if (preview.length !== lotIds.length) throw new UserError("투입 LOT 을 찾을 수 없습니다.");
  const items = await lockItems(tx, [order.itemId, ...preview.map((p) => p.itemId)]);

  // 3. 투입 LOT 검사(잠금 뒤의 새 문장)
  const lots = lotIds.length === 0 ? [] : await tx.select({ id: lot.id, itemId: lot.itemId, lotNo: lot.lotNo, status: lot.status, expiresOn: lot.expiresOn }).from(lot).where(inArray(lot.id, lotIds));
  const lotById = new Map(lots.map((l) => [l.id, l]));
  const bomItems = new Set((await tx.select({ itemId: bomLine.componentItemId }).from(bomLine).where(eq(bomLine.bomId, order.bomId))).map((b) => b.itemId));
  const offBom = new Set<number>();
  for (const c of consumptions) {
    const l = lotById.get(c.lotId);
    if (!l) throw new UserError("투입 LOT 을 찾을 수 없습니다.");
    if (l.itemId === order.itemId) throw new UserError(`LOT ${l.lotNo} 은 이 지시가 만드는 품목입니다. 자재로 투입할 수 없습니다.`);
    if (l.status !== "released") throw new UserError(`LOT ${l.lotNo} 은 ${LOT_STATUS_LABELS[l.status]} 상태라 투입할 수 없습니다.`);
    if (isExpiredOn(l.expiresOn, today)) throw new UserError(`LOT ${l.lotNo} 은 소비기한(${l.expiresOn})이 지나 투입할 수 없습니다.`);
    if (!bomItems.has(l.itemId)) offBom.add(l.itemId);
  }
  const offBomReason = input.offBomReason?.trim() || null;
  if (offBom.size > 0 && offBomReason === null) {
    const names = [...offBom].map((id) => items.get(id)?.name ?? "").join(", ");
    throw new UserError(`BOM 에 없는 자재입니다: ${names}. 투입 사유를 골라 주세요.`);
  }

  // 4. 양품을 받을 창고와 LOT
  let outLot: { id: number; lotNo: string; labelBarcode: string | null } | null = null;
  let warehouseId: number | null = null;
  if (good.gt(0)) {
    if (input.warehouseId === null) throw new UserError("양품을 넣을 창고를 골라 주세요.");
    const [wh] = await tx.select({ id: warehouse.id, name: warehouse.name, isActive: warehouse.isActive }).from(warehouse).where(eq(warehouse.id, input.warehouseId)).limit(1);
    if (!wh) throw new UserError("창고를 찾을 수 없습니다.");
    if (!wh.isActive) throw new UserError(`${wh.name} 은(는) 사용 중지된 창고입니다.`);
    warehouseId = wh.id;
    const [existing] = await tx
      .select({ id: lot.id, lotNo: lot.lotNo, labelBarcode: lot.labelBarcode })
      .from(lot)
      .where(and(eq(lot.workOrderId, order.id), eq(lot.manufacturedOn, today)))
      .limit(1);
    outLot =
      existing ??
      (await createLot(tx, {
        actor,
        input: { itemId: order.itemId, manufacturedOn: today, status: "quarantine", origin: "production", workOrderId: order.id },
        today,
        now,
      }));
  }

  // 5. 실적·투입 행 → 원장
  const note = offBom.size > 0 ? `BOM 외 자재 투입 사유: ${offBomReason}` : null;
  const [result] = await tx
    .insert(productionResult)
    .values({
      workOrderId: order.id,
      lotId: outLot?.id ?? null,
      warehouseId,
      goodQty: toQty(good),
      defectQty: toQty(defect),
      lossQty: toQty(loss),
      defectReason: defect.gt(0) ? defectReason : null,
      lossReason: loss.gt(0) ? lossReason : null,
      manufacturedOn: today,
      recordedByEmployeeId: actor.actingEmployeeId ?? null,
      note,
      createdBy: actor.id,
      recordedAt: now,
      createdAt: now,
    })
    .returning({ id: productionResult.id });

  const consumptionRows =
    consumptions.length === 0
      ? []
      : await tx
          .insert(materialConsumption)
          .values(consumptions.map((c) => ({ productionResultId: result.id, itemId: lotById.get(c.lotId)!.itemId, lotId: c.lotId, warehouseId: c.warehouseId, qty: toQty(c.qty), createdAt: now })))
          .returning({ id: materialConsumption.id, lotId: materialConsumption.lotId, warehouseId: materialConsumption.warehouseId });
  const consumptionId = new Map(consumptionRows.map((r) => [`${r.lotId}:${r.warehouseId}`, r.id]));

  const movements: MovementLine[] = consumptions.map((c) => ({
    itemId: lotById.get(c.lotId)!.itemId,
    lotId: c.lotId,
    warehouseId: c.warehouseId,
    qty: toQty(c.qty.times(-1)),
    moveType: "production_issue",
    ref: { table: "material_consumption", id: consumptionId.get(`${c.lotId}:${c.warehouseId}`)! },
  }));
  if (outLot && warehouseId !== null) {
    movements.push({ itemId: order.itemId, lotId: outLot.id, warehouseId, qty: toQty(good), moveType: "production_receipt", ref: { table: "production_result", id: result.id } });
  }
  // 양품 0 이고 자재도 넣지 않았으면(불량·로스만 기록) 움직일 재고가 없다.
  if (movements.length > 0) {
    const posted = await postMovement(tx, { actor, lines: movements, movedAt: now });
    // 방금 만든 행의 ref 이므로 재전송으로 돌아올 수 없다.
    if (posted.some((p) => p.replayed)) throw new Error(`production_result ${result.id} 의 원장 줄이 이미 기록돼 있습니다.`);
  }

  const out: RegisteredResult = {
    resultId: result.id,
    woNo: order.woNo,
    lotId: outLot?.id ?? null,
    lotNo: outLot?.lotNo ?? null,
    labelBarcode: outLot?.labelBarcode ?? null,
    goodQty: toQty(good),
    defectQty: toQty(defect),
    lossQty: toQty(loss),
    consumptionIds: consumptionRows.map((r) => r.id),
  };
  await writeAudit(tx, {
    actor,
    action: "create",
    entityTable: "production_result",
    entityId: result.id,
    after: {
      ...out,
      workOrderId: order.id,
      warehouseId,
      defectReason,
      lossReason,
      manufacturedOn: today,
      consumptions: consumptions.map((c) => ({ itemId: lotById.get(c.lotId)!.itemId, lotId: c.lotId, warehouseId: c.warehouseId, qty: toQty(c.qty) })),
      offBomItemIds: [...offBom],
    },
    reason: offBom.size > 0 ? offBomReason : null,
  });
  return out;
}

// ───────────────────────── 실적 취소 ─────────────────────────

/**
 * 생산 실적 취소(2026-12-04, 사유 필수). **작업 중인 지시에서만** 한다 — 이 단계의 생산 LOT 은 격리라 출고·투입되지 않아 잔고가 남아 있다.
 * 완료된 지시의 실적은 지금처럼 재고 조정으로 바로잡는다(지시를 다시 열지 않는다).
 * 원장은 추가 전용이라 등록 때의 줄은 그대로 두고 ref 없는 조정으로 되돌린다: 생산 LOT 에서 양품만큼 −, 투입 자재는 원 LOT·원 창고로 +.
 * 실적 행에는 취소 시각·사람·사유를 적고, 취소된 실적은 합계·진행률·원가·지시 취소 조건에 넣지 않는다.
 * 잠금 순서는 등록과 같다(지시 → 품목). 생산 LOT 을 다른 창고로 옮겼거나 잔고가 모자라면 postMovement 가 거부한다.
 */
export async function cancelProductionResult(
  tx: Tx,
  args: { actor: Actor; resultId: number; reason: string; now: Date },
): Promise<{ resultId: number; woNo: string }> {
  const { actor, now } = args;
  const reason = args.reason.trim();
  if (reason === "") throw new UserError("취소 사유를 적어 주세요.");
  const [head] = await tx.select({ workOrderId: productionResult.workOrderId }).from(productionResult).where(eq(productionResult.id, args.resultId)).limit(1);
  if (!head) throw new UserError("실적을 찾을 수 없습니다.");
  const order = await lockWorkOrder(tx, head.workOrderId);
  // 지시를 잠근 뒤 새 문장으로 다시 읽는다(같은 실적의 동시 취소는 지시 잠금에서 줄을 선다).
  const [result] = await tx.select().from(productionResult).where(eq(productionResult.id, args.resultId)).limit(1);
  if (result.cancelledAt !== null) throw new UserError("이미 취소된 실적입니다.");
  if (order.status !== "in_progress") {
    throw new UserError(`${WORK_ORDER_STATUS_LABELS[order.status]} 상태의 생산지시라 실적을 취소할 수 없습니다. 재고가 틀렸으면 재고 조정으로 바로잡아 주세요.`);
  }
  const consumed = await tx
    .select({ itemId: materialConsumption.itemId, lotId: materialConsumption.lotId, warehouseId: materialConsumption.warehouseId, qty: materialConsumption.qty })
    .from(materialConsumption)
    .where(eq(materialConsumption.productionResultId, result.id))
    .orderBy(asc(materialConsumption.id));
  await lockItems(tx, [order.itemId, ...consumed.map((c) => c.itemId)]);

  const label = `생산 실적 취소 ${order.woNo}: ${reason}`;
  const movements: MovementLine[] = consumed.map((c) => ({ itemId: c.itemId, lotId: c.lotId, warehouseId: c.warehouseId, qty: toQty(c.qty), moveType: "adjust", reason: label }));
  if (dec(result.goodQty).gt(0) && result.lotId !== null && result.warehouseId !== null) {
    movements.push({ itemId: order.itemId, lotId: result.lotId, warehouseId: result.warehouseId, qty: toQty(dec(result.goodQty).times(-1)), moveType: "adjust", reason: label });
  }
  if (movements.length > 0) {
    try {
      await postMovement(tx, { actor, lines: movements, movedAt: now });
    } catch (error) {
      if (error instanceof UserError) throw new UserError(`실적을 되돌릴 수 없습니다. ${error.message} (생산 LOT 을 다른 창고로 옮겼으면 먼저 원래 창고로 옮겨 주세요.)`);
      throw error;
    }
  }
  await tx.update(productionResult).set({ cancelledAt: now, cancelledBy: actor.id, cancelReason: reason }).where(eq(productionResult.id, result.id));
  await tx.update(workOrder).set({ updatedAt: nextRowVersion(order.updatedAt, now) }).where(eq(workOrder.id, order.id));
  await writeAudit(tx, {
    actor,
    action: "status",
    entityTable: "production_result",
    entityId: result.id,
    before: { cancelledAt: null },
    after: { cancelledAt: now, workOrderId: order.id, goodQty: result.goodQty, defectQty: result.defectQty, lossQty: result.lossQty, lotId: result.lotId, warehouseId: result.warehouseId, consumptions: consumed },
    reason,
  });
  return { resultId: result.id, woNo: order.woNo };
}

// ───────────────────────── 품질 점검 기록 ─────────────────────────

export type RecordedQc = { recorded: number; failed: number; failedLabels: string[] };

/**
 * 품질 점검 기록(작업 중인 지시에만). 적합 여부는 여기서 판정해 저장한다(`judgeQc`).
 * 같은 항목을 다시 기록하면 행이 하나 더 쌓인다(고쳐 쓰지 않는다). 부적합 기록은 부서장이 확인할 때까지 "미해결"이고,
 * 미해결 부적합이 남은 채 지시를 완료하면 생산 LOT 이 보류된다.
 */
export async function recordQcChecks(
  tx: Tx,
  args: { actor: Actor; workOrderId: number; entries: readonly QcEntryInput[]; now: Date },
): Promise<RecordedQc> {
  const { actor, now } = args;
  const order = await lockWorkOrder(tx, args.workOrderId);
  assertInProgress(order, "품질 점검을 기록");
  if (args.entries.length === 0) throw new UserError("기록할 점검 항목이 없습니다.");
  const checkIds = [...new Set(args.entries.map((e) => e.qcCheckId))];
  if (checkIds.length !== args.entries.length) throw new UserError("같은 점검 항목이 두 번 들어 있습니다.");
  const checks = await tx.select().from(qcCheck).where(inArray(qcCheck.id, checkIds));
  const checkById = new Map(checks.map((c) => [c.id, c]));

  const values = args.entries.map((entry) => {
    const check = checkById.get(entry.qcCheckId);
    if (!check || !check.isActive) throw new UserError("사용하지 않는 점검 항목입니다. 화면을 새로 고쳐 주세요.");
    if (check.itemId !== null && check.itemId !== order.itemId) throw new UserError(`${check.label} 은(는) 이 품목의 점검 항목이 아닙니다.`);
    const judged = judgeQc(check, entry.value);
    if (!judged.ok) throw new UserError(`${check.label}: ${judged.error}`);
    return { check, value: judged.value, isPass: judged.isPass };
  });
  const rows = await tx
    .insert(qcRecord)
    .values(values.map((v) => ({ qcCheckId: v.check.id, workOrderId: order.id, value: v.value, isPass: v.isPass, recordedByEmployeeId: actor.actingEmployeeId ?? null, createdBy: actor.id, recordedAt: now, createdAt: now })))
    .returning({ id: qcRecord.id });
  const failed = values.filter((v) => !v.isPass);
  await writeAudit(tx, {
    actor,
    action: "create",
    entityTable: "qc_record",
    entityId: rows[0].id,
    after: values.map((v, i) => ({ id: rows[i].id, workOrderId: order.id, qcCheckId: v.check.id, label: v.check.label, value: v.value, isPass: v.isPass })),
  });
  return { recorded: rows.length, failed: failed.length, failedLabels: failed.map((f) => f.check.label) };
}

/**
 * 품질 기록 확인(부서장, qc.verify). 부적합 기록은 조치 메모가 있어야 확인된다(DB CHECK 도 같은 규칙).
 * 확인하면 그 기록은 더는 "미해결"이 아니다. LOT 의 보류 해제는 여기서 하지 않는다 — 재고 화면의 LOT 패널에서 사유를 넣고 한다.
 */
export async function verifyQcRecord(tx: Tx, args: { actor: Actor; id: number; actionNote: string | null; now: Date }): Promise<{ id: number; isPass: boolean }> {
  const { actor, now } = args;
  const [before] = await tx.select().from(qcRecord).where(eq(qcRecord.id, args.id)).for("update").limit(1);
  if (!before) throw new UserError("품질 기록을 찾을 수 없습니다.");
  if (before.verifiedAt !== null) throw new UserError("이미 확인한 기록입니다.");
  const actionNote = args.actionNote?.trim() || null;
  if (!before.isPass && actionNote === null) throw new UserError("부적합 기록은 조치 내용을 적어야 확인할 수 있습니다.");
  await tx.update(qcRecord).set({ verifiedBy: actor.id, verifiedAt: now, actionNote }).where(eq(qcRecord.id, before.id));
  await writeAudit(tx, {
    actor,
    action: "verify",
    entityTable: "qc_record",
    entityId: before.id,
    before: { verifiedAt: null, actionNote: before.actionNote },
    after: { verifiedBy: actor.id, verifiedAt: now, actionNote, isPass: before.isPass, workOrderId: before.workOrderId, lotId: before.lotId },
    reason: actionNote,
  });
  return { id: before.id, isPass: before.isPass };
}

// ───────────────────────── 지시 완료 ─────────────────────────

export type CompletedWorkOrder = {
  id: number;
  woNo: string;
  goodQty: string;
  laborMinutes: number;
  /** 생산 LOT 과 완료 뒤 상태. 양품이 0 이면 빈 목록 */
  lots: { lotId: number; lotNo: string; status: string }[];
  /** 완료 시점의 미해결 부적합 건수(0 보다 크면 LOT 이 보류된다) */
  openNonconformances: number;
};

/**
 * 생산지시 완료: 상태 전이 + 작업시간 확정 + 원가 확정 + 생산 LOT 의 격리 해제(또는 보류). **원장은 쓰지 않는다.**
 *
 * - 실적이 한 건도 없으면 완료할 수 없다(패드 필수 흐름: 시작 → 수량 입력 → 완료).
 * - 이 품목에 적용되는 **필수 점검 항목**(사용 중, is_required)마다 이 지시의 기록이 하나 이상 있어야 한다.
 * - 작업시간: 열려 있는 구간을 닫는다. 분 = 넘겨받은 값(작업자가 고친 값) 또는 시작 시각부터 지금까지(1분 미만은 1분).
 * - 원가 = (Σ 투입 수량 × 투입 LOT 단가 + 작업 분 × 표준 가공비 단가 ÷ 60) ÷ 양품 합계. 단가가 없는 투입 LOT(패드 입고 등)은 0 원으로
 *   계산하고 감사 로그의 `uncostedLotIds` 에 남긴다. 양품 합계가 0 이면 단위원가는 비우고 LOT 도 없다(원가는 전액 손실).
 * - LOT: 격리 상태인 이 지시의 LOT 만 바꾼다(사람이 이미 보류·부적합으로 바꾼 LOT 은 그대로 둔다).
 *   미해결 부적합이 있으면 보류, 없으면 출고 가능. 단위원가를 lot.unit_cost 에 적는다.
 */
export async function completeWorkOrder(
  tx: Tx,
  args: { actor: Actor; workOrderId: number; workMinutes?: readonly WorkMinutesInput[]; now: Date },
): Promise<CompletedWorkOrder> {
  const { actor, now } = args;
  const order = await lockWorkOrder(tx, args.workOrderId);
  assertInProgress(order, "완료");

  const results = await tx
    .select({ goodQty: productionResult.goodQty })
    .from(productionResult)
    .where(and(eq(productionResult.workOrderId, order.id), isNull(productionResult.cancelledAt)));
  if (results.length === 0) throw new UserError("실적을 먼저 입력해 주세요. 수량을 한 번도 입력하지 않은 지시는 완료할 수 없습니다.");
  const goodTotal = results.reduce((acc, r) => acc.plus(r.goodQty), dec(0));

  // 필수 점검 항목
  const required = await tx
    .select({ id: qcCheck.id, label: qcCheck.label })
    .from(qcCheck)
    .where(and(eq(qcCheck.isActive, true), eq(qcCheck.isRequired, true), or(isNull(qcCheck.itemId), eq(qcCheck.itemId, order.itemId))))
    .orderBy(asc(qcCheck.sortOrder), asc(qcCheck.id));
  if (required.length > 0) {
    const done = new Set(
      (await tx.selectDistinct({ qcCheckId: qcRecord.qcCheckId }).from(qcRecord).where(eq(qcRecord.workOrderId, order.id))).map((r) => r.qcCheckId),
    );
    const missing = required.filter((r) => !done.has(r.id));
    if (missing.length > 0) throw new UserError(`필수 품질 점검을 먼저 기록해 주세요: ${missing.map((m) => m.label).join(", ")}`);
  }

  // 작업시간 확정
  const workers = await tx.select().from(productionWorker).where(eq(productionWorker.workOrderId, order.id)).orderBy(asc(productionWorker.id));
  const override = new Map((args.workMinutes ?? []).map((w) => [w.employeeId, w.minutes]));
  for (const employeeId of override.keys()) {
    if (!workers.some((w) => w.employeeId === employeeId)) throw new UserError("이 지시의 작업자가 아닌 사람의 작업시간이 들어 있습니다.");
  }
  let laborMinutes = 0;
  const closed: { employeeId: number; minutes: number }[] = [];
  for (const w of workers) {
    let minutes = w.workMinutes;
    if (minutes === null) {
      const elapsedMs = w.startedAt ? now.getTime() - w.startedAt.getTime() : 0;
      minutes = override.get(w.employeeId) ?? Math.max(1, Math.round(elapsedMs / 60_000));
      // ended_at 은 started_at 보다 늦어야 한다(CHECK). 시계가 멈춰 있으면(E2E) 분만 적고 끝 시각은 비운다.
      const endedAt = w.startedAt && now.getTime() > w.startedAt.getTime() ? now : null;
      await tx.update(productionWorker).set({ workMinutes: minutes, endedAt }).where(eq(productionWorker.id, w.id));
      closed.push({ employeeId: w.employeeId, minutes });
    }
    laborMinutes += minutes;
  }

  // 원가
  const consumed = await tx
    .select({ lotId: materialConsumption.lotId, qty: materialConsumption.qty, unitCost: lot.unitCost })
    .from(materialConsumption)
    .innerJoin(productionResult, eq(productionResult.id, materialConsumption.productionResultId))
    .innerJoin(lot, eq(lot.id, materialConsumption.lotId))
    .where(and(eq(productionResult.workOrderId, order.id), isNull(productionResult.cancelledAt)));
  const materialCost = consumed.reduce((acc, c) => acc.plus(dec(c.qty).times(c.unitCost ?? "0")), dec(0));
  const uncostedLotIds = [...new Set(consumed.filter((c) => c.unitCost === null).map((c) => c.lotId))];
  const laborRate = await getLaborRate(tx);
  const laborCost = dec(laborRate).times(laborMinutes).div(60);
  const unitCost = goodTotal.gt(0) ? toAmount(dec(toAmount(materialCost)).plus(toAmount(laborCost)).div(goodTotal)) : null;

  // 생산 LOT: 품목 → LOT 순서(changeLotStatus 가 같은 순서로 잠근다)
  await lockItems(tx, [order.itemId]);
  const lots = await tx.select({ id: lot.id, lotNo: lot.lotNo, status: lot.status, unitCost: lot.unitCost }).from(lot).where(eq(lot.workOrderId, order.id)).orderBy(asc(lot.id));
  const lotIds = lots.map((l) => l.id);
  const [{ n: openNonconformances }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(qcRecord)
    .where(and(eq(qcRecord.isPass, false), isNull(qcRecord.verifiedAt), or(eq(qcRecord.workOrderId, order.id), lotIds.length > 0 ? inArray(qcRecord.lotId, lotIds) : undefined)));
  const target = openNonconformances > 0 ? ("hold" as const) : ("released" as const);
  const lotResults: CompletedWorkOrder["lots"] = [];
  for (const l of lots) {
    let status: string = l.status;
    if (l.status === "quarantine") {
      await changeLotStatus(tx, {
        actor,
        lotId: l.id,
        status: target,
        reason: target === "hold" ? `생산지시 ${order.woNo} 완료: 미해결 품질 부적합 ${openNonconformances}건` : `생산지시 ${order.woNo} 완료`,
        now,
        completingWorkOrderId: order.id,
      });
      status = target;
    }
    await setLotUnitCost(tx, { actor, lotId: l.id, unitCost, reason: `생산지시 ${order.woNo} 원가 확정`, now });
    lotResults.push({ lotId: l.id, lotNo: l.lotNo, status });
  }

  const costs = { materialCost: toAmount(materialCost), laborMinutes, laborCost: toAmount(laborCost), unitCost };
  await tx
    .update(workOrder)
    .set({ status: "completed", completedAt: now, ...costs, updatedAt: nextRowVersion(order.updatedAt, now) })
    .where(eq(workOrder.id, order.id));
  await writeAudit(tx, {
    actor,
    action: "status",
    entityTable: "work_order",
    entityId: order.id,
    before: { status: order.status },
    after: { status: "completed", completedAt: now, ...costs, laborRate, goodQty: toQty(goodTotal), closedWorkers: closed, lots: lotResults, openNonconformances, uncostedLotIds },
  });
  return { id: order.id, woNo: order.woNo, goodQty: toQty(goodTotal), laborMinutes, lots: lotResults, openNonconformances };
}

// ───────────────────────── 품질 점검 항목 관리 ─────────────────────────

/**
 * 품질 점검 항목 등록·수정(qc.verify). 품목을 비우면 전 품목 공통이다.
 * 기록이 이미 쌓인 항목은 유형을 바꿀 수 없다(옛 기록의 값이 뜻을 잃는다) — 사용 중지하고 새로 만든다.
 */
export async function saveQcCheck(tx: Tx, args: { actor: Actor; input: QcCheckInput; now: Date }): Promise<number> {
  const { actor, input, now } = args;
  if (input.itemId !== null) {
    const [target] = await tx.select({ id: item.id }).from(item).where(eq(item.id, input.itemId)).limit(1);
    if (!target) throw new UserError("품목을 찾을 수 없습니다.");
  }
  const isRange = input.checkType === "range";
  const values = {
    itemId: input.itemId,
    label: input.label,
    checkType: input.checkType,
    minValue: isRange ? input.minValue : null,
    maxValue: isRange ? input.maxValue : null,
    unit: isRange ? input.unit : null,
    isRequired: input.isRequired,
    sortOrder: input.sortOrder,
  };
  if (input.id === undefined) {
    const [created] = await tx.insert(qcCheck).values({ ...values, createdAt: now, updatedAt: now }).returning({ id: qcCheck.id });
    await writeAudit(tx, { actor, action: "create", entityTable: "qc_check", entityId: created.id, after: values });
    return created.id;
  }
  const [before] = await tx.select().from(qcCheck).where(eq(qcCheck.id, input.id)).for("update").limit(1);
  if (!before) throw new UserError("점검 항목을 찾을 수 없습니다.");
  if (before.checkType !== input.checkType) {
    const used = await tx.select({ id: qcRecord.id }).from(qcRecord).where(eq(qcRecord.qcCheckId, before.id)).limit(1);
    if (used.length > 0) throw new UserError("기록이 있는 점검 항목은 유형을 바꿀 수 없습니다. 사용 중지하고 새 항목을 만들어 주세요.");
  }
  await tx.update(qcCheck).set({ ...values, updatedAt: now }).where(eq(qcCheck.id, before.id));
  await writeAudit(tx, { actor, action: "update", entityTable: "qc_check", entityId: before.id, before, after: values });
  return before.id;
}

export async function setQcCheckActive(tx: Tx, args: { actor: Actor; id: number; isActive: boolean; now: Date }): Promise<void> {
  const [before] = await tx.select({ id: qcCheck.id, isActive: qcCheck.isActive }).from(qcCheck).where(eq(qcCheck.id, args.id)).for("update").limit(1);
  if (!before) throw new UserError("점검 항목을 찾을 수 없습니다.");
  if (before.isActive === args.isActive) return;
  await tx.update(qcCheck).set({ isActive: args.isActive, updatedAt: args.now }).where(eq(qcCheck.id, before.id));
  await writeAudit(tx, { actor: args.actor, action: "update", entityTable: "qc_check", entityId: before.id, before: { isActive: before.isActive }, after: { isActive: args.isActive } });
}

// ───────────────────────── 표준 가공비 단가 ─────────────────────────

/** 표준 가공비 단가(원/시간) 저장. 이미 완료한 지시의 원가는 다시 계산하지 않는다(완료 때 1회 확정). */
export async function saveLaborRate(tx: Tx, args: { actor: Actor; rate: string }): Promise<{ changed: boolean }> {
  const rate = dec(args.rate);
  if (rate.lt(0)) throw new UserError("단가는 0 이상의 숫자로 입력해 주세요.");
  const before = await getLaborRate(tx);
  const after = toAmount(rate);
  if (before === after) return { changed: false };
  await setSetting(tx, LABOR_RATE_KEY, after);
  await writeAudit(tx, { actor: args.actor, action: "update", entityTable: "app_setting", entityId: LABOR_RATE_KEY, before: { rate: before }, after: { rate: after } });
  return { changed: true };
}
