import { and, asc, desc, eq, gte, inArray, lt, lte, ne, sql, type SQL } from "drizzle-orm";
import {
  appUser,
  employee,
  item,
  partner,
  partnerItemPrice,
  position,
  salesLead,
  salesOrder,
  salesOrderChange,
  salesOrderLine,
  type PartnerRegion,
  type SalesLeadStage,
  type SalesOrderChangeType,
  type SalesOrderStatus,
} from "@/db/schema";
import { formatDateTime } from "@/lib/clock";
import { diffDays } from "@/lib/dates";
import { getDb, type DbOrTx } from "@/lib/db";
import { dec, formatAmount, formatQty, toAmount, toQty } from "@/lib/decimal";
import { getAvailableQty } from "@/modules/inventory/queries";
import { getScheduledProductionQty } from "@/modules/production/queries";
import { getOpenNonOrderPlannedQty, getShippedAndPlanned, NO_SHIPMENT } from "@/modules/shipping/queries";
import { LINE_STATUSES, OPEN_LEAD_STAGES, type BoardStatus, type BoardStatusFilter, type LineStatus } from "./labels";
import type { ChangeLineSnapshot, ChangeSnapshot } from "./service";

/**
 * 발주 조회. 읽기 전용이고 날짜가 들어가는 파생(지연·줄 상태·필요수량)은 모두 asOf 를 받는다.
 * 출고 수량·잔량·줄 상태·필요수량은 저장하지 않고 여기서 매번 계산한다.
 * 금액(단가·발주 금액·예상 금액)은 호출하는 쪽이 `includeAmount: can(user, "view_amount")` 를 넘겼을 때만 채운다.
 */

// ───────────────────────── 수요(잔량) 계산: 줄 상태와 필요수량의 한 벌 ─────────────────────────

/** 진행 중(확정)인 발주의 살아 있는 줄 하나와 그 파생값 */
export type DemandLine = {
  orderId: number;
  orderNo: string;
  partnerId: number;
  partnerName: string;
  region: PartnerRegion;
  lineId: number;
  lineNo: number;
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  qty: string;
  /** 줄 납기(줄에 없으면 발주의 납기) */
  dueOn: string;
  /** 확정 출고 수량 */
  shipped: string;
  /** 미확정 출고 계획 수량 */
  openPlanned: string;
  /** 잔량 = max(0, 발주 − 출고) */
  remaining: string;
  /** 잔량 가운데 가용재고로 채운 수량 */
  fromStock: string;
  /** 잔량 가운데 생산예정으로 채운 수량 */
  fromScheduled: string;
  /** 잔량 가운데 어느 것으로도 채우지 못한 수량(= 이 줄 몫의 생산 필요수량) */
  shortage: string;
  status: LineStatus;
  /** 납기 지연 = 미출고(잔량 > 0)이면서 납기 < asOf */
  delayed: boolean;
};

/** 품목별 필요수량 한 줄. required = max(0, 발주잔량 − 가용재고 − 생산예정). 화면의 숫자는 이것 하나다. 가용재고는 교환·샘플 출고 예정분을 뺀 값이다. */
export type RequirementRow = {
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  /** 발주잔량(진행 중인 발주의 미출고 수량 합계) */
  remaining: string;
  /** 가용재고(출고 가능 상태이고 asOf 기준 만료되지 않은 LOT)에서 미확정 교환·샘플 출고의 계획 수량(reservedOther)을 뺀 값(0 이상) */
  available: string;
  /** 미확정(planned·picking) 교환·샘플 출고의 계획 수량. 발주 줄이 없어 잔량에 들지 않으므로 가용재고에서 덜어 낸다 */
  reservedOther: string;
  /** 생산예정(완료되지 않은 생산지시의 계획 수량 합계) */
  scheduled: string;
  required: string;
};

export type OrderDemand = { asOf: string; lines: DemandLine[]; byLine: Map<number, DemandLine>; requirements: RequirementRow[] };

/**
 * 진행 중인 발주 전체의 잔량을 품목별로 모아, 납기가 빠른 줄부터(납기 → 발주 id → 줄 번호) 가용재고 → 생산예정 순으로 채운다.
 * 줄 상태와 품목별 필요수량이 여기 한 곳에서 나오므로 "줄 부족분의 합 = 품목 필요수량"이 항상 성립한다.
 * 보드의 필터(상태·거래처·기간)는 이 계산 뒤에 건다. 먼저 걸면 보이는 줄만으로 재고를 나눠 줄 상태가 달라진다.
 */
