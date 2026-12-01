import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { auditLog, bom, bomLine, item, lot, stockLedger, warehouse } from "@/db/schema";
import { seedBase } from "@/db/seed/base";
import { SEED_OPENING_STOCK } from "@/db/seed/inventory";
import { getStockOverview } from "@/modules/inventory/queries";
import { parseScan } from "@/modules/inventory/scan";
import { resetAndSeed, testDb, TEST_SEED } from "../helpers/db";

/** 기본 시드 — 재고(src/db/seed/inventory.ts). docs/plan.md 5절의 시작 상태를 검산한다. 기준일은 TEST_SEED.startedOn = 2026-12-01. */
describe("기본 시드: 재고", () => {
  beforeAll(async () => {
    await resetAndSeed();
  });

  it("BOM: 제품 1 한 박스 = 원재료 A 2.0 + 부재료 B 0.5 + 포장재 1", async () => {
    const db = testDb();
    const heads = await db
      .select({ id: bom.id, itemName: item.name, versionNo: bom.versionNo, baseQty: bom.baseQty, isActive: bom.isActive })
      .from(bom)
      .innerJoin(item, sql`${item.id} = ${bom.itemId}`);
    expect(heads).toHaveLength(1);
    expect(heads[0]).toMatchObject({ itemName: "[샘플] 제품 1", versionNo: 1, baseQty: "1.000", isActive: true });
    const lines = await db
      .select({ name: item.name, qty: bomLine.qty })
      .from(bomLine)
      .innerJoin(item, sql`${item.id} = ${bomLine.componentItemId}`)
      .where(sql`${bomLine.bomId} = ${heads[0].id}`);
    expect(Object.fromEntries(lines.map((l) => [l.name, l.qty]))).toEqual({
      "[샘플] 원재료 A": "2.000",
      "[샘플] 부재료 B": "0.500",
      "[샘플] 포장재 박스": "1.000",
    });
  });

  it("기초재고: 제품 1 120박스(LOT 80 + 40, 단가 9,500), 원재료 A 500, 부재료 B 200, 포장재 1,000", async () => {
    const db = testDb();
    // 원장을 직접 합산한다(조회 함수와 독립).
    const sums = await db.execute<{ name: string; total: string; lots: number }>(sql`
      select i.name, sum(l.qty)::text as total, count(distinct l.lot_id)::int as lots
      from stock_ledger l join item i on i.id = l.item_id group by i.code, i.name order by i.code`);
    expect(sums.rows).toEqual([
      { name: "[샘플] 제품 1", total: "120.000", lots: 2 },
      { name: "[샘플] 제품 2", total: "20.000", lots: 2 },
      { name: "[샘플] 포장재 박스", total: "1000.000", lots: 1 },
      { name: "[샘플] 원재료 A", total: "500.000", lots: 1 },
      { name: "[샘플] 부재료 B", total: "200.000", lots: 1 },
    ]);

    const rows = await db
      .select({ item: item.name, warehouse: warehouse.name, lotNo: lot.lotNo, qty: stockLedger.qty, moveType: stockLedger.moveType, unitCost: lot.unitCost, mfg: lot.manufacturedOn, exp: lot.expiresOn, status: lot.status, origin: lot.origin, refId: stockLedger.refId, actor: stockLedger.actorUserId })
      .from(stockLedger)
      .innerJoin(lot, eq(lot.id, stockLedger.lotId))
      .innerJoin(item, eq(item.id, stockLedger.itemId))
      .innerJoin(warehouse, eq(warehouse.id, stockLedger.warehouseId))
      .orderBy(stockLedger.id);
    expect(rows.map((r) => [r.item, r.warehouse, r.lotNo, r.qty, r.unitCost, r.mfg, r.exp])).toEqual([
      ["[샘플] 제품 1", "[샘플] 냉동 창고", "FG-001-261110-01", "80.000", "9500.00", "2026-11-10", "2027-11-10"],
      ["[샘플] 제품 1", "[샘플] 냉동 창고", "FG-001-261120-01", "40.000", "9500.00", "2026-11-20", "2027-11-20"],
      ["[샘플] 원재료 A", "[샘플] 냉장 창고", "RM-001-261121-01", "500.000", "4000.00", "2026-11-21", "2027-02-19"],
      ["[샘플] 부재료 B", "[샘플] 상온 창고", "SM-001-261121-01", "200.000", "1000.00", "2026-11-21", "2027-05-20"],
      ["[샘플] 포장재 박스", "[샘플] 상온 창고", "PK-001-261201-01", "1000.000", "500.00", null, null],
      ["[샘플] 제품 2", "[샘플] 냉장 창고", "FG-002-261121-01", "10.000", null, "2026-11-21", "2027-01-10"],
      ["[샘플] 제품 2", "[샘플] 냉장 창고", "FG-002-261126-01", "10.000", null, "2026-11-26", "2026-12-21"],
    ]);
    for (const r of rows) {
      expect(r).toMatchObject({ moveType: "opening", status: "released", origin: "opening", refId: null, actor: null });
    }
    // 화면이 쓰는 조회 함수로도 같은 값이다(E2E 의 "[샘플] 제품 1 120 · LOT 2개").
    const overview = await getStockOverview({}, TEST_SEED.startedOn);
    const product = overview.find((r) => r.name === "[샘플] 제품 1")!;
    expect([product.total, product.available, product.lotCount]).toEqual(["120.000", "120.000", 2]);
  });

  it("LOT 마다 [샘플] 표식과 숫자 10자리 라벨이 있고, 라벨은 그 LOT 으로 읽힌다", async () => {
    const lots = await testDb().select().from(lot).orderBy(lot.id);
    expect(lots).toHaveLength(SEED_OPENING_STOCK.length);
    expect(lots.map((l) => l.note)).toEqual(SEED_OPENING_STOCK.map((s) => s.note));
    for (const l of lots) {
      expect(l.note?.startsWith("[샘플]")).toBe(true);
      expect(l.labelBarcode).toMatch(/^[0-9]{10}$/);
      expect(parseScan(l.labelBarcode!)).toEqual({ kind: "lot", barcode: l.labelBarcode, lotId: l.id });
    }
    // 원장은 service 를 거쳐 들어갔다(감사 로그가 함께 남는다)
    const audits = await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "stock_ledger"));
    expect(audits).toHaveLength(1);
    expect(audits[0].userId).toBeNull();
  });

  it("제품 2 의 LOT 쌍은 제조일 순서와 소비기한 순서가 뒤집혀 있다", async () => {
    const pair = await testDb()
      .select({ mfg: lot.manufacturedOn, exp: lot.expiresOn })
      .from(lot)
      .innerJoin(item, eq(item.id, lot.itemId))
      .where(eq(item.code, "FG-002"))
      .orderBy(lot.id);
    expect(pair).toHaveLength(2);
    expect(pair[0].mfg! < pair[1].mfg!).toBe(true);
    expect(pair[0].exp! > pair[1].exp!).toBe(true);
  });

  it("다른 기준일로 다시 실행해도 재고가 두 번 들어가지 않는다", async () => {
    const db = testDb();
    await seedBase(db, { ...TEST_SEED, startedOn: "2027-03-15" });
    expect(await db.select().from(lot)).toHaveLength(SEED_OPENING_STOCK.length);
    expect(await db.select().from(stockLedger)).toHaveLength(SEED_OPENING_STOCK.length);
    const total = await db.execute<{ total: string }>(sql`select sum(qty)::text as total from stock_ledger`);
    expect(total.rows[0].total).toBe("1840.000");
  });
});
