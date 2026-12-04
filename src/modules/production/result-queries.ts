import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
  appUser,
  auditLog,
  bom,
  bomLine,
  employee,
  item,
  lot,
  materialConsumption,
  partner,
  productionResult,
  productionWorker,
  qcCheck,
  qcRecord,
  salesOrder,
  salesOrderLine,
  warehouse,
  workOrder,
  type LotOrigin,
  type LotStatus,
  type QcCheckType,
  type WorkOrderStatus,
} from "@/db/schema";
import { addDays, diffDays } from "@/lib/dates";
import { getDb, type DbOrTx } from "@/lib/db";
import { dec, toQty } from "@/lib/decimal";
import { isLotAvailable, listFefoCandidates, resolveScan } from "@/modules/inventory/queries";
import { weekStartOf } from "@/modules/work/recurrence";
import { percentText, standardNeed, URGENT_DUE_DAYS, type MaterialCandidate } from "./result-labels";

/**
 * 생산 실적(M7)의 조회: 패드 화면, 실적 분석, 품질기록, 지시의 실적·LOT 계보, 현황판의 계획 대비 실적.
 * 읽기 전용이고 날짜가 들어가는 판정(납기 급함, 투입 후보의 만료)은 asOf 를 받는다.
 * 원가(material_cost 등)는 `includeAmount`(= can(user, "view_amount"))일 때만 돌려준다.
 */

// ───────────────────────── 지시별 실적 합계 ─────────────────────────

export type ProducedTotals = { good: string; defect: string; loss: string; results: number };
const ZERO_TOTALS: ProducedTotals = { good: toQty(0), defect: toQty(0), loss: toQty(0), results: 0 };

export async function getProducedTotals(workOrderIds: readonly number[], db: DbOrTx = getDb()): Promise<Map<number, ProducedTotals>> {
  const out = new Map<number, ProducedTotals>();
  if (workOrderIds.length === 0) return out;
  const rows = await db
    .select({
      workOrderId: productionResult.workOrderId,
      good: sql<string>`sum(${productionResult.goodQty})::numeric(14,3)::text`,
      defect: sql<string>`sum(${productionResult.defectQty})::numeric(14,3)::text`,
      loss: sql<string>`sum(${productionResult.lossQty})::numeric(14,3)::text`,
      results: sql<number>`count(*)::int`,
    })
    .from(productionResult)
    .where(and(inArray(productionResult.workOrderId, [...new Set(workOrderIds)]), isNull(productionResult.cancelledAt)))
    .groupBy(productionResult.workOrderId);
  for (const r of rows) out.set(r.workOrderId, { good: r.good, defect: r.defect, loss: r.loss, results: r.results });
  return out;
}

const processedQty = (t: ProducedTotals): string => toQty(dec(t.good).plus(t.defect).plus(t.loss));

// ───────────────────────── 패드: 지시 카드 ─────────────────────────

export type FloorWorkOrderCard = {
  id: number;
  woNo: string;
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  plannedQty: string;
  plannedOn: string;
  status: WorkOrderStatus;
  goodQty: string;
  /** 연결 발주의 납기(연결이 없으면 null) */
  dueOn: string | null;
  partnerName: string | null;
  /** 연결 발주의 납기가 지났거나 URGENT_DUE_DAYS 일 안 */
  urgent: boolean;
  /** 생산 예정일이 오늘보다 앞(밀린 지시) */
  late: boolean;
};

export const FLOOR_WORK_ORDER_LIMIT = 30;

/**
 * 패드의 생산지시 카드: 지시 확정(released)·작업 중(in_progress)인 지시. 작업 중 → 예정일 빠른 순.
 * 계획(planned)은 아직 현장에 내려오지 않은 것이라 보이지 않는다.
 */
export async function listFloorWorkOrders(asOf: string, db: DbOrTx = getDb()): Promise<FloorWorkOrderCard[]> {
  const rows = await db
    .select({
      id: workOrder.id,
      woNo: workOrder.woNo,
      itemId: workOrder.itemId,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      plannedQty: workOrder.plannedQty,
      plannedOn: workOrder.plannedOn,
      status: workOrder.status,
      lineDueOn: salesOrderLine.dueOn,
      orderDueOn: salesOrder.dueOn,
      partnerName: partner.name,
    })
    .from(workOrder)
    .innerJoin(item, eq(item.id, workOrder.itemId))
    .leftJoin(salesOrderLine, eq(salesOrderLine.id, workOrder.salesOrderLineId))
    .leftJoin(salesOrder, eq(salesOrder.id, salesOrderLine.salesOrderId))
    .leftJoin(partner, eq(partner.id, salesOrder.partnerId))
    .where(inArray(workOrder.status, ["released", "in_progress"]))
    .orderBy(desc(sql`${workOrder.status} = 'in_progress'`), asc(workOrder.plannedOn), asc(workOrder.id))
    .limit(FLOOR_WORK_ORDER_LIMIT);
  const totals = await getProducedTotals(rows.map((r) => r.id), db);
  return rows.map((r) => {
    const dueOn = r.lineDueOn ?? r.orderDueOn ?? null;
    return {
      id: r.id,
      woNo: r.woNo,
      itemId: r.itemId,
      itemCode: r.itemCode,
      itemName: r.itemName,
      unit: r.unit,
      plannedQty: r.plannedQty,
      plannedOn: r.plannedOn,
      status: r.status,
      goodQty: (totals.get(r.id) ?? ZERO_TOTALS).good,
      dueOn,
      partnerName: r.partnerName ?? null,
      urgent: dueOn !== null && diffDays(asOf, dueOn) <= URGENT_DUE_DAYS,
      late: r.plannedOn < asOf,
    };
  });
}

