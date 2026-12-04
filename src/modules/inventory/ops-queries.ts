import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import {
  appUser,
  employee,
  item,
  lot,
  partner,
  purchaseReceipt,
  warehouse,
  type ItemType,
  type LotOrigin,
  type LotStatus,
  type StorageCondition,
} from "@/db/schema";
import { diffDays } from "@/lib/clock";
import { getDb, type DbOrTx } from "@/lib/db";
import { dec, toQty } from "@/lib/decimal";
import { compareFefo, getStockOverview, isLotAvailable, loadLotBalances, lotState, type LotState } from "./queries";

/**
 * 재고 운영(M8) 조회: 공급처 선택지, 구매 입고 내역, 창고별 재고, 실사 대상, LOT 상세(패드), 라벨, 현황판 요약.
 * 현재고는 저장하지 않는다. 모두 원장 합계(`loadLotBalances`)에서 계산하고, 날짜 판정은 asOf 를 받는다.
 */

// ───────────────────────── 구매 입고 ─────────────────────────

/** 입고 화면의 공급처 선택지(사용 중인 매입처) */
export async function listSupplierOptions(db: DbOrTx = getDb()) {
  return db
    .select({ id: partner.id, code: partner.code, name: partner.name })
    .from(partner)
    .where(and(eq(partner.isSupplier, true), eq(partner.isActive, true)))
    .orderBy(asc(partner.code));
}
export type SupplierOption = Awaited<ReturnType<typeof listSupplierOptions>>[number];

/** 직전 입고의 공급처(입고 화면의 기본값). 아직 사용 중인 매입처일 때만. */
export async function getLastSupplierId(db: DbOrTx = getDb()): Promise<number | null> {
  const [row] = await db
    .select({ partnerId: purchaseReceipt.partnerId })
    .from(purchaseReceipt)
    .innerJoin(partner, eq(partner.id, purchaseReceipt.partnerId))
    .where(and(eq(partner.isSupplier, true), eq(partner.isActive, true)))
    .orderBy(desc(purchaseReceipt.id))
    .limit(1);
  return row?.partnerId ?? null;
}

/** 최근 구매 입고 내역(줄 단위, 최신순). 단가는 options.includeCost(= can(user, "view_amount"))일 때만 반환한다. */
export async function listPurchaseReceipts(filter: { limit?: number } = {}, options: { includeCost?: boolean } = {}, db: DbOrTx = getDb()) {
  const rows = await db
    .select({
      id: purchaseReceipt.id,
      receiptNo: purchaseReceipt.receiptNo,
      receivedOn: purchaseReceipt.receivedOn,
      partnerName: partner.name,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      lotNo: lot.lotNo,
      warehouseName: warehouse.name,
      qty: purchaseReceipt.qty,
      unitPrice: purchaseReceipt.unitPrice,
      supplierLotNo: purchaseReceipt.supplierLotNo,
      cancelledAt: purchaseReceipt.cancelledAt,
      cancelReason: purchaseReceipt.cancelReason,
      actorName: sql<string | null>`coalesce(${employee.name}, ${appUser.displayName}, ${appUser.loginId})`,
    })
    .from(purchaseReceipt)
    .innerJoin(partner, eq(partner.id, purchaseReceipt.partnerId))
    .innerJoin(item, eq(item.id, purchaseReceipt.itemId))
    .innerJoin(warehouse, eq(warehouse.id, purchaseReceipt.warehouseId))
    .leftJoin(lot, eq(lot.id, purchaseReceipt.lotId))
    .leftJoin(appUser, eq(appUser.id, purchaseReceipt.createdBy))
    // 패드 입고는 PIN 으로 확인된 작업자, 사무 입고는 계정의 직원
    .leftJoin(employee, sql`${employee.id} = coalesce(${purchaseReceipt.actingEmployeeId}, ${appUser.employeeId})`)
    .orderBy(desc(purchaseReceipt.id))
    .limit(Math.min(Math.max(filter.limit ?? 50, 1), 500));
  return rows.map((r) => ({ ...r, unitPrice: options.includeCost ? r.unitPrice : null }));
}
export type PurchaseReceiptRow = Awaited<ReturnType<typeof listPurchaseReceipts>>[number];