export async function getOrderDemand(asOf: string, db: DbOrTx = getDb()): Promise<OrderDemand> {
  const rows = await db
    .select({
      orderId: salesOrder.id,
      orderNo: salesOrder.orderNo,
      partnerId: partner.id,
      partnerName: partner.name,
      region: partner.region,
      lineId: salesOrderLine.id,
      lineNo: salesOrderLine.lineNo,
      itemId: item.id,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      qty: salesOrderLine.qty,
      dueOn: sql<string>`coalesce(${salesOrderLine.dueOn}, ${salesOrder.dueOn})::text`,
    })
    .from(salesOrderLine)
    .innerJoin(salesOrder, eq(salesOrder.id, salesOrderLine.salesOrderId))
    .innerJoin(partner, eq(partner.id, salesOrder.partnerId))
    .innerJoin(item, eq(item.id, salesOrderLine.itemId))
    .where(and(eq(salesOrder.status, "confirmed"), eq(salesOrderLine.isCancelled, false)));

  const shipments = await getShippedAndPlanned(rows.map((r) => r.lineId), db);
  const withRemaining = rows.map((r) => {
    const ship = shipments.get(r.lineId) ?? NO_SHIPMENT;
    const left = dec(r.qty).minus(ship.shipped);
    return { ...r, shipped: ship.shipped, openPlanned: ship.openPlanned, remaining: left.gt(0) ? left : dec(0) };
  });

  const itemIds = [...new Set(withRemaining.filter((r) => r.remaining.gt(0)).map((r) => r.itemId))];
  // 차례로 읽는다: service 가 트랜잭션(커넥션 하나)을 넘겨 부르기도 해서, 한 커넥션에 질의를 겹쳐 보내지 않는다(pg 9 에서 없어지는 동작).
  const rawAvailable = await getAvailableQty(itemIds, asOf, db);
  const scheduled = await getScheduledProductionQty(itemIds, db);
  const otherPlanned = await getOpenNonOrderPlannedQty(itemIds, db);
  // 미확정 교환·샘플 출고가 가져갈 수량은 발주에 줄 수 없는 재고다. 가용재고에서 먼저 덜어 낸다(0 아래로는 내리지 않는다).
  const available = new Map(
    itemIds.map((id) => {
      const net = dec(rawAvailable.get(id) ?? "0").minus(otherPlanned.get(id) ?? "0");
      return [id, toQty(net.gt(0) ? net : 0)] as const;
    }),
  );

  const sorted = [...withRemaining].sort((a, b) => (a.dueOn < b.dueOn ? -1 : a.dueOn > b.dueOn ? 1 : a.orderId - b.orderId || a.lineNo - b.lineNo));
  const stockLeft = new Map(itemIds.map((id) => [id, dec(available.get(id) ?? "0")]));
  const scheduledLeft = new Map(itemIds.map((id) => [id, dec(scheduled.get(id) ?? "0")]));
  const totals = new Map<number, { remaining: ReturnType<typeof dec>; row: (typeof sorted)[number] }>();

  const lines: DemandLine[] = sorted.map((r) => {
    let rest = r.remaining;
    const take = (pool: Map<number, ReturnType<typeof dec>>) => {
      const left = pool.get(r.itemId) ?? dec(0);
      const used = left.lt(rest) ? left : rest;
      pool.set(r.itemId, left.minus(used));
      rest = rest.minus(used);
      return used;
    };
    const fromStock = take(stockLeft);
    const fromScheduled = take(scheduledLeft);
    const shortage = rest;
    let status: LineStatus;
    if (r.remaining.eq(0)) status = "shipped";
    else if (dec(r.shipped).gt(0)) status = "partial";
    else if (shortage.gt(0)) status = "needed";
    else if (fromScheduled.gt(0)) status = "scheduled";
    else status = "ready";
    if (r.remaining.gt(0)) {
      const total = totals.get(r.itemId);
      totals.set(r.itemId, { remaining: (total?.remaining ?? dec(0)).plus(r.remaining), row: r });
    }
    return {
      ...r,
      remaining: toQty(r.remaining),
      fromStock: toQty(fromStock),
      fromScheduled: toQty(fromScheduled),
      shortage: toQty(shortage),
      status,
      delayed: r.remaining.gt(0) && r.dueOn < asOf,
    };
  });

  const requirements: RequirementRow[] = [...totals.entries()]
    .map(([itemId, { remaining, row }]) => {
      const a = dec(available.get(itemId) ?? "0");
      const s = dec(scheduled.get(itemId) ?? "0");
      const need = remaining.minus(a).minus(s);
      return {
        itemId,
        itemCode: row.itemCode,
        itemName: row.itemName,
        unit: row.unit,
        remaining: toQty(remaining),
        available: toQty(a),
        reservedOther: toQty(otherPlanned.get(itemId) ?? "0"),
        scheduled: toQty(s),
        required: toQty(need.gt(0) ? need : 0),
      };
    })
    .sort((a, b) => a.itemCode.localeCompare(b.itemCode));

  return { asOf, lines, byLine: new Map(lines.map((l) => [l.lineId, l])), requirements };
}

