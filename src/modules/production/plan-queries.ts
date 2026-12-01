import { and, asc, desc, eq, gte, inArray, lte, or, type SQL } from "drizzle-orm";
import { appUser, bom, bomLine, employee, item, partner, salesOrder, salesOrderLine, workOrder, type WorkOrderStatus } from "@/db/schema";
import { addDays } from "@/lib/dates";
import { getDb, type DbOrTx } from "@/lib/db";
import { dec, toQty } from "@/lib/decimal";
import { getAvailableQty } from "@/modules/inventory/queries";
import { BOARD_STATUS_LABELS } from "@/modules/orders/labels";
import { getOrderDemand, type OrderDemand } from "@/modules/orders/queries";
import { monthEndOf, monthStartOf, weekStartOf } from "@/modules/work/recurrence";
import { EDITABLE_WORK_ORDER_STATUSES, WORK_ORDER_LIST_LIMIT, materialNeeds, type BomBasis, type MaterialNeed, type PlanView, type WorkOrderFilter } from "./labels";
import { getScheduledProductionQty, OPEN_WORK_ORDER_STATUSES } from "./queries";
import { getProducedTotals } from "./result-queries";

/**
 * 생산계획·지시 화면과 현황판의 조회(M6). 읽기 전용이고 날짜가 들어가는 파생은 asOf 를 받는다.
 *
 * `queries.ts`(발주 모듈이 가져다 쓰는 잎 파일)와 나눈 까닭: 이 파일은 발주의 `getOrderDemand` 를 읽는다.
 * 한 파일에 두면 orders/queries ↔ production/queries 가 서로를 import 한다.
 *
 * - 필요수량은 여기서 다시 계산하지 않는다. `getOrderDemand(asOf).requirements` 의 값을 그대로 쓴다.
 * - 원가 컬럼(material_cost 등)은 읽지 않는다(금액은 M7 의 완료 처리 뒤 view_amount 권한자에게만).
 */

// ───────────────────────── 기간 ─────────────────────────

export type PlanRange = { view: PlanView; anchor: string; from: string; to: string; prev: string; next: string };

/** 보기(일·주·월)와 기준일에서 조회 기간을 정한다. 주는 월~일, 월은 달력처럼 앞뒤 주를 채운 격자 범위다. */
export function planRange(view: PlanView, anchor: string): PlanRange {
  if (view === "day") return { view, anchor, from: anchor, to: anchor, prev: addDays(anchor, -1), next: addDays(anchor, 1) };
  if (view === "week") {
    const from = weekStartOf(anchor);
    return { view, anchor, from, to: addDays(from, 6), prev: addDays(from, -7), next: addDays(from, 7) };
  }
  const first = monthStartOf(anchor);
  const last = monthEndOf(anchor);
  return { view, anchor, from: weekStartOf(first), to: addDays(weekStartOf(last), 6), prev: addDays(first, -1), next: addDays(last, 1) };
}

// ───────────────────────── BOM 기준 ─────────────────────────

/** BOM 버전들의 자재 줄 + 자재별 가용재고(asOf). 지시가 적어 둔 버전(work_order.bom_id)으로 읽는다. */
async function loadBomBases(bomIds: readonly number[], asOf: string, db: DbOrTx): Promise<Map<number, BomBasis>> {
  const out = new Map<number, BomBasis>();
  const ids = [...new Set(bomIds)];
  if (ids.length === 0) return out;
  const heads = await db.select({ id: bom.id, versionNo: bom.versionNo, baseQty: bom.baseQty }).from(bom).where(inArray(bom.id, ids));
  const lines = await db
    .select({ bomId: bomLine.bomId, itemId: bomLine.componentItemId, code: item.code, name: item.name, unit: item.unit, qty: bomLine.qty })
    .from(bomLine)
    .innerJoin(item, eq(item.id, bomLine.componentItemId))
    .where(inArray(bomLine.bomId, ids))
    .orderBy(asc(bomLine.sortOrder), asc(bomLine.id));
  const available = await getAvailableQty([...new Set(lines.map((l) => l.itemId))], asOf, db);
  for (const h of heads) {
    out.set(h.id, {
      bomId: h.id,
      versionNo: h.versionNo,
      baseQty: h.baseQty,
      lines: lines
        .filter((l) => l.bomId === h.id)
        .map((l) => ({ itemId: l.itemId, code: l.code, name: l.name, unit: l.unit, qty: l.qty, available: available.get(l.itemId) ?? toQty(0) })),
    });
  }
  return out;
}

