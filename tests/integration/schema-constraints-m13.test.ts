import { sql, type SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { ATTENDANCE_SOURCES, LEAVE_GRANT_KINDS, LEAVE_REQUEST_STATUSES, LEAVE_TYPES, LEAVE_UNITS, WORK_WEEKDAY_COLUMNS } from "@/db/schema";
import { resetData, testDb } from "../helpers/db";

/**
 * M13 스키마(hr.ts: work_term, attendance_record, company_holiday, leave_request, leave_grant)의 DB 제약. 마이그레이션 0011.
 * 직원 1·2, 계정 1 을 만들어 쓴다. 시각은 +09:00 로 적는다(work_date 는 출근 시각의 서울 날짜).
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

beforeEach(async () => {
  await resetData();
  await run(sql`insert into app_user (login_id, password_hash, role) values ('U1', 'h', 'ceo')`);
  await run(sql`insert into employee (employee_no, name) values ('E1', '[샘플] 직원 1'), ('E2', '[샘플] 직원 2')`);
});

describe("enum 값 목록", () => {
  it("스키마 파일의 as const 배열이 CHECK 와 같은 값을 내보낸다", () => {
    expect([...ATTENDANCE_SOURCES]).toEqual(["pad", "web", "manual"]);
    expect([...LEAVE_TYPES]).toEqual(["annual", "paid", "unpaid"]);
    expect([...LEAVE_UNITS]).toEqual(["full", "am", "pm"]);
    expect([...LEAVE_REQUEST_STATUSES]).toEqual(["requested", "approved", "rejected", "cancelled"]);
    expect([...LEAVE_GRANT_KINDS]).toEqual(["opening", "grant", "adjust"]);
    expect([...WORK_WEEKDAY_COLUMNS]).toEqual(["workSun", "workMon", "workTue", "workWed", "workThu", "workFri", "workSat"]);
  });
});

describe("work_term", () => {
  // 월~금 근무, 주휴일 일요일(0), 09:00~18:00, 휴게 12:00~13:00
  const base = sql`insert into work_term (employee_id, effective_from, work_mon, work_tue, work_wed, work_thu, work_fri, work_sat, weekly_rest_weekday, start_min, end_min, break_start_min, break_end_min, created_by)`;

  it("근무 형태가 들어가고 (직원, 시작일)당 1행이다", async () => {
    await run(sql`${base} values
      (1, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, 720, 780, 1),
      (1, '2026-12-01', true, true, true, true, true, false, 0, 510, 1050, null, null, 1),
      (2, '2026-11-01', true, true, true, true, true, true, 0, 0, 1439, 0, 1439, null)`);
    const rows = await testDb().execute(sql`select employee_id, work_sun, work_sat, start_min, break_start_min from work_term order by id`);
    expect(rows.rows).toEqual([
      { employee_id: 1, work_sun: false, work_sat: false, start_min: 540, break_start_min: 720 },
      { employee_id: 1, work_sun: false, work_sat: false, start_min: 510, break_start_min: null },
      { employee_id: 2, work_sun: false, work_sat: true, start_min: 0, break_start_min: 0 },
    ]);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, null, null, 1)`, /work_term_employee_from_uq/);
  });

  it("근무 요일은 하루 이상이고, 주휴일은 0~6 이면서 근무 요일이 아니다", async () => {
    await rejects(sql`${base} values (1, '2026-11-01', false, false, false, false, false, false, 0, 540, 1080, null, null, 1)`, /work_term_workdays_check/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 7, 540, 1080, null, null, 1)`, /work_term_weekly_rest_weekday_check/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, -1, 540, 1080, null, null, 1)`, /work_term_weekly_rest_weekday_check/);
    // 주휴일로 고른 요일이 근무 요일이면 거부(월 = 1, 토 = 6)
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 1, 540, 1080, null, null, 1)`, /work_term_rest_not_workday_check/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, true, 6, 540, 1080, null, null, 1)`, /work_term_rest_not_workday_check/);
    await rejects(
      sql`insert into work_term (employee_id, effective_from, work_sun, weekly_rest_weekday, start_min, end_min) values (1, '2026-11-01', true, 0, 540, 1080)`,
      /work_term_rest_not_workday_check/,
    );
    // 토요일이 근무일이 아니면 토요일을 주휴일로 둘 수 있다
    await run(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 6, 540, 1080, null, null, 1)`);
  });

  it("소정근로 시각은 0~1439 분이고 끝이 시작보다 뒤다(자정을 넘는 소정근로 없음)", async () => {
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, -1, 1080, null, null, 1)`, /work_term_hours_check/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, 540, 1440, null, null, 1)`, /work_term_hours_check/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, 540, 540, null, null, 1)`, /work_term_hours_check/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, 1320, 360, null, null, 1)`, /work_term_hours_check/);
  });

  it("휴게 시간대는 둘 다 없거나 둘 다 있고, 소정근로 안에 있다", async () => {
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, 720, null, 1)`, /work_term_break_check/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, null, 780, 1)`, /work_term_break_check/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, 780, 780, 1)`, /work_term_break_check/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, 530, 600, 1)`, /work_term_break_check/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, 1050, 1090, 1)`, /work_term_break_check/);
    // 경계: 시작과 같은 시각에 시작하는 휴게, 끝과 같은 시각에 끝나는 휴게는 된다
    await run(sql`${base} values
      (1, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, 540, 600, 1),
      (2, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, 1020, 1080, 1)`);
  });

  it("직원·시작일·주휴일·시각은 필수이고 직원·작성자는 실제 행을 가리킨다", async () => {
    await rejects(sql`${base} values (null, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, null, null, 1)`, /null value in column "employee_id"/);
    await rejects(sql`${base} values (1, null, true, true, true, true, true, false, 0, 540, 1080, null, null, 1)`, /null value in column "effective_from"/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, null, 540, 1080, null, null, 1)`, /null value in column "weekly_rest_weekday"/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, null, 1080, null, null, 1)`, /null value in column "start_min"/);
    await rejects(sql`${base} values (99, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, null, null, 1)`, /work_term_employee_id_employee_id_fk/);
    await rejects(sql`${base} values (1, '2026-11-01', true, true, true, true, true, false, 0, 540, 1080, null, null, 99)`, /work_term_created_by_app_user_id_fk/);
  });
});

describe("attendance_record", () => {
  const base = sql`insert into attendance_record (employee_id, work_date, clock_in_at, clock_out_at, break_minutes, in_source, out_source, created_by, updated_by)`;

  it("열린 기록·닫힌 기록이 들어가고 (직원, 근무일)당 1행이다", async () => {
    await run(sql`${base} values
      (1, '2026-12-01', '2026-12-01T08:47:00+09:00', '2026-12-01T17:07:00+09:00', null, 'pad', 'pad', 1, 1),
      (1, '2026-12-02', '2026-12-02T08:47:00+09:00', null, null, 'web', null, 1, null),
      (2, '2026-12-01', '2026-12-01T09:00:00+09:00', '2026-12-01T18:00:00+09:00', 0, 'manual', 'manual', null, null)`);
    await rejects(sql`${base} values (1, '2026-12-01', '2026-12-01T13:00:00+09:00', null, null, 'web', null, 1, null)`, /attendance_record_employee_date_uq/);
    const kept = await testDb().execute(sql`select (clock_in_at at time zone 'Asia/Seoul')::text as seoul from attendance_record where employee_id = 1 and work_date = '2026-12-01'`);
    // 찍힌 시각은 그대로 남는다(자르기·내림은 조회 규칙)
    expect(kept.rows).toEqual([{ seoul: "2026-12-01 08:47:00" }]);
  });

  it("근무일은 출근 시각의 서울 날짜다(UTC 날짜가 아니다). 자정을 넘긴 퇴근은 출근일의 기록에 남는다", async () => {
    // 서울 00:30 = UTC 전날 15:30. 서울 날짜(12-02)만 받는다.
    await rejects(sql`${base} values (1, '2026-12-01', '2026-12-02T00:30:00+09:00', null, null, 'pad', null, 1, null)`, /attendance_record_work_date_check/);
    await run(sql`${base} values (1, '2026-12-02', '2026-12-02T00:30:00+09:00', null, null, 'pad', null, 1, null)`);
    await rejects(sql`${base} values (2, '2026-12-02', '2026-12-01T20:00:00+09:00', null, null, 'pad', null, 1, null)`, /attendance_record_work_date_check/);
    await run(sql`${base} values (2, '2026-12-01', '2026-12-01T20:00:00+09:00', '2026-12-02T04:00:00+09:00', null, 'pad', 'pad', 1, 1)`);
  });

  it("퇴근은 출근보다 뒤여야 한다(같은 시각도 거부)", async () => {
    await rejects(
      sql`${base} values (1, '2026-12-01', '2026-12-01T09:00:00+09:00', '2026-12-01T09:00:00+09:00', null, 'web', 'web', 1, 1)`,
      /attendance_record_clock_out_check/,
    );
    await rejects(
      sql`${base} values (1, '2026-12-01', '2026-12-01T09:00:00+09:00', '2026-12-01T08:59:00+09:00', null, 'web', 'web', 1, 1)`,
      /attendance_record_clock_out_check/,
    );
  });

  it("휴게 분은 0 이상, 출처는 정해진 값만이고 퇴근 출처는 퇴근 시각과 함께 움직인다", async () => {
    await rejects(sql`${base} values (1, '2026-12-01', '2026-12-01T09:00:00+09:00', null, -1, 'web', null, 1, null)`, /attendance_record_break_minutes_check/);
    await rejects(sql`${base} values (1, '2026-12-01', '2026-12-01T09:00:00+09:00', null, null, 'phone', null, 1, null)`, /attendance_record_in_source_check/);
    await rejects(
      sql`${base} values (1, '2026-12-01', '2026-12-01T09:00:00+09:00', '2026-12-01T18:00:00+09:00', null, 'web', 'phone', 1, 1)`,
      /attendance_record_out_source_check/,
    );
    await rejects(
      sql`${base} values (1, '2026-12-01', '2026-12-01T09:00:00+09:00', '2026-12-01T18:00:00+09:00', null, 'web', null, 1, 1)`,
      /attendance_record_out_source_check/,
    );
    await rejects(sql`${base} values (1, '2026-12-01', '2026-12-01T09:00:00+09:00', null, null, 'web', 'web', 1, 1)`, /attendance_record_out_source_check/);
  });

  it("직원·근무일·출근 시각·출근 출처는 필수이고 FK 가 걸려 있다", async () => {
    await rejects(sql`${base} values (null, '2026-12-01', '2026-12-01T09:00:00+09:00', null, null, 'web', null, 1, null)`, /null value in column "employee_id"/);
    await rejects(sql`${base} values (1, null, '2026-12-01T09:00:00+09:00', null, null, 'web', null, 1, null)`, /null value in column "work_date"/);
    await rejects(sql`${base} values (1, '2026-12-01', null, null, null, 'web', null, 1, null)`, /null value in column "clock_in_at"/);
    await rejects(sql`${base} values (1, '2026-12-01', '2026-12-01T09:00:00+09:00', null, null, null, null, 1, null)`, /null value in column "in_source"/);
    await rejects(sql`${base} values (99, '2026-12-01', '2026-12-01T09:00:00+09:00', null, null, 'web', null, 1, null)`, /attendance_record_employee_id_employee_id_fk/);
    await rejects(sql`${base} values (1, '2026-12-01', '2026-12-01T09:00:00+09:00', null, null, 'web', null, 99, null)`, /attendance_record_created_by_app_user_id_fk/);
    await rejects(sql`${base} values (1, '2026-12-01', '2026-12-01T09:00:00+09:00', null, null, 'web', null, 1, 99)`, /attendance_record_updated_by_app_user_id_fk/);
  });
});

describe("company_holiday", () => {
  const base = sql`insert into company_holiday (holiday_on, name, is_paid, created_by)`;

  it("날짜당 1행이고 이름·유급 여부는 필수다(유급 여부에 기본값이 없다)", async () => {
    await run(sql`${base} values ('2026-12-25', '[샘플] 회사 휴일', true, 1), ('2026-12-31', '[샘플] 무급 휴무', false, null)`);
    await rejects(sql`${base} values ('2026-12-25', '[샘플] 다시', false, 1)`, /company_holiday_holiday_on_unique/);
    await rejects(sql`${base} values ('2026-12-24', '  ', true, 1)`, /company_holiday_name_check/);
    await rejects(sql`${base} values ('2026-12-24', null, true, 1)`, /null value in column "name"/);
    await rejects(sql`${base} values (null, '[샘플] 휴일', true, 1)`, /null value in column "holiday_on"/);
    await rejects(sql`insert into company_holiday (holiday_on, name) values ('2026-12-24', '[샘플] 휴일')`, /null value in column "is_paid"/);
    await rejects(sql`${base} values ('2026-12-24', '[샘플] 휴일', true, 99)`, /company_holiday_created_by_app_user_id_fk/);
  });
});

describe("leave_request", () => {
  const base = sql`insert into leave_request (employee_id, leave_type, start_on, end_on, unit, days, reason, status, requested_by, decided_by, decided_at, decide_note)`;

  it("신청·승인·반려·취소가 들어간다(취소는 결정 기록이 있어도 없어도 된다)", async () => {
    await run(sql`${base} values
      (1, 'annual', '2026-12-07', '2026-12-09', 'full', 3, null, 'requested', 1, null, null, null),
      (1, 'annual', '2026-12-14', '2026-12-14', 'am', 0.5, '개인 사정', 'approved', 1, 1, now(), null),
      (1, 'paid', '2026-12-15', '2026-12-15', 'pm', 0.5, null, 'rejected', 1, 1, now(), '인원 부족'),
      (2, 'unpaid', '2026-12-16', '2026-12-16', 'full', 1, null, 'cancelled', 1, null, null, null),
      (2, 'annual', '2026-12-17', '2026-12-18', 'full', 2.0, null, 'cancelled', 1, 1, now(), null)`);
    const rows = await testDb().execute(sql`select days, unit, status from leave_request order by id`);
    expect(rows.rows).toEqual([
      { days: "3.0", unit: "full", status: "requested" },
      { days: "0.5", unit: "am", status: "approved" },
      { days: "0.5", unit: "pm", status: "rejected" },
      { days: "1.0", unit: "full", status: "cancelled" },
      { days: "2.0", unit: "full", status: "cancelled" },
    ]);
    // 기본값: 단위 full, 상태 requested
    await run(sql`insert into leave_request (employee_id, leave_type, start_on, end_on, days, requested_by) values (2, 'annual', '2026-12-21', '2026-12-21', 1, 1)`);
    const last = await testDb().execute(sql`select unit, status from leave_request order by id desc limit 1`);
    expect(last.rows).toEqual([{ unit: "full", status: "requested" }]);
  });

  it("유형·단위·상태는 정해진 값만", async () => {
    await rejects(sql`${base} values (1, 'sick', '2026-12-07', '2026-12-07', 'full', 1, null, 'requested', 1, null, null, null)`, /leave_request_type_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'hour', 0.5, null, 'requested', 1, null, null, null)`, /leave_request_unit_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'draft', 1, null, null, null)`, /leave_request_status_check/);
  });

  it("끝 날짜는 시작 이후이고 반차는 하루만이다", async () => {
    await rejects(sql`${base} values (1, 'annual', '2026-12-08', '2026-12-07', 'full', 1, null, 'requested', 1, null, null, null)`, /leave_request_period_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-08', 'am', 0.5, null, 'requested', 1, null, null, null)`, /leave_request_unit_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-08', 'pm', 0.5, null, 'requested', 1, null, null, null)`, /leave_request_unit_check/);
  });

  it("일수는 0 보다 크고, 종일은 정수·반차는 0.5 다", async () => {
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 0, null, 'requested', 1, null, null, null)`, /leave_request_days_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', -1, null, 'requested', 1, null, null, null)`, /leave_request_days_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-08', 'full', 1.5, null, 'requested', 1, null, null, null)`, /leave_request_days_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'am', 1, null, 'requested', 1, null, null, null)`, /leave_request_days_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', null, null, 'requested', 1, null, null, null)`, /null value in column "days"/);
    await rejects(sql`${base} values (1, 'annual', '2026-01-01', '2029-12-31', 'full', 1000, null, 'requested', 1, null, null, null)`, /numeric field overflow/);
  });

  it("결정한 사람과 시각은 함께 있고, 대기는 둘 다 없고, 승인·반려는 둘 다 있다", async () => {
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'requested', 1, 1, now(), null)`, /leave_request_decided_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'approved', 1, null, null, null)`, /leave_request_decided_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'rejected', 1, null, null, '사유')`, /leave_request_decided_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'approved', 1, 1, null, null)`, /leave_request_decided_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'cancelled', 1, null, now(), null)`, /leave_request_decided_check/);
  });

  it("반려에는 반려 사유가 필수다", async () => {
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'rejected', 1, 1, now(), null)`, /leave_request_decide_note_check/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'rejected', 1, 1, now(), '  ')`, /leave_request_decide_note_check/);
  });

  it("직원·유형·기간·신청자는 필수이고 FK 가 걸려 있다", async () => {
    await rejects(sql`${base} values (null, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'requested', 1, null, null, null)`, /null value in column "employee_id"/);
    await rejects(sql`${base} values (1, null, '2026-12-07', '2026-12-07', 'full', 1, null, 'requested', 1, null, null, null)`, /null value in column "leave_type"/);
    await rejects(sql`${base} values (1, 'annual', null, '2026-12-07', 'full', 1, null, 'requested', 1, null, null, null)`, /null value in column "start_on"/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', null, 'full', 1, null, 'requested', 1, null, null, null)`, /null value in column "end_on"/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'requested', null, null, null, null)`, /null value in column "requested_by"/);
    await rejects(sql`${base} values (99, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'requested', 1, null, null, null)`, /leave_request_employee_id_employee_id_fk/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'requested', 99, null, null, null)`, /leave_request_requested_by_app_user_id_fk/);
    await rejects(sql`${base} values (1, 'annual', '2026-12-07', '2026-12-07', 'full', 1, null, 'approved', 1, 99, now(), null)`, /leave_request_decided_by_app_user_id_fk/);
  });
});

describe("leave_grant", () => {
  const base = sql`insert into leave_grant (employee_id, kind, days, granted_on, expires_on, note, created_by)`;

  it("이월·부여·조정이 들어간다(음수는 조정만, 조정은 사유 필수)", async () => {
    await run(sql`${base} values
      (1, 'opening', 7.5, '2026-12-01', '2026-12-31', null, 1),
      (1, 'grant', 15, '2027-01-01', '2027-12-31', null, 1),
      (1, 'adjust', -1, '2026-12-01', null, '[샘플] 이중 부여 정정', 1),
      (2, 'adjust', 0.5, '2026-12-01', null, '[샘플] 조정', null)`);
    const rows = await testDb().execute(sql`select kind, days from leave_grant order by id`);
    expect(rows.rows).toEqual([
      { kind: "opening", days: "7.5" },
      { kind: "grant", days: "15.0" },
      { kind: "adjust", days: "-1.0" },
      { kind: "adjust", days: "0.5" },
    ]);
  });

  it("종류는 정해진 값만, 일수는 0 이 아니고 음수는 조정에서만", async () => {
    await rejects(sql`${base} values (1, 'bonus', 1, '2026-12-01', null, null, 1)`, /leave_grant_(kind|days)_check/);
    await rejects(sql`${base} values (1, 'grant', 0, '2026-12-01', null, null, 1)`, /leave_grant_days_check/);
    await rejects(sql`${base} values (1, 'adjust', 0, '2026-12-01', null, '사유', 1)`, /leave_grant_days_check/);
    await rejects(sql`${base} values (1, 'grant', -1, '2026-12-01', null, null, 1)`, /leave_grant_days_check/);
    await rejects(sql`${base} values (1, 'opening', -0.5, '2026-12-01', null, null, 1)`, /leave_grant_days_check/);
  });

  it("만료일은 부여일보다 뒤이고, 조정에는 사유가 필수다", async () => {
    await rejects(sql`${base} values (1, 'grant', 1, '2026-12-01', '2026-12-01', null, 1)`, /leave_grant_expires_on_check/);
    await rejects(sql`${base} values (1, 'grant', 1, '2026-12-01', '2026-11-30', null, 1)`, /leave_grant_expires_on_check/);
    await rejects(sql`${base} values (1, 'adjust', 1, '2026-12-01', null, null, 1)`, /leave_grant_note_check/);
    await rejects(sql`${base} values (1, 'adjust', -1, '2026-12-01', null, ' ', 1)`, /leave_grant_note_check/);
  });

  it("직원·종류·일수·부여일은 필수이고 FK 가 걸려 있다", async () => {
    await rejects(sql`${base} values (null, 'grant', 1, '2026-12-01', null, null, 1)`, /null value in column "employee_id"/);
    await rejects(sql`${base} values (1, null, 1, '2026-12-01', null, null, 1)`, /null value in column "kind"/);
    await rejects(sql`${base} values (1, 'grant', null, '2026-12-01', null, null, 1)`, /null value in column "days"/);
    await rejects(sql`${base} values (1, 'grant', 1, null, null, null, 1)`, /null value in column "granted_on"/);
    await rejects(sql`${base} values (99, 'grant', 1, '2026-12-01', null, null, 1)`, /leave_grant_employee_id_employee_id_fk/);
    await rejects(sql`${base} values (1, 'grant', 1, '2026-12-01', null, null, 99)`, /leave_grant_created_by_app_user_id_fk/);
  });
});