/** 품목별 생산 필요수량 = max(0, 발주잔량 − 가용재고 − 생산예정). 발주 잔량이 있는 품목만 나온다. */
export async function productionRequirement(asOf: string, db: DbOrTx = getDb()): Promise<RequirementRow[]> {
  return (await getOrderDemand(asOf, db)).requirements;
}

// ───────────────────────── 주의 필요(조건형, 저장하지 않는다) ─────────────────────────

/** 납기가 며칠 안으로 다가온 미출고를 "납기 임박"으로 본다(당일 포함) */
export const DUE_SOON_DAYS = 3;

export type AttentionCount = { orders: number; lines: number };
export type OrderAttention = {
  /** 납기 지연: 미출고이면서 납기 < asOf */
  delayed: AttentionCount;
  /** 미출고: 잔량 > 0 (지연 포함) */
  unshipped: AttentionCount;
  /** 납기 임박 미출고: 0 ≤ 납기 − asOf ≤ DUE_SOON_DAYS */
  dueSoon: AttentionCount;
  /** 지연 줄(납기 빠른 순) */
  delayedLines: (DemandLine & { daysLate: number })[];
};

function countOf(lines: readonly DemandLine[]): AttentionCount {
  return { orders: new Set(lines.map((l) => l.orderId)).size, lines: lines.length };
}

/**
 * 발주의 "주의 필요". 건수의 단위는 발주(orders)이고 줄 수(lines)를 함께 준다.
 * 현황판의 주의 목록·발주 패널·보드의 지연 강조가 모두 같은 계산(getOrderDemand)을 쓴다.
 */
export function orderAttentionFrom(demand: OrderDemand): OrderAttention {
  const unshipped = demand.lines.filter((l) => dec(l.remaining).gt(0));
  const delayed = unshipped.filter((l) => l.delayed);
  const dueSoon = unshipped.filter((l) => {
    const days = diffDays(demand.asOf, l.dueOn);
    return days >= 0 && days <= DUE_SOON_DAYS;
  });
  return {
    delayed: countOf(delayed),
    unshipped: countOf(unshipped),
    dueSoon: countOf(dueSoon),
    delayedLines: delayed.map((l) => ({ ...l, daysLate: diffDays(l.dueOn, demand.asOf) })),
  };
}

export async function getOrderAttention(asOf: string, db: DbOrTx = getDb()): Promise<OrderAttention> {
  return orderAttentionFrom(await getOrderDemand(asOf, db));
}

// ───────────────────────── 발주 현황 보드 ─────────────────────────

export type BoardFilter = {
  status?: BoardStatusFilter;
  region?: PartnerRegion | "all";
  partnerId?: number | null;
  /** 납기 기간(발주의 납기 기준, 양 끝 포함) */
  dueFrom?: string | null;
  dueTo?: string | null;
  /** 조건과 상관없이 함께 보여 줄 발주(알림에서 넘어온 경우) */
  includeOrderId?: number | null;
};

export type BoardLine = {
  id: number;
  lineNo: number;
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  qty: string;
  /** view_amount 가 없으면 null */
  unitPrice: string | null;
  amount: string | null;
  /** 실제로 적용되는 납기(줄 납기, 없으면 발주 납기) */
  dueOn: string;
  /** 줄에 따로 적은 납기(없으면 null) */
  ownDueOn: string | null;
  note: string | null;
  isCancelled: boolean;
  shipped: string;
  openPlanned: string;
  remaining: string;
  shortage: string;
  status: BoardStatus;
  delayed: boolean;
  daysLate: number;
};

export type ChangeEntry = { label: string; before: string | null; after: string | null };
export type OrderChangeView = {
  id: number;
  revision: number;
  changeType: SalesOrderChangeType;
  reason: string;
  changedAt: Date;
  /** 화면에 보일 시각(서울) */
  changedAtText: string;
  changedByName: string | null;
  entries: ChangeEntry[];
};