export type ProducibleItem = { id: number; code: string; name: string; unit: string; basis: BomBasis };

/** 생산지시를 만들 수 있는 품목: 사용 중인 완제품·반제품 가운데 사용 중 BOM 이 있는 것. 폼의 소요량 미리보기에 쓴다. */
export async function listProducibleItems(asOf: string, db: DbOrTx = getDb()): Promise<ProducibleItem[]> {
  const rows = await db
    .select({ id: item.id, code: item.code, name: item.name, unit: item.unit, bomId: bom.id })
    .from(item)
    .innerJoin(bom, and(eq(bom.itemId, item.id), eq(bom.isActive, true)))
    .where(and(inArray(item.itemType, ["finished", "semi"]), eq(item.isActive, true)))
    .orderBy(asc(item.code));
  const bases = await loadBomBases(rows.map((r) => r.bomId), asOf, db);
  return rows.flatMap((r) => {
    const basis = bases.get(r.bomId);
    return basis ? [{ id: r.id, code: r.code, name: r.name, unit: r.unit, basis }] : [];
  });
}

// ───────────────────────── 생산지시 목록·상세 ─────────────────────────

export type LinkedOrderLine = {
  lineId: number;
  orderId: number;
  orderNo: string;
  partnerName: string;
  lineNo: number;
  qty: string;
  dueOn: string;
  /** 진행 중인 발주의 줄이면 잔량과 줄 상태. 취소·종결된 발주면 null */
  remaining: string | null;
  statusLabel: string;
};

export type WorkOrderView = {
  id: number;
  woNo: string;
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  plannedQty: string;
  plannedOn: string;
  status: WorkOrderStatus;
  note: string | null;
  /** 취소 사유(취소된 지시만. 0008 이전에 취소된 행은 null) */
  cancelReason: string | null;
  /** 행 버전(updated_at 의 epoch ms). 수정·확정·취소 폼이 그대로 돌려보낸다 */
  version: number;
  /** 예정일이 지났는데 아직 시작하지 않은 지시(계획·지시 확정) */
  overdue: boolean;
  basis: BomBasis;
  /** BOM 소요량과 가용재고 대비 부족(asOf 기준). 이 지시 한 건의 소요량만 본다 */
  materials: MaterialNeed[];
  hasShortage: boolean;
  linkedLine: LinkedOrderLine | null;
  createdByName: string | null;
};

export type WorkOrderListFilter = {
  /** 예정일 범위(양 끝 포함) */
  from?: string | null;
  to?: string | null;
  status?: WorkOrderFilter;
  /** 조건과 무관하게 함께 읽을 지시(주소의 ?wo= 로 연 상세) */
  includeId?: number | null;
  limit?: number;
};

function statusCondition(status: WorkOrderFilter | undefined): SQL | undefined {
  if (status === undefined || status === "all") return undefined;
  if (status === "open") return inArray(workOrder.status, [...OPEN_WORK_ORDER_STATUSES]);
  return eq(workOrder.status, status);
}