// ───────────────────────── 패드: 지시 상세 ─────────────────────────

export type FloorBomLine = { itemId: number; code: string; name: string; unit: string; qty: string };
export type FloorQcCheck = {
  id: number;
  label: string;
  checkType: QcCheckType;
  minValue: string | null;
  maxValue: string | null;
  unit: string | null;
  isRequired: boolean;
  /** 이 지시에서 마지막으로 기록한 값과 판정(없으면 null) */
  lastValue: string | null;
  lastPass: boolean | null;
};
export type FloorWorker = { employeeId: number; name: string; startedAt: string | null; workMinutes: number | null };

export type FloorWorkOrderDetail = FloorWorkOrderCard & {
  totals: ProducedTotals;
  baseQty: string;
  bomLines: FloorBomLine[];
  /** BOM 자재의 투입 후보(가용 LOT, 선입선출 순) */
  candidates: MaterialCandidate[];
  checks: FloorQcCheck[];
  workers: FloorWorker[];
  /** 양품을 넣을 창고의 기본값: 이 품목의 직전 실적 창고 → 보관 조건이 같은 창고 → 없음 */
  defaultWarehouseId: number | null;
};

async function enrichCandidates(rows: { itemId: number; lotId: number; lotNo: string; warehouseId: number; expiresOn: string | null; qty: string }[], db: DbOrTx): Promise<MaterialCandidate[]> {
  if (rows.length === 0) return [];
  const [labels, warehouses] = await Promise.all([
    db.select({ id: lot.id, labelBarcode: lot.labelBarcode }).from(lot).where(inArray(lot.id, [...new Set(rows.map((r) => r.lotId))])),
    db.select({ id: warehouse.id, name: warehouse.name }).from(warehouse),
  ]);
  const label = new Map(labels.map((l) => [l.id, l.labelBarcode]));
  const whName = new Map(warehouses.map((w) => [w.id, w.name]));
  return rows.map((r) => ({ ...r, labelBarcode: label.get(r.lotId) ?? null, warehouseName: whName.get(r.warehouseId) ?? "" }));
}

/** 한 품목의 투입 후보(가용 LOT 의 (LOT, 창고)별 수량, 선입선출 순). 다른 출고에 잡힌 수량은 빠져 있다. */
export async function listMaterialCandidates(itemIds: readonly number[], asOf: string, db: DbOrTx = getDb()): Promise<MaterialCandidate[]> {
  const rows: { itemId: number; lotId: number; lotNo: string; warehouseId: number; expiresOn: string | null; qty: string }[] = [];
  for (const itemId of [...new Set(itemIds)]) {
    for (const c of await listFefoCandidates(itemId, asOf, {}, db)) rows.push({ itemId, lotId: c.lotId, lotNo: c.lotNo, warehouseId: c.warehouseId, expiresOn: c.expiresOn, qty: c.qty });
  }
  return enrichCandidates(rows, db);
}