export type BoardOrder = {
  id: number;
  orderNo: string;
  partnerId: number;
  partnerName: string;
  region: PartnerRegion;
  currency: string;
  exchangeRate: string;
  orderedOn: string;
  dueOn: string;
  /** 파생 상태(가장 뒤처진 줄의 상태, 또는 취소·종결) */
  status: BoardStatus;
  rawStatus: SalesOrderStatus;
  revision: number;
  shipTo: string | null;
  partnerOrderRef: string | null;
  note: string | null;
  delayed: boolean;
  /** 발주 금액(발주 통화). view_amount 가 없으면 null */
  amount: string | null;
  /** 발주 금액의 원화 환산 */
  amountKrw: string | null;
  lines: BoardLine[];
  changes: OrderChangeView[];
};

export const BOARD_ORDER_LIMIT = 200;

const LINE_RANK: Record<LineStatus, number> = Object.fromEntries(LINE_STATUSES.map((s, i) => [s, i])) as Record<LineStatus, number>;

/**
 * 발주 현황 보드(전 부서 공유 표). 발주 → 줄. 진행 중은 납기 빠른 순, 종결·취소·전체는 납기 늦은 순.
 * 상태·지연은 getOrderDemand 의 결과로 정하고, 필터는 그 뒤에 건다.
 */
export async function listOrderBoard(
  filter: BoardFilter,
  asOf: string,
  options: { includeAmount: boolean; demand?: OrderDemand },
  db: DbOrTx = getDb(),
): Promise<BoardOrder[]> {
  const out = await collectBoardOrders(filter, asOf, options, BOARD_ORDER_LIMIT, db);
  await attachOrderChanges(out, options.includeAmount, db);
  return out;
}

/**
 * 발주 보드의 한 쪽(쪽 나누기, 2026-12-04). 조건에 맞는 발주를 모두 판정한 뒤(상태 필터가 파생값이라 SQL 로 셀 수 없다)
 * offset 부터 limit 건을 자르고, 변경 이력은 그 쪽의 발주만 읽는다.
 */
export async function listOrderBoardPage(
  filter: BoardFilter,
  asOf: string,
  options: { includeAmount: boolean; demand?: OrderDemand },
  paging: { offset: number; limit: number },
  db: DbOrTx = getDb(),
): Promise<{ orders: BoardOrder[]; total: number }> {
  // 건수·쪽 경계는 조건만으로 정한다. 알림에서 넘어온 발주(includeOrderId)는 건수에 넣지 않고, 이 쪽에 없으면 맨 위에 덧붙인다(패널이 열려야 한다).
  const { includeOrderId, ...conditions } = filter;
  const all = await collectBoardOrders(conditions, asOf, options, null, db);
  const orders = all.slice(paging.offset, paging.offset + paging.limit);
  if (includeOrderId && !orders.some((o) => o.id === includeOrderId)) {
    const included = all.find((o) => o.id === includeOrderId) ?? (await collectBoardOrders({}, asOf, options, null, db, includeOrderId))[0];
    if (included) orders.unshift(included);
  }
  await attachOrderChanges(orders, options.includeAmount, db);
  return { orders, total: all.length };
}

async function attachOrderChanges(out: BoardOrder[], includeAmount: boolean, db: DbOrTx): Promise<void> {
  const changed = out.filter((o) => o.revision > 0).map((o) => o.id);
  const changes = await listOrderChanges(changed, { includeAmount }, db);
  for (const o of out) o.changes = changes.get(o.id) ?? [];
}

