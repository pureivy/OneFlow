import { sql, type SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { resetData, testDb } from "../helpers/db";

/**
 * M1~M4 스키마의 DB 제약(스키마 차선이 고정한 것). service 가 실수해도 DB 가 막아야 하는 것만 본다.
 * M5~M9 스키마(sales·production·shipping·finance)는 schema-constraints-m5-m9.test.ts.
 * 업무 규칙(음수 재고 거부, 선입선출 등)은 각 모듈의 service 통합 테스트가 맡는다.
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
  // drizzle 은 pg 오류를 cause 로 감싼다. 제약·트리거 이름은 원인 쪽 메시지에 있다.
  const messages = [caught, (caught as { cause?: unknown }).cause].map((e) => (e instanceof Error ? e.message : String(e ?? ""))).join("\n");
  expect(messages).toMatch(pattern);
}

async function count(table: string): Promise<number> {
  const result = await testDb().execute<{ n: number }>(sql.raw(`select count(*)::int as n from "${table}"`));
  return result.rows[0].n;
}

/** 부서 1·직무 1·직원 2·계정 1·품목 2·창고 1 (id 는 모두 1부터) */
async function seedMasters(): Promise<void> {
  await run(sql`insert into department (code, name, function) values ('D1', 'd', 'production')`);
  await run(sql`insert into position (code, department_id, name) values ('P1', 1, 'p')`);
  await run(sql`insert into employee (employee_no, name, department_id) values ('E1', 'e1', 1), ('E2', 'e2', 1)`);
  await run(sql`insert into app_user (login_id, employee_id, password_hash, role) values ('E1', 1, 'h', 'staff')`);
  await run(sql`insert into item (code, name, item_type, unit) values ('FG', 'fg', 'finished', '박스'), ('RM', 'rm', 'raw', 'kg')`);
  await run(sql`insert into warehouse (code, name, storage_condition) values ('W1', 'w', 'ambient')`);
}

beforeEach(async () => {
  await resetData();
  await seedMasters();
});

describe("master 보강: position_assignment", () => {
  it("현재 담당자(primary)는 직무당 1명, 부담당(backup)은 함께 둘 수 있다", async () => {
    await run(sql`insert into position_assignment (position_id, employee_id, started_on) values (1, 1, '2026-12-01')`);
    const rows = await testDb().execute<{ assignment_role: string }>(sql`select assignment_role from position_assignment`);
    expect(rows.rows[0].assignment_role).toBe("primary");

    await rejects(
      sql`insert into position_assignment (position_id, employee_id, started_on) values (1, 2, '2026-12-01')`,
      /position_assignment_current_uq/,
    );
    await run(
      sql`insert into position_assignment (position_id, employee_id, assignment_role, started_on) values (1, 2, 'backup', '2026-12-01')`,
    );
    await rejects(
      sql`insert into position_assignment (position_id, employee_id, assignment_role, started_on) values (1, 2, 'deputy', '2026-12-01')`,
      /position_assignment_role_check/,
    );
    // 담당자가 끝나면(공석) 새 담당자를 둘 수 있다. 인계 메모·후임 지정·작성 시각·인수 확인 시각을 적을 수 있다.
    // 작성 시각만 있고 메모·후임이 없는 행(후임 미정, 메모 없는 초안)도 된다.
    await run(sql`update position_assignment set handover_drafted_at = now() where id = 1`);
    await run(sql`update position_assignment set ended_on = '2026-12-10', handover_note = 'n', handover_to_employee_id = 2 where id = 1`);
    await run(
      sql`insert into position_assignment (position_id, employee_id, started_on, handover_note, handover_confirmed_at)
          values (1, 2, '2026-12-10', 'n', now())`,
    );
  });
});

describe("company", () => {
  it("company_profile 은 id = 1 한 행만", async () => {
    await run(sql`insert into company_profile (business_summary) values ('s')`);
    await rejects(sql`insert into company_profile (business_summary) values ('t')`, /company_profile_pkey/);
    await rejects(sql`insert into company_profile (id) values (2)`, /company_profile_singleton_check/);
  });

  it("enum·기간·금액 CHECK", async () => {
    await run(sql`insert into company_history (title) values ('h')`);
    await rejects(sql`insert into company_history (title, date_precision) values ('h', 'week')`, /company_history_date_precision_check/);
    await rejects(
      sql`insert into certification (name, issued_on, expires_on) values ('c', '2026-12-02', '2026-12-01')`,
      /certification_period_check/,
    );
    await rejects(sql`insert into intellectual_property (ip_type, title) values ('copyright', 't')`, /intellectual_property_type_check/);
    await rejects(
      sql`insert into intellectual_property (ip_type, title, status) values ('patent', 't', 'pending')`,
      /intellectual_property_status_check/,
    );
    await rejects(sql`insert into exhibition (name, region) values ('e', 'asia')`, /exhibition_region_check/);
    await rejects(sql`insert into export_record (year, month) values (2026, 13)`, /export_record_month_check/);
    await rejects(sql`insert into export_record (year, currency) values (2026, 'usd')`, /export_record_currency_check/);
    await rejects(sql`insert into export_record (year, amount) values (2026, -1)`, /export_record_amount_check/);
    await run(sql`insert into export_record (year, partner_id, item_id, amount) values (2026, null, 1, 100.50)`);
  });
});

describe("work", () => {
  it("manual 은 직무 또는 부서 중 정확히 하나에 붙고, 버전 번호는 매뉴얼 안에서 유니크", async () => {
    await rejects(sql`insert into manual (title) values ('m')`, /manual_owner_check/);
    await rejects(sql`insert into manual (position_id, department_id, title) values (1, 1, 'm')`, /manual_owner_check/);
    await run(sql`insert into manual (position_id, title) values (1, 'm1')`);
    await run(sql`insert into manual (department_id, title) values (1, 'm2')`);
    // 거부된 INSERT 도 identity 를 쓰므로 id 는 제목으로 찾는다.
    const m1 = sql`(select id from manual where title = 'm1')`;
    const m2 = sql`(select id from manual where title = 'm2')`;
    await run(sql`insert into manual_version (manual_id, version_no, content) values (${m1}, 1, 'c'), (${m1}, 2, 'c2'), (${m2}, 1, 'c')`);
    await rejects(sql`insert into manual_version (manual_id, version_no, content) values (${m1}, 2, 'again')`, /manual_version_no_uq/);
    await rejects(sql`insert into manual_version (manual_id, version_no, content) values (${m2}, 0, 'c')`, /manual_version_no_check/);
  });

  it("task: 직무 필수, source·상태 값, 완료 시각과 상태의 일치", async () => {
    await rejects(sql`insert into task (title) values ('t')`, /position_id/);
    await rejects(sql`insert into task (position_id, title, source) values (1, 't', 'handover')`, /task_source_check/);
    await rejects(sql`insert into task (position_id, title, status) values (1, 't', 'cancelled')`, /task_status_check/);
    await run(sql`insert into task (position_id, title, due_on) values (1, 't', '2026-12-01')`);
    const rows = await testDb().execute<{ source: string; status: string }>(sql`select source, status from task`);
    expect(rows.rows[0]).toEqual({ source: "manual", status: "todo" });

    expect(await count("task")).toBe(1);
    await rejects(sql`update task set status = 'done'`, /task_done_check/);
    await rejects(sql`update task set done_at = now()`, /task_done_check/);
    await rejects(sql`update task set done_by_employee_id = 1`, /task_done_by_check/);
    await run(sql`update task set status = 'done', done_at = now(), done_by_employee_id = 1`);
    const done = await testDb().execute<{ status: string; has_done_at: boolean }>(sql`select status, done_at is not null as has_done_at from task`);
    expect(done.rows).toEqual([{ status: "done", has_done_at: true }]);
    await run(sql`update task set status = 'todo', done_at = null, done_by_employee_id = null`);
  });

  it("task: 업무지시는 directive_group 필수, 정기업무는 (템플릿, 기준일)당 1건", async () => {
    await rejects(sql`insert into task (position_id, title, source) values (1, 't', 'directive')`, /task_directive_check/);
    await rejects(
      sql`insert into task (position_id, title, directive_group) values (1, 't', gen_random_uuid())`,
      /task_directive_check/,
    );
    await run(
      sql`insert into task (position_id, title, source, directive_group, directed_by_employee_id, due_on)
          values (1, 't', 'directive', gen_random_uuid(), 1, '2026-12-05')`,
    );

    await run(
      sql`insert into recurring_task_template (position_id, title, frequency, start_on) values (1, 'r', 'daily', '2026-12-01')`,
    );
    await rejects(sql`insert into task (position_id, title, source) values (1, 't', 'recurring')`, /task_recurring_check/);
    await rejects(
      sql`insert into task (position_id, title, source, recurring_template_id) values (1, 't', 'recurring', 1)`,
      /task_recurring_check/,
    );
    await rejects(
      sql`insert into task (position_id, title, recurring_template_id, period_date) values (1, 't', 1, '2026-12-01')`,
      /task_recurring_check/,
    );
    const insert = sql`insert into task (position_id, title, source, recurring_template_id, period_date, due_on)
                       values (1, 'r', 'recurring', 1, '2026-12-01', '2026-12-01')`;
    await run(insert);
    await rejects(insert, /task_recurring_period_uq/);
    // ensureDailyJobs 가 쓰는 멱등 삽입
    await run(
      sql`insert into task (position_id, title, source, recurring_template_id, period_date, due_on)
          values (1, 'r', 'recurring', 1, '2026-12-01', '2026-12-01'), (1, 'r', 'recurring', 1, '2026-12-02', '2026-12-02')
          on conflict (recurring_template_id, period_date) where recurring_template_id is not null do nothing`,
    );
    expect(await count("task")).toBe(3);
  });

  it("recurring_task_template: 주기별 필수 값", async () => {
    const base = sql`insert into recurring_task_template (position_id, title, start_on, frequency`;
    await rejects(sql`${base}) values (1, 'r', '2026-12-01', 'yearly')`, /recurring_task_template_frequency_check/);
    await rejects(sql`${base}) values (1, 'r', '2026-12-01', 'weekly')`, /recurring_task_template_weekday_check/);
    await rejects(sql`${base}, weekday) values (1, 'r', '2026-12-01', 'weekly', 7)`, /recurring_task_template_weekday_check/);
    await rejects(sql`${base}, weekday) values (1, 'r', '2026-12-01', 'daily', 2)`, /recurring_task_template_weekday_check/);
    await rejects(sql`${base}) values (1, 'r', '2026-12-01', 'monthly')`, /recurring_task_template_month_day_check/);
    await rejects(sql`${base}, month_day) values (1, 'r', '2026-12-01', 'monthly', 32)`, /recurring_task_template_month_day_check/);
    await rejects(sql`${base}, end_on) values (1, 'r', '2026-12-01', 'daily', '2026-11-30')`, /recurring_task_template_period_check/);
    await run(sql`${base}, weekday) values (1, 'r', '2026-12-01', 'weekly', 2)`);
    await run(sql`${base}, month_day) values (1, 'r', '2026-12-01', 'monthly', 31)`);
    await run(sql`${base}, skip_weekends) values (1, 'r', '2026-12-01', 'daily', true)`);
  });

  it("daily_report 는 (직원, 날짜)당 1건", async () => {
    const insert = sql`insert into daily_report (employee_id, work_date, issues_text, tomorrow_text, is_highlight)
                       values (1, '2026-12-01', 'i', 't', true)`;
    await run(insert);
    await rejects(insert, /daily_report_employee_date_uq/);
    await run(sql`insert into daily_report (employee_id, work_date) values (2, '2026-12-01'), (1, '2026-12-02')`);
  });

  it("period_plan: 범위와 대상의 일치, 주는 월요일·월은 1일 시작, 대상·기간당 1건", async () => {
    const base = sql`insert into period_plan (scope, employee_id, department_id, period_type, period_start, goals_text)`;
    await rejects(sql`${base} values ('employee', null, 1, 'week', '2026-11-30', 'g')`, /period_plan_owner_check/);
    await rejects(sql`${base} values ('department', 1, 1, 'week', '2026-11-30', 'g')`, /period_plan_owner_check/);
    // 모르는 범위 값은 대상 일치 검사에도 함께 걸린다(어느 쪽이든 거부).
    await rejects(sql`${base} values ('team', 1, null, 'week', '2026-11-30', 'g')`, /period_plan_(owner|scope)_check/);
    await rejects(sql`${base} values ('employee', 1, null, 'quarter', '2026-12-01', 'g')`, /period_plan_period_(start|type)_check/);
    // 2026-12-01 은 화요일, 2026-11-30 이 월요일
    await rejects(sql`${base} values ('employee', 1, null, 'week', '2026-12-01', 'g')`, /period_plan_period_start_check/);
    await rejects(sql`${base} values ('employee', 1, null, 'month', '2026-12-02', 'g')`, /period_plan_period_start_check/);
    await run(sql`${base} values ('employee', 1, null, 'week', '2026-11-30', 'g')`);
    await run(sql`${base} values ('employee', 1, null, 'month', '2026-12-01', 'g')`);
    await run(sql`${base} values ('department', null, 1, 'week', '2026-11-30', 'g')`);
    await rejects(sql`${base} values ('employee', 1, null, 'week', '2026-11-30', 'again')`, /period_plan_employee_uq/);
    await rejects(sql`${base} values ('department', null, 1, 'week', '2026-11-30', 'again')`, /period_plan_department_uq/);
  });
});

describe("inventory", () => {
  async function seedLots(): Promise<void> {
    await run(
      sql`insert into lot (item_id, lot_no, label_barcode, manufactured_on, expires_on, status, unit_cost, origin)
          values (1, 'L-1', '9000000001', '2026-11-10', '2027-11-10', 'released', 9500, 'opening'),
                 (2, 'L-1', '9000000002', null, null, 'released', 4000, 'opening')`,
    );
  }

  it("lot: 품목 안에서 lot_no 유니크, 라벨 바코드는 숫자만·전체 유니크, 상태·출처·기한 CHECK", async () => {
    await seedLots();
    const base = sql`insert into lot (item_id, lot_no, label_barcode, status, origin`;
    await rejects(sql`${base}) values (1, 'L-1', '9000000003', 'released', 'opening')`, /lot_item_lot_no_uq/);
    await rejects(sql`${base}) values (1, 'L-2', '9000000001', 'released', 'opening')`, /lot_label_barcode_unique/);
    await rejects(sql`${base}) values (1, 'L-2', 'LOT-0003', 'released', 'opening')`, /lot_label_barcode_digits_check/);
    await rejects(sql`${base}) values (1, 'L-2', '9000000003', 'expired', 'opening')`, /lot_status_check/);
    await rejects(sql`${base}) values (1, 'L-2', '9000000003', 'released', 'transfer')`, /lot_origin_check/);
    await rejects(
      sql`${base}, manufactured_on, expires_on) values (1, 'L-2', '9000000003', 'released', 'opening', '2026-12-02', '2026-12-01')`,
      /lot_expiry_check/,
    );
    await rejects(sql`${base}, unit_cost) values (1, 'L-2', '9000000003', 'released', 'opening', -1)`, /lot_unit_cost_check/);
    for (const status of ["quarantine", "released", "hold", "rejected"]) {
      await run(sql`update lot set status = ${status} where id = 1`);
    }
  });

  it("stock_ledger: 0 수량·모르는 이동 유형·품목이 다른 LOT·반쪽 참조를 거부한다", async () => {
    await seedLots();
    const base = sql`insert into stock_ledger (item_id, lot_id, warehouse_id, qty, move_type, moved_at`;
    await rejects(sql`${base}) values (1, 1, 1, 0, 'opening', now())`, /stock_ledger_qty_check/);
    await rejects(sql`${base}) values (1, 1, 1, 10, 'gift', now())`, /stock_ledger_move_type_check/);
    // LOT 2 는 품목 2 의 LOT 이다.
    await rejects(sql`${base}) values (1, 2, 1, 10, 'opening', now())`, /stock_ledger_lot_item_fk/);
    await rejects(sql`${base}, ref_table) values (1, 1, 1, -1, 'shipment_issue', now(), 'shipment_pick')`, /stock_ledger_ref_check/);
    await rejects(sql`${base}, ref_id) values (1, 1, 1, -1, 'shipment_issue', now(), 7)`, /stock_ledger_ref_check/);
    for (const moveType of [
      "opening",
      "purchase_receipt",
      "production_receipt",
      "sales_return",
      "transfer_in",
      "production_issue",
      "shipment_issue",
      "transfer_out",
      "scrap",
      "adjust",
    ]) {
      await run(sql`${base}) values (1, 1, 1, 1.5, ${moveType}, now())`);
    }
    await run(sql`${base}, reason, actor_user_id, acting_employee_id) values (1, 1, 1, -0.001, 'adjust', now(), '실사 차이', 1, 2)`);
    const sum = await testDb().execute<{ total: string }>(sql`select sum(qty)::text as total from stock_ledger where lot_id = 1`);
    expect(sum.rows[0].total).toBe("14.999");
  });

  it("stock_ledger: postMovement 를 거치지 않은 INSERT 도 (LOT, 창고) 잔고를 음수로 만들지 못한다", async () => {
    await seedLots();
    const insert = (lotId: number, warehouseId: number, qty: string, moveType = "adjust") =>
      sql`insert into stock_ledger (item_id, lot_id, warehouse_id, qty, move_type, moved_at) values (${lotId}, ${lotId}, ${warehouseId}, ${qty}, ${moveType}, now())`;
    const sum = async (lotId: number, warehouseId: number) =>
      (await testDb().execute<{ total: string }>(sql`select coalesce(sum(qty), 0)::text as total from stock_ledger where lot_id = ${lotId} and warehouse_id = ${warehouseId}`)).rows[0].total;

    await run(sql`insert into warehouse (code, name, storage_condition) values ('W2', 'w2', 'chilled')`);
    // 재고가 없는 LOT 에서 빼기
    await rejects(insert(1, 1, "-1", "scrap"), /stock_ledger_non_negative_balance/);
    await run(insert(1, 1, "10", "opening"));
    await run(insert(1, 1, "-10", "scrap"));
    expect(await sum(1, 1)).toBe("0.000");
    await rejects(insert(1, 1, "-0.001"), /stock_ledger_non_negative_balance/);
    // 잔고는 (LOT, 창고)별이다: 다른 창고·다른 LOT 의 재고로 메워지지 않는다.
    await run(insert(1, 1, "5", "opening"));
    await rejects(insert(1, 2, "-1", "transfer_out"), /stock_ledger_non_negative_balance/);
    await rejects(insert(2, 1, "-1", "scrap"), /stock_ledger_non_negative_balance/);
    // 한 문장의 여러 줄은 합쳐서 판정한다(창고 이동의 − / +, 같은 칸의 − 뒤 +).
    await run(sql`insert into stock_ledger (item_id, lot_id, warehouse_id, qty, move_type, moved_at) values
      (1, 1, 1, -5, 'transfer_out', now()), (1, 1, 2, 5, 'transfer_in', now())`);
    await run(sql`insert into stock_ledger (item_id, lot_id, warehouse_id, qty, move_type, moved_at) values
      (1, 1, 2, -8, 'adjust', now()), (1, 1, 2, 4, 'adjust', now())`);
    await rejects(
      sql`insert into stock_ledger (item_id, lot_id, warehouse_id, qty, move_type, moved_at) values
        (1, 1, 2, -3, 'adjust', now()), (1, 1, 2, 1, 'adjust', now())`,
      /stock_ledger_non_negative_balance/,
    );
    // 거부된 문장은 한 줄도 남기지 않는다.
    expect([await sum(1, 1), await sum(1, 2)]).toEqual(["0.000", "1.000"]);
  });

  it("stock_ledger: 같은 원천 문서 줄(move_type, ref_table, ref_id)은 한 번만 기록된다", async () => {
    await seedLots();
    const insert = (moveType: string, refTable: string | null, refId: number | null, qty: string) =>
      sql`insert into stock_ledger (item_id, lot_id, warehouse_id, qty, move_type, ref_table, ref_id, moved_at)
          values (1, 1, 1, ${qty}, ${moveType}, ${refTable}, ${refId}, now())`;
    // 빼려면 재고가 있어야 한다(음수 잔고는 트리거가 막는다).
    await run(insert("opening", null, null, "10"));
    await run(insert("shipment_issue", "shipment_pick", 7, "-1"));
    await rejects(insert("shipment_issue", "shipment_pick", 7, "-1"), /stock_ledger_ref_uq/);
    // 줄이 다르거나, 문서 종류가 다르거나, 이동 유형이 다르면 충돌하지 않는다.
    await run(insert("shipment_issue", "shipment_pick", 8, "-1"));
    await run(insert("production_issue", "material_consumption", 7, "-1"));
    await run(insert("sales_return", "sales_return_line", 7, "1"));
    // 이동 유형과 짝이 아닌 원천 문서 테이블은 거부한다(LEDGER_REF_TABLES. 0006).
    await rejects(insert("shipment_issue", "sales_return_line", 7, "-1"), /stock_ledger_ref_table_check/);
    await rejects(insert("sales_return", "shipment_pick", 7, "1"), /stock_ledger_ref_table_check/);
    await rejects(insert("scrap", "sales_return_line", 9, "-1"), /stock_ledger_ref_table_check/);
    await rejects(insert("adjust", "stock_count", 1, "1"), /stock_ledger_ref_table_check/);
    for (const [moveType, refTable, qty] of [
      ["production_receipt", "production_result", "1"],
      ["purchase_receipt", "purchase_receipt", "1"],
    ]) {
      await run(insert(moveType, refTable, 1, qty));
    }
    // 원천 문서가 없는 이동(기초재고·조정·창고 이동 한 쌍)은 몇 번이든 들어간다.
    await run(insert("opening", null, null, "10"));
    await run(insert("opening", null, null, "10"));
    await run(insert("transfer_out", null, null, "-3"));
    await run(insert("transfer_in", null, null, "3"));
    expect(await count("stock_ledger")).toBe(11);
  });

  it("stock_ledger 는 추가 전용: UPDATE·DELETE 는 트리거가 거부하고 행은 그대로다", async () => {
    await seedLots();
    await run(
      sql`insert into stock_ledger (item_id, lot_id, warehouse_id, qty, move_type, moved_at) values (1, 1, 1, 80, 'opening', now())`,
    );
    await rejects(sql`update stock_ledger set qty = 90 where id = 1`, /append-only: UPDATE/);
    await rejects(sql`update stock_ledger set reason = '메모만' where id = 1`, /append-only: UPDATE/);
    await rejects(sql`delete from stock_ledger where id = 1`, /append-only: DELETE/);
    await rejects(sql`delete from stock_ledger`, /append-only: DELETE/);
    // 참조하는 LOT 을 지워서 원장을 없앨 수도 없다.
    await rejects(sql`delete from lot where id = 1`, /stock_ledger_lot_item_fk/);
    const rows = await testDb().execute<{ qty: string; reason: string | null }>(sql`select qty::text, reason from stock_ledger`);
    expect(rows.rows).toEqual([{ qty: "80.000", reason: null }]);
    // 테스트 하네스의 초기화(TRUNCATE)는 통과한다.
    await resetData();
    expect(await count("stock_ledger")).toBe(0);
  });

  it("bom: 품목·버전 유니크, 품목당 사용 중 버전 1개, 수량은 0 보다 크다", async () => {
    await run(sql`insert into bom (item_id) values (1)`);
    expect((await testDb().execute<{ id: number }>(sql`select id from bom`)).rows).toEqual([{ id: 1 }]);
    const head = await testDb().execute<{ version_no: number; base_qty: string; is_active: boolean }>(
      sql`select version_no, base_qty::text, is_active from bom`,
    );
    expect(head.rows[0]).toEqual({ version_no: 1, base_qty: "1.000", is_active: true });
    await rejects(sql`insert into bom (item_id, version_no) values (1, 1)`, /bom_item_version_uq/);
    await rejects(sql`insert into bom (item_id, version_no) values (1, 2)`, /bom_active_per_item_uq/);
    await run(sql`insert into bom (item_id, version_no, is_active) values (1, 2, false)`);
    await rejects(sql`insert into bom (item_id, version_no, base_qty, is_active) values (1, 3, 0, false)`, /bom_base_qty_check/);

    await run(sql`insert into bom_line (bom_id, component_item_id, qty) values (1, 2, 2.0)`);
    await rejects(sql`insert into bom_line (bom_id, component_item_id, qty) values (1, 2, 1)`, /bom_line_component_uq/);
    await rejects(sql`insert into bom_line (bom_id, component_item_id, qty) values (1, 1, 0)`, /bom_line_qty_check/);
  });

  it("pad_request: 같은 request_id 는 한 번만 들어가고 저장된 결과를 읽을 수 있다", async () => {
    const id = "6f1c2a34-0000-4000-8000-000000000001";
    await run(sql`insert into pad_request (request_id, kind, user_id, acting_employee_id) values (${id}, 'production_result', 1, 2)`);
    await run(sql`update pad_request set result = '{"ok":true,"lotId":1}'::jsonb where request_id = ${id}`);
    await rejects(sql`insert into pad_request (request_id, kind) values (${id}, 'production_result')`, /pad_request_pkey/);
    const again = await testDb().execute<{ request_id: string }>(
      sql`insert into pad_request (request_id, kind) values (${id}, 'production_result') on conflict (request_id) do nothing returning request_id`,
    );
    expect(again.rows).toHaveLength(0);
    const stored = await testDb().execute<{ kind: string; result: unknown; has_created_at: boolean }>(
      sql`select kind, result, created_at is not null as has_created_at from pad_request where request_id = ${id}`,
    );
    expect(stored.rows).toEqual([{ kind: "production_result", result: { ok: true, lotId: 1 }, has_created_at: true }]);
    await rejects(sql`insert into pad_request (request_id, kind) values ('not-a-uuid', 'x')`, /uuid/);
  });
});