/** 생산지시 목록(자재 소요·연결 발주 줄 포함). 예정일 → 번호 순. demand 를 넘기면 다시 읽지 않는다. */
export async function listWorkOrders(
  filter: WorkOrderListFilter,
  asOf: string,
  options: { demand?: OrderDemand } = {},
  db: DbOrTx = getDb(),
): Promise<WorkOrderView[]> {
  const conditions = and(
    filter.from ? gte(workOrder.plannedOn, filter.from) : undefined,
    filter.to ? lte(workOrder.plannedOn, filter.to) : undefined,
    statusCondition(filter.status),
  );
  // 조건이 하나도 없으면(전체 조회) 이미 그 지시도 들어 있다. 그때 or 로 묶으면 그 지시 한 건만 남는다.
  const where = filter.includeId && conditions ? or(conditions, eq(workOrder.id, filter.includeId)) : conditions;
  const rows = await db
    .select({
      id: workOrder.id,
      woNo: workOrder.woNo,
      itemId: workOrder.itemId,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      bomId: workOrder.bomId,
      plannedQty: workOrder.plannedQty,
      plannedOn: workOrder.plannedOn,
      status: workOrder.status,
      note: workOrder.note,
      cancelReason: workOrder.cancelReason,
      updatedAt: workOrder.updatedAt,
      salesOrderLineId: workOrder.salesOrderLineId,
      employeeName: employee.name,
      displayName: appUser.displayName,
    })
    .from(workOrder)
    .innerJoin(item, eq(item.id, workOrder.itemId))
    .leftJoin(appUser, eq(appUser.id, workOrder.createdBy))
    .leftJoin(employee, eq(employee.id, appUser.employeeId))
    .where(where)
    .orderBy(asc(workOrder.plannedOn), desc(workOrder.id))
    .limit(filter.limit ?? WORK_ORDER_LIST_LIMIT);
  if (rows.length === 0) return [];

  const bases = await loadBomBases(rows.map((r) => r.bomId), asOf, db);
  const lineIds = [...new Set(rows.flatMap((r) => (r.salesOrderLineId === null ? [] : [r.salesOrderLineId])))];
  const linked =
    lineIds.length === 0
      ? []
      : await db
          .select({
            lineId: salesOrderLine.id,
            orderId: salesOrder.id,
            orderNo: salesOrder.orderNo,
            partnerName: partner.name,
            lineNo: salesOrderLine.lineNo,
            qty: salesOrderLine.qty,
            lineDueOn: salesOrderLine.dueOn,
            orderDueOn: salesOrder.dueOn,
            isCancelled: salesOrderLine.isCancelled,
            orderStatus: salesOrder.status,
          })
          .from(salesOrderLine)
          .innerJoin(salesOrder, eq(salesOrder.id, salesOrderLine.salesOrderId))
          .innerJoin(partner, eq(partner.id, salesOrder.partnerId))
          .where(inArray(salesOrderLine.id, lineIds));
  const demand = lineIds.length === 0 ? null : (options.demand ?? (await getOrderDemand(asOf, db)));
  const linkedById = new Map<number, LinkedOrderLine>(
    linked.map((l) => {
      const live = demand?.byLine.get(l.lineId) ?? null;
      const statusLabel = live
        ? BOARD_STATUS_LABELS[live.status]
        : l.isCancelled || l.orderStatus === "cancelled"
          ? BOARD_STATUS_LABELS.cancelled
          : BOARD_STATUS_LABELS.closed;
      return [
        l.lineId,
        { lineId: l.lineId, orderId: l.orderId, orderNo: l.orderNo, partnerName: l.partnerName, lineNo: l.lineNo, qty: l.qty, dueOn: l.lineDueOn ?? l.orderDueOn, remaining: live?.remaining ?? null, statusLabel },
      ];
    }),
  );

  return rows.flatMap((r) => {
    const basis = bases.get(r.bomId);
    if (!basis) return [];
    const materials = materialNeeds(basis, r.plannedQty);
    return [
      {
        id: r.id,
        woNo: r.woNo,
        itemId: r.itemId,
        itemCode: r.itemCode,
        itemName: r.itemName,
        unit: r.unit,
        plannedQty: r.plannedQty,
        plannedOn: r.plannedOn,
        status: r.status,
        note: r.note,
        cancelReason: r.cancelReason,
        version: r.updatedAt.getTime(),
        overdue: EDITABLE_WORK_ORDER_STATUSES.includes(r.status) && r.plannedOn < asOf,
        basis,
        materials,
        hasShortage: materials.some((m) => dec(m.shortage).gt(0)),
        linkedLine: r.salesOrderLineId === null ? null : (linkedById.get(r.salesOrderLineId) ?? null),
        createdByName: r.employeeName ?? r.displayName ?? null,
      },
    ];
  });
}

export async function getWorkOrder(id: number, asOf: string, db: DbOrTx = getDb()): Promise<WorkOrderView | null> {
  const rows = await listWorkOrders({ from: "9999-12-31", includeId: id }, asOf, {}, db);
  return rows.find((r) => r.id === id) ?? null;
}

// ───────────────────────── 품목별 필요수량 표(+ 과잉 생산예정) ─────────────────────────

export type PlanRow = {
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  /** 발주 잔량 */
  remaining: string;
  available: string;
  /** 미확정 교환·샘플 출고의 계획 수량(발주 조회가 가용재고에서 덜어 낸 값. 발주 잔량이 없는 품목은 0) */
  reservedOther: string;
  scheduled: string;
  /** 필요수량 = max(0, 잔량 − 가용 − 생산예정). 발주 조회(getOrderDemand)의 값 그대로 */
  required: string;
  /**
   * 과잉 생산예정 = 생산예정 − max(0, 잔량 − 가용재고) 가 0 보다 클 때 그 수량, 아니면 "0.000".
   * (재고로 못 채우는 수요보다 더 많이 만들 예정이라는 뜻. 발주가 취소·감량된 뒤 지시가 남았을 때 뜬다.)
   */
  overScheduled: string;
};