export async function getFloorWorkOrder(id: number, asOf: string, db: DbOrTx = getDb()): Promise<FloorWorkOrderDetail | null> {
  const card = (await listFloorWorkOrdersByIds([id], asOf, db))[0];
  if (!card) return null;
  const [head] = await db
    .select({ bomId: workOrder.bomId, baseQty: bom.baseQty, storageCondition: item.storageCondition })
    .from(workOrder)
    .innerJoin(bom, eq(bom.id, workOrder.bomId))
    .innerJoin(item, eq(item.id, workOrder.itemId))
    .where(eq(workOrder.id, id))
    .limit(1);
  const bomLines = await db
    .select({ itemId: bomLine.componentItemId, code: item.code, name: item.name, unit: item.unit, qty: bomLine.qty })
    .from(bomLine)
    .innerJoin(item, eq(item.id, bomLine.componentItemId))
    .where(eq(bomLine.bomId, head.bomId))
    .orderBy(asc(bomLine.sortOrder), asc(bomLine.id));

  const [totals, candidates, checkRows, records, workers, lastResult, warehouses] = await Promise.all([
    getProducedTotals([id], db),
    listMaterialCandidates(bomLines.map((l) => l.itemId), asOf, db),
    db
      .select({ id: qcCheck.id, label: qcCheck.label, checkType: qcCheck.checkType, minValue: qcCheck.minValue, maxValue: qcCheck.maxValue, unit: qcCheck.unit, isRequired: qcCheck.isRequired })
      .from(qcCheck)
      .where(and(eq(qcCheck.isActive, true), or(isNull(qcCheck.itemId), eq(qcCheck.itemId, card.itemId))))
      .orderBy(asc(qcCheck.sortOrder), asc(qcCheck.id)),
    db.select({ qcCheckId: qcRecord.qcCheckId, value: qcRecord.value, isPass: qcRecord.isPass }).from(qcRecord).where(eq(qcRecord.workOrderId, id)).orderBy(asc(qcRecord.id)),
    db
      .select({ employeeId: productionWorker.employeeId, name: employee.name, startedAt: productionWorker.startedAt, workMinutes: productionWorker.workMinutes })
      .from(productionWorker)
      .innerJoin(employee, eq(employee.id, productionWorker.employeeId))
      .where(eq(productionWorker.workOrderId, id))
      .orderBy(asc(productionWorker.id)),
    db
      .select({ warehouseId: productionResult.warehouseId })
      .from(productionResult)
      .innerJoin(workOrder, eq(workOrder.id, productionResult.workOrderId))
      .where(and(eq(workOrder.itemId, card.itemId), sql`${productionResult.warehouseId} is not null`, isNull(productionResult.cancelledAt)))
      .orderBy(desc(productionResult.id))
      .limit(1),
    db.select({ id: warehouse.id, storageCondition: warehouse.storageCondition }).from(warehouse).where(eq(warehouse.isActive, true)).orderBy(asc(warehouse.name), asc(warehouse.id)),
  ]);
  const last = new Map(records.map((r) => [r.qcCheckId, r]));
  const lastWarehouse = lastResult[0]?.warehouseId ?? null;
  const defaultWarehouseId =
    (lastWarehouse !== null && warehouses.some((w) => w.id === lastWarehouse) ? lastWarehouse : null) ??
    warehouses.find((w) => w.storageCondition === head.storageCondition)?.id ??
    (warehouses.length === 1 ? warehouses[0].id : null);

  return {
    ...card,
    totals: totals.get(id) ?? ZERO_TOTALS,
    baseQty: head.baseQty,
    bomLines,
    candidates,
    checks: checkRows.map((c) => ({ ...c, lastValue: last.get(c.id)?.value ?? null, lastPass: last.get(c.id)?.isPass ?? null })),
    workers: workers.map((w) => ({ employeeId: w.employeeId, name: w.name, startedAt: w.startedAt?.toISOString() ?? null, workMinutes: w.workMinutes })),
    defaultWarehouseId,
  };
}

async function listFloorWorkOrdersByIds(ids: readonly number[], asOf: string, db: DbOrTx): Promise<FloorWorkOrderCard[]> {
  if (ids.length === 0) return [];
  const all = await listFloorWorkOrders(asOf, db);
  const found = all.filter((c) => ids.includes(c.id));
  if (found.length === ids.length) return found;
  // 목록 한도 밖이거나 이미 완료·취소된 지시는 따로 읽는다(방금 완료한 지시의 결과 화면).
  const missing = ids.filter((id) => !found.some((f) => f.id === id));
  const rows = await db
    .select({ id: workOrder.id, woNo: workOrder.woNo, itemId: workOrder.itemId, itemCode: item.code, itemName: item.name, unit: item.unit, plannedQty: workOrder.plannedQty, plannedOn: workOrder.plannedOn, status: workOrder.status })
    .from(workOrder)
    .innerJoin(item, eq(item.id, workOrder.itemId))
    .where(inArray(workOrder.id, missing));
  const totals = await getProducedTotals(missing, db);
  return [...found, ...rows.map((r) => ({ ...r, goodQty: (totals.get(r.id) ?? ZERO_TOTALS).good, dueOn: null, partnerName: null, urgent: false, late: false }))];
}

export type ScannedMaterial =
  | { ok: true; itemId: number; itemCode: string; itemName: string; unit: string; lotId: number; lotNo: string; inBom: boolean; candidates: MaterialCandidate[] }
  | { ok: false; error: string };

/**
 * 패드에서 찍은 LOT 라벨을 투입 후보로 풀어 준다(BOM 에 없는 자재의 LOT 포함). 투입할 수 없는 LOT 은 이유를 돌려준다.
 * 실제 투입 검사는 실적 등록(service)이 품목 잠금 아래에서 다시 한다.
 */