async function collectBoardOrders(
  filter: BoardFilter,
  asOf: string,
  options: { includeAmount: boolean; demand?: OrderDemand },
  cap: number | null,
  db: DbOrTx,
  /** 이 발주 하나만 읽는다(조건 무시) */
  onlyOrderId?: number,
): Promise<BoardOrder[]> {
  const status = filter.status ?? "active";
  const conditions: (SQL | undefined)[] = [];
  if (status === "cancelled") conditions.push(eq(salesOrder.status, "cancelled"));
  else if (status === "closed") conditions.push(eq(salesOrder.status, "closed"));
  else if (status !== "all") conditions.push(eq(salesOrder.status, "confirmed"));
  if (filter.region && filter.region !== "all") conditions.push(eq(partner.region, filter.region));
  if (filter.partnerId) conditions.push(eq(salesOrder.partnerId, filter.partnerId));
  if (filter.dueFrom) conditions.push(gte(salesOrder.dueOn, filter.dueFrom));
  if (filter.dueTo) conditions.push(lte(salesOrder.dueOn, filter.dueTo));
  const where = onlyOrderId ? eq(salesOrder.id, onlyOrderId) : filter.includeOrderId ? sql`(${and(...conditions) ?? sql`true`}) or ${salesOrder.id} = ${filter.includeOrderId}` : and(...conditions);
  const newestFirst = status === "all" || status === "closed" || status === "cancelled";

  const orders = await db
    .select({
      id: salesOrder.id,
      orderNo: salesOrder.orderNo,
      partnerId: partner.id,
      partnerName: partner.name,
      region: partner.region,
      currency: salesOrder.currency,
      exchangeRate: salesOrder.exchangeRate,
      orderedOn: salesOrder.orderedOn,
      dueOn: salesOrder.dueOn,
      rawStatus: salesOrder.status,
      revision: salesOrder.revision,
      shipTo: salesOrder.shipTo,
      partnerOrderRef: salesOrder.partnerOrderRef,
      note: salesOrder.note,
    })
    .from(salesOrder)
    .innerJoin(partner, eq(partner.id, salesOrder.partnerId))
    .where(where)
    .orderBy(newestFirst ? desc(salesOrder.dueOn) : asc(salesOrder.dueOn), newestFirst ? desc(salesOrder.id) : asc(salesOrder.id));
  if (orders.length === 0) return [];

  const orderIds = orders.map((o) => o.id);
  const lineRows = await db
    .select({
      id: salesOrderLine.id,
      orderId: salesOrderLine.salesOrderId,
      lineNo: salesOrderLine.lineNo,
      itemId: item.id,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      qty: salesOrderLine.qty,
      unitPrice: salesOrderLine.unitPrice,
      ownDueOn: salesOrderLine.dueOn,
      note: salesOrderLine.note,
      isCancelled: salesOrderLine.isCancelled,
    })
    .from(salesOrderLine)
    .innerJoin(item, eq(item.id, salesOrderLine.itemId))
    .where(inArray(salesOrderLine.salesOrderId, orderIds))
    .orderBy(asc(salesOrderLine.salesOrderId), asc(salesOrderLine.lineNo));

  const demand = options.demand ?? (await getOrderDemand(asOf, db));
  // 종결·취소 발주의 줄은 수요 계산에 없으므로 출고 수량만 따로 읽는다.
  const outside = lineRows.filter((l) => !demand.byLine.has(l.id)).map((l) => l.id);
  const outsideShipments = await getShippedAndPlanned(outside, db);

  const out: BoardOrder[] = [];
  for (const o of orders) {
    let amount = dec(0);
    const lines: BoardLine[] = lineRows
      .filter((l) => l.orderId === o.id)
      .map((l) => {
        const dueOn = l.ownDueOn ?? o.dueOn;
        const d = demand.byLine.get(l.id);
        const ship = d ?? outsideShipments.get(l.id) ?? NO_SHIPMENT;
        let lineStatus: BoardStatus;
        if (o.rawStatus === "cancelled" || l.isCancelled) lineStatus = "cancelled";
        else if (d) lineStatus = d.status;
        else lineStatus = dec(ship.shipped).gte(l.qty) ? "shipped" : "closed";
        const lineAmount = dec(l.qty).times(l.unitPrice);
        if (!l.isCancelled) amount = amount.plus(lineAmount);
        const delayed = d?.delayed ?? false;
        return {
          id: l.id,
          lineNo: l.lineNo,
          itemId: l.itemId,
          itemCode: l.itemCode,
          itemName: l.itemName,
          unit: l.unit,
          qty: l.qty,
          unitPrice: options.includeAmount ? l.unitPrice : null,
          amount: options.includeAmount ? toAmount(lineAmount) : null,
          dueOn,
          ownDueOn: l.ownDueOn,
          note: l.note,
          isCancelled: l.isCancelled,
          shipped: ship.shipped,
          openPlanned: ship.openPlanned,
          remaining: d?.remaining ?? toQty(0),
          shortage: d?.shortage ?? toQty(0),
          status: lineStatus,
          delayed,
          daysLate: delayed ? diffDays(dueOn, asOf) : 0,
        };
      });

    let orderStatus: BoardStatus;
    if (o.rawStatus === "cancelled") orderStatus = "cancelled";
    else if (o.rawStatus === "closed") orderStatus = "closed";
    else {
      const live = lines.filter((l) => !l.isCancelled).map((l) => l.status as LineStatus);
      orderStatus = live.reduce<LineStatus>((worst, s) => (LINE_RANK[s] > LINE_RANK[worst] ? s : worst), "shipped");
    }
    const delayed = lines.some((l) => l.delayed);

    const keep =
      o.id === filter.includeOrderId ||
      status === "all" ||
      status === "active" ||
      status === "closed" ||
      status === "cancelled" ||
      (status === "delayed" ? delayed : orderStatus === status);
    if (!keep) continue;

    out.push({
      ...o,
      status: orderStatus,
      delayed,
      amount: options.includeAmount ? toAmount(amount) : null,
      amountKrw: options.includeAmount ? toAmount(amount.times(o.exchangeRate)) : null,
      lines,
      changes: [],
    });
    if (cap !== null && out.length >= cap) break;
  }
  return out;
}

