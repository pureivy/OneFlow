import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { resetAndSeed, testDb } from "../helpers/db";

/** 기본 시드 — 발주·영업(src/db/seed/sales.ts). 이 파일은 M5 갈래가 고친다(시드를 늘리면 여기의 기대값도 함께). */
describe("기본 시드: 발주·영업", () => {
  beforeAll(async () => {
    await resetAndSeed();
  });

  it("거래처별 판매 단가: 국내 [샘플] 거래처 A 의 제품 1 = 30,000원 한 건", async () => {
    const rows = await testDb().execute(
      sql`select p.code as partner, p.region, p.currency, i.code as item, pip.unit_price::text as unit_price, pip.note
          from partner_item_price pip join partner p on p.id = pip.partner_id join item i on i.id = pip.item_id`,
    );
    expect(rows.rows).toEqual([{ partner: "C001", region: "domestic", currency: "KRW", item: "FG-001", unit_price: "30000.00", note: "[샘플] 판매 단가" }]);
  });

  it("발주·변경 이력·영업 진행은 시드하지 않는다", async () => {
    for (const table of ["sales_order", "sales_order_line", "sales_order_change", "sales_lead"]) {
      const result = await testDb().execute<{ n: number }>(sql.raw(`select count(*)::int as n from "${table}"`));
      expect(result.rows[0].n, table).toBe(0);
    }
  });
});