export async function resolveMaterialScan(workOrderId: number, code: string, asOf: string, db: DbOrTx = getDb()): Promise<ScannedMaterial> {
  const scan = await resolveScan(code, db);
  if (scan.kind !== "lot") return { ok: false, error: scan.kind === "item" ? "품목 바코드입니다. 투입할 LOT 의 라벨을 찍어 주세요." : `등록되지 않은 라벨입니다: ${code}` };
  const [row] = await db
    .select({ id: lot.id, lotNo: lot.lotNo, itemId: lot.itemId, status: lot.status, expiresOn: lot.expiresOn, itemCode: item.code, itemName: item.name, unit: item.unit })
    .from(lot)
    .innerJoin(item, eq(item.id, lot.itemId))
    .where(eq(lot.id, scan.lotId))
    .limit(1);
  if (!row) return { ok: false, error: `등록되지 않은 라벨입니다: ${code}` };
  const [order] = await db.select({ itemId: workOrder.itemId, bomId: workOrder.bomId }).from(workOrder).where(eq(workOrder.id, workOrderId)).limit(1);
  if (!order) return { ok: false, error: "생산지시를 찾을 수 없습니다." };
  if (row.itemId === order.itemId) return { ok: false, error: `LOT ${row.lotNo} 은 이 지시가 만드는 품목입니다. 자재로 투입할 수 없습니다.` };
  if (!isLotAvailable(row, asOf)) {
    return { ok: false, error: row.status === "released" ? `LOT ${row.lotNo} 은 소비기한(${row.expiresOn})이 지나 투입할 수 없습니다.` : `LOT ${row.lotNo} 은 출고 가능 상태가 아니라 투입할 수 없습니다.` };
  }
  const candidates = (await listMaterialCandidates([row.itemId], asOf, db)).filter((c) => c.lotId === row.id);
  if (candidates.length === 0) return { ok: false, error: `LOT ${row.lotNo} 은 남은 재고가 없습니다.` };
  const inBom = (await db.select({ id: bomLine.id }).from(bomLine).where(and(eq(bomLine.bomId, order.bomId), eq(bomLine.componentItemId, row.itemId))).limit(1)).length > 0;
  return { ok: true, itemId: row.itemId, itemCode: row.itemCode, itemName: row.itemName, unit: row.unit, lotId: row.id, lotNo: row.lotNo, inBom, candidates };
}

// ───────────────────────── 실적 분석 ─────────────────────────

export type MaterialVariance = {
  itemId: number;
  code: string;
  name: string;
  unit: string;
  /** BOM 표준 = BOM 줄 수량 × (양품 + 불량 + 로스) ÷ 기준 수량. BOM 에 없는 자재는 0 */
  standard: string;
  actual: string;
  /** 자재 차이 = 실제 − 표준(양수면 더 썼다) */
  variance: string;
  inBom: boolean;
};

export type ResultAnalysisRow = {
  id: number;
  woNo: string;
  itemCode: string;
  itemName: string;
  unit: string;
  status: WorkOrderStatus;
  plannedQty: string;
  plannedOn: string;
  goodQty: string;
  defectQty: string;
  lossQty: string;
  /** 달성률(%) = 양품 ÷ 계획 */
  achievementPct: string | null;
  /** 불량률(%) = 불량 ÷ (양품 + 불량 + 로스) */
  defectPct: string | null;
  /** 로스율(%) = 로스 ÷ (양품 + 불량 + 로스) */
  lossPct: string | null;
  /** 작업 분: 완료한 지시는 확정값, 작업 중인 지시는 이미 닫힌 구간의 합(없으면 null) */
  laborMinutes: number | null;
  variances: MaterialVariance[];
};