// ───────────────────────── 변경 이력 ─────────────────────────

const HIDDEN = "비공개";

function textOf(value: string | null | undefined, empty = "없음"): string {
  return value === null || value === undefined || value === "" ? empty : value;
}

/** before / after 스냅샷을 화면에 보일 "항목: 전 → 후" 줄로 푼다. 단가는 금액 권한이 없으면 값을 가린다. */
function changeEntries(before: ChangeSnapshot | null, after: ChangeSnapshot | null, includeAmount: boolean): ChangeEntry[] {
  const b = before ?? {};
  const a = after ?? {};
  const out: ChangeEntry[] = [];
  if (a.status !== undefined) {
    const label = (s: SalesOrderStatus | undefined) => (s === "cancelled" ? "취소" : s === "closed" ? "종결" : "확정");
    out.push({ label: "상태", before: label(b.status), after: label(a.status) });
  }
  if (a.dueOn !== undefined) out.push({ label: "납기", before: textOf(b.dueOn), after: textOf(a.dueOn) });
  if (a.exchangeRate !== undefined) out.push({ label: "환율", before: textOf(b.exchangeRate), after: textOf(a.exchangeRate) });
  if (a.shipTo !== undefined) out.push({ label: "배송지", before: textOf(b.shipTo), after: textOf(a.shipTo) });
  if (a.partnerOrderRef !== undefined) out.push({ label: "거래처 발주번호", before: textOf(b.partnerOrderRef), after: textOf(a.partnerOrderRef) });
  if (a.note !== undefined) out.push({ label: "메모", before: textOf(b.note), after: textOf(a.note) });

  const beforeById = new Map<number, ChangeLineSnapshot>((b.lines ?? []).map((l) => [l.lineId, l]));
  for (const line of a.lines ?? []) {
    const prev = beforeById.get(line.lineId);
    const name = `${line.lineNo}번 줄 ${line.itemName}`;
    const price = (v: string | undefined) => (v === undefined ? null : includeAmount ? formatAmount(v) : HIDDEN);
    if (!prev) {
      out.push({ label: `${name} 추가`, before: null, after: `${formatQty(line.qty ?? "0")} ${line.unit}` });
      if (line.unitPrice !== undefined) out.push({ label: `${name} 단가`, before: null, after: price(line.unitPrice) });
      continue;
    }
    if (line.isCancelled) {
      out.push({ label: `${name} 취소`, before: `${formatQty(prev.qty ?? "0")} ${line.unit}`, after: "취소" });
      continue;
    }
    if (line.qty !== undefined) out.push({ label: `${name} 수량`, before: `${formatQty(prev.qty ?? "0")} ${line.unit}`, after: `${formatQty(line.qty)} ${line.unit}` });
    if (line.unitPrice !== undefined) out.push({ label: `${name} 단가`, before: price(prev.unitPrice), after: price(line.unitPrice) });
    if (line.dueOn !== undefined) out.push({ label: `${name} 납기`, before: textOf(prev.dueOn, "발주 납기"), after: textOf(line.dueOn, "발주 납기") });
    if (line.note !== undefined) out.push({ label: `${name} 메모`, before: textOf(prev.note), after: textOf(line.note) });
  }
  return out;
}

