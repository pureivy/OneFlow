import { and, asc, eq, exists, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { item, itemBarcode, warehouse, type ItemType } from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";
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
