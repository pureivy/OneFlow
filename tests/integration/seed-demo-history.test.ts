import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { seedDemo } from "@/db/seed/demo";
import { getAvailableQty, listBelowSafetyStock } from "@/modules/inventory/queries";
import { getOrderAttention, getOrderDemand } from "@/modules/orders/queries";
import { resetData, testDb, TEST_SEED } from "../helpers/db";

/**
 * 시연 시드의 "최근 30일 업무 이력"(src/db/seed/demo-history.ts). 기준일 D = 2026-12-01.
 * 멱등(두 번 실행해도 전 테이블이 같다)은 seed.test.ts 가 지문으로 본다. 여기서는 내용과 앞뒤가 맞는지를 본다.
 */
const D = TEST_SEED.startedOn;

async function rows<T extends Record<string, unknown> = Record<string, unknown>>(query: ReturnType<typeof sql>): Promise<T[]> {
  return (await testDb().execute(query)).rows as T[];
}

async function itemId(code: string): Promise<number> {
  const [row] = await rows<{ id: number }>(sql`select id from item where code = ${code}`);
  return row.id;
}

describe("시연 시드: 최근 30일 업무 이력", () => {
  beforeAll(async () => {
    await resetData();
    await seedDemo(testDb(), TEST_SEED);
  });

  it("history: false 면 이력 단계를 건너뛴다(E2E 준비가 쓰는 길)", async () => {
    await resetData();
    await seedDemo(testDb(), TEST_SEED, { history: false });
    expect(await rows(sql`select 1 from work_order`)).toHaveLength(0);
    expect(await rows(sql`select 1 from shipment`)).toHaveLength(0);
    expect(await rows(sql`select 1 from purchase_receipt`)).toHaveLength(0);
    expect((await getAvailableQty([await itemId("FG-001")], D)).get(await itemId("FG-001"))).toBe("120.000");
    // 뒤의 테스트를 위해 이력까지 넣는다(이미 있는 것은 건드리지 않는다).
    await seedDemo(testDb(), TEST_SEED);
  });

  it("문서 건수와 상태: 발주·생산지시·구매 입고·출고·명세서·반품", async () => {
    expect(await rows(sql`select note, status from sales_order where note like '[샘플] 시연 이력%' order by note`)).toEqual([
      { note: "[샘플] 시연 이력 발주 1", status: "closed" },
      { note: "[샘플] 시연 이력 발주 2", status: "closed" },
      { note: "[샘플] 시연 이력 발주 3", status: "confirmed" },
      { note: "[샘플] 시연 이력 발주 4", status: "confirmed" },
      { note: "[샘플] 시연 이력 발주 5", status: "confirmed" },
    ]);
    expect(await rows(sql`select note, status, planned_qty::text as qty, planned_on from work_order order by note`)).toEqual([
      { note: "[샘플] 시연 이력 생산 1", status: "completed", qty: "300.000", planned_on: "2026-11-05" },
      { note: "[샘플] 시연 이력 생산 2", status: "completed", qty: "100.000", planned_on: "2026-11-19" },
      { note: "[샘플] 시연 이력 생산 3", status: "released", qty: "100.000", planned_on: "2026-12-02" },
      { note: "[샘플] 시연 이력 생산 4", status: "in_progress", qty: "30.000", planned_on: "2026-12-01" },
    ]);
    expect(await rows(sql`select received_on, count(*)::int as n from purchase_receipt group by received_on order by received_on`)).toEqual([
      { received_on: "2026-11-01", n: 3 },
      { received_on: "2026-11-22", n: 1 },
    ]);
    expect(await rows(sql`select note, status, is_partial, delivery_status, planned_on from shipment order by note`)).toEqual([
      { note: "[샘플] 시연 이력 출고 1", status: "confirmed", is_partial: false, delivery_status: "delivered", planned_on: "2026-11-07" },
      { note: "[샘플] 시연 이력 출고 2", status: "confirmed", is_partial: false, delivery_status: "delivered", planned_on: "2026-11-19" },
      { note: "[샘플] 시연 이력 출고 3", status: "confirmed", is_partial: false, delivery_status: "in_transit", planned_on: "2026-11-30" },
      { note: "[샘플] 시연 이력 출고 4", status: "planned", is_partial: false, delivery_status: "preparing", planned_on: "2026-12-01" },
    ]);
    // 명세서: 150 · 40 · 30 박스 × 30,000 + 부가세 10%
    expect(await rows(sql`select snapshot->>'totalAmount' as total from transaction_statement order by id`)).toEqual([{ total: "4950000.00" }, { total: "1320000.00" }, { total: "990000.00" }]);
    expect(await rows(sql`select r.kind, r.status, l.qty::text as qty, l.disposition from sales_return r join sales_return_line l on l.sales_return_id = r.id`)).toEqual([
      { kind: "return", status: "inspected", qty: "4.000", disposition: "restock" },
    ]);
  });

  it("생산: 원가가 확정되고, 부적합이 있던 지시의 LOT 은 확인 뒤 해제돼 있다", async () => {
    const orders = await rows<{ note: string; material_cost: string; labor_cost: string; unit_cost: string; labor_minutes: number }>(
      sql`select note, material_cost::text, labor_cost::text, unit_cost::text, labor_minutes from work_order where status = 'completed' order by note`,
    );
    // 생산 1: 자재 600×4,000 + 150×1,000 + 300×500 = 2,700,000, 가공비 8시간 × 15,000 = 120,000, ÷ 양품 294
    expect(orders[0]).toEqual({ note: "[샘플] 시연 이력 생산 1", material_cost: "2700000.00", labor_cost: "120000.00", unit_cost: "9591.84", labor_minutes: 480 });
    // 생산 2: 자재 200×4,000 + 50×1,000 + 100×500 = 900,000, 가공비 120,000, ÷ 양품 98
    expect(orders[1]).toEqual({ note: "[샘플] 시연 이력 생산 2", material_cost: "900000.00", labor_cost: "120000.00", unit_cost: "10408.16", labor_minutes: 480 });
    expect(await rows(sql`select l.status, l.unit_cost::text as unit_cost, l.manufactured_on from lot l join work_order w on w.id = l.work_order_id order by w.note`)).toEqual([
      { status: "released", unit_cost: "9591.84", manufactured_on: "2026-11-05" },
      { status: "released", unit_cost: "10408.16", manufactured_on: "2026-11-19" },
    ]);
    expect(await rows(sql`select is_pass, (verified_at is not null) as verified, action_note from qc_record where not is_pass`)).toEqual([
      { is_pass: false, verified: true, action_note: "[샘플] 재측정 결과 범위 안" },
    ]);
  });

  it("재고: 원장 합계가 계획한 숫자와 맞고, 어떤 (LOT, 창고)도 입고보다 먼저 나가지 않는다", async () => {
    const stock = await rows<{ code: string; qty: string }>(
      sql`select i.code, sum(s.qty)::text as qty from stock_ledger s join item i on i.id = s.item_id group by i.code order by i.code`,
    );
    expect(Object.fromEntries(stock.map((s) => [s.code, s.qty]))).toEqual({
      "FG-001": "296.000", // 기초 120 + 생산 1 (294 − 150 + 4 − 40 − 30) + 생산 2 98
      "FG-002": "20.000",
      "PK-001": "1100.000", // 기초 1,000 + 입고 500 − 투입 400
      "RM-001": "800.000", // 기초 500 + 입고 800 − 투입 800 + 입고 300
      "SM-001": "40.000", // 기초 200 + 입고 200 − 투입 200 − 오늘 폐기 160 (안전재고 50 미만)
    });
    // 시간순 누적 잔고가 한 번도 음수가 아니다(기초재고는 기준일 0시에 들어가므로 이력이 기초재고를 썼다면 여기서 걸린다).
    const negative = await rows(
      sql`select * from (
            select lot_id, warehouse_id, moved_at, sum(qty) over (partition by lot_id, warehouse_id order by moved_at, id) as running from stock_ledger
          ) t where running < 0`,
    );
    expect(negative).toEqual([]);
    // 기초재고 LOT 은 기준일 전의 이력이 건드리지 않았다(오늘의 폐기 1건만 쓴다).
    expect(await rows(sql`select count(*)::int as n from stock_ledger s join lot l on l.id = s.lot_id where l.note like '[샘플] 기초재고%' and s.move_type <> 'opening' and s.moved_at < ${`${D}T00:00:00+09:00`}::timestamptz`)).toEqual([{ n: 0 }]);
    expect((await listBelowSafetyStock(D)).map((r) => r.code)).toEqual(["SM-001"]);
  });

  it("오늘(D)의 화면 숫자: 제품 1 필요수량 54 · 생산예정 130, 납기 지연 1건", async () => {
    const fg1 = await itemId("FG-001");
    expect((await getAvailableQty([fg1], D)).get(fg1)).toBe("296.000");
    const demand = await getOrderDemand(D);
    expect(demand.requirements.find((r) => r.itemId === fg1)).toMatchObject({ remaining: "480.000", available: "296.000", scheduled: "130.000", required: "54.000" });
    const attention = await getOrderAttention(D);
    expect(attention.delayed).toEqual({ orders: 1, lines: 1 });
    // 납기 3일 안의 미출고: 해외 거래처 B 의 제품 2 발주(납기 D+2)
    expect(attention.dueSoon.orders).toBe(1);
  });
});