/** 지시들의 자재 차이(실제 투입 − BOM 표준). 표준은 그 지시가 적어 둔 BOM 버전과 실제 생산량(양품 + 불량 + 로스)으로 계산한다. */
async function loadVariances(orders: readonly { id: number; bomId: number }[], totals: Map<number, ProducedTotals>, db: DbOrTx): Promise<Map<number, MaterialVariance[]>> {
  const out = new Map<number, MaterialVariance[]>();
  if (orders.length === 0) return out;
  const bomIds = [...new Set(orders.map((o) => o.bomId))];
  const [heads, lines, actual] = await Promise.all([
    db.select({ id: bom.id, baseQty: bom.baseQty }).from(bom).where(inArray(bom.id, bomIds)),
    db
      .select({ bomId: bomLine.bomId, itemId: bomLine.componentItemId, code: item.code, name: item.name, unit: item.unit, qty: bomLine.qty })
      .from(bomLine)
      .innerJoin(item, eq(item.id, bomLine.componentItemId))
      .where(inArray(bomLine.bomId, bomIds))
      .orderBy(asc(bomLine.sortOrder), asc(bomLine.id)),
    db
      .select({ workOrderId: productionResult.workOrderId, itemId: materialConsumption.itemId, code: item.code, name: item.name, unit: item.unit, qty: sql<string>`sum(${materialConsumption.qty})::numeric(14,3)::text` })
      .from(materialConsumption)
      .innerJoin(productionResult, eq(productionResult.id, materialConsumption.productionResultId))
      .innerJoin(item, eq(item.id, materialConsumption.itemId))
      .where(and(inArray(productionResult.workOrderId, orders.map((o) => o.id)), isNull(productionResult.cancelledAt)))
      .groupBy(productionResult.workOrderId, materialConsumption.itemId, item.code, item.name, item.unit),
  ]);
  const baseQty = new Map(heads.map((h) => [h.id, h.baseQty]));
  for (const o of orders) {
    const produced = processedQty(totals.get(o.id) ?? ZERO_TOTALS);
    const used = actual.filter((a) => a.workOrderId === o.id);
    const rows: MaterialVariance[] = lines
      .filter((l) => l.bomId === o.bomId)
      .map((l) => {
        const standard = standardNeed(l.qty, baseQty.get(o.bomId) ?? "1", produced);
        const act = used.find((u) => u.itemId === l.itemId)?.qty ?? toQty(0);
        return { itemId: l.itemId, code: l.code, name: l.name, unit: l.unit, standard, actual: act, variance: toQty(dec(act).minus(standard)), inBom: true };
      });
    for (const u of used) {
      if (rows.some((r) => r.itemId === u.itemId)) continue;
      rows.push({ itemId: u.itemId, code: u.code, name: u.name, unit: u.unit, standard: toQty(0), actual: u.qty, variance: u.qty, inBom: false });
    }
    out.set(o.id, rows);
  }
  return out;
}

export const RESULT_ANALYSIS_LIMIT = 300;

/** 실적 분석: 예정일이 기간 안인 작업 중·완료 지시의 계획 대비 실적. 예정일 최근 순. */
export async function getResultAnalysis(range: { from: string; to: string }, db: DbOrTx = getDb()): Promise<ResultAnalysisRow[]> {
  const orders = await db
    .select({
      id: workOrder.id,
      woNo: workOrder.woNo,
      bomId: workOrder.bomId,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      status: workOrder.status,
      plannedQty: workOrder.plannedQty,
      plannedOn: workOrder.plannedOn,
      laborMinutes: workOrder.laborMinutes,
    })
    .from(workOrder)
    .innerJoin(item, eq(item.id, workOrder.itemId))
    .where(and(inArray(workOrder.status, ["in_progress", "completed"]), gte(workOrder.plannedOn, range.from), lte(workOrder.plannedOn, range.to)))
    .orderBy(desc(workOrder.plannedOn), desc(workOrder.id))
    .limit(RESULT_ANALYSIS_LIMIT);
  if (orders.length === 0) return [];
  const ids = orders.map((o) => o.id);
  const totals = await getProducedTotals(ids, db);
  const [variances, closedMinutes] = await Promise.all([
    loadVariances(orders, totals, db),
    db
      .select({ workOrderId: productionWorker.workOrderId, minutes: sql<number>`coalesce(sum(${productionWorker.workMinutes}), 0)::int` })
      .from(productionWorker)
      .where(inArray(productionWorker.workOrderId, ids))
      .groupBy(productionWorker.workOrderId),
  ]);
  const minutesById = new Map(closedMinutes.map((m) => [m.workOrderId, m.minutes]));
  return orders.map((o) => {
    const t = totals.get(o.id) ?? ZERO_TOTALS;
    const processed = processedQty(t);
    const partial = minutesById.get(o.id) ?? 0;
    return {
      id: o.id,
      woNo: o.woNo,
      itemCode: o.itemCode,
      itemName: o.itemName,
      unit: o.unit,
      status: o.status,
      plannedQty: o.plannedQty,
      plannedOn: o.plannedOn,
      goodQty: t.good,
      defectQty: t.defect,
      lossQty: t.loss,
      achievementPct: percentText(t.good, o.plannedQty),
      defectPct: percentText(t.defect, processed),
      lossPct: percentText(t.loss, processed),
      laborMinutes: o.laborMinutes ?? (partial > 0 ? partial : null),
      variances: variances.get(o.id) ?? [],
    };
  });
}

// ───────────────────────── 지시의 실적·LOT 계보 ─────────────────────────