/**
 * 필요수량 표. 발주 잔량이 있는 품목(발주 조회의 requirements)에, 발주는 없지만 완료되지 않은 생산지시가 있는 품목을 더한다
 * — 발주가 취소된 뒤 남은 지시가 "과잉"으로 보이려면 그 품목이 표에 있어야 한다.
 */
export async function getPlanTable(asOf: string, options: { demand?: OrderDemand } = {}, db: DbOrTx = getDb()): Promise<PlanRow[]> {
  const demand = options.demand ?? (await getOrderDemand(asOf, db));
  const known = new Set(demand.requirements.map((r) => r.itemId));
  const openItems = await db
    .selectDistinct({ id: item.id, code: item.code, name: item.name, unit: item.unit })
    .from(workOrder)
    .innerJoin(item, eq(item.id, workOrder.itemId))
    .where(inArray(workOrder.status, [...OPEN_WORK_ORDER_STATUSES]));
  const extra = openItems.filter((i) => !known.has(i.id));
  const extraIds = extra.map((i) => i.id);
  const [available, scheduled] = await Promise.all([getAvailableQty(extraIds, asOf, db), getScheduledProductionQty(extraIds, db)]);

  const rows = [
    ...demand.requirements.map((r) => ({ ...r })),
    ...extra.map((i) => ({
      itemId: i.id,
      itemCode: i.code,
      itemName: i.name,
      unit: i.unit,
      remaining: toQty(0),
      available: available.get(i.id) ?? toQty(0),
      reservedOther: toQty(0),
      scheduled: scheduled.get(i.id) ?? toQty(0),
      required: toQty(0),
    })),
  ];
  return rows
    .map((r) => {
      const net = dec(r.remaining).minus(r.available);
      const over = dec(r.scheduled).minus(net.gt(0) ? net : 0);
      return { ...r, overScheduled: toQty(over.gt(0) ? over : 0) };
    })
    .sort((a, b) => a.itemCode.localeCompare(b.itemCode));
}

/** 지시에 참고로 연결할 수 있는 발주 줄(진행 중이고 잔량이 남은 줄). 납기 빠른 순. */
export type LinkableLine = { lineId: number; itemId: number; orderNo: string; partnerName: string; dueOn: string; remaining: string; shortage: string };

export function linkableLines(demand: OrderDemand): LinkableLine[] {
  return demand.lines
    .filter((l) => dec(l.remaining).gt(0))
    .map((l) => ({ lineId: l.lineId, itemId: l.itemId, orderNo: l.orderNo, partnerName: l.partnerName, dueOn: l.dueOn, remaining: l.remaining, shortage: l.shortage }));
}

// ───────────────────────── 자재 과부족(완료되지 않은 지시 전체) ─────────────────────────

export type MaterialOutlookRow = MaterialNeed & { workOrders: number };

/**
 * 완료되지 않은 생산지시 전체의 자재 소요 합계와 가용재고 대비 부족. 지시 하나씩은 넉넉해도 합치면 모자랄 수 있다.
 * 작업 중(in_progress)인 지시는 **아직 만들지 않은 수량**(계획 − 실적의 양품·불량·로스 합)만큼만 센다. 이미 만든 만큼의 자재는
 * 실적 등록 때 재고에서 빠졌으므로 다시 세면 이중이다(M7). 계획보다 더 만든 지시는 0 으로 본다.
 */
