import { E2E_START_NOW, e2eQuery, setTestNow } from "./helpers";

/**
 * M13 근태·휴가 E2E 의 준비·정리. E2E DB 에는 근태 자료가 없다(시연 시드의 근태 단계는 E2E 에서 뺀다).
 * 스펙이 자기 자료를 만들고 끝에 hr 테이블 5개·`attendance_%` 설정·휴가 알림·패드 요청을 지우고 시계를 되돌린다.
 * 아래 설정값은 **테스트용 값**이다(법정값으로 넣은 것이 아니다 — 출처 칸에 그렇게 적는다).
 */
export const HR_TEST_SOURCE = "[E2E] 테스트 값 — 법정값 아님";

export async function cleanupHr(): Promise<void> {
  await e2eQuery("delete from leave_request");
  await e2eQuery("delete from leave_grant");
  await e2eQuery("delete from attendance_record");
  await e2eQuery("delete from company_holiday");
  await e2eQuery("delete from work_term");
  await e2eQuery("delete from app_setting where key like 'attendance\\_%'");
  await e2eQuery("delete from notification where kind in ('leave_request', 'leave_decision')");
  await e2eQuery("delete from pad_request where kind like 'floor.attendance.%'");
  await setTestNow(E2E_START_NOW);
}

export async function employeeIdOf(employeeNo: string): Promise<number> {
  const [row] = await e2eQuery<{ id: number }>("select id from employee where employee_no = $1", [employeeNo]);
  if (!row) throw new Error(`직원을 찾을 수 없습니다: ${employeeNo}`);
  return row.id;
}

/** 근태 설정 8개를 SQL 로 넣는다(기록 시작일 2026-12-01). */
export async function insertHrSettings(): Promise<void> {
  const legal = (value: unknown) => JSON.stringify({ value, source: HR_TEST_SOURCE, baseYear: 2026 });
  const rows: [string, string][] = [
    ["attendance_start_on", JSON.stringify("2026-12-01")],
    ["attendance_daily_statutory_minutes", legal(480)],
    ["attendance_weekly_statutory_minutes", legal(2400)],
    ["attendance_night_window", legal({ startMin: 1320, endMin: 360 })],
    ["attendance_overtime_recognition", JSON.stringify("after_scheduled_end")],
    ["attendance_overtime_unit_minutes", "30"],
    ["attendance_late_grace_minutes", "5"],
    ["attendance_max_shift_hours", "16"],
  ];
  for (const [key, value] of rows) {
    await e2eQuery("insert into app_setting (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value", [key, value]);
  }
}

/** 월~금 09:00~18:00(휴게 12:00~13:00), 주휴일 일요일, 2026-12-01 부터 */
export async function insertWorkTerm(employeeNo: string): Promise<void> {
  await e2eQuery(
    `insert into work_term (employee_id, effective_from, work_mon, work_tue, work_wed, work_thu, work_fri, weekly_rest_weekday, start_min, end_min, break_start_min, break_end_min, note)
     values ($1, '2026-12-01', true, true, true, true, true, 0, 540, 1080, 720, 780, '[E2E] 근무 형태')`,
    [await employeeIdOf(employeeNo)],
  );
}