export type ExecutionResult = {
  id: number;
  recordedAt: Date;
  manufacturedOn: string;
  goodQty: string;
  defectQty: string;
  lossQty: string;
  defectReason: string | null;
  lossReason: string | null;
  note: string | null;
  recordedBy: string | null;
  lotNo: string | null;
  warehouseName: string | null;
  /** 취소된 실적(합계·원가에서 빠진다) */
  cancelledAt: Date | null;
  cancelReason: string | null;
};
export type ExecutionInputLot = { itemCode: string; itemName: string; unit: string; lotId: number; lotNo: string; supplierLotNo: string | null; origin: LotOrigin; expiresOn: string | null; qty: string };
export type ExecutionOutputLot = { lotId: number; lotNo: string; status: LotStatus; manufacturedOn: string | null; expiresOn: string | null; qty: string; unitCost: string | null };
export type ExecutionWorker = { name: string; startedAt: Date | null; endedAt: Date | null; workMinutes: number | null };
export type WorkOrderExecution = ResultAnalysisRow & {
  startedAt: Date | null;
  completedAt: Date | null;
  results: ExecutionResult[];
  /** 투입 LOT 전체 ↔ 산출 LOT 전체(계보는 지시 단위로 본다) */
  inputLots: ExecutionInputLot[];
  outputLots: ExecutionOutputLot[];
  workers: ExecutionWorker[];
  /** 확정 원가. view_amount 권한자에게만(그 외에는 null) */
  cost: {
    materialCost: string | null;
    laborCost: string | null;
    unitCost: string | null;
    /** 단가 없는 자재 LOT 이 0 원으로 들어간 원가(완료 때의 감사 기록 `uncostedLotIds`에서 읽는다. 저장하는 컬럼은 없다) */
    hasUncostedMaterial: boolean;
    uncostedLotNos: string[];
  } | null;
};

export async function getWorkOrderExecution(id: number, options: { includeAmount?: boolean } = {}, db: DbOrTx = getDb()): Promise<WorkOrderExecution | null> {
  const [order] = await db
    .select({
      id: workOrder.id,
      woNo: workOrder.woNo,
      bomId: workOrder.bomId,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      status: workOrder.status,
      plannedQty: workOrder.plannedQty,
      plannedOn: workOrder.plannedOn,
      laborMinutes: workOrder.laborMinutes,
      startedAt: workOrder.startedAt,
      completedAt: workOrder.completedAt,
      materialCost: workOrder.materialCost,
      laborCost: workOrder.laborCost,
      unitCost: workOrder.unitCost,
    })
    .from(workOrder)
    .innerJoin(item, eq(item.id, workOrder.itemId))
    .where(eq(workOrder.id, id))
    .limit(1);
  if (!order) return null;
  const totals = await getProducedTotals([id], db);
  const [variances, results, inputs, outputs, workers] = await Promise.all([
    loadVariances([order], totals, db),
    db
      .select({
        id: productionResult.id,
        recordedAt: productionResult.recordedAt,
        manufacturedOn: productionResult.manufacturedOn,
        goodQty: productionResult.goodQty,
        defectQty: productionResult.defectQty,
        lossQty: productionResult.lossQty,
        defectReason: productionResult.defectReason,
        lossReason: productionResult.lossReason,
        note: productionResult.note,
        recordedBy: employee.name,
        lotNo: lot.lotNo,
        warehouseName: warehouse.name,
        cancelledAt: productionResult.cancelledAt,
        cancelReason: productionResult.cancelReason,
      })
      .from(productionResult)
      .leftJoin(employee, eq(employee.id, productionResult.recordedByEmployeeId))
      .leftJoin(lot, eq(lot.id, productionResult.lotId))
      .leftJoin(warehouse, eq(warehouse.id, productionResult.warehouseId))
      .where(eq(productionResult.workOrderId, id))
      .orderBy(asc(productionResult.id)),
    db
      .select({
        itemCode: item.code,
        itemName: item.name,
        unit: item.unit,
        lotId: lot.id,
        lotNo: lot.lotNo,
        supplierLotNo: lot.supplierLotNo,
        origin: lot.origin,
        expiresOn: lot.expiresOn,
        qty: sql<string>`sum(${materialConsumption.qty})::numeric(14,3)::text`,
      })
      .from(materialConsumption)
      .innerJoin(productionResult, eq(productionResult.id, materialConsumption.productionResultId))
      .innerJoin(lot, eq(lot.id, materialConsumption.lotId))
      .innerJoin(item, eq(item.id, materialConsumption.itemId))
      .where(and(eq(productionResult.workOrderId, id), isNull(productionResult.cancelledAt)))
      .groupBy(item.code, item.name, item.unit, lot.id)
      .orderBy(asc(item.code), asc(lot.id)),
    db
      .select({
        lotId: lot.id,
        lotNo: lot.lotNo,
        status: lot.status,
        manufacturedOn: lot.manufacturedOn,
        expiresOn: lot.expiresOn,
        unitCost: lot.unitCost,
        qty: sql<string>`coalesce((select sum(r.good_qty) from production_result r where r.lot_id = "lot"."id" and r.cancelled_at is null), 0)::numeric(14,3)::text`,
      })
      .from(lot)
      .where(eq(lot.workOrderId, id))
      .orderBy(asc(lot.id)),
    db
      .select({ name: employee.name, startedAt: productionWorker.startedAt, endedAt: productionWorker.endedAt, workMinutes: productionWorker.workMinutes })
      .from(productionWorker)
      .innerJoin(employee, eq(employee.id, productionWorker.employeeId))
      .where(eq(productionWorker.workOrderId, id))
      .orderBy(asc(productionWorker.id)),
  ]);
  const t = totals.get(id) ?? ZERO_TOTALS;
  const processed = processedQty(t);
  const closed = workers.reduce((acc, w) => acc + (w.workMinutes ?? 0), 0);
  const includeAmount = options.includeAmount === true;
  // 원가 미확정 자재: 완료 처리가 감사 기록에 남긴 "단가 없이 0 원으로 계산한 투입 LOT". 그 뒤 LOT 단가가 채워져도 확정 원가는 다시 계산하지 않는다.
  let uncostedLotNos: string[] = [];
  if (includeAmount && order.status === "completed") {
    const [completion] = await db
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(and(eq(auditLog.entityTable, "work_order"), eq(auditLog.entityId, String(id)), eq(auditLog.action, "status"), sql`${auditLog.after}->>'status' = 'completed'`))
      .orderBy(desc(auditLog.id))
      .limit(1);
    const raw = (completion?.after as { uncostedLotIds?: unknown } | null)?.uncostedLotIds;
    const ids = Array.isArray(raw) ? raw.filter((v): v is number => typeof v === "number") : [];
    uncostedLotNos = inputs.filter((l) => ids.includes(l.lotId)).map((l) => l.lotNo);
  }
  return {
    id: order.id,
    woNo: order.woNo,
    itemCode: order.itemCode,
    itemName: order.itemName,
    unit: order.unit,
    status: order.status,
    plannedQty: order.plannedQty,
    plannedOn: order.plannedOn,
    goodQty: t.good,
    defectQty: t.defect,
    lossQty: t.loss,
    achievementPct: percentText(t.good, order.plannedQty),
    defectPct: percentText(t.defect, processed),
    lossPct: percentText(t.loss, processed),
    laborMinutes: order.laborMinutes ?? (closed > 0 ? closed : null),
    variances: variances.get(id) ?? [],
    startedAt: order.startedAt,
    completedAt: order.completedAt,
    results,
    inputLots: inputs,
    outputLots: outputs.map((o) => ({ ...o, unitCost: includeAmount ? o.unitCost : null })),
    workers,
    cost: includeAmount && order.status === "completed" ? { materialCost: order.materialCost, laborCost: order.laborCost, unitCost: order.unitCost, hasUncostedMaterial: uncostedLotNos.length > 0, uncostedLotNos } : null,
  };
}