export async function getMaterialOutlook(asOf: string, db: DbOrTx = getDb()): Promise<MaterialOutlookRow[]> {
  const rows = await db
    .select({ id: workOrder.id, bomId: workOrder.bomId, plannedQty: workOrder.plannedQty, status: workOrder.status })
    .from(workOrder)
    .where(inArray(workOrder.status, [...OPEN_WORK_ORDER_STATUSES]));
  const produced = await getProducedTotals(rows.filter((r) => r.status === "in_progress").map((r) => r.id), db);
  const open = rows
    .map((r) => {
      const done = produced.get(r.id);
      const remaining = done ? dec(r.plannedQty).minus(done.good).minus(done.defect).minus(done.loss) : dec(r.plannedQty);
      return { bomId: r.bomId, plannedQty: toQty(remaining.gt(0) ? remaining : 0) };
    })
    .filter((r) => dec(r.plannedQty).gt(0));
  if (open.length === 0) return [];
  const bases = await loadBomBases(open.map((o) => o.bomId), asOf, db);
  const totals = new Map<number, MaterialOutlookRow>();
  for (const o of open) {
    const basis = bases.get(o.bomId);
    if (!basis) continue;
    for (const m of materialNeeds(basis, o.plannedQty)) {
      const prev = totals.get(m.itemId);
      const need = dec(prev?.need ?? "0").plus(m.need);
      const short = need.minus(m.available);
      totals.set(m.itemId, { ...m, need: toQty(need), shortage: toQty(short.gt(0) ? short : 0), workOrders: (prev?.workOrders ?? 0) + 1 });
    }
  }
  return [...totals.values()].sort((a, b) => a.code.localeCompare(b.code));
}

// ───────────────────────── 현황판 요약 ─────────────────────────

export type PlannedItemQty = { itemId: number; itemCode: string; itemName: string; unit: string; qty: string; workOrders: number };
export type ProductionSummary = {
  asOf: string;
  weekFrom: string;
  weekTo: string;
  /** 오늘·이번 주(월~일) 예정인 지시(취소 제외). 단위가 다른 품목을 합치지 않고 품목별로 준다 */
  today: { workOrders: number; items: PlannedItemQty[] };
  week: { workOrders: number; items: PlannedItemQty[] };
  /** 필요수량이 남은 품목, 많은 순 */
  topRequired: PlanRow[];
  /** 과잉 생산예정인 품목 수 */
  overScheduledItems: number;
  /** 예정일이 지났는데 시작하지 않은 지시 수 */
  overdueWorkOrders: number;
};

export const TOP_REQUIRED_LIMIT = 5;

function groupByItem(rows: { itemId: number; itemCode: string; itemName: string; unit: string; plannedQty: string }[]): PlannedItemQty[] {
  const out = new Map<number, PlannedItemQty>();
  for (const r of rows) {
    const prev = out.get(r.itemId);
    out.set(r.itemId, { itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName, unit: r.unit, qty: toQty(dec(prev?.qty ?? "0").plus(r.plannedQty)), workOrders: (prev?.workOrders ?? 0) + 1 });
  }
  return [...out.values()].sort((a, b) => a.itemCode.localeCompare(b.itemCode));
}

export async function getProductionSummary(asOf: string, db: DbOrTx = getDb()): Promise<ProductionSummary> {
  const weekFrom = weekStartOf(asOf);
  const weekTo = addDays(weekFrom, 6);
  const [weekRows, plan, overdue] = await Promise.all([
    db
      .select({ itemId: workOrder.itemId, itemCode: item.code, itemName: item.name, unit: item.unit, plannedQty: workOrder.plannedQty, plannedOn: workOrder.plannedOn })
      .from(workOrder)
      .innerJoin(item, eq(item.id, workOrder.itemId))
      .where(and(gte(workOrder.plannedOn, weekFrom), lte(workOrder.plannedOn, weekTo), inArray(workOrder.status, ["planned", "released", "in_progress", "completed"]))),
    getPlanTable(asOf, {}, db),
    db
      .select({ id: workOrder.id })
      .from(workOrder)
      .where(and(inArray(workOrder.status, [...EDITABLE_WORK_ORDER_STATUSES]), lte(workOrder.plannedOn, addDays(asOf, -1)))),
  ]);
  const todayRows = weekRows.filter((r) => r.plannedOn === asOf);
  return {
    asOf,
    weekFrom,
    weekTo,
    today: { workOrders: todayRows.length, items: groupByItem(todayRows) },
    week: { workOrders: weekRows.length, items: groupByItem(weekRows) },
    topRequired: plan
      .filter((r) => dec(r.required).gt(0))
      .sort((a, b) => dec(b.required).cmp(a.required) || a.itemCode.localeCompare(b.itemCode))
      .slice(0, TOP_REQUIRED_LIMIT),
    overScheduledItems: plan.filter((r) => dec(r.overScheduled).gt(0)).length,
    overdueWorkOrders: overdue.length,
  };
}
