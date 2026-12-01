import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { resetAndSeed, testDb } from "../helpers/db";

/**
 * 기본 시드 — 생산·품질(src/db/seed/production.ts)과 출고(src/db/seed/shipping.ts).
 * 생산 쪽은 M6 → M7 갈래가, 출고 쪽은 M9 가 고친다(시드를 늘리면 여기의 기대값도 함께).
 */
describe("기본 시드: 생산·품질·출고", () => {
  beforeAll(async () => {
    await resetAndSeed();
  });

  it("품질 점검 항목: 전 품목 공통 [샘플] 점검항목 1~3(범위·예아니오·기록)", async () => {
    const rows = await testDb().execute(
      sql`select label, item_id, check_type, min_value::text as min, max_value::text as max, is_required, is_active from qc_check order by sort_order`,
    );
    expect(rows.rows).toEqual([
      { label: "[샘플] 점검항목 1", item_id: null, check_type: "range", min: "0.000", max: "10.000", is_required: true, is_active: true },
      { label: "[샘플] 점검항목 2", item_id: null, check_type: "yes_no", min: null, max: null, is_required: true, is_active: true },
      { label: "[샘플] 점검항목 3", item_id: null, check_type: "text", min: null, max: null, is_required: false, is_active: true },
    ]);
  });

  it("생산지시·실적·품질 기록, 출고·명세서·반품, 구매 입고는 시드하지 않는다", async () => {
    const tables = [
      "work_order",
      "production_result",
      "material_consumption",
      "production_worker",
      "qc_record",
      "shipment",
      "shipment_line",
      "shipment_pick",
      "transaction_statement",
      "sales_return",
      "sales_return_line",
      "purchase_receipt",
    ];
    for (const table of tables) {
      const result = await testDb().execute<{ n: number }>(sql.raw(`select count(*)::int as n from "${table}"`));
      expect(result.rows[0].n, table).toBe(0);
    }
    // 기초재고 LOT 은 생산지시와 무관하다.
    const lots = await testDb().execute<{ n: number }>(sql`select count(*)::int as n from lot where work_order_id is not null`);
    expect(lots.rows[0].n).toBe(0);
  });
});