// ───────────────────────── 품질기록 ─────────────────────────

export const QC_RECORD_FILTERS = ["all", "fail", "open"] as const;
export type QcRecordFilter = (typeof QC_RECORD_FILTERS)[number];
export const QC_RECORD_FILTER_LABELS: Record<QcRecordFilter, string> = { all: "전체", fail: "부적합", open: "미해결 부적합" };
export const QC_RECORD_LIMIT = 300;

export type QcRecordRow = {
  id: number;
  recordedAt: Date;
  label: string;
  checkType: QcCheckType;
  unit: string | null;
  value: string;
  isPass: boolean;
  workOrderId: number | null;
  woNo: string | null;
  itemName: string | null;
  recordedBy: string | null;
  verifiedAt: Date | null;
  verifiedBy: string | null;
  actionNote: string | null;
};

/** 품질기록(최근 순). fail = 부적합만, open = 미해결 부적합(부적합이면서 부서장 확인 전)만. */
export async function listQcRecords(filter: QcRecordFilter, db: DbOrTx = getDb()): Promise<QcRecordRow[]> {
  const rows = await db
    .select({
      id: qcRecord.id,
      recordedAt: qcRecord.recordedAt,
      label: qcCheck.label,
      checkType: qcCheck.checkType,
      unit: qcCheck.unit,
      value: qcRecord.value,
      isPass: qcRecord.isPass,
      workOrderId: qcRecord.workOrderId,
      woNo: workOrder.woNo,
      itemName: item.name,
      recordedBy: employee.name,
      verifiedAt: qcRecord.verifiedAt,
      verifierEmployee: sql<string | null>`(select e.name from employee e join app_user u on u.employee_id = e.id where u.id = "qc_record"."verified_by")`,
      verifierDisplay: appUser.displayName,
      actionNote: qcRecord.actionNote,
    })
    .from(qcRecord)
    .innerJoin(qcCheck, eq(qcCheck.id, qcRecord.qcCheckId))
    .leftJoin(workOrder, eq(workOrder.id, qcRecord.workOrderId))
    .leftJoin(item, eq(item.id, workOrder.itemId))
    .leftJoin(employee, eq(employee.id, qcRecord.recordedByEmployeeId))
    .leftJoin(appUser, eq(appUser.id, qcRecord.verifiedBy))
    .where(and(filter === "all" ? undefined : eq(qcRecord.isPass, false), filter === "open" ? isNull(qcRecord.verifiedAt) : undefined))
    .orderBy(desc(qcRecord.recordedAt), desc(qcRecord.id))
    .limit(QC_RECORD_LIMIT);
  return rows.map(({ verifierEmployee, verifierDisplay, ...r }) => ({ ...r, verifiedBy: r.verifiedAt === null ? null : (verifierEmployee ?? verifierDisplay ?? null) }));
}