/** 발주별 변경·취소 이력(최근 것이 위). 단가 값은 includeAmount 가 false 면 "비공개"로 바꿔 돌려준다. */
export async function listOrderChanges(
  orderIds: readonly number[],
  options: { includeAmount: boolean },
  db: DbOrTx = getDb(),
): Promise<Map<number, OrderChangeView[]>> {
  const out = new Map<number, OrderChangeView[]>();
  if (orderIds.length === 0) return out;
  const rows = await db
    .select({
      id: salesOrderChange.id,
      orderId: salesOrderChange.salesOrderId,
      revision: salesOrderChange.revision,
      changeType: salesOrderChange.changeType,
      before: salesOrderChange.before,
      after: salesOrderChange.after,
      reason: salesOrderChange.reason,
      changedAt: salesOrderChange.changedAt,
      employeeName: employee.name,
      displayName: appUser.displayName,
    })
    .from(salesOrderChange)
    .leftJoin(appUser, eq(appUser.id, salesOrderChange.changedBy))
    .leftJoin(employee, eq(employee.id, appUser.employeeId))
    .where(inArray(salesOrderChange.salesOrderId, [...orderIds]))
    .orderBy(desc(salesOrderChange.revision), desc(salesOrderChange.id));
  for (const r of rows) {
    const list = out.get(r.orderId) ?? [];
    list.push({
      id: r.id,
      revision: r.revision,
      changeType: r.changeType,
      reason: r.reason,
      changedAt: r.changedAt,
      changedAtText: formatDateTime(r.changedAt),
      changedByName: r.employeeName ?? r.displayName ?? null,
      entries: changeEntries(r.before as ChangeSnapshot | null, r.after as ChangeSnapshot | null, options.includeAmount),
    });
    out.set(r.orderId, list);
  }
  return out;
}

// ───────────────────────── 현황판 요약 ─────────────────────────

export type AmountCount = { count: number; amountKrw: string | null };
export type LeadStageSummary = { stage: SalesLeadStage; count: number; amounts: { currency: string; amount: string }[] };
export type OrderSummary = {
  /** 오늘(asOf) 발주일인 발주 */
  today: AmountCount;
  /** 이번 달(asOf 가 속한 달) 발주일인 발주 */
  month: AmountCount;
  /** 이번 달 발주의 국내·해외 */
  domestic: AmountCount;
  overseas: AmountCount;
  attention: OrderAttention;
  /** 진행 중인 영업 진행의 단계별 건수·예상 금액(통화별). lead.view 가 없으면 null */
  leads: LeadStageSummary[] | null;
};

function monthRange(asOf: string): { from: string; before: string } {
  const year = Number(asOf.slice(0, 4));
  const month = Number(asOf.slice(5, 7));
  const next = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  return { from: `${asOf.slice(0, 7)}-01`, before: next };
}

/**
 * 현황판 발주 패널의 숫자. 금액은 "발주 금액"(발주일 기준, 원화 환산 = 수량 × 단가 × 환율)이고
 * 취소된 발주와 취소된 줄은 뺀다. includeAmount 가 false 면 건수만 준다.
 */
export async function getOrderSummary(
  asOf: string,
  options: { includeAmount: boolean; includeLeads: boolean },
  db: DbOrTx = getDb(),
): Promise<OrderSummary> {
  const { from, before } = monthRange(asOf);
  const rows = await db
    .select({
      orderedOn: salesOrder.orderedOn,
      region: partner.region,
      amountKrw: sql<string>`coalesce((
        select sum(l.qty * l.unit_price) from sales_order_line l where l.sales_order_id = "sales_order"."id" and not l.is_cancelled
      ), 0) * ${salesOrder.exchangeRate}`,
    })
    .from(salesOrder)
    .innerJoin(partner, eq(partner.id, salesOrder.partnerId))
    .where(and(ne(salesOrder.status, "cancelled"), gte(salesOrder.orderedOn, from), lt(salesOrder.orderedOn, before)));

  const bucket = () => ({ count: 0, amount: dec(0) });
  const acc = { today: bucket(), month: bucket(), domestic: bucket(), overseas: bucket() };
  for (const r of rows) {
    const targets = [acc.month, r.region === "overseas" ? acc.overseas : acc.domestic, ...(r.orderedOn === asOf ? [acc.today] : [])];
    for (const t of targets) {
      t.count += 1;
      t.amount = t.amount.plus(r.amountKrw);
    }
  }
  const view = (b: ReturnType<typeof bucket>): AmountCount => ({ count: b.count, amountKrw: options.includeAmount ? toAmount(b.amount) : null });

  let leads: LeadStageSummary[] | null = null;
  if (options.includeLeads) {
    const leadRows = await db
      .select({ stage: salesLead.stage, currency: salesLead.currency, expectedAmount: salesLead.expectedAmount })
      .from(salesLead)
      .where(inArray(salesLead.stage, [...OPEN_LEAD_STAGES]));
    leads = OPEN_LEAD_STAGES.map((stage) => {
      const mine = leadRows.filter((r) => r.stage === stage);
      const byCurrency = new Map<string, ReturnType<typeof dec>>();
      if (options.includeAmount) {
        for (const r of mine) {
          if (r.expectedAmount === null) continue;
          byCurrency.set(r.currency, (byCurrency.get(r.currency) ?? dec(0)).plus(r.expectedAmount));
        }
      }
      return {
        stage,
        count: mine.length,
        amounts: [...byCurrency.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: toAmount(amount) })),
      };
    });
  }

  return {
    today: view(acc.today),
    month: view(acc.month),
    domestic: view(acc.domestic),
    overseas: view(acc.overseas),
    attention: await getOrderAttention(asOf, db),
    leads,
  };
}

