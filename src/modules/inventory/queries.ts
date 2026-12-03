import { and, asc, desc, eq, exists, gte, ilike, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import {
  appUser,
  bom,
  bomLine,
  employee,
  item,
  itemBarcode,
  lot,
  stockLedger,
  warehouse,
  type ItemType,
  type LotStatus,
  type MoveType,
} from "@/db/schema";
import { addDays, diffDays, seoulStartOfDay } from "@/lib/clock";
import { getDb, type DbOrTx } from "@/lib/db";
import { dec, toQty } from "@/lib/decimal";
import { getSetting } from "@/lib/settings";
import { currentReservationReader, type ReservationKey, type ReservationReader } from "./reservation";
import { isExpiredOn, parseScan } from "./scan";
import { searchCondition, type ActiveFilter } from "@/modules/master/filters";

export type ItemFilter = { q?: string; status?: ActiveFilter; itemType?: ItemType | "all" };

/**
 * 품목 마스터 조회(/master). 검색어는 코드·품목명·분류·바코드에 부분 일치한다.
 * 금액 컬럼은 없다(판매 단가는 M5 의 partner_item_price, 원가는 lot.unit_cost).
 */
export async function searchItems(filter: ItemFilter = {}, db: DbOrTx = getDb()) {
  const conditions: (SQL | undefined)[] = [];
  const text = searchCondition(filter.q, [item.code, item.name, item.category]);
  if (text) {
    const term = (filter.q ?? "").trim().slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`);
    conditions.push(
      or(
        text,
        exists(
          db
            .select({ one: sql`1` })
            .from(itemBarcode)
            .where(and(eq(itemBarcode.itemId, item.id), ilike(itemBarcode.barcode, `%${term}%`))),
        ),
      ),
    );
  }
  if (filter.status === "active") conditions.push(eq(item.isActive, true));
  if (filter.status === "inactive") conditions.push(eq(item.isActive, false));
  if (filter.itemType && filter.itemType !== "all") conditions.push(eq(item.itemType, filter.itemType));

  const rows = await db
    .select({
      id: item.id,
      code: item.code,
      name: item.name,
      itemType: item.itemType,
      category: item.category,
      unit: item.unit,
      spec: item.spec,
      storageCondition: item.storageCondition,
      safetyStock: item.safetyStock,
      shelfLifeDays: item.shelfLifeDays,
      showInBrochure: item.showInBrochure,
      brochureText: item.brochureText,
      note: item.note,
      isActive: item.isActive,
    })
    .from(item)
    .where(and(...conditions))
    .orderBy(asc(item.code));
  if (rows.length === 0) return [];

  const codes = await db
    .select({ itemId: itemBarcode.itemId, barcode: itemBarcode.barcode })
    .from(itemBarcode)
    .where(inArray(itemBarcode.itemId, rows.map((r) => r.id)))
    .orderBy(asc(itemBarcode.id));
  const byItem = new Map<number, string[]>();
  for (const c of codes) byItem.set(c.itemId, [...(byItem.get(c.itemId) ?? []), c.barcode]);
  return rows.map((r) => ({ ...r, barcodes: byItem.get(r.id) ?? [] }));
}
export type ItemRow = Awaited<ReturnType<typeof searchItems>>[number];

export type WarehouseFilter = { q?: string; status?: ActiveFilter };

export async function searchWarehouses(filter: WarehouseFilter = {}, db: DbOrTx = getDb()) {
  const conditions: (SQL | undefined)[] = [searchCondition(filter.q, [warehouse.code, warehouse.name])];
  if (filter.status === "active") conditions.push(eq(warehouse.isActive, true));
  if (filter.status === "inactive") conditions.push(eq(warehouse.isActive, false));
  return db
    .select({
      id: warehouse.id,
      code: warehouse.code,
      name: warehouse.name,
      storageCondition: warehouse.storageCondition,
      isActive: warehouse.isActive,
    })
    .from(warehouse)
    .where(and(...conditions))
    .orderBy(asc(warehouse.code));
}
export type WarehouseRow = Awaited<ReturnType<typeof searchWarehouses>>[number];

// ───────────────────────── 재고(원장 집계) ─────────────────────────
//
// 현재고는 어디에도 저장하지 않는다. 아래 함수들이 stock_ledger 의 합계를 그때그때 계산한다.
// 날짜가 들어가는 판정(만료, 임박, 장기재고)은 모두 asOf("YYYY-MM-DD", 호출하는 쪽이 `await today()`)를 받는다.

/** LOT 이 asOf 기준으로 만료됐는가. 소비기한 당일까지는 쓸 수 있다(다음 날부터 만료). */
export function isExpired(expiresOn: string | null, asOf: string): boolean {
  return isExpiredOn(expiresOn, asOf);
}

/** 가용 = 출고 가능 상태(released)이고 asOf 기준 미만료 */
export function isLotAvailable(lotRow: { status: LotStatus; expiresOn: string | null }, asOf: string): boolean {
  return lotRow.status === "released" && !isExpired(lotRow.expiresOn, asOf);
}

/** 화면 표시용 LOT 상태: 만료는 저장된 상태가 아니라 계산이다(출고 가능인데 기한이 지난 LOT). */
export type LotState = LotStatus | "expired";
export function lotState(lotRow: { status: LotStatus; expiresOn: string | null }, asOf: string): LotState {
  return lotRow.status === "released" && isExpired(lotRow.expiresOn, asOf) ? "expired" : lotRow.status;
}

type DateSortable = { expiresOn: string | null; manufacturedOn: string | null; lotId: number };

/** 선입선출 순서: 소비기한 → 제조일자 → LOT id. 날짜가 없는 LOT 은 뒤로 간다. */
export function compareFefo(a: DateSortable, b: DateSortable): number {
  const byDate = (x: string | null, y: string | null): number => {
    if (x === y) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return x < y ? -1 : 1;
  };
  return byDate(a.expiresOn, b.expiresOn) || byDate(a.manufacturedOn, b.manufacturedOn) || a.lotId - b.lotId;
}

type BalanceFilter = { itemIds?: readonly number[]; warehouseId?: number | null; lotIds?: readonly number[] };

/** (LOT, 창고)별 현재고(0 인 조합은 제외)와 LOT 정보. 모든 재고 조회의 바탕이다. */
export async function loadLotBalances(filter: BalanceFilter, db: DbOrTx) {
  const conditions: (SQL | undefined)[] = [];
  if (filter.itemIds) {
    if (filter.itemIds.length === 0) return [];
    conditions.push(inArray(stockLedger.itemId, [...filter.itemIds]));
  }
  if (filter.lotIds) {
    if (filter.lotIds.length === 0) return [];
    conditions.push(inArray(stockLedger.lotId, [...filter.lotIds]));
  }
  if (filter.warehouseId) conditions.push(eq(stockLedger.warehouseId, filter.warehouseId));
  return db
    .select({
      itemId: stockLedger.itemId,
      lotId: stockLedger.lotId,
      warehouseId: stockLedger.warehouseId,
      qty: sql<string>`sum(${stockLedger.qty})`,
      lotNo: lot.lotNo,
      labelBarcode: lot.labelBarcode,
      manufacturedOn: lot.manufacturedOn,
      expiresOn: lot.expiresOn,
      status: lot.status,
      unitCost: lot.unitCost,
      origin: lot.origin,
    })
    .from(stockLedger)
    .innerJoin(lot, eq(lot.id, stockLedger.lotId))
    .where(and(...conditions))
    .groupBy(stockLedger.itemId, stockLedger.lotId, stockLedger.warehouseId, lot.id)
    .having(sql`sum(${stockLedger.qty}) <> 0`);
}

export type StockFilter = { itemType?: ItemType | "all"; warehouseId?: number | null; itemIds?: readonly number[] };

export type StockLotRow = {
  lotId: number;
  lotNo: string;
  labelBarcode: string | null;
  manufacturedOn: string | null;
  expiresOn: string | null;
  status: LotStatus;
  state: LotState;
  available: boolean;
  /** 소비기한까지 남은 일수(음수면 지남). 소비기한이 없으면 null */
  daysToExpiry: number | null;
  /** 단가. view_amount 권한자에게만 채운다(그 외에는 null) */
  unitCost: string | null;
  qty: string;
  warehouses: { warehouseId: number; warehouseName: string; qty: string }[];
};

export type StockItemRow = {
  itemId: number;
  code: string;
  name: string;
  itemType: ItemType;
  unit: string;
  safetyStock: string;
  /** 현재고 = 원장 합계 */
  total: string;
  /** 가용재고 = 출고 가능 상태이고 미만료인 LOT 의 합계 */
  available: string;
  /** 보류·격리·부적합·만료로 묶여 있는 수량(total − available) */
  unavailable: string;
  lotCount: number;
  belowSafety: boolean;
  lots: StockLotRow[];
};

/**
 * 현재고: 품목별 합계 + LOT별 + 창고별.
 * - 창고를 고르지 않으면 사용 중인 품목을 전부 보여 준다(재고 0 포함). 창고를 고르면 그 창고에 재고가 있는 품목만.
 * - 단가(lot.unit_cost)는 options.includeCost(= can(user, "view_amount"))가 true 일 때만 반환한다.
 * - 안전재고 미만 표시는 창고를 고르지 않았을 때만 계산한다(안전재고는 품목 전체 기준).
 */
export async function getStockOverview(
  filter: StockFilter,
  asOf: string,
  options: { includeCost?: boolean } = {},
  db: DbOrTx = getDb(),
): Promise<StockItemRow[]> {
  const itemConditions: (SQL | undefined)[] = [];
  if (filter.itemType && filter.itemType !== "all") itemConditions.push(eq(item.itemType, filter.itemType));
  if (filter.itemIds) {
    if (filter.itemIds.length === 0) return [];
    itemConditions.push(inArray(item.id, [...filter.itemIds]));
  }
  const items = await db
    .select({ id: item.id, code: item.code, name: item.name, itemType: item.itemType, unit: item.unit, safetyStock: item.safetyStock, isActive: item.isActive })
    .from(item)
    .where(and(...itemConditions))
    .orderBy(asc(item.code));
  if (items.length === 0) return [];

  const [balances, warehouses] = await Promise.all([
    loadLotBalances({ itemIds: items.map((i) => i.id), warehouseId: filter.warehouseId ?? null }, db),
    db.select({ id: warehouse.id, name: warehouse.name }).from(warehouse),
  ]);
  const warehouseName = new Map(warehouses.map((w) => [w.id, w.name]));

  const lotsByItem = new Map<number, Map<number, StockLotRow>>();
  for (const b of balances) {
    const lots = lotsByItem.get(b.itemId) ?? new Map<number, StockLotRow>();
    lotsByItem.set(b.itemId, lots);
    const existing = lots.get(b.lotId);
    const part = { warehouseId: b.warehouseId, warehouseName: warehouseName.get(b.warehouseId) ?? "", qty: toQty(b.qty) };
    if (existing) {
      existing.qty = toQty(dec(existing.qty).plus(b.qty));
      existing.warehouses.push(part);
    } else {
      lots.set(b.lotId, {
        lotId: b.lotId,
        lotNo: b.lotNo,
        labelBarcode: b.labelBarcode,
        manufacturedOn: b.manufacturedOn,
        expiresOn: b.expiresOn,
        status: b.status,
        state: lotState(b, asOf),
        available: isLotAvailable(b, asOf),
        daysToExpiry: b.expiresOn === null ? null : diffDays(asOf, b.expiresOn),
        unitCost: options.includeCost ? b.unitCost : null,
        qty: toQty(b.qty),
        warehouses: [part],
      });
    }
  }

  const out: StockItemRow[] = [];
  for (const i of items) {
    const lots = [...(lotsByItem.get(i.id)?.values() ?? [])].sort(compareFefo);
    for (const l of lots) l.warehouses.sort((a, b) => a.warehouseName.localeCompare(b.warehouseName, "ko") || a.warehouseId - b.warehouseId);
    if (lots.length === 0 && (filter.warehouseId || !i.isActive)) continue;
    const total = lots.reduce((acc, l) => acc.plus(l.qty), dec(0));
    const available = lots.filter((l) => l.available).reduce((acc, l) => acc.plus(l.qty), dec(0));
    out.push({
      itemId: i.id,
      code: i.code,
      name: i.name,
      itemType: i.itemType,
      unit: i.unit,
      safetyStock: i.safetyStock,
      total: toQty(total),
      available: toQty(available),
      unavailable: toQty(total.minus(available)),
      lotCount: lots.length,
      belowSafety: !filter.warehouseId && dec(i.safetyStock).gt(0) && available.lt(i.safetyStock),
      lots,
    });
  }
  return out;
}

/** 품목별 가용재고(출고 가능 상태이고 asOf 기준 미만료인 LOT 의 합계). 재고가 없는 품목은 "0.000". */
export async function getAvailableQty(itemIds: readonly number[], asOf: string, db: DbOrTx = getDb()): Promise<Map<number, string>> {
  const out = new Map<number, string>(itemIds.map((id) => [id, toQty(0)]));
  for (const b of await loadLotBalances({ itemIds }, db)) {
    if (isLotAvailable(b, asOf)) out.set(b.itemId, toQty(dec(out.get(b.itemId) ?? "0").plus(b.qty)));
  }
  return out;
}

// ───────────────────────── 선입선출(FEFO) ─────────────────────────

export type FefoCandidate = {
  lotId: number;
  lotNo: string;
  warehouseId: number;
  manufacturedOn: string | null;
  expiresOn: string | null;
  /** 지금 가져갈 수 있는 수량(현재고 − 다른 미확정 출고에 잡힌 수량) */
  qty: string;
};

/**
 * 선입선출 후보: 가용 LOT(출고 가능·미만료)의 (LOT, 창고)별 수량을 소비기한 → 제조일자 → LOT id 순으로.
 * 다른 미확정 출고에 잡힌 수량은 뺀다(M9 전에는 0).
 * 할당을 저장할 흐름은 먼저 `lockItems(tx, [itemId])` 를 한 뒤 **새 문장**으로 이 함수를 tx 로 불러야 한다(동시 할당 경쟁 방지).
 */
export async function listFefoCandidates(
  itemId: number,
  asOf: string,
  options: { reservedByOthers?: ReservationReader; excludeRefs?: ReservationKey["excludeRefs"] } = {},
  db: DbOrTx = getDb(),
): Promise<FefoCandidate[]> {
  const reader = options.reservedByOthers ?? currentReservationReader();
  const rows = (await loadLotBalances({ itemIds: [itemId] }, db)).filter((b) => isLotAvailable(b, asOf));
  const out: FefoCandidate[] = [];
  for (const b of rows) {
    const reserved = dec(await reader(db, { itemId, lotId: b.lotId, warehouseId: b.warehouseId, excludeRefs: options.excludeRefs ?? [] }));
    const free = dec(b.qty).minus(reserved);
    if (free.lte(0)) continue;
    out.push({ lotId: b.lotId, lotNo: b.lotNo, warehouseId: b.warehouseId, manufacturedOn: b.manufacturedOn, expiresOn: b.expiresOn, qty: toQty(free) });
  }
  return out.sort((a, b) => compareFefo(a, b) || a.warehouseId - b.warehouseId);
}

export type FefoPlan = {
  picks: { lotId: number; lotNo: string; warehouseId: number; qty: string }[];
  /** 후보로 채우지 못한 수량(0 이면 전량 할당) */
  shortage: string;
};

/** 순수 할당기: 이미 순서가 잡힌 후보를 앞에서부터 채운다. 아무것도 쓰지 않는다. */
export function planFefo(candidates: readonly FefoCandidate[], qty: string): FefoPlan {
  let remaining = dec(qty);
  if (remaining.lte(0)) throw new Error("할당할 수량은 0 보다 커야 합니다.");
  const picks: FefoPlan["picks"] = [];
  for (const c of candidates) {
    if (remaining.lte(0)) break;
    const take = dec(c.qty).lt(remaining) ? dec(c.qty) : remaining;
    if (take.lte(0)) continue;
    picks.push({ lotId: c.lotId, lotNo: c.lotNo, warehouseId: c.warehouseId, qty: toQty(take) });
    remaining = remaining.minus(take);
  }
  return { picks, shortage: toQty(remaining) };
}

/** 선입선출 할당 계획(읽기만 한다). 소비기한 → 제조일자 → LOT id 순으로 qty 를 채운다. */
export async function allocateFefo(
  itemId: number,
  qty: string,
  asOf: string,
  options: { reservedByOthers?: ReservationReader; excludeRefs?: ReservationKey["excludeRefs"] } = {},
  db: DbOrTx = getDb(),
): Promise<FefoPlan> {
  return planFefo(await listFefoCandidates(itemId, asOf, options, db), qty);
}

// ───────────────────────── 주의 재고 ─────────────────────────

export const EXPIRY_WARNING_DAYS_KEY = "inventory_expiry_warning_days";
export const LONG_TERM_DAYS_KEY = "inventory_long_term_days";
export const DEFAULT_EXPIRY_WARNING_DAYS = 30;
export const DEFAULT_LONG_TERM_DAYS = 90;

function daysSetting(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 3650 ? n : fallback;
}

/** 임박·장기재고 기준 일수. app_setting 에 값이 없으면 기본값(임박 30일, 장기 90일). */
export async function getInventorySettings(db: DbOrTx = getDb()): Promise<{ expiryWarningDays: number; longTermDays: number }> {
  const [expiry, longTerm] = await Promise.all([getSetting(EXPIRY_WARNING_DAYS_KEY, db), getSetting(LONG_TERM_DAYS_KEY, db)]);
  return { expiryWarningDays: daysSetting(expiry, DEFAULT_EXPIRY_WARNING_DAYS), longTermDays: daysSetting(longTerm, DEFAULT_LONG_TERM_DAYS) };
}

export type SafetyShortageRow = { itemId: number; code: string; name: string; unit: string; safetyStock: string; available: string; total: string; shortage: string };

/** 안전재고 미만: 사용 중이고 안전재고가 0 보다 큰 품목 중 가용재고 < 안전재고 */
export async function listBelowSafetyStock(asOf: string, db: DbOrTx = getDb()): Promise<SafetyShortageRow[]> {
  const rows = await getStockOverview({}, asOf, {}, db);
  return rows
    .filter((r) => r.belowSafety)
    .map((r) => ({
      itemId: r.itemId,
      code: r.code,
      name: r.name,
      unit: r.unit,
      safetyStock: r.safetyStock,
      available: r.available,
      total: r.total,
      shortage: toQty(dec(r.safetyStock).minus(r.available)),
    }));
}

export type LotAlertRow = {
  lotId: number;
  lotNo: string;
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  status: LotStatus;
  manufacturedOn: string | null;
  expiresOn: string | null;
  qty: string;
};

export async function lotRowsWithStock(db: DbOrTx): Promise<LotAlertRow[]> {
  const balances = await loadLotBalances({}, db);
  if (balances.length === 0) return [];
  const items = await db.select({ id: item.id, code: item.code, name: item.name, unit: item.unit }).from(item).where(inArray(item.id, [...new Set(balances.map((b) => b.itemId))]));
  const itemById = new Map(items.map((i) => [i.id, i]));
  const byLot = new Map<number, LotAlertRow>();
  for (const b of balances) {
    const existing = byLot.get(b.lotId);
    if (existing) existing.qty = toQty(dec(existing.qty).plus(b.qty));
    else {
      const i = itemById.get(b.itemId)!;
      byLot.set(b.lotId, { lotId: b.lotId, lotNo: b.lotNo, itemId: b.itemId, itemCode: i.code, itemName: i.name, unit: i.unit, status: b.status, manufacturedOn: b.manufacturedOn, expiresOn: b.expiresOn, qty: toQty(b.qty) });
    }
  }
  return [...byLot.values()].filter((l) => dec(l.qty).gt(0));
}

/** state 는 화면 표시용 상태다(lotState: 저장된 상태가 출고 가능이어도 기한이 지났으면 expired — 가용재고 판정과 같은 규칙). */
export type ExpiryAlertRow = LotAlertRow & { expiresOn: string; daysToExpiry: number; expired: boolean; state: LotState };

/**
 * 소비기한 만료·임박: 재고가 남아 있는 LOT 중 소비기한이 asOf 보다 이르면 만료, asOf 부터 withinDays 일 안이면 임박.
 * 부적합(rejected) LOT 은 이미 폐기 대상이라 임박 목록에서는 빼고 만료 목록에는 둔다(아직 재고가 남아 있으므로).
 */
export async function listExpiryAlerts(asOf: string, withinDays: number, db: DbOrTx = getDb()): Promise<ExpiryAlertRow[]> {
  const limit = addDays(asOf, withinDays);
  return (await lotRowsWithStock(db))
    .filter((l): l is LotAlertRow & { expiresOn: string } => l.expiresOn !== null && l.expiresOn <= limit)
    .map((l) => ({ ...l, daysToExpiry: diffDays(asOf, l.expiresOn), expired: isExpired(l.expiresOn, asOf), state: lotState(l, asOf) }))
    .filter((l) => l.expired || l.status !== "rejected")
    .sort((a, b) => compareFefo(a, b));
}

/** 장기재고의 "출고"로 치는 이동: 생산 투입과 출고(창고 이동·조정·폐기는 출고가 아니다) */
const ISSUE_TYPES: readonly MoveType[] = ["production_issue", "shipment_issue"];

export type LongTermRow = LotAlertRow & { firstInOn: string; lastOutOn: string | null; daysSinceFirstIn: number };

/**
 * 장기재고: 재고가 남아 있는 LOT 중 최초 입고 후 days 일이 지났고 최근 days 일 동안 출고가 없는 것.
 * 날짜는 원장의 moved_at 을 서울 날짜로 바꿔 asOf 와 비교한다.
 */
export async function listLongTermStock(asOf: string, days: number, db: DbOrTx = getDb()): Promise<LongTermRow[]> {
  const lots = await lotRowsWithStock(db);
  if (lots.length === 0) return [];
  const moves = await db
    .select({
      lotId: stockLedger.lotId,
      firstInOn: sql<string | null>`to_char(min(${stockLedger.movedAt}) filter (where ${stockLedger.qty} > 0) at time zone 'Asia/Seoul', 'YYYY-MM-DD')`,
      lastOutOn: sql<string | null>`to_char(max(${stockLedger.movedAt}) filter (where ${inArray(stockLedger.moveType, [...ISSUE_TYPES])}) at time zone 'Asia/Seoul', 'YYYY-MM-DD')`,
    })
    .from(stockLedger)
    .where(inArray(stockLedger.lotId, lots.map((l) => l.lotId)))
    .groupBy(stockLedger.lotId);
  const moveByLot = new Map(moves.map((m) => [m.lotId, m]));
  const cutoff = addDays(asOf, -days);
  const out: LongTermRow[] = [];
  for (const l of lots) {
    const m = moveByLot.get(l.lotId);
    if (!m?.firstInOn || m.firstInOn > cutoff) continue;
    if (m.lastOutOn !== null && m.lastOutOn > cutoff) continue;
    out.push({ ...l, firstInOn: m.firstInOn, lastOutOn: m.lastOutOn, daysSinceFirstIn: diffDays(m.firstInOn, asOf) });
  }
  return out.sort((a, b) => (a.firstInOn < b.firstInOn ? -1 : a.firstInOn > b.firstInOn ? 1 : a.lotId - b.lotId));
}

export type ScrapDueRow = LotAlertRow & { state: LotState; cause: "expired" | "rejected"; daysOverdue: number | null };

/**
 * 폐기 예정(M8 에서 정함): 재고가 남아 있는 LOT 중 **소비기한이 지났거나(asOf 기준) 부적합(rejected)인 것**.
 * 둘 다 다시 쓸 수 없어 폐기로 털어야 하는 재고다. 임박(아직 기한 안)은 여기에 넣지 않는다 — 그것은 listExpiryAlerts 가 보여 준다.
 * 현황판 "주의 필요"의 "폐기 예정"과 /inventory 주의 재고의 같은 이름 구역이 이 함수 하나를 쓴다.
 */
export async function listScrapDue(asOf: string, db: DbOrTx = getDb()): Promise<ScrapDueRow[]> {
  return (await lotRowsWithStock(db))
    .filter((l) => l.status === "rejected" || isExpired(l.expiresOn, asOf))
    .map((l) => {
      const expired = isExpired(l.expiresOn, asOf);
      return {
        ...l,
        state: lotState(l, asOf),
        cause: l.status === "rejected" ? ("rejected" as const) : ("expired" as const),
        daysOverdue: expired && l.expiresOn !== null ? diffDays(l.expiresOn, asOf) : null,
      };
    })
    .sort((a, b) => compareFefo(a, b));
}

/** "주의 재고" 탭 한 벌: 부족·임박(만료 포함)·폐기 예정·장기. 저장하지 않고 조회할 때 계산한다. */
export async function getStockAlerts(asOf: string, db: DbOrTx = getDb()) {
  const settings = await getInventorySettings(db);
  const [belowSafety, expiry, scrapDue, longTerm] = await Promise.all([
    listBelowSafetyStock(asOf, db),
    listExpiryAlerts(asOf, settings.expiryWarningDays, db),
    listScrapDue(asOf, db),
    listLongTermStock(asOf, settings.longTermDays, db),
  ]);
  return { settings, belowSafety, expiry, scrapDue, longTerm };
}

// ───────────────────────── 입출고 내역 ─────────────────────────

/** 내보내기(M11)가 기간 안의 원장 전부를 읽을 때 넘기는 건수 한도 */
export const MOVEMENT_EXPORT_LIMIT = 200_000;

/**
 * 최근 입출고 내역(원장). 최신순. `from`·`to`(서울 날짜, 양 끝 포함)는 M11 의 내보내기가 쓴다.
 * 화면은 `limit` 1,000건까지, 내보내기는 `MOVEMENT_EXPORT_LIMIT` 을 넘긴다.
 */
/** 입출고 내역 조건. `q`는 품목 코드·이름의 부분 일치(목록 쪽 나누기, 2026-12-04). */
export type MovementFilter = { itemType?: ItemType | "all"; warehouseId?: number | null; from?: string | null; to?: string | null; q?: string | null };

function movementConditions(filter: MovementFilter): SQL | undefined {
  const conditions: (SQL | undefined)[] = [];
  if (filter.from) conditions.push(gte(stockLedger.movedAt, seoulStartOfDay(filter.from)));
  if (filter.to) conditions.push(lt(stockLedger.movedAt, seoulStartOfDay(addDays(filter.to, 1))));
  if (filter.itemType && filter.itemType !== "all") conditions.push(eq(item.itemType, filter.itemType));
  if (filter.warehouseId) conditions.push(eq(stockLedger.warehouseId, filter.warehouseId));
  conditions.push(searchCondition(filter.q ?? undefined, [item.code, item.name]));
  return and(...conditions);
}

/** 입출고 내역과 같은 조건의 건수(쪽 나누기). */
export async function countMovements(filter: MovementFilter, db: DbOrTx = getDb()): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(stockLedger).innerJoin(item, eq(item.id, stockLedger.itemId)).where(movementConditions(filter));
  return r.n;
}

export async function listMovements(filter: MovementFilter & { limit?: number; offset?: number } = {}, db: DbOrTx = getDb()) {
  return db
    .select({
      id: stockLedger.id,
      movedAt: stockLedger.movedAt,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      lotNo: lot.lotNo,
      warehouseName: warehouse.name,
      moveType: stockLedger.moveType,
      qty: stockLedger.qty,
      reason: stockLedger.reason,
      actorName: sql<string | null>`coalesce(${employee.name}, ${appUser.displayName}, ${appUser.loginId})`,
    })
    .from(stockLedger)
    .innerJoin(item, eq(item.id, stockLedger.itemId))
    .innerJoin(lot, eq(lot.id, stockLedger.lotId))
    .innerJoin(warehouse, eq(warehouse.id, stockLedger.warehouseId))
    .leftJoin(appUser, eq(appUser.id, stockLedger.actorUserId))
    .leftJoin(employee, eq(employee.id, appUser.employeeId))
    .where(movementConditions(filter))
    .orderBy(desc(stockLedger.id))
    .limit(Math.min(Math.max(filter.limit ?? 200, 1), filter.limit === MOVEMENT_EXPORT_LIMIT ? MOVEMENT_EXPORT_LIMIT : 1000))
    .offset(filter.offset ?? 0);
}
export type MovementRow = Awaited<ReturnType<typeof listMovements>>[number];

// ───────────────────────── 선택지·스캔 ─────────────────────────

/** 폼의 품목 선택지(사용 중인 품목) */
export async function listItemOptions(db: DbOrTx = getDb()) {
  return db
    .select({ id: item.id, code: item.code, name: item.name, itemType: item.itemType, unit: item.unit, shelfLifeDays: item.shelfLifeDays })
    .from(item)
    .where(eq(item.isActive, true))
    .orderBy(asc(item.code));
}
export type ItemOption = Awaited<ReturnType<typeof listItemOptions>>[number];

/** 폼의 창고 선택지(사용 중인 창고) */
export async function listWarehouseOptions(db: DbOrTx = getDb()) {
  return db.select({ id: warehouse.id, code: warehouse.code, name: warehouse.name }).from(warehouse).where(eq(warehouse.isActive, true)).orderBy(asc(warehouse.code));
}
export type WarehouseOption = Awaited<ReturnType<typeof listWarehouseOptions>>[number];

export type ResolvedScan =
  | { kind: "lot"; barcode: string; lotId: number; lotNo: string; itemId: number; itemName: string; status: LotStatus; expiresOn: string | null }
  | { kind: "item"; barcode: string; itemId: number; itemCode: string; itemName: string }
  | { kind: "unknown"; raw: string };

/** 스캔 문자열 → LOT 또는 품목. 모양은 parseScan 이 가르고, 여기서는 DB 에 실제로 있는지 본다(없으면 unknown). */
export async function resolveScan(code: string, db: DbOrTx = getDb()): Promise<ResolvedScan> {
  const scan = parseScan(code);
  if (scan.kind === "lot") {
    const [row] = await db
      .select({ lotId: lot.id, lotNo: lot.lotNo, itemId: lot.itemId, itemName: item.name, status: lot.status, expiresOn: lot.expiresOn })
      .from(lot)
      .innerJoin(item, eq(item.id, lot.itemId))
      .where(eq(lot.labelBarcode, scan.barcode))
      .limit(1);
    return row ? { kind: "lot", barcode: scan.barcode, ...row } : { kind: "unknown", raw: scan.barcode };
  }
  if (scan.kind === "item") {
    const [row] = await db
      .select({ itemId: item.id, itemCode: item.code, itemName: item.name })
      .from(itemBarcode)
      .innerJoin(item, eq(item.id, itemBarcode.itemId))
      .where(eq(itemBarcode.barcode, scan.barcode))
      .limit(1);
    return row ? { kind: "item", barcode: scan.barcode, ...row } : { kind: "unknown", raw: scan.barcode };
  }
  return scan;
}

// ───────────────────────── BOM ─────────────────────────

export type BomLineRow = { componentItemId: number; componentCode: string; componentName: string; unit: string; qty: string; note: string | null };
export type BomVersionRow = { bomId: number; versionNo: number; baseQty: string; isActive: boolean; note: string | null; createdAt: Date; lines: BomLineRow[] };
export type BomItemRow = { itemId: number; code: string; name: string; itemType: ItemType; unit: string; active: BomVersionRow | null; versions: BomVersionRow[] };

/** BOM 탭: 완제품·반제품(사용 중)마다 사용 중 버전과 지난 버전들. */
export async function listBomItems(db: DbOrTx = getDb()): Promise<BomItemRow[]> {
  const owners = await db
    .select({ id: item.id, code: item.code, name: item.name, itemType: item.itemType, unit: item.unit })
    .from(item)
    .where(and(inArray(item.itemType, ["finished", "semi"]), eq(item.isActive, true)))
    .orderBy(asc(item.code));
  if (owners.length === 0) return [];
  const heads = await db.select().from(bom).where(inArray(bom.itemId, owners.map((o) => o.id))).orderBy(desc(bom.versionNo));
  const lines =
    heads.length === 0
      ? []
      : await db
          .select({ bomId: bomLine.bomId, componentItemId: bomLine.componentItemId, componentCode: item.code, componentName: item.name, unit: item.unit, qty: bomLine.qty, note: bomLine.note })
          .from(bomLine)
          .innerJoin(item, eq(item.id, bomLine.componentItemId))
          .where(inArray(bomLine.bomId, heads.map((h) => h.id)))
          .orderBy(asc(bomLine.sortOrder), asc(bomLine.id));
  return owners.map((o) => {
    const versions: BomVersionRow[] = heads
      .filter((h) => h.itemId === o.id)
      .map((h) => ({
        bomId: h.id,
        versionNo: h.versionNo,
        baseQty: h.baseQty,
        isActive: h.isActive,
        note: h.note,
        createdAt: h.createdAt,
        lines: lines.filter((l) => l.bomId === h.id).map((l) => ({ componentItemId: l.componentItemId, componentCode: l.componentCode, componentName: l.componentName, unit: l.unit, qty: l.qty, note: l.note })),
      }));
    return { itemId: o.id, code: o.code, name: o.name, itemType: o.itemType, unit: o.unit, active: versions.find((v) => v.isActive) ?? null, versions };
  });
}

export type BomExplosion = {
  bomId: number;
  versionNo: number;
  lines: { componentItemId: number; componentCode: string; componentName: string; unit: string; qty: string }[];
};

/**
 * BOM 1단계 전개: itemId 를 qty 만큼 만들 때 드는 자재별 소요량(사용 중 버전 기준, 자재의 재고 단위).
 * 소요량 = 줄 수량 × qty ÷ 기준 수량, 소수 셋째 자리로 반올림. 사용 중 BOM 이 없으면 null.
 * 반제품이 자재로 들어 있어도 더 내려가지 않는다(1단계).
 */
export async function explodeBom(itemId: number, qty: string, db: DbOrTx = getDb()): Promise<BomExplosion | null> {
  const want = dec(qty);
  if (want.lte(0)) throw new Error("전개할 수량은 0 보다 커야 합니다.");
  const [head] = await db.select().from(bom).where(and(eq(bom.itemId, itemId), eq(bom.isActive, true))).limit(1);
  if (!head) return null;
  const lines = await db
    .select({ componentItemId: bomLine.componentItemId, componentCode: item.code, componentName: item.name, unit: item.unit, qty: bomLine.qty })
    .from(bomLine)
    .innerJoin(item, eq(item.id, bomLine.componentItemId))
    .where(eq(bomLine.bomId, head.id))
    .orderBy(asc(bomLine.sortOrder), asc(bomLine.id));
  return {
    bomId: head.id,
    versionNo: head.versionNo,
    lines: lines.map((l) => ({ ...l, qty: toQty(dec(l.qty).times(want).div(head.baseQty)) })),
  };
}

/** 품목 바코드 → 품목 id (현재고 화면의 스캔용. 사용 중인 품목만) */
export async function listItemBarcodeMap(db: DbOrTx = getDb()): Promise<Record<string, number>> {
  const rows = await db
    .select({ barcode: itemBarcode.barcode, itemId: itemBarcode.itemId })
    .from(itemBarcode)
    .innerJoin(item, eq(item.id, itemBarcode.itemId))
    .where(eq(item.isActive, true));
  return Object.fromEntries(rows.map((r) => [r.barcode, r.itemId]));
}