// ───────────────────────── 창고별 재고 ─────────────────────────

export type WarehouseStockItem = {
  itemId: number;
  code: string;
  name: string;
  itemType: ItemType;
  unit: string;
  qty: string;
  available: string;
  lotCount: number;
  /** 품목의 보관 조건이 이 창고의 보관 조건과 다르다 */
  conditionMismatch: boolean;
};
export type WarehouseStockRow = { warehouseId: number; code: string; name: string; storageCondition: StorageCondition; isActive: boolean; items: WarehouseStockItem[] };

/**
 * 창고별 재고(냉장·냉동·상온 보기): 창고마다 그 창고에 있는 품목의 수량·가용 수량·LOT 수.
 * 사용 중지된 창고도 재고가 남아 있으면 보여 준다. 보관 조건이 맞지 않는 품목은 표시만 한다(막지 않는다).
 */
export async function getWarehouseStock(asOf: string, db: DbOrTx = getDb()): Promise<WarehouseStockRow[]> {
  const [warehouses, balances] = await Promise.all([
    db.select({ id: warehouse.id, code: warehouse.code, name: warehouse.name, storageCondition: warehouse.storageCondition, isActive: warehouse.isActive }).from(warehouse).orderBy(asc(warehouse.code)),
    loadLotBalances({}, db),
  ]);
  const itemIds = [...new Set(balances.map((b) => b.itemId))];
  const items =
    itemIds.length === 0
      ? []
      : await db.select({ id: item.id, code: item.code, name: item.name, itemType: item.itemType, unit: item.unit, storageCondition: item.storageCondition }).from(item).where(inArray(item.id, itemIds));
  const itemById = new Map(items.map((i) => [i.id, i]));

  return warehouses
    .map((w) => {
      const byItem = new Map<number, WarehouseStockItem>();
      for (const b of balances) {
        if (b.warehouseId !== w.id) continue;
        const i = itemById.get(b.itemId)!;
        const row = byItem.get(b.itemId) ?? { itemId: i.id, code: i.code, name: i.name, itemType: i.itemType, unit: i.unit, qty: toQty(0), available: toQty(0), lotCount: 0, conditionMismatch: i.storageCondition !== w.storageCondition };
        row.qty = toQty(dec(row.qty).plus(b.qty));
        if (isLotAvailable(b, asOf)) row.available = toQty(dec(row.available).plus(b.qty));
        row.lotCount += 1;
        byItem.set(b.itemId, row);
      }
      return { warehouseId: w.id, code: w.code, name: w.name, storageCondition: w.storageCondition, isActive: w.isActive, items: [...byItem.values()].sort((a, b) => a.code.localeCompare(b.code)) };
    })
    .filter((w) => w.isActive || w.items.length > 0);
}

// ───────────────────────── 실사 ─────────────────────────

export type StocktakeRow = {
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  lotId: number;
  lotNo: string;
  expiresOn: string | null;
  state: LotState;
  warehouseId: number;
  warehouseName: string;
  /** 화면을 연 시점의 시스템 수량(참고용). 조정은 저장 순간 다시 읽은 값으로 한다 */
  qty: string;
};

/** 실사 대상: 재고가 있는 (품목, LOT, 창고) 줄. 창고·품목 유형으로 좁힌다. */
export async function listStocktakeRows(filter: { warehouseId?: number | null; itemType?: ItemType | "all" }, asOf: string, db: DbOrTx = getDb()): Promise<StocktakeRow[]> {
  const rows = await getStockOverview({ itemType: filter.itemType ?? "all", warehouseId: filter.warehouseId ?? null }, asOf, {}, db);
  const out: StocktakeRow[] = [];
  for (const r of rows) {
    for (const l of r.lots) {
      for (const w of l.warehouses) {
        out.push({ itemId: r.itemId, itemCode: r.code, itemName: r.name, unit: r.unit, lotId: l.lotId, lotNo: l.lotNo, expiresOn: l.expiresOn, state: l.state, warehouseId: w.warehouseId, warehouseName: w.warehouseName, qty: w.qty });
      }
    }
  }
  return out;
}