// ───────────────────────── 영업 진행 ─────────────────────────

export const LEAD_STAGE_FILTERS = ["open", "all", "lead", "contact", "quote", "negotiation", "won", "lost"] as const;
export type LeadStageFilter = (typeof LEAD_STAGE_FILTERS)[number];
export type LeadFilter = { stage?: LeadStageFilter; region?: PartnerRegion | "all" };

/** 영업 진행 목록(최근에 고친 것이 위). 예상 금액은 includeAmount 일 때만. */
export async function listLeads(filter: LeadFilter, options: { includeAmount: boolean }, db: DbOrTx = getDb()) {
  const stage = filter.stage ?? "open";
  const conditions: (SQL | undefined)[] = [];
  if (stage === "open") conditions.push(inArray(salesLead.stage, [...OPEN_LEAD_STAGES]));
  else if (stage !== "all") conditions.push(eq(salesLead.stage, stage));
  if (filter.region && filter.region !== "all") conditions.push(eq(salesLead.region, filter.region));
  const rows = await db
    .select({
      id: salesLead.id,
      partnerId: salesLead.partnerId,
      partnerName: partner.name,
      prospectName: salesLead.prospectName,
      region: salesLead.region,
      stage: salesLead.stage,
      expectedAmount: salesLead.expectedAmount,
      currency: salesLead.currency,
      note: salesLead.note,
      ownerPositionId: salesLead.ownerPositionId,
      ownerPositionName: position.name,
      updatedAt: salesLead.updatedAt,
    })
    .from(salesLead)
    .leftJoin(partner, eq(partner.id, salesLead.partnerId))
    .leftJoin(position, eq(position.id, salesLead.ownerPositionId))
    .where(and(...conditions))
    .orderBy(desc(salesLead.updatedAt), desc(salesLead.id));
  return rows.map((r) => ({
    ...r,
    /** 화면에 보일 이름(거래처명 또는 잠재 거래처 이름) */
    name: r.partnerName ?? r.prospectName ?? "",
    expectedAmount: options.includeAmount ? r.expectedAmount : null,
  }));
}
export type LeadRow = Awaited<ReturnType<typeof listLeads>>[number];

// ───────────────────────── 폼 선택지 ─────────────────────────

/** 발주를 넣을 수 있는 거래처(사용 중인 판매 거래처) */
export async function listCustomerOptions(db: DbOrTx = getDb()) {
  return db
    .select({ id: partner.id, code: partner.code, name: partner.name, region: partner.region, currency: partner.currency })
    .from(partner)
    .where(and(eq(partner.isActive, true), eq(partner.isCustomer, true)))
    .orderBy(asc(partner.code));
}
export type CustomerOption = Awaited<ReturnType<typeof listCustomerOptions>>[number];

/** 거래처별 판매 단가(발주 줄의 기본 단가). 금액이므로 발주를 등록·수정하는 사람(order.edit)에게만 넘긴다. */
export async function listPartnerItemPrices(db: DbOrTx = getDb()) {
  return db
    .select({ partnerId: partnerItemPrice.partnerId, itemId: partnerItemPrice.itemId, unitPrice: partnerItemPrice.unitPrice })
    .from(partnerItemPrice)
    .orderBy(asc(partnerItemPrice.partnerId), asc(partnerItemPrice.itemId));
}
export type PartnerItemPriceRow = Awaited<ReturnType<typeof listPartnerItemPrices>>[number];

/** 영업 진행의 담당 직무 선택지(사용 중인 직무) */
export async function listPositionOptions(db: DbOrTx = getDb()) {
  return db.select({ id: position.id, name: position.name }).from(position).where(eq(position.isActive, true)).orderBy(asc(position.sortOrder), asc(position.id));
}
export type PositionOption = Awaited<ReturnType<typeof listPositionOptions>>[number];