/** 미해결 부적합 건수(현황판 "주의 필요") */
export async function countOpenNonconformances(db: DbOrTx = getDb()): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(qcRecord).where(and(eq(qcRecord.isPass, false), isNull(qcRecord.verifiedAt)));
  return row.n;
}

// ───────────────────────── 품질 점검 항목(설정 화면) ─────────────────────────

export type QcCheckRow = {
  id: number;
  itemId: number | null;
  itemName: string | null;
  label: string;
  checkType: QcCheckType;
  minValue: string | null;
  maxValue: string | null;
  unit: string | null;
  isRequired: boolean;
  isActive: boolean;
  sortOrder: number;
};

export async function listQcChecks(db: DbOrTx = getDb()): Promise<QcCheckRow[]> {
  return db
    .select({
      id: qcCheck.id,
      itemId: qcCheck.itemId,
      itemName: item.name,
      label: qcCheck.label,
      checkType: qcCheck.checkType,
      minValue: qcCheck.minValue,
      maxValue: qcCheck.maxValue,
      unit: qcCheck.unit,
      isRequired: qcCheck.isRequired,
      isActive: qcCheck.isActive,
      sortOrder: qcCheck.sortOrder,
    })
    .from(qcCheck)
    .leftJoin(item, eq(item.id, qcCheck.itemId))
    .orderBy(desc(qcCheck.isActive), asc(qcCheck.sortOrder), asc(qcCheck.id));
}

/** 점검 항목을 붙일 수 있는 품목(사용 중인 완제품·반제품) */
export async function listQcItemOptions(db: DbOrTx = getDb()): Promise<{ id: number; code: string; name: string }[]> {
  return db
    .select({ id: item.id, code: item.code, name: item.name })
    .from(item)
    .where(and(inArray(item.itemType, ["finished", "semi"]), eq(item.isActive, true)))
    .orderBy(asc(item.code));
}

// ───────────────────────── 현황판: 계획 대비 실적 ─────────────────────────

export type ProgressItem = { itemId: number; itemCode: string; itemName: string; unit: string; plannedQty: string; goodQty: string; achievementPct: string | null; workOrders: number; completed: number };
export type ProductionProgress = { asOf: string; weekFrom: string; weekTo: string; today: ProgressItem[]; week: ProgressItem[] };

/**
 * 계획 대비 실적: 예정일이 오늘·이번 주(월~일)인 지시(취소 제외)의 품목별 계획 수량과 양품 수량.
 * 단위가 다른 품목을 합치지 않는다. 양품은 그 지시들에 등록된 실적의 합이다(완료 전 지시의 실적도 센다).
 */
export async function getProductionProgress(asOf: string, db: DbOrTx = getDb()): Promise<ProductionProgress> {
  const weekFrom = weekStartOf(asOf);
  const weekTo = addDays(weekFrom, 6);
  const rows = await db
    .select({ id: workOrder.id, itemId: workOrder.itemId, itemCode: item.code, itemName: item.name, unit: item.unit, plannedQty: workOrder.plannedQty, plannedOn: workOrder.plannedOn, status: workOrder.status })
    .from(workOrder)
    .innerJoin(item, eq(item.id, workOrder.itemId))
    .where(and(gte(workOrder.plannedOn, weekFrom), lte(workOrder.plannedOn, weekTo), inArray(workOrder.status, ["planned", "released", "in_progress", "completed"])));
  const totals = await getProducedTotals(rows.map((r) => r.id), db);
  const group = (subset: typeof rows): ProgressItem[] => {
    const out = new Map<number, ProgressItem>();
    for (const r of subset) {
      const prev = out.get(r.itemId);
      const planned = dec(prev?.plannedQty ?? "0").plus(r.plannedQty);
      const good = dec(prev?.goodQty ?? "0").plus((totals.get(r.id) ?? ZERO_TOTALS).good);
      out.set(r.itemId, {
        itemId: r.itemId,
        itemCode: r.itemCode,
        itemName: r.itemName,
        unit: r.unit,
        plannedQty: toQty(planned),
        goodQty: toQty(good),
        achievementPct: percentText(toQty(good), toQty(planned)),
        workOrders: (prev?.workOrders ?? 0) + 1,
        completed: (prev?.completed ?? 0) + (r.status === "completed" ? 1 : 0),
      });
    }
    return [...out.values()].sort((a, b) => a.itemCode.localeCompare(b.itemCode));
  };
  return { asOf, weekFrom, weekTo, today: group(rows.filter((r) => r.plannedOn === asOf)), week: group(rows) };
}