// ───────────────────────── LOT 상세(패드 재고 조회) ─────────────────────────

export type LotDetail = {
  lotId: number;
  lotNo: string;
  labelBarcode: string | null;
  itemId: number;
  itemCode: string;
  itemName: string;
  unit: string;
  status: LotStatus;
  state: LotState;
  manufacturedOn: string | null;
  expiresOn: string | null;
  daysToExpiry: number | null;
  supplierLotNo: string | null;
  /** 원장 합계(모든 창고) */
  qty: string;
  warehouses: { warehouseId: number; warehouseName: string; qty: string }[];
};

/** LOT 한 건과 창고별 현재고. 재고가 0 이어도 LOT 정보는 돌려준다(없는 LOT 이면 null). 단가는 담지 않는다. */
export async function getLotDetail(lotId: number, asOf: string, db: DbOrTx = getDb()): Promise<LotDetail | null> {
  const [row] = await db
    .select({
      lotId: lot.id,
      lotNo: lot.lotNo,
      labelBarcode: lot.labelBarcode,
      itemId: lot.itemId,
      itemCode: item.code,
      itemName: item.name,
      unit: item.unit,
      status: lot.status,
      manufacturedOn: lot.manufacturedOn,
      expiresOn: lot.expiresOn,
      supplierLotNo: lot.supplierLotNo,
    })
    .from(lot)
    .innerJoin(item, eq(item.id, lot.itemId))
    .where(eq(lot.id, lotId))
    .limit(1);
  if (!row) return null;
  const [balances, names] = await Promise.all([loadLotBalances({ lotIds: [lotId] }, db), db.select({ id: warehouse.id, name: warehouse.name }).from(warehouse)]);
  const nameById = new Map(names.map((w) => [w.id, w.name]));
  const warehouses = balances
    .map((b) => ({ warehouseId: b.warehouseId, warehouseName: nameById.get(b.warehouseId) ?? "", qty: toQty(b.qty) }))
    .sort((a, b) => a.warehouseName.localeCompare(b.warehouseName, "ko") || a.warehouseId - b.warehouseId);
  return {
    ...row,
    state: lotState(row, asOf),
    daysToExpiry: row.expiresOn === null ? null : diffDays(asOf, row.expiresOn),
    qty: toQty(warehouses.reduce((acc, w) => acc.plus(w.qty), dec(0))),
    warehouses,
  };
}

// ───────────────────────── 라벨 ─────────────────────────

export const LABEL_ORIGINS = ["all", "purchase", "production", "opening", "return"] as const;
export type LabelOrigin = (typeof LABEL_ORIGINS)[number];

export type LabelLot = {
  lotId: number;
  lotNo: string;
  labelBarcode: string;
  itemCode: string;
  itemName: string;
  unit: string;
  origin: LotOrigin;
  manufacturedOn: string | null;
  expiresOn: string | null;
  createdAt: Date;
};

const labelColumns = {
  lotId: lot.id,
  lotNo: lot.lotNo,
  labelBarcode: lot.labelBarcode,
  itemCode: item.code,
  itemName: item.name,
  unit: item.unit,
  origin: lot.origin,
  manufacturedOn: lot.manufacturedOn,
  expiresOn: lot.expiresOn,
  createdAt: lot.createdAt,
};

function withLabel<T extends { labelBarcode: string | null }>(rows: T[]): (T & { labelBarcode: string })[] {
  return rows.filter((r): r is T & { labelBarcode: string } => r.labelBarcode !== null);
}

/**
 * 라벨 인쇄 대상: 최근에 만든 LOT(최신순). 인쇄 대기·인쇄 여부는 저장하지 않는다(테이블 없음) — 필요한 LOT 을 골라 다시 찍는다.
 * origin 으로 구매 입고·생산 LOT 만 볼 수 있다.
 */
