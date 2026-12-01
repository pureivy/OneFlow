import { sql, type SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { LEDGER_REF_TABLES, lot } from "@/db/schema";
import { createLot } from "@/modules/inventory/service";
import { resetData, testDb } from "../helpers/db";

/**
 * M5~M9 스키마(sales · production · shipping · finance 의 purchase_receipt)의 DB 제약.
 * service 가 실수해도 DB 가 막아야 하는 것만 본다. 업무 규칙(과출고, 감량 하한, 반품 한도 …)은 각 모듈의 service 통합 테스트가 맡는다.
 */
async function run(query: SQL): Promise<void> {
  await testDb().execute(query);
}

async function rejects(query: SQL, pattern: RegExp): Promise<void> {
  let caught: unknown = null;
  try {
    await testDb().execute(query);
  } catch (error) {
    caught = error;
  }
  expect(caught, "DB 가 거부해야 한다").not.toBeNull();
  const messages = [caught, (caught as { cause?: unknown }).cause].map((e) => (e instanceof Error ? e.message : String(e ?? ""))).join("\n");
  expect(messages).toMatch(pattern);
}

async function count(table: string): Promise<number> {
  const result = await testDb().execute<{ n: number }>(sql.raw(`select count(*)::int as n from "${table}"`));
  return result.rows[0].n;
}

/**
 * 부서 1·직무 1·직원 2·계정 1·거래처 2(매출처 1, 공급처 2)·품목 3(완제품 1·2, 원재료 3)·창고 1·BOM 2(품목 1 → id 1, 품목 2 → id 2)
 * ·LOT 3(품목 1 → id 1, 품목 3 → id 2, 품목 2 → id 3). id 는 모두 1부터.
 */
async function seedMasters(): Promise<void> {
  await run(sql`insert into department (code, name, function) values ('D1', 'd', 'production')`);
  await run(sql`insert into position (code, department_id, name) values ('P1', 1, 'p')`);
  await run(sql`insert into employee (employee_no, name, department_id) values ('E1', 'e1', 1), ('E2', 'e2', 1)`);
  await run(sql`insert into app_user (login_id, employee_id, password_hash, role) values ('E1', 1, 'h', 'manager')`);
  await run(sql`insert into partner (code, name, is_customer, is_supplier) values ('C1', 'c', true, false), ('V1', 'v', false, true)`);
  await run(
    sql`insert into item (code, name, item_type, unit) values ('FG1', 'fg1', 'finished', '박스'), ('FG2', 'fg2', 'finished', '박스'), ('RM', 'rm', 'raw', 'kg')`,
  );
  await run(sql`insert into warehouse (code, name, storage_condition) values ('W1', 'w', 'ambient')`);
  await run(sql`insert into bom (item_id) values (1), (2)`);
  await run(
    sql`insert into lot (item_id, lot_no, manufactured_on, status, origin) values
          (1, 'L-1', '2026-11-10', 'released', 'opening'), (3, 'L-1', null, 'released', 'opening'), (2, 'L-1', '2026-11-10', 'released', 'opening')`,
  );
}

/** 발주 1(거래처 1, 줄 1 = 품목 1 × 300, 줄 2 = 품목 2 × 10) */
async function seedOrder(): Promise<void> {
  await run(sql`insert into sales_order (order_no, partner_id, ordered_on, due_on) values ('SO-2612-0001', 1, '2026-12-01', '2026-12-08')`);
  await run(sql`insert into sales_order_line (sales_order_id, line_no, item_id, qty, unit_price) values (1, 1, 1, 300, 30000), (1, 2, 2, 10, 1000)`);
}

/** 출고 1(발주 1, 줄 1 = 발주 줄 1 × 200) + 할당 1(LOT 1 × 80) */
async function seedShipment(): Promise<void> {
  await seedOrder();
  await run(sql`insert into shipment (shipment_no, partner_id, sales_order_id, planned_on) values ('SH-2612-0001', 1, 1, '2026-12-05')`);
  await run(sql`insert into shipment_line (shipment_id, sales_order_line_id, item_id, planned_qty) values (1, 1, 1, 200)`);
  await run(sql`insert into shipment_pick (shipment_line_id, item_id, lot_id, warehouse_id, allocated_qty) values (1, 1, 1, 1, 80)`);
}

beforeEach(async () => {
  await resetData();
  await seedMasters();
});

describe("sales", () => {
  it("sales_order: 번호 유니크, 기본값(확정·KRW·환율 1·revision 0), 상태·통화·환율·납기 CHECK", async () => {
    await seedOrder();
    const head = await testDb().execute(sql`select status, currency, exchange_rate::text as rate, revision from sales_order`);
    expect(head.rows).toEqual([{ status: "confirmed", currency: "KRW", rate: "1.000000", revision: 0 }]);

    const base = sql`insert into sales_order (order_no, partner_id, ordered_on, due_on`;
    await rejects(sql`${base}) values ('SO-2612-0001', 1, '2026-12-01', '2026-12-08')`, /sales_order_order_no_unique/);
    await rejects(sql`${base}, status) values ('SO-2', 1, '2026-12-01', '2026-12-08', 'draft')`, /sales_order_status_check/);
    await rejects(sql`${base}, currency) values ('SO-2', 1, '2026-12-01', '2026-12-08', 'usd')`, /sales_order_currency_check/);
    await rejects(sql`${base}, exchange_rate) values ('SO-2', 1, '2026-12-01', '2026-12-08', 0)`, /sales_order_exchange_rate_check/);
    // 원화 발주의 환율은 1 이어야 한다. 외화는 환율을 적는다.
    await rejects(sql`${base}, exchange_rate) values ('SO-2', 1, '2026-12-01', '2026-12-08', 1350)`, /sales_order_exchange_rate_check/);
    await run(sql`${base}, currency, exchange_rate) values ('SO-2', 1, '2026-12-01', '2026-12-08', 'USD', 1350.5)`);
    await rejects(sql`${base}) values ('SO-3', 1, '2026-12-08', '2026-12-01')`, /sales_order_due_on_check/);
    await rejects(sql`${base}, revision) values ('SO-3', 1, '2026-12-01', '2026-12-08', -1)`, /sales_order_revision_check/);
    await rejects(sql`${base}) values ('SO-3', 99, '2026-12-01', '2026-12-08')`, /sales_order_partner_id_partner_id_fk/);
  });

  it("sales_order: 취소·종결 상태와 그 시각이 함께 움직인다", async () => {
    await seedOrder();
    await rejects(sql`update sales_order set status = 'cancelled' where id = 1`, /sales_order_cancelled_check/);
    await rejects(sql`update sales_order set cancelled_at = now() where id = 1`, /sales_order_cancelled_check/);
    await rejects(sql`update sales_order set status = 'closed' where id = 1`, /sales_order_closed_check/);
    await run(sql`update sales_order set status = 'closed', closed_at = now() where id = 1`);
    // 종결 해제(재오픈)는 시각을 비운다.
    await run(sql`update sales_order set status = 'confirmed', closed_at = null where id = 1`);
    await run(sql`update sales_order set status = 'cancelled', cancelled_at = now() where id = 1`);
  });

  it("sales_order_line: 줄 번호 유니크, 수량은 양수, 단가는 0 이상, 줄 납기는 선택", async () => {
    await seedOrder();
    const base = sql`insert into sales_order_line (sales_order_id, line_no, item_id, qty, unit_price`;
    await rejects(sql`${base}) values (1, 1, 1, 1, 0)`, /sales_order_line_no_uq/);
    await rejects(sql`${base}) values (1, 0, 1, 1, 0)`, /sales_order_line_no_check/);
    await rejects(sql`${base}) values (1, 3, 1, 0, 0)`, /sales_order_line_qty_check/);
    await rejects(sql`${base}) values (1, 3, 1, -5, 0)`, /sales_order_line_qty_check/);
    await rejects(sql`${base}) values (1, 3, 1, 1, -1)`, /sales_order_line_unit_price_check/);
    // 같은 품목을 다른 줄로 다시 넣을 수 있고(납기가 다른 분납), 단가 0(무상)도 된다.
    await run(sql`${base}, due_on) values (1, 3, 1, 0.001, 0, '2026-12-20')`);
    const rows = await testDb().execute(sql`select line_no, is_cancelled, due_on::text as due_on from sales_order_line order by line_no`);
    expect(rows.rows).toEqual([
      { line_no: 1, is_cancelled: false, due_on: null },
      { line_no: 2, is_cancelled: false, due_on: null },
      { line_no: 3, is_cancelled: false, due_on: "2026-12-20" },
    ]);
  });

  it("sales_order_change: 사유·전후 값 필수, 추가 전용(UPDATE·DELETE 는 트리거가 거부)", async () => {
    await seedOrder();
    const base = sql`insert into sales_order_change (sales_order_id, sales_order_line_id, revision, change_type, before, after, reason, changed_by, changed_at)`;
    await run(sql`${base} values (1, 1, 1, 'update', '{"qty":"300.000"}', '{"qty":"320.000"}', '거래처 요청', 1, now())`);
    await rejects(sql`${base} values (1, 1, 2, 'update', '{"qty":"320.000"}', '{"qty":"316.000"}', null, 1, now())`, /reason/);
    await rejects(sql`${base} values (1, 1, 2, 'update', '{"qty":"320.000"}', '{"qty":"316.000"}', '   ', 1, now())`, /sales_order_change_reason_check/);
    await rejects(sql`${base} values (1, 1, 2, 'rename', '{}', '{}', '사유', 1, now())`, /sales_order_change_type_check/);
    await rejects(sql`${base} values (1, 1, 0, 'update', '{}', '{}', '사유', 1, now())`, /sales_order_change_revision_check/);
    await rejects(sql`${base} values (1, null, 2, 'order_cancel', null, null, '사유', 1, now())`, /sales_order_change_values_check/);
    // 머리 단위 변경(줄 없음)·한쪽 값만 있는 변경(줄 추가·취소)도 된다.
    await run(sql`${base} values (1, null, 2, 'order_cancel', '{"status":"confirmed"}', '{"status":"cancelled"}', '거래처 취소', 1, now())`);
    await run(sql`${base} values (1, 2, 3, 'line_cancel', '{"qty":"10.000"}', null, '품목 단종', null, now())`);

    await rejects(sql`update sales_order_change set reason = '고침' where id = 1`, /append-only: UPDATE/);
    await rejects(sql`delete from sales_order_change where id = 1`, /append-only: DELETE/);
    expect(await count("sales_order_change")).toBe(3);
    await resetData();
    expect(await count("sales_order_change")).toBe(0);
  });

  it("partner_item_price: (거래처, 품목)당 1건, 단가는 0 이상", async () => {
    await run(sql`insert into partner_item_price (partner_id, item_id, unit_price) values (1, 1, 30000)`);
    await rejects(sql`insert into partner_item_price (partner_id, item_id, unit_price) values (1, 1, 31000)`, /partner_item_price_uq/);
    await rejects(sql`insert into partner_item_price (partner_id, item_id, unit_price) values (1, 2, -1)`, /partner_item_price_unit_price_check/);
    await run(sql`insert into partner_item_price (partner_id, item_id, unit_price) values (2, 1, 0), (1, 2, 12.5)`);
  });

  it("sales_lead: 거래처와 잠재 거래처명 중 정확히 하나, 지역·단계·금액·통화 CHECK", async () => {
    const base = sql`insert into sales_lead (partner_id, prospect_name`;
    await run(sql`${base}, owner_position_id, expected_amount) values (1, null, 1, 5000000)`);
    await run(sql`${base}, region, stage, currency) values (null, '[샘플] 잠재 거래처', 'overseas', 'quote', 'USD')`);
    const rows = await testDb().execute(sql`select region, stage, currency from sales_lead order by id`);
    expect(rows.rows).toEqual([
      { region: "domestic", stage: "lead", currency: "KRW" },
      { region: "overseas", stage: "quote", currency: "USD" },
    ]);
    await rejects(sql`${base}) values (null, null)`, /sales_lead_target_check/);
    await rejects(sql`${base}) values (1, '둘 다')`, /sales_lead_target_check/);
    await rejects(sql`${base}) values (null, '  ')`, /sales_lead_prospect_name_check/);
    await rejects(sql`${base}, region) values (1, null, 'asia')`, /sales_lead_region_check/);
    await rejects(sql`${base}, stage) values (1, null, 'order')`, /sales_lead_stage_check/);
    await rejects(sql`${base}, expected_amount) values (1, null, -1)`, /sales_lead_expected_amount_check/);
    await rejects(sql`${base}, currency) values (1, null, 'won')`, /sales_lead_currency_check/);
    for (const stage of ["lead", "contact", "quote", "negotiation", "won", "lost"]) {
      await run(sql`update sales_lead set stage = ${stage} where id = 1`);
    }
  });
});

describe("production", () => {
  const order = sql`insert into work_order (wo_no, item_id, bom_id, planned_qty, planned_on`;

  /** 생산지시 1(품목 1 × 200) */
  async function seedWorkOrder(): Promise<void> {
    await run(sql`${order}) values ('WO-2612-0001', 1, 1, 200, '2026-12-03')`);
  }

  it("work_order: 번호 유니크, 계획 수량은 양수, BOM 은 그 품목의 BOM, 발주 줄 참조는 선택", async () => {
    await seedWorkOrder();
    expect((await testDb().execute(sql`select status, sales_order_line_id from work_order`)).rows).toEqual([{ status: "planned", sales_order_line_id: null }]);
    await rejects(sql`${order}) values ('WO-2612-0001', 1, 1, 1, '2026-12-03')`, /work_order_wo_no_unique/);
    await rejects(sql`${order}) values ('WO-2', 1, 1, 0, '2026-12-03')`, /work_order_planned_qty_check/);
    // BOM 2 는 품목 2 의 BOM 이다.
    await rejects(sql`${order}) values ('WO-2', 1, 2, 10, '2026-12-03')`, /work_order_bom_item_fk/);
    await rejects(sql`${order}, status) values ('WO-2', 1, 1, 10, '2026-12-03', 'paused')`, /work_order_status_check/);
    await seedOrder();
    await run(sql`${order}, sales_order_line_id) values ('WO-2', 1, 1, 10, '2026-12-03', 1)`);
    await rejects(sql`${order}, sales_order_line_id) values ('WO-3', 1, 1, 10, '2026-12-03', 99)`, /work_order_sales_order_line_id_sales_order_line_id_fk/);
  });

  it("work_order: 상태 전이와 시각·확정 원가의 일치", async () => {
    await seedWorkOrder();
    await run(sql`update work_order set status = 'released' where id = 1`);
    await rejects(sql`update work_order set status = 'in_progress' where id = 1`, /work_order_started_check/);
    await run(sql`update work_order set status = 'in_progress', started_at = now() where id = 1`);
    await rejects(sql`update work_order set status = 'completed' where id = 1`, /work_order_completed_check/);
    await rejects(sql`update work_order set completed_at = now() where id = 1`, /work_order_completed_check/);
    // 원가는 완료된 지시에만 적는다.
    await rejects(sql`update work_order set unit_cost = 10000 where id = 1`, /work_order_cost_check/);
    await rejects(
      sql`update work_order set status = 'completed', completed_at = now(), material_cost = -1 where id = 1`,
      /work_order_cost_check/,
    );
    await run(
      sql`update work_order set status = 'completed', completed_at = now(), material_cost = 1840000, labor_minutes = 480, labor_cost = 120000, unit_cost = 10000 where id = 1`,
    );
    // 양품 0 으로 끝난 지시는 단위원가가 비어 있다.
    await run(sql`${order}, status, started_at, completed_at, material_cost, labor_minutes, labor_cost)
                  values ('WO-2', 1, 1, 10, '2026-12-03', 'completed', now(), now(), 5000, 0, 0)`);
    await rejects(sql`${order}, status) values ('WO-3', 1, 1, 10, '2026-12-03', 'cancelled')`, /work_order_cancelled_check/);
    await run(sql`${order}, status, cancelled_at) values ('WO-3', 1, 1, 10, '2026-12-03', 'cancelled', now())`);
    // 취소 사유(0008)는 취소된 지시에만, 공백이 아닌 값으로
    await rejects(sql`update work_order set cancel_reason = '사유' where id = 1`, /work_order_cancel_reason_check/);
    await rejects(sql`update work_order set cancel_reason = '  ' where wo_no = 'WO-3'`, /work_order_cancel_reason_check/);
    await run(sql`update work_order set cancel_reason = '발주 취소' where wo_no = 'WO-3'`);
  });

  it("lot.work_order_id: 생산 LOT 은 (생산지시, 제조일자)당 1개, 생산 출처·제조일자 필수", async () => {
    await seedWorkOrder();
    const base = sql`insert into lot (item_id, lot_no, manufactured_on, status, origin, work_order_id)`;
    await run(sql`${base} values (1, 'P-1', '2026-12-03', 'quarantine', 'production', 1)`);
    await rejects(sql`${base} values (1, 'P-2', '2026-12-03', 'quarantine', 'production', 1)`, /lot_work_order_day_uq/);
    // 같은 지시라도 제조일자가 다르면 LOT 이 따로다.
    await run(sql`${base} values (1, 'P-2', '2026-12-04', 'quarantine', 'production', 1)`);
    await rejects(sql`${base} values (1, 'P-3', null, 'quarantine', 'production', 1)`, /lot_work_order_check/);
    await rejects(sql`${base} values (1, 'P-3', '2026-12-05', 'released', 'purchase', 1)`, /lot_work_order_check/);
    await rejects(sql`${base} values (1, 'P-3', '2026-12-05', 'quarantine', 'production', 99)`, /lot_work_order_fk/);
    // 생산지시와 무관한 LOT(기초재고·구매)은 같은 제조일자로 몇 개든 둘 수 있다.
    await run(sql`insert into lot (item_id, lot_no, manufactured_on, status, origin) values (1, 'O-1', '2026-12-03', 'released', 'opening'), (1, 'O-2', '2026-12-03', 'released', 'opening')`);
  });

  it("createLot 이 생산지시를 LOT 에 적는다(M7 이 쓰는 경로)", async () => {
    await seedWorkOrder();
    const created = await testDb().transaction((tx) =>
      createLot(tx, {
        actor: { id: 1 },
        input: { itemId: 1, manufacturedOn: "2026-12-03", status: "quarantine", origin: "production", workOrderId: 1 },
        today: "2026-12-03",
        now: new Date("2026-12-03T09:00:00+09:00"),
      }),
    );
    const rows = await testDb().select({ id: lot.id, workOrderId: lot.workOrderId, status: lot.status, origin: lot.origin }).from(lot).where(sql`${lot.id} = ${created.id}`);
    expect(rows).toEqual([{ id: created.id, workOrderId: 1, status: "quarantine", origin: "production" }]);
    // 지시를 주지 않으면 비어 있다.
    const plain = await testDb().transaction((tx) =>
      createLot(tx, { actor: { id: 1 }, input: { itemId: 1, manufacturedOn: "2026-12-03", status: "released", origin: "opening" }, today: "2026-12-03", now: new Date("2026-12-03T09:00:00+09:00") }),
    );
    expect((await testDb().select({ workOrderId: lot.workOrderId }).from(lot).where(sql`${lot.id} = ${plain.id}`))[0].workOrderId).toBeNull();
  });

  it("production_result: 수량은 0 이상·합계는 양수, 양품이 있으면 LOT·창고 필수", async () => {
    await seedWorkOrder();
    const base = sql`insert into production_result (work_order_id, lot_id, warehouse_id, good_qty, defect_qty, loss_qty, manufactured_on, recorded_by_employee_id, recorded_at)`;
    await run(sql`${base} values (1, 1, 1, 196, 4, 0, '2026-12-03', 2, now())`);
    await rejects(sql`${base} values (1, 1, 1, 0, 0, 0, '2026-12-03', 2, now())`, /production_result_qty_check/);
    await rejects(sql`${base} values (1, 1, 1, 10, -1, 0, '2026-12-03', 2, now())`, /production_result_qty_check/);
    await rejects(sql`${base} values (1, 1, 1, -1, 5, 0, '2026-12-03', 2, now())`, /production_result_qty_check/);
    await rejects(sql`${base} values (1, null, null, 10, 0, 0, '2026-12-03', 2, now())`, /production_result_lot_check/);
    await rejects(sql`${base} values (1, 1, null, 10, 0, 0, '2026-12-03', 2, now())`, /production_result_warehouse_check/);
    // 전량 불량·로스(양품 0)는 LOT 없이 등록된다.
    await run(sql`${base} values (1, null, null, 0, 3, 2, '2026-12-03', 2, now())`);
    await rejects(sql`${base} values (99, 1, 1, 1, 0, 0, '2026-12-03', 2, now())`, /production_result_work_order_id_work_order_id_fk/);
    expect(await count("production_result")).toBe(2);
  });

  it("material_consumption: 수량은 양수, 품목과 LOT 이 맞아야 하고, 한 실적 안에서 (LOT, 창고)당 1행", async () => {
    await seedWorkOrder();
    await run(sql`insert into production_result (work_order_id, lot_id, warehouse_id, good_qty, manufactured_on, recorded_at) values (1, 1, 1, 100, '2026-12-03', now()), (1, 1, 1, 96, '2026-12-03', now())`);
    const base = sql`insert into material_consumption (production_result_id, item_id, lot_id, warehouse_id, qty)`;
    await run(sql`${base} values (1, 3, 2, 1, 410)`);
    await rejects(sql`${base} values (1, 3, 2, 1, 5)`, /material_consumption_result_lot_uq/);
    await rejects(sql`${base} values (1, 3, 2, 1, 0)`, /material_consumption_qty_check/);
    // LOT 2 는 품목 3 의 LOT 이다.
    await rejects(sql`${base} values (2, 1, 2, 1, 5)`, /material_consumption_lot_item_fk/);
    await rejects(sql`${base} values (99, 3, 2, 1, 5)`, /material_consumption_result_fk/);
    // 다른 실적에서는 같은 LOT 을 다시 쓸 수 있다.
    await run(sql`${base} values (2, 3, 2, 1, 5)`);
  });

  it("production_worker: 작업 분 또는 시작 시각, 종료는 시작 뒤, 끝나지 않은 구간은 (지시, 작업자)당 1개", async () => {
    await seedWorkOrder();
    const base = sql`insert into production_worker (work_order_id, employee_id, started_at, ended_at, work_minutes)`;
    // 직접 입력: 2명 × 4시간
    await run(sql`${base} values (1, 1, null, null, 240), (1, 2, null, null, 240)`);
    await rejects(sql`${base} values (1, 1, null, null, null)`, /production_worker_time_check/);
    await rejects(sql`${base} values (1, 1, null, null, 0)`, /production_worker_minutes_check/);
    await rejects(sql`${base} values (1, 1, null, '2026-12-03T10:00:00+09:00', 60)`, /production_worker_period_check/);
    await rejects(sql`${base} values (1, 1, '2026-12-03T10:00:00+09:00', '2026-12-03T09:00:00+09:00', null)`, /production_worker_period_check/);
    // 구간: 시작만 있는 행은 작업자당 1개, 끝낸 뒤에는 다시 시작할 수 있다.
    await run(sql`${base} values (1, 1, '2026-12-03T09:00:00+09:00', null, null)`);
    await rejects(sql`${base} values (1, 1, '2026-12-03T09:30:00+09:00', null, null)`, /production_worker_open_uq/);
    await run(sql`update production_worker set ended_at = '2026-12-03T12:00:00+09:00' where started_at is not null and ended_at is null`);
    await run(sql`${base} values (1, 1, '2026-12-03T13:00:00+09:00', null, null)`);
    const sum = await testDb().execute(sql`select sum(work_minutes)::int as minutes from production_worker`);
    expect(sum.rows).toEqual([{ minutes: 480 }]);
  });

  it("qc_check: 유형별 범위 값, item_id 가 없으면 전 품목 공통", async () => {
    const base = sql`insert into qc_check (item_id, label, check_type, min_value, max_value)`;
    await run(sql`${base} values (null, '범위', 'range', 0, 10), (1, '하한만', 'range', 75, null), (null, '예아니오', 'yes_no', null, null), (null, '기록', 'text', null, null)`);
    const rows = await testDb().execute(sql`select item_id, is_required, is_active from qc_check where id = 1`);
    expect(rows.rows).toEqual([{ item_id: null, is_required: true, is_active: true }]);
    await rejects(sql`${base} values (null, 'x', 'photo', null, null)`, /qc_check_type_check/);
    await rejects(sql`${base} values (null, 'x', 'range', null, null)`, /qc_check_range_check/);
    await rejects(sql`${base} values (null, 'x', 'range', 10, 0)`, /qc_check_range_check/);
    await rejects(sql`${base} values (null, 'x', 'yes_no', 0, 1)`, /qc_check_range_check/);
    await rejects(sql`${base} values (null, 'x', 'text', null, 1)`, /qc_check_range_check/);
  });

  it("qc_record: 지시 또는 LOT 에 붙고, 확인자·확인 시각은 짝이며, 부적합 확인에는 조치 메모가 필요하다", async () => {
    await seedWorkOrder();
    await run(sql`insert into qc_check (label, check_type, min_value, max_value) values ('범위', 'range', 0, 10)`);
    const base = sql`insert into qc_record (qc_check_id, work_order_id, lot_id, value, is_pass, recorded_by_employee_id, recorded_at)`;
    await run(sql`${base} values (1, 1, null, '5', true, 2, now()), (1, 1, 1, '12', false, 2, now()), (1, null, 1, '3', true, 2, now())`);
    await rejects(sql`${base} values (1, null, null, '5', true, 2, now())`, /qc_record_target_check/);
    await rejects(sql`${base} values (99, 1, null, '5', true, 2, now())`, /qc_record_qc_check_id_qc_check_id_fk/);

    await rejects(sql`update qc_record set verified_by = 1 where id = 1`, /qc_record_verified_check/);
    await rejects(sql`update qc_record set verified_at = now() where id = 1`, /qc_record_verified_check/);
    await run(sql`update qc_record set verified_by = 1, verified_at = now() where id = 1`);
    // 부적합(id 2)은 조치 메모 없이 확인할 수 없다.
    await rejects(sql`update qc_record set verified_by = 1, verified_at = now() where id = 2`, /qc_record_action_note_check/);
    await rejects(sql`update qc_record set verified_by = 1, verified_at = now(), action_note = '  ' where id = 2`, /qc_record_action_note_check/);
    const open = sql`select count(*)::int as n from qc_record where work_order_id = 1 and not is_pass and verified_at is null`;
    expect((await testDb().execute(open)).rows).toEqual([{ n: 1 }]);
    await run(sql`update qc_record set verified_by = 1, verified_at = now(), action_note = '재가열 후 재측정' where id = 2`);
    expect((await testDb().execute(open)).rows).toEqual([{ n: 0 }]);
  });
});

describe("shipping", () => {
  it("shipment: 발주 출고는 발주 필수·교환/샘플은 발주 없음, 종류·상태·배송 CHECK", async () => {
    await seedShipment();
    const head = await testDb().execute(sql`select kind, status, delivery_status, is_partial from shipment`);
    expect(head.rows).toEqual([{ kind: "normal", status: "planned", delivery_status: "preparing", is_partial: false }]);

    const base = sql`insert into shipment (shipment_no, partner_id, planned_on`;
    await rejects(sql`${base}, sales_order_id) values ('SH-2612-0001', 1, '2026-12-05', 1)`, /shipment_shipment_no_unique/);
    await rejects(sql`${base}) values ('SH-2', 1, '2026-12-05')`, /shipment_sales_order_check/);
    await rejects(sql`${base}, kind, sales_order_id) values ('SH-2', 1, '2026-12-05', 'sample', 1)`, /shipment_sales_order_check/);
    await rejects(sql`${base}, kind) values ('SH-2', 1, '2026-12-05', 'gift')`, /shipment_kind_check/);
    await run(sql`${base}, kind) values ('SH-2', 1, '2026-12-05', 'sample'), ('SH-3', 1, '2026-12-05', 'exchange')`);
    await rejects(sql`update shipment set status = 'shipped' where id = 1`, /shipment_status_check/);
    await rejects(sql`update shipment set delivery_method = 'drone' where id = 1`, /shipment_delivery_method_check/);
    await run(sql`update shipment set delivery_method = 'courier', carrier = '[샘플] 운송사', tracking_no = '0000' where id = 1`);
  });

  it("shipment: 확정·취소 시각, 부분출고 표시, 배송 진행은 확정된 출고에서만", async () => {
    await seedShipment();
    await run(sql`update shipment set status = 'picking' where id = 1`);
    await rejects(sql`update shipment set status = 'confirmed' where id = 1`, /shipment_confirmed_check/);
    await rejects(sql`update shipment set confirmed_at = now() where id = 1`, /shipment_confirmed_check/);
    await rejects(sql`update shipment set is_partial = true where id = 1`, /shipment_partial_check/);
    await rejects(sql`update shipment set delivery_status = 'in_transit' where id = 1`, /shipment_delivery_status_check/);
    await run(sql`update shipment set status = 'confirmed', confirmed_at = now(), confirmed_by = 1, confirmed_by_employee_id = 2, is_partial = true where id = 1`);
    await run(sql`update shipment set delivery_status = 'in_transit' where id = 1`);
    await rejects(sql`update shipment set delivery_status = 'delivered' where id = 1`, /shipment_delivered_check/);
    await rejects(sql`update shipment set delivered_on = '2026-12-06' where id = 1`, /shipment_delivered_check/);
    await run(sql`update shipment set delivery_status = 'delivered', delivered_on = '2026-12-06' where id = 1`);

    await run(sql`insert into shipment (shipment_no, partner_id, planned_on, kind) values ('SH-2', 1, '2026-12-05', 'sample')`);
    await rejects(sql`update shipment set status = 'cancelled' where id = 2`, /shipment_cancelled_check/);
    await run(sql`update shipment set status = 'cancelled', cancelled_at = now() where id = 2`);
  });

  it("shipment_line: 계획 수량은 양수, 품목은 발주 줄의 품목, 출고 안에서 발주 줄(또는 품목)당 1줄", async () => {
    await seedShipment();
    const base = sql`insert into shipment_line (shipment_id, sales_order_line_id, item_id, planned_qty)`;
    await rejects(sql`${base} values (1, 1, 1, 50)`, /shipment_line_order_line_uq/);
    await rejects(sql`${base} values (1, 2, 2, 0)`, /shipment_line_planned_qty_check/);
    // 발주 줄 2 는 품목 2 다.
    await rejects(sql`${base} values (1, 2, 1, 5)`, /shipment_line_order_line_item_fk/);
    await run(sql`${base} values (1, 2, 2, 10)`);
    // 발주 줄이 없는 줄(교환·샘플)은 품목당 1줄.
    await run(sql`insert into shipment (shipment_no, partner_id, planned_on, kind) values ('SH-2', 1, '2026-12-05', 'sample')`);
    await run(sql`${base} values (2, null, 1, 1)`);
    await rejects(sql`${base} values (2, null, 1, 2)`, /shipment_line_item_uq/);
    await run(sql`${base} values (2, null, 2, 1)`);
  });

  it("shipment_pick: 다른 품목의 LOT 은 들어가지 않고, 줄의 (LOT, 창고)당 1행, 수량은 0 이상", async () => {
    await seedShipment();
    const base = sql`insert into shipment_pick (shipment_line_id, item_id, lot_id, warehouse_id, allocated_qty, picked_qty)`;
    await rejects(sql`${base} values (1, 1, 1, 1, 10, 0)`, /shipment_pick_line_lot_uq/);
    // LOT 3 은 품목 2 의 LOT 이다: 품목을 줄에 맞추면 LOT 이, LOT 에 맞추면 줄이 어긋난다.
    await rejects(sql`${base} values (1, 1, 3, 1, 10, 0)`, /shipment_pick_lot_item_fk/);
    await rejects(sql`${base} values (1, 2, 3, 1, 10, 0)`, /shipment_pick_line_item_fk/);
    await rejects(sql`update shipment_pick set allocated_qty = -1 where id = 1`, /shipment_pick_allocated_qty_check/);
    await rejects(sql`update shipment_pick set picked_qty = -1 where id = 1`, /shipment_pick_picked_qty_check/);
    // 스캔 실적이 같은 행에 쌓이고, 쓰지 않은 할당은 0 으로 풀 수 있다. 할당하지 않은 LOT 을 스캔한 행(할당 0)도 된다.
    await run(sql`update shipment_pick set picked_qty = 80, scanned_at = now(), scanned_by_employee_id = 2 where id = 1`);
    await run(sql`update shipment_pick set allocated_qty = 0 where id = 1`);
    await run(sql`insert into lot (item_id, lot_no, status, origin) values (1, 'L-2', 'released', 'opening')`);
    await run(sql`${base} values (1, 1, 4, 1, 0, 40)`);
    const reserved = await testDb().execute(sql`select sum(greatest(allocated_qty - picked_qty, 0))::text as open from shipment_pick`);
    expect(reserved.rows).toEqual([{ open: "0" }]);
  });

  it("transaction_statement: 출고당 1건, 번호 유니크, 스냅샷 필수", async () => {
    await seedShipment();
    const snapshot = JSON.stringify({ supplyAmount: "6000000.00", vatAmount: "600000.00", totalAmount: "6600000.00", lines: [] });
    const base = sql`insert into transaction_statement (shipment_id, statement_no, snapshot, issued_at, issued_by)`;
    await run(sql`${base} values (1, 'TS-2612-0001', ${snapshot}::jsonb, now(), 1)`);
    await rejects(sql`${base} values (1, 'TS-2612-0002', ${snapshot}::jsonb, now(), 1)`, /transaction_statement_shipment_id_unique/);
    await run(sql`insert into shipment (shipment_no, partner_id, planned_on, kind) values ('SH-2', 1, '2026-12-05', 'sample')`);
    await rejects(sql`${base} values (2, 'TS-2612-0001', ${snapshot}::jsonb, now(), 1)`, /transaction_statement_statement_no_unique/);
    await rejects(sql`${base} values (2, 'TS-2612-0002', null, now(), 1)`, /snapshot/);
    const total = await testDb().execute(sql`select snapshot->>'totalAmount' as total from transaction_statement`);
    expect(total.rows).toEqual([{ total: "6600000.00" }]);
  });

  it("sales_return: 원 출고·사유 필수, 접수 → 입고 → 검수완료의 시각, 교환 출고 연결", async () => {
    await seedShipment();
    const base = sql`insert into sales_return (return_no, shipment_id, reason`;
    await run(sql`${base}) values ('RT-2612-0001', 1, '포장 파손')`);
    expect((await testDb().execute(sql`select kind, status from sales_return`)).rows).toEqual([{ kind: "return", status: "requested" }]);
    await rejects(sql`${base}) values ('RT-2612-0001', 1, '중복')`, /sales_return_return_no_unique/);
    await rejects(sql`${base}) values ('RT-2', 99, '사유')`, /sales_return_shipment_id_shipment_id_fk/);
    await rejects(sql`${base}) values ('RT-2', 1, ' ')`, /sales_return_reason_check/);
    await rejects(sql`${base}, kind) values ('RT-2', 1, '사유', 'refund')`, /sales_return_kind_check/);
    await rejects(sql`${base}, status, received_at) values ('RT-2', 1, '사유', 'closed', now())`, /sales_return_status_check/);

    await rejects(sql`update sales_return set status = 'received' where id = 1`, /sales_return_received_check/);
    await run(sql`update sales_return set status = 'received', received_at = now() where id = 1`);
    await rejects(sql`update sales_return set status = 'inspected' where id = 1`, /sales_return_inspected_check/);
    await run(sql`update sales_return set status = 'inspected', inspected_at = now() where id = 1`);

    // 교환: 교환 출고가 반품을 가리킨다. 교환이 아닌 출고는 반품을 가리킬 수 없다.
    await run(sql`${base}, kind) values ('RT-2', 1, '교환 요청', 'exchange')`);
    await run(sql`insert into shipment (shipment_no, partner_id, planned_on, kind, sales_return_id) values ('SH-2', 1, '2026-12-10', 'exchange', (select id from sales_return where return_no = 'RT-2'))`);
    await rejects(
      sql`insert into shipment (shipment_no, partner_id, planned_on, kind, sales_return_id) values ('SH-3', 1, '2026-12-10', 'sample', (select id from sales_return where return_no = 'RT-2'))`,
      /shipment_sales_return_check/,
    );
  });

  it("sales_return_line: 원 출고의 스캔 실적 행을 가리키고, 수량은 양수, 재입고일 때만 창고", async () => {
    await seedShipment();
    await run(sql`insert into sales_return (return_no, shipment_id, reason) values ('RT-2612-0001', 1, '포장 파손')`);
    const base = sql`insert into sales_return_line (sales_return_id, shipment_pick_id, qty`;
    await run(sql`${base}) values (1, 1, 5)`);
    await rejects(sql`${base}) values (1, 1, 1)`, /sales_return_line_pick_uq/);
    await rejects(sql`${base}) values (1, 99, 1)`, /sales_return_line_shipment_pick_id_shipment_pick_id_fk/);
    await run(sql`insert into sales_return (return_no, shipment_id, reason) values ('RT-2', 1, '추가 반품')`);
    await rejects(sql`${base}) values (2, 1, 0)`, /sales_return_line_qty_check/);
    await rejects(sql`${base}, disposition) values (2, 1, 1, 'resell')`, /sales_return_line_disposition_check/);
    // 처분은 검수 때 정한다: 재입고는 창고 필수, 폐기·미정은 창고 없음.
    await rejects(sql`update sales_return_line set disposition = 'restock' where id = 1`, /sales_return_line_warehouse_check/);
    await rejects(sql`update sales_return_line set warehouse_id = 1 where id = 1`, /sales_return_line_warehouse_check/);
    await rejects(sql`update sales_return_line set disposition = 'scrap', warehouse_id = 1 where id = 1`, /sales_return_line_warehouse_check/);
    await run(sql`update sales_return_line set disposition = 'restock', warehouse_id = 1 where id = 1`);
    await run(sql`${base}, disposition) values (2, 1, 2, 'scrap')`);
  });
});

describe("finance: purchase_receipt", () => {
  it("공급처·품목·창고·입고일 필수, 수량은 양수, 단가는 0 이상(없어도 된다), LOT 은 그 품목의 LOT", async () => {
    const base = sql`insert into purchase_receipt (receipt_no, partner_id, item_id, lot_id, warehouse_id, qty, unit_price, supplier_lot_no, received_on, created_by, acting_employee_id)`;
    // receiveStock 이 LOT 을 만들기 전에는 lot_id 가 비어 있다.
    await run(sql`${base} values ('RC-2612-0001', 2, 3, null, 1, 500, 4000, 'SUP-1', '2026-12-10', 1, 2)`);
    await run(sql`update purchase_receipt set lot_id = 2 where id = 1`);
    // 같은 번호로 여러 품목을 받을 수 있고, 단가를 모르면 비운다.
    await run(sql`${base} values ('RC-2612-0001', 2, 1, 1, 1, 10, null, null, '2026-12-10', 1, null)`);
    await rejects(sql`${base} values ('RC-2', 2, 3, null, 1, 0, 4000, null, '2026-12-10', 1, null)`, /purchase_receipt_qty_check/);
    await rejects(sql`${base} values ('RC-2', 2, 3, null, 1, 1, -1, null, '2026-12-10', 1, null)`, /purchase_receipt_unit_price_check/);
    // LOT 1 은 품목 1 의 LOT 이다.
    await rejects(sql`${base} values ('RC-2', 2, 3, 1, 1, 1, 0, null, '2026-12-10', 1, null)`, /purchase_receipt_lot_item_fk/);
    await rejects(sql`${base} values ('RC-2', 99, 3, null, 1, 1, 0, null, '2026-12-10', 1, null)`, /purchase_receipt_partner_id_partner_id_fk/);
    await rejects(sql`${base} values ('RC-2', 2, 3, null, 1, 1, 0, null, null, 1, null)`, /received_on/);
    expect(await count("purchase_receipt")).toBe(2);
  });
});

describe("원장 ↔ 줄 단위 원천 문서", () => {
  it("LEDGER_REF_TABLES 의 테이블은 모두 있고 id 가 integer 이며, DB 는 그 짝만 받는다", async () => {
    const pairs = Object.entries(LEDGER_REF_TABLES);
    expect(pairs.map(([moveType]) => moveType).sort()).toEqual(["production_issue", "production_receipt", "purchase_receipt", "sales_return", "shipment_issue"]);
    const tables = pairs.map(([, table]) => table);
    const columns = await testDb().execute<{ table_name: string; data_type: string }>(
      sql`select table_name, data_type from information_schema.columns where table_schema = 'public' and column_name = 'id'`,
    );
    for (const table of tables) {
      expect(columns.rows.find((c) => c.table_name === table), table).toEqual({ table_name: table, data_type: "integer" });
    }

    const insert = (moveType: string, refTable: string, refId: number, qty: string) =>
      sql`insert into stock_ledger (item_id, lot_id, warehouse_id, qty, move_type, ref_table, ref_id, moved_at)
          values (1, 1, 1, ${qty}, ${moveType}, ${refTable}, ${refId}, now())`;
    await run(sql`insert into stock_ledger (item_id, lot_id, warehouse_id, qty, move_type, moved_at) values (1, 1, 1, 100, 'opening', now())`);
    const outbound = new Set(["production_issue", "shipment_issue"]);
    for (const [moveType, table] of pairs) {
      const qty = outbound.has(moveType) ? "-1" : "1";
      await run(insert(moveType, table, 1, qty));
      // 같은 줄은 한 번만(재전송), 다른 줄은 따로 기록된다.
      await rejects(insert(moveType, table, 1, qty), /stock_ledger_ref_uq/);
      await run(insert(moveType, table, 2, qty));
      for (const other of tables.filter((t) => t !== table)) {
        await rejects(insert(moveType, other, 3, qty), /stock_ledger_ref_table_check/);
      }
    }
    expect(await count("stock_ledger")).toBe(1 + pairs.length * 2);
  });

  it("한 출고가 LOT 두 개를 움직여도 줄(shipment_pick)마다 원장 한 줄로 맞물린다", async () => {
    await seedShipment();
    await run(sql`insert into lot (item_id, lot_no, status, origin) values (1, 'L-2', 'released', 'opening')`);
    await run(sql`insert into shipment_pick (shipment_line_id, item_id, lot_id, warehouse_id, allocated_qty) values (1, 1, 4, 1, 40)`);
    await run(sql`insert into stock_ledger (item_id, lot_id, warehouse_id, qty, move_type, moved_at) values (1, 1, 1, 80, 'opening', now()), (1, 4, 1, 40, 'opening', now())`);
    await run(sql`update shipment_pick set picked_qty = allocated_qty`);
    await run(
      sql`insert into stock_ledger (item_id, lot_id, warehouse_id, qty, move_type, ref_table, ref_id, moved_at)
          select item_id, lot_id, warehouse_id, -picked_qty, 'shipment_issue', 'shipment_pick', id, now() from shipment_pick`,
    );
    const joined = await testDb().execute(
      sql`select p.id, p.picked_qty::text as picked, (-l.qty)::text as issued, count(*) over (partition by p.id)::int as ledger_rows
          from shipment_pick p join stock_ledger l on l.move_type = 'shipment_issue' and l.ref_table = 'shipment_pick' and l.ref_id = p.id
          order by p.id`,
    );
    expect(joined.rows).toEqual([
      { id: 1, picked: "80.000", issued: "80.000", ledger_rows: 1 },
      { id: 2, picked: "40.000", issued: "40.000", ledger_rows: 1 },
    ]);
  });
});
