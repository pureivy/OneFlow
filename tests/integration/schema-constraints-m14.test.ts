import { sql, type SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { PAYROLL_ITEM_KINDS, PAYROLL_RUN_STATUSES } from "@/db/schema";
import { resetData, testDb } from "../helpers/db";
import { holdLock, waitForLockWaiters } from "../helpers/locks";

/**
 * M14 스키마(hr.ts: payroll_run, payroll_slip)의 DB 제약. 마이그레이션 0012(테이블) · 0013(확정 차수 줄의 UPDATE·DELETE 거부 트리거).
 * 직원 1·2, 계정 1 을 만들어 쓴다. 금액은 검사용 둥근 숫자다.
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
  expect(errorText(caught)).toMatch(pattern);
}

function errorText(error: unknown): string {
  return [error, (error as { cause?: unknown } | null)?.cause].map((e) => (e instanceof Error ? e.message : String(e ?? ""))).join("\n");
}

const runBase = sql`insert into payroll_run (pay_month, status, revision, confirmed_at, confirmed_by, pay_on, note, created_by)`;
const slipBase = sql`insert into payroll_slip (run_id, employee_id, revision, gross_amount, deduction_amount, net_amount, items, attendance, note, created_by, updated_by)`;
const ITEMS = sql`'[{"kind":"pay","label":"[샘플] 지급 항목","amount":"1000.00"},{"kind":"deduction","label":"[샘플] 공제 항목","amount":"100.00","basis":"[샘플] 계산방법"}]'::jsonb`;

/** 초안 급여 월(2026-11, 1차) 1건 → id 1 */
async function draftRun(): Promise<void> {
  await run(sql`${runBase} values ('2026-11-01', 'draft', 1, null, null, null, null, 1)`);
}

/** 직원 1·2 의 1차 줄 → id 1·2 */
async function twoSlips(): Promise<void> {
  await run(sql`${slipBase} values
    (1, 1, 1, 1000, 100, 900, ${ITEMS}, null, null, 1, 1),
    (1, 2, 1, 2000, 0, 2000, '[]'::jsonb, null, '[샘플] 메모', 1, null)`);
}

const confirmRun = sql`update payroll_run set status = 'confirmed', confirmed_at = '2026-12-01T09:00:00+09:00', confirmed_by = 1 where id = 1`;
/** 마감 해제: 초안으로 돌리고 차수 +1 */
const unlockRun = sql`update payroll_run set status = 'draft', confirmed_at = null, confirmed_by = null, revision = revision + 1 where id = 1`;

beforeEach(async () => {
  await resetData();
  await run(sql`insert into app_user (login_id, password_hash, role) values ('U1', 'h', 'ceo')`);
  await run(sql`insert into employee (employee_no, name) values ('E1', '[샘플] 직원 1'), ('E2', '[샘플] 직원 2')`);
});

describe("enum 값 목록", () => {
  it("스키마 파일의 as const 배열이 CHECK 와 같은 값을 내보낸다", () => {
    expect([...PAYROLL_RUN_STATUSES]).toEqual(["draft", "confirmed"]);
    expect([...PAYROLL_ITEM_KINDS]).toEqual(["pay", "deduction"]);
  });
});

describe("payroll_run", () => {
  it("기본값은 초안·1차이고 급여 월당 1행이다", async () => {
    await run(sql`insert into payroll_run (pay_month) values ('2026-11-01')`);
    await run(sql`${runBase} values ('2026-10-01', 'confirmed', 2, '2026-11-10T09:00:00+09:00', 1, '2026-11-10', '[샘플] 메모', 1)`);
    const rows = await testDb().execute(sql`select pay_month::text, status, revision, confirmed_by, pay_on::text from payroll_run order by pay_month`);
    expect(rows.rows).toEqual([
      { pay_month: "2026-10-01", status: "confirmed", revision: 2, confirmed_by: 1, pay_on: "2026-11-10" },
      { pay_month: "2026-11-01", status: "draft", revision: 1, confirmed_by: null, pay_on: null },
    ]);
    await rejects(sql`insert into payroll_run (pay_month) values ('2026-11-01')`, /payroll_run_pay_month_unique/);
  });

  it("급여 월은 그 달의 1일이어야 하고 필수다", async () => {
    await rejects(sql`insert into payroll_run (pay_month) values ('2026-11-02')`, /payroll_run_pay_month_check/);
    await rejects(sql`insert into payroll_run (pay_month) values ('2026-11-30')`, /payroll_run_pay_month_check/);
    await rejects(sql`insert into payroll_run (pay_month) values (null)`, /null value in column "pay_month"/);
  });

  it("상태는 draft·confirmed 뿐이고 차수는 1 이상이다", async () => {
    await rejects(sql`${runBase} values ('2026-11-01', 'closed', 1, null, null, null, null, 1)`, /payroll_run_status_check/);
    await rejects(sql`${runBase} values ('2026-11-01', 'draft', 0, null, null, null, null, 1)`, /payroll_run_revision_check/);
    await rejects(sql`${runBase} values ('2026-11-01', 'draft', -1, null, null, null, null, 1)`, /payroll_run_revision_check/);
  });

  it("확정 시각·확정자는 확정 상태일 때만 둘 다 있다", async () => {
    // 확정인데 비어 있음
    await rejects(sql`${runBase} values ('2026-11-01', 'confirmed', 1, null, null, null, null, 1)`, /payroll_run_confirmed_check/);
    await rejects(sql`${runBase} values ('2026-11-01', 'confirmed', 1, '2026-12-01T09:00:00+09:00', null, null, null, 1)`, /payroll_run_confirmed_check/);
    await rejects(sql`${runBase} values ('2026-11-01', 'confirmed', 1, null, 1, null, null, 1)`, /payroll_run_confirmed_check/);
    // 초안인데 채워져 있음
    await rejects(sql`${runBase} values ('2026-11-01', 'draft', 1, '2026-12-01T09:00:00+09:00', 1, null, null, 1)`, /payroll_run_confirmed_check/);
    await rejects(sql`${runBase} values ('2026-11-01', 'draft', 1, null, 1, null, null, 1)`, /payroll_run_confirmed_check/);
    // 상태만 바꾸는 UPDATE 도 거부(확정 칸과 함께 움직여야 한다)
    // (거부된 INSERT 도 identity 를 쓰므로 id 가 아니라 급여 월로 고른다)
    await draftRun();
    await rejects(sql`update payroll_run set status = 'confirmed' where pay_month = '2026-11-01'`, /payroll_run_confirmed_check/);
    await run(sql`update payroll_run set status = 'confirmed', confirmed_at = '2026-12-01T09:00:00+09:00', confirmed_by = 1 where pay_month = '2026-11-01'`);
    await rejects(sql`update payroll_run set status = 'draft' where pay_month = '2026-11-01'`, /payroll_run_confirmed_check/);
    await run(sql`update payroll_run set status = 'draft', confirmed_at = null, confirmed_by = null, revision = revision + 1 where pay_month = '2026-11-01'`);
    expect((await testDb().execute(sql`select status, revision from payroll_run`)).rows).toEqual([{ status: "draft", revision: 2 }]);
  });

  it("지급일은 비우거나 급여 월의 1일 이후다(익월 지급도, 그 달 안 지급도 받는다)", async () => {
    await rejects(sql`${runBase} values ('2026-11-01', 'draft', 1, null, null, '2026-10-31', null, 1)`, /payroll_run_pay_on_check/);
    await run(sql`${runBase} values
      ('2026-11-01', 'draft', 1, null, null, '2026-12-10', null, 1),
      ('2026-10-01', 'draft', 1, null, null, '2026-10-01', null, 1)`);
  });

  it("확정자·작성자는 실제 계정을 가리킨다", async () => {
    await rejects(sql`${runBase} values ('2026-11-01', 'confirmed', 1, '2026-12-01T09:00:00+09:00', 99, null, null, 1)`, /payroll_run_confirmed_by_app_user_id_fk/);
    await rejects(sql`${runBase} values ('2026-11-01', 'draft', 1, null, null, null, null, 99)`, /payroll_run_created_by_app_user_id_fk/);
  });

  it("줄이 있는 급여 월은 지울 수 없다(cascade 없음). 줄이 없으면 지워진다", async () => {
    await draftRun();
    await twoSlips();
    await rejects(sql`delete from payroll_run where id = 1`, /payroll_slip_run_id_payroll_run_id_fk/);
    await run(sql`delete from payroll_slip where run_id = 1`);
    await run(sql`delete from payroll_run where id = 1`);
    expect((await testDb().execute(sql`select 1 from payroll_run`)).rows).toEqual([]);
  });
});

describe("payroll_slip", () => {
  beforeEach(draftRun);

  it("(급여 월, 직원, 차수)당 1행이고 금액은 numeric(16,2) 문자열로 오간다", async () => {
    await twoSlips();
    const rows = await testDb().execute(
      sql`select employee_id, revision, gross_amount, deduction_amount, net_amount, jsonb_array_length(items) as n, attendance, note from payroll_slip order by id`,
    );
    expect(rows.rows).toEqual([
      { employee_id: 1, revision: 1, gross_amount: "1000.00", deduction_amount: "100.00", net_amount: "900.00", n: 2, attendance: null, note: null },
      { employee_id: 2, revision: 1, gross_amount: "2000.00", deduction_amount: "0.00", net_amount: "2000.00", n: 0, attendance: null, note: "[샘플] 메모" },
    ]);
    await rejects(sql`${slipBase} values (1, 1, 1, 500, 0, 500, '[]'::jsonb, null, null, 1, 1)`, /payroll_slip_run_employee_revision_uq/);
    // 같은 직원의 다른 차수 줄은 함께 있을 수 있다(마감 해제 뒤의 복사본)
    await run(sql`${slipBase} values (1, 1, 2, 1000, 100, 900, ${ITEMS}, null, null, 1, 1)`);
  });

  it("지급·공제·실지급은 0 이상이고 실지급 = 지급 − 공제다", async () => {
    await rejects(sql`${slipBase} values (1, 1, 1, 1000, 100, 1000, '[]'::jsonb, null, null, 1, 1)`, /payroll_slip_amounts_check/);
    await rejects(sql`${slipBase} values (1, 1, 1, -1, 0, -1, '[]'::jsonb, null, null, 1, 1)`, /payroll_slip_amounts_check/);
    await rejects(sql`${slipBase} values (1, 1, 1, 1000, -100, 1100, '[]'::jsonb, null, null, 1, 1)`, /payroll_slip_amounts_check/);
    // 공제가 지급보다 크면(실지급 음수) 입력 오류
    await rejects(sql`${slipBase} values (1, 1, 1, 1000, 1500, -500, '[]'::jsonb, null, null, 1, 1)`, /payroll_slip_amounts_check/);
    // 경계: 전부 0, 공제 = 지급
    await run(sql`${slipBase} values (1, 1, 1, 0, 0, 0, '[]'::jsonb, null, null, 1, 1), (1, 2, 1, 1000, 1000, 0, '[]'::jsonb, null, null, 1, 1)`);
    await rejects(sql`update payroll_slip set net_amount = 1 where employee_id = 1`, /payroll_slip_amounts_check/);
  });

  it("차수는 1 이상이다", async () => {
    await rejects(sql`${slipBase} values (1, 1, 0, 0, 0, 0, '[]'::jsonb, null, null, 1, 1)`, /payroll_slip_revision_check/);
  });

  it("items 는 jsonb 배열, attendance 는 비우거나 jsonb 객체다", async () => {
    await rejects(sql`${slipBase} values (1, 1, 1, 0, 0, 0, '{}'::jsonb, null, null, 1, 1)`, /payroll_slip_items_check/);
    await rejects(sql`${slipBase} values (1, 1, 1, 0, 0, 0, '"x"'::jsonb, null, null, 1, 1)`, /payroll_slip_items_check/);
    await rejects(sql`${slipBase} values (1, 1, 1, 0, 0, 0, 'null'::jsonb, null, null, 1, 1)`, /payroll_slip_items_check/);
    await rejects(sql`${slipBase} values (1, 1, 1, 0, 0, 0, null, null, null, 1, 1)`, /null value in column "items"/);
    await rejects(sql`${slipBase} values (1, 1, 1, 0, 0, 0, '[]'::jsonb, '[]'::jsonb, null, 1, 1)`, /payroll_slip_attendance_check/);
    await rejects(sql`${slipBase} values (1, 1, 1, 0, 0, 0, '[]'::jsonb, 'null'::jsonb, null, 1, 1)`, /payroll_slip_attendance_check/);
    await run(sql`${slipBase} values (1, 1, 1, 0, 0, 0, '[]'::jsonb, '{"workDays":20}'::jsonb, null, 1, 1)`);
  });

  it("급여 월·직원·차수·금액은 필수이고 FK 는 실제 행을 가리킨다", async () => {
    await rejects(sql`${slipBase} values (null, 1, 1, 0, 0, 0, '[]'::jsonb, null, null, 1, 1)`, /null value in column "run_id"/);
    await rejects(sql`${slipBase} values (1, null, 1, 0, 0, 0, '[]'::jsonb, null, null, 1, 1)`, /null value in column "employee_id"/);
    await rejects(sql`${slipBase} values (1, 1, null, 0, 0, 0, '[]'::jsonb, null, null, 1, 1)`, /null value in column "revision"/);
    await rejects(sql`${slipBase} values (1, 1, 1, null, 0, 0, '[]'::jsonb, null, null, 1, 1)`, /null value in column "gross_amount"/);
    await rejects(sql`${slipBase} values (1, 1, 1, 0, null, 0, '[]'::jsonb, null, null, 1, 1)`, /null value in column "deduction_amount"/);
    await rejects(sql`${slipBase} values (1, 1, 1, 0, 0, null, '[]'::jsonb, null, null, 1, 1)`, /null value in column "net_amount"/);
    await rejects(sql`${slipBase} values (99, 1, 1, 0, 0, 0, '[]'::jsonb, null, null, 1, 1)`, /payroll_slip_run_id_payroll_run_id_fk/);
    await rejects(sql`${slipBase} values (1, 99, 1, 0, 0, 0, '[]'::jsonb, null, null, 1, 1)`, /payroll_slip_employee_id_employee_id_fk/);
    await rejects(sql`${slipBase} values (1, 1, 1, 0, 0, 0, '[]'::jsonb, null, null, 99, 1)`, /payroll_slip_created_by_app_user_id_fk/);
    await rejects(sql`${slipBase} values (1, 1, 1, 0, 0, 0, '[]'::jsonb, null, null, 1, 99)`, /payroll_slip_updated_by_app_user_id_fk/);
  });
});

describe("0013: 확정된 차수의 급여 명세는 고치거나 지울 수 없다(payroll_slip_frozen)", () => {
  const FROZEN = /payroll_slip is frozen/;

  beforeEach(async () => {
    await draftRun();
    await twoSlips();
  });

  async function slips(): Promise<unknown[]> {
    return (await testDb().execute(sql`select id, employee_id, revision, gross_amount, note from payroll_slip order by id`)).rows;
  }

  it("초안 급여 월의 현재 차수 줄은 고치고 지울 수 있다", async () => {
    await run(sql`update payroll_slip set gross_amount = 1500, net_amount = 1400 where id = 1`);
    await run(sql`delete from payroll_slip where id = 2`);
    expect(await slips()).toEqual([{ id: 1, employee_id: 1, revision: 1, gross_amount: "1500.00", note: null }]);
  });

  it("확정하면 UPDATE·DELETE 가 모두 거부된다(금액이 아닌 칸도)", async () => {
    // 확정 직전의 얼리기(근태 요약 채우기)는 초안 상태에서 되고, 그 뒤 상태를 바꾼다
    await run(sql`update payroll_slip set attendance = '{"workDays":20}'::jsonb where run_id = 1`);
    await run(confirmRun);
    const before = await slips();
    await rejects(sql`update payroll_slip set gross_amount = 9000, net_amount = 8900 where id = 1`, FROZEN);
    await rejects(sql`update payroll_slip set note = '[샘플] 고침' where id = 2`, FROZEN);
    await rejects(sql`update payroll_slip set attendance = null where id = 1`, FROZEN);
    await rejects(sql`delete from payroll_slip where id = 1`, FROZEN);
    await rejects(sql`delete from payroll_slip where run_id = 1`, FROZEN);
    expect(await slips()).toEqual(before);
    // 오류 코드는 다른 추가 전용 트리거와 같은 restrict_violation(23001)
    const error = await testDb()
      .execute(sql`delete from payroll_slip where id = 1`)
      .then(() => null, (e: unknown) => e);
    const codes = [error, (error as { cause?: unknown } | null)?.cause].map((e) => (e as { code?: string } | null | undefined)?.code);
    expect(codes).toContain("23001");
  });

  it("마감 해제(초안·차수 +1) 뒤에도 옛 차수 줄은 얼어 있고, 새 차수로 복사한 줄만 고칠 수 있다", async () => {
    await run(confirmRun);
    await run(unlockRun);
    await run(sql`insert into payroll_slip (run_id, employee_id, revision, gross_amount, deduction_amount, net_amount, items, attendance, note, created_by, updated_by)
      select run_id, employee_id, 2, gross_amount, deduction_amount, net_amount, items, null, note, created_by, updated_by from payroll_slip where run_id = 1 and revision = 1 order by id`);
    // 옛 차수(1)
    await rejects(sql`update payroll_slip set note = '[샘플] 고침' where id = 1`, FROZEN);
    await rejects(sql`delete from payroll_slip where id = 2`, FROZEN);
    // 새 차수(2)
    await run(sql`update payroll_slip set gross_amount = 1200, net_amount = 1100 where run_id = 1 and employee_id = 1 and revision = 2`);
    await run(sql`delete from payroll_slip where run_id = 1 and employee_id = 2 and revision = 2`);
    expect(await slips()).toEqual([
      { id: 1, employee_id: 1, revision: 1, gross_amount: "1000.00", note: null },
      { id: 2, employee_id: 2, revision: 1, gross_amount: "2000.00", note: "[샘플] 메모" },
      { id: 3, employee_id: 1, revision: 2, gross_amount: "1200.00", note: null },
    ]);
    // 다시 확정하면 2차도 언다
    await run(confirmRun);
    await rejects(sql`update payroll_slip set note = '[샘플] 고침' where id = 3`, FROZEN);
    // 옛 차수 줄이 남아 있어 급여 월도 지울 수 없다
    await run(unlockRun);
    await run(sql`delete from payroll_slip where revision = 3`);
    await rejects(sql`delete from payroll_run where id = 1`, /payroll_slip_run_id_payroll_run_id_fk/);
  });

  it("초안 줄을 얼어 있는 차수·확정된 급여 월로 옮길 수 없다", async () => {
    // 같은 급여 월의 존재하지 않는(현재가 아닌) 차수로
    await rejects(sql`update payroll_slip set revision = 2 where id = 1`, FROZEN);
    // 확정된 다른 급여 월로
    await run(sql`${runBase} values ('2026-10-01', 'confirmed', 1, '2026-11-10T09:00:00+09:00', 1, null, null, 1)`);
    await rejects(sql`update payroll_slip set run_id = 2 where id = 1`, FROZEN);
    // 초안인 다른 급여 월의 현재 차수로는 옮겨진다(막는 조건은 "얼어 있는 자리"뿐이다)
    await run(sql`${runBase} values ('2026-09-01', 'draft', 1, null, null, null, null, 1)`);
    await run(sql`update payroll_slip set run_id = 3 where id = 1`);
  });

  it("INSERT 는 트리거가 보지 않는다(확정된 차수에 줄을 더하지 않는 것은 service 의 일)", async () => {
    await run(sql`delete from payroll_slip where id = 2`);
    await run(confirmRun);
    await run(sql`${slipBase} values (1, 2, 1, 2000, 0, 2000, '[]'::jsonb, null, null, 1, 1)`);
    // 들어간 줄은 곧바로 얼어 있다
    await rejects(sql`delete from payroll_slip where employee_id = 2`, FROZEN);
  });

  it("커밋되지 않은 확정과 겹친 줄 변경은 기다렸다가 거부된다(부모 행 FOR SHARE)", async () => {
    // 세 번째 커넥션이 확정(부모 행 UPDATE)을 커밋하지 않은 채 쥔다.
    const gate = await holdLock(confirmRun);
    const update = testDb().execute(sql`update payroll_slip set gross_amount = 9000, net_amount = 8900 where id = 1`);
    const settled = update.then(
      () => null,
      (e: unknown) => e,
    );
    try {
      // 트리거의 FOR SHARE 가 부모 행에서 실제로 기다린다(그냥 지나가 옛 상태 'draft' 를 보고 통과하지 않는다).
      await waitForLockWaiters(1);
    } finally {
      await gate.release();
    }
    const error = await settled;
    expect(error, "확정이 커밋된 뒤에는 거부되어야 한다").not.toBeNull();
    expect(errorText(error)).toMatch(FROZEN);
    expect((await slips())[0]).toEqual({ id: 1, employee_id: 1, revision: 1, gross_amount: "1000.00", note: null });
  });

  it("줄 변경이 먼저 시작됐으면 확정이 그 커밋을 기다린다(확정 뒤에 바뀌는 줄이 없다)", async () => {
    const gate = await holdLock(sql`update payroll_slip set gross_amount = 1500, net_amount = 1400 where id = 1`);
    const confirm = testDb().execute(confirmRun);
    const settled = confirm.then(
      () => null,
      (e: unknown) => e,
    );
    try {
      await waitForLockWaiters(1);
    } finally {
      await gate.release();
    }
    expect(await settled).toBeNull();
    expect((await testDb().execute(sql`select status from payroll_run where id = 1`)).rows).toEqual([{ status: "confirmed" }]);
    expect((await slips())[0]).toMatchObject({ id: 1, gross_amount: "1500.00" });
  });

  it("TRUNCATE 는 통과한다(테스트 하네스용. 행 단위 트리거)", async () => {
    await run(confirmRun);
    await run(sql`truncate table payroll_slip`);
    expect(await slips()).toEqual([]);
  });
});