export async function listRecentLots(filter: { origin?: LabelOrigin; limit?: number } = {}, db: DbOrTx = getDb()): Promise<LabelLot[]> {
  const conditions: (SQL | undefined)[] = [];
  if (filter.origin && filter.origin !== "all") conditions.push(eq(lot.origin, filter.origin));
  const rows = await db
    .select(labelColumns)
    .from(lot)
    .innerJoin(item, eq(item.id, lot.itemId))
    .where(and(...conditions))
    .orderBy(desc(lot.createdAt), desc(lot.id))
    .limit(Math.min(Math.max(filter.limit ?? 100, 1), 300));
  return withLabel(rows);
}

/** 고른 LOT 들의 라벨 내용. 요청한 id 순서를 지킨다(없는 id 는 빠진다). */
export async function getLabelLots(lotIds: readonly number[], db: DbOrTx = getDb()): Promise<LabelLot[]> {
  const ids = [...new Set(lotIds)];
  if (ids.length === 0) return [];
  const rows = withLabel(await db.select(labelColumns).from(lot).innerJoin(item, eq(item.id, lot.itemId)).where(inArray(lot.id, ids)));
  const byId = new Map(rows.map((r) => [r.lotId, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is LabelLot => r !== undefined);
}

// ───────────────────────── 현황판 요약 ─────────────────────────

export type StockGroupSummary = {
  /** 사용 중인 품목 수 */
  itemCount: number;
  /** 그중 재고가 있는 품목 수 */
  inStockCount: number;
  /** 안전재고 부족 품목 수 */
  shortageCount: number;
  /** 부족이 심한 순(가용 ÷ 안전재고가 작은 순) 상위 5 */
  topShortages: { itemId: number; code: string; name: string; unit: string; available: string; safetyStock: string; shortage: string }[];
};

const MATERIAL_TYPES: readonly ItemType[] = ["raw", "sub", "packaging"];

/** 현황판 재고 패널: 원부자재(원재료·부재료·포장재)와 제품(완제품·반제품)의 품목 수와 부족 상위 5. 금액은 없다. */
export async function getStockSummary(asOf: string, db: DbOrTx = getDb()): Promise<{ materials: StockGroupSummary; products: StockGroupSummary }> {
  const rows = await getStockOverview({}, asOf, {}, db);
  const summarize = (isMaterial: boolean): StockGroupSummary => {
    const group = rows.filter((r) => MATERIAL_TYPES.includes(r.itemType) === isMaterial);
    const short = group
      .filter((r) => r.belowSafety)
      .map((r) => ({ itemId: r.itemId, code: r.code, name: r.name, unit: r.unit, available: r.available, safetyStock: r.safetyStock, shortage: toQty(dec(r.safetyStock).minus(r.available)), ratio: dec(r.available).div(r.safetyStock) }))
      .sort((a, b) => a.ratio.cmp(b.ratio) || a.code.localeCompare(b.code));
    return {
      itemCount: group.length,
      inStockCount: group.filter((r) => dec(r.total).gt(0)).length,
      shortageCount: short.length,
      topShortages: short.slice(0, 5).map((s) => ({ itemId: s.itemId, code: s.code, name: s.name, unit: s.unit, available: s.available, safetyStock: s.safetyStock, shortage: s.shortage })),
    };
  };
  return { materials: summarize(true), products: summarize(false) };
}

/** 선입선출 순으로 정렬한 한 품목의 LOT 목록(패드에서 품목 바코드를 찍었을 때) */
export async function listItemLots(itemId: number, asOf: string, db: DbOrTx = getDb()) {
  const [row] = await getStockOverview({ itemIds: [itemId] }, asOf, {}, db);
  if (!row) return null;
  return { itemId: row.itemId, code: row.code, name: row.name, unit: row.unit, total: row.total, available: row.available, lots: [...row.lots].sort(compareFefo) };
}
