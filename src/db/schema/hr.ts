import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, numeric, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { appUser, employee, timestamps } from "./master";

/**
 * 근태·휴가(M13). 마이그레이션 0011. 급여(M14)는 여기에 없다 — 금액 컬럼을 두지 않는다.
 *
 * 공통 규칙
 * - 판정(지각·결근…)과 시간 집계(정규·연장·야간…)는 저장하지 않는다. `modules/hr/calc.ts`의 순수 함수가 조회 때 계산한다.
 * - 하루 안의 시각은 **자정 기준 분**(integer, 0~1439)으로 적는다. 자정을 넘는 소정근로는 없다(end > start).
 * - 요일 번호는 `lib/dates`의 `dayOfWeek`와 같다: 0 = 일 … 6 = 토.
 * - 법정 수치(일·주 근로시간, 야간 시간대)는 테이블이 아니라 `app_setting`에 출처와 함께 둔다(스키마에 기본값으로 박지 않는다).
 * - 일수는 numeric(4,1)(반차 0.5). 문자열로 오간다.
 */

/** 일수 numeric(4,1). 반차 = 0.5 */
const days = (name: string) => numeric(name, { precision: 4, scale: 1 });

export const ATTENDANCE_SOURCES = ["pad", "web", "manual"] as const;
/** pad = 현장 패드(PIN 작업자), web = 사무 화면의 본인 출퇴근, manual = 관리 담당의 정정 */
export type AttendanceSource = (typeof ATTENDANCE_SOURCES)[number];

export const LEAVE_TYPES = ["annual", "paid", "unpaid"] as const;
/** annual = 연차(잔여에서 차감), paid = 그 밖의 유급휴가, unpaid = 무급휴가 */
export type LeaveType = (typeof LEAVE_TYPES)[number];

export const LEAVE_UNITS = ["full", "am", "pm"] as const;
/** full = 종일(여러 날 가능), am = 오전 반차, pm = 오후 반차(반차는 하루만) */
export type LeaveUnit = (typeof LEAVE_UNITS)[number];

export const LEAVE_REQUEST_STATUSES = ["requested", "approved", "rejected", "cancelled"] as const;
/** requested = 승인 대기, approved = 승인(대리 등록은 바로 이 상태), rejected = 반려, cancelled = 취소 */
export type LeaveRequestStatus = (typeof LEAVE_REQUEST_STATUSES)[number];

export const LEAVE_GRANT_KINDS = ["opening", "grant", "adjust"] as const;
/** opening = 시스템 도입 시점의 잔여 이월, grant = 부여, adjust = 조정(음수 가능, 사유 필수) */
export type LeaveGrantKind = (typeof LEAVE_GRANT_KINDS)[number];

/** 근무 요일 컬럼(일~토). 배열의 순서 = 요일 번호(0 = 일 … 6 = 토) */
export const WORK_WEEKDAY_COLUMNS = ["workSun", "workMon", "workTue", "workWed", "workThu", "workFri", "workSat"] as const;
export type WorkWeekdayColumn = (typeof WORK_WEEKDAY_COLUMNS)[number];

/**
 * 근무 형태 이력. 어느 날짜의 근무 형태 = 그 직원의 `effective_from <= 날짜`인 행 중 가장 늦은 것.
 * **이 행이 하나도 없는 직원은 근태 대상이 아니다**(출근 카드 없음, 출퇴근 액션 거부, 결근 판정 없음).
 * - 근무 요일은 boolean 7개(work_sun … work_sat)다. 정수 배열로 두지 않은 이유: CHECK 로는 배열 원소의 중복을 막을 수 없고
 *   (서브쿼리·함수가 필요하다) 이 저장소에 배열 컬럼이 없다. 하루 이상은 근무일이어야 한다.
 * - weekly_rest_weekday: 주휴일(0~6). 근무 요일이 아니어야 한다. 그 날의 근로는 휴일 근로로 센다.
 * - start_min·end_min: 소정근로 시작·끝(자정 기준 분, end > start).
 * - break_start_min·break_end_min: 휴게 시간대. 둘 다 null 이면 휴게 없음. 있으면 start ≤ break_start < break_end ≤ end.
 *   일 소정(분) = (end − start) − (break_end − break_start).
 * - 고쳐 쓰는 대신 새 시작일의 행을 쌓는 것이 기본이다(같은 직원·시작일은 1행).
 */
export const workTerm = pgTable(
  "work_term",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employee.id),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    workSun: boolean("work_sun").notNull().default(false),
    workMon: boolean("work_mon").notNull().default(false),
    workTue: boolean("work_tue").notNull().default(false),
    workWed: boolean("work_wed").notNull().default(false),
    workThu: boolean("work_thu").notNull().default(false),
    workFri: boolean("work_fri").notNull().default(false),
    workSat: boolean("work_sat").notNull().default(false),
    weeklyRestWeekday: integer("weekly_rest_weekday").notNull(),
    startMin: integer("start_min").notNull(),
    endMin: integer("end_min").notNull(),
    breakStartMin: integer("break_start_min"),
    breakEndMin: integer("break_end_min"),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("work_term_employee_from_uq").on(t.employeeId, t.effectiveFrom),
    check(
      "work_term_workdays_check",
      sql`${t.workSun} or ${t.workMon} or ${t.workTue} or ${t.workWed} or ${t.workThu} or ${t.workFri} or ${t.workSat}`,
    ),
    check("work_term_weekly_rest_weekday_check", sql`${t.weeklyRestWeekday} between 0 and 6`),
    check(
      "work_term_rest_not_workday_check",
      sql`not (case ${t.weeklyRestWeekday} when 0 then ${t.workSun} when 1 then ${t.workMon} when 2 then ${t.workTue} when 3 then ${t.workWed} when 4 then ${t.workThu} when 5 then ${t.workFri} when 6 then ${t.workSat} else false end)`,
    ),
    check(
      "work_term_hours_check",
      sql`${t.startMin} between 0 and 1439 and ${t.endMin} between 0 and 1439 and ${t.endMin} > ${t.startMin}`,
    ),
    check(
      "work_term_break_check",
      sql`(${t.breakStartMin} is null and ${t.breakEndMin} is null) or (${t.breakStartMin} is not null and ${t.breakEndMin} is not null and ${t.breakStartMin} >= ${t.startMin} and ${t.breakStartMin} < ${t.breakEndMin} and ${t.breakEndMin} <= ${t.endMin})`,
    ),
  ],
);

/**
 * 출퇴근 기록. 직원·근무일당 1행(외출 다회 기록 없음).
 * - work_date: **출근 시각의 서울 날짜**(CHECK 가 강제한다). 자정을 넘겨 퇴근해도 출근일의 기록이다.
 * - clock_in_at·clock_out_at: **찍힌 시각 그대로**(자르기·내림은 조회 규칙이다). 퇴근은 출근보다 뒤여야 한다
 *   (같은 시각도 안 된다 — 시계가 멈춘 E2E 에서는 service 가 UserError 로 거부한다).
 * - clock_out_at 이 null 이면 열린 기록(근무 중 또는 퇴근 누락).
 * - break_minutes: null 이면 근무 형태의 휴게 시간대와 겹친 만큼을 휴게로 본다. 값이 있으면 그 분으로 덮어쓴다(정정용).
 * - in_source·out_source: 출근·퇴근을 각각 어디서 찍었는가. out_source 는 퇴근 시각과 함께 있거나 함께 없다.
 * - note: 개인 사정이 적힐 수 있어 `audit_log`의 before/after 에 넣지 않는다(`lib/audit.ts`가 강제).
 * - created_by·updated_by: 계정(패드 기록은 단말 계정. 작업자는 `audit_log.acting_employee_id`).
 */
export const attendanceRecord = pgTable(
  "attendance_record",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employee.id),
    workDate: date("work_date", { mode: "string" }).notNull(),
    clockInAt: timestamp("clock_in_at", { withTimezone: true }).notNull(),
    clockOutAt: timestamp("clock_out_at", { withTimezone: true }),
    breakMinutes: integer("break_minutes"),
    inSource: text("in_source").$type<AttendanceSource>().notNull(),
    outSource: text("out_source").$type<AttendanceSource>(),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    updatedBy: integer("updated_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("attendance_record_employee_date_uq").on(t.employeeId, t.workDate),
    check("attendance_record_work_date_check", sql`${t.workDate} = (${t.clockInAt} at time zone 'Asia/Seoul')::date`),
    check("attendance_record_clock_out_check", sql`${t.clockOutAt} is null or ${t.clockOutAt} > ${t.clockInAt}`),
    check("attendance_record_break_minutes_check", sql`${t.breakMinutes} is null or ${t.breakMinutes} >= 0`),
    check("attendance_record_in_source_check", sql`${t.inSource} in ('pad','web','manual')`),
    check(
      "attendance_record_out_source_check",
      sql`(${t.clockOutAt} is null and ${t.outSource} is null) or (${t.clockOutAt} is not null and ${t.outSource} is not null and ${t.outSource} in ('pad','web','manual'))`,
    ),
    index("attendance_record_date_idx").on(t.workDate),
  ],
);

/**
 * 회사 휴일(창립기념일·공휴일 등 회사가 쉬기로 한 날). 날짜당 1행. 시드하지 않는다(사람이 등록).
 * - is_paid: 유급 휴일인가. 유급 휴일의 근로는 휴일 근로로 센다. 기본값 없음(등록할 때 정한다).
 */
export const companyHoliday = pgTable(
  "company_holiday",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    holidayOn: date("holiday_on", { mode: "string" }).notNull().unique(),
    name: text("name").notNull(),
    isPaid: boolean("is_paid").notNull(),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [check("company_holiday_name_check", sql`btrim(${t.name}) <> ''`)],
);

/**
 * 휴가(신청·대리 등록 공용).
 * - 본인 신청은 requested 로 들어와 승인 권한자가 approved / rejected 로 정한다. 대리 등록(부서장·관리 담당)은
 *   바로 approved 로 넣는다(requested_by = decided_by = 등록한 계정).
 * - unit: full 은 start_on ~ end_on(여러 날), am·pm(반차)은 하루만이고 days = 0.5.
 * - days: 기간 안의 그 직원 소정근로일 수(회사 휴일 제외). 신청 때 계산하고 승인 때 다시 계산해 얼린다. full 은 정수.
 * - decided_by·decided_at: 승인·반려한 계정과 시각. requested 는 둘 다 없고, approved·rejected 는 둘 다 있다.
 *   cancelled 는 둘 다 없거나(대기 중 취소) 둘 다 있다(승인된 뒤 취소 — 승인 기록을 남긴다. 취소한 사람은 `audit_log`).
 * - decide_note: 반려면 필수.
 * - **reason·decide_note 는 개인정보다.** `audit_log`의 before/after·reason 에 넣지 않고(`lib/audit.ts`가 강제),
 *   조회는 본인·그 건의 승인 권한자·관리 부서장·대표에게만 돌려준다.
 * - 기간 겹침·잔여 부족은 service 가 본다(DB 는 보지 않는다).
 */
export const leaveRequest = pgTable(
  "leave_request",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employee.id),
    leaveType: text("leave_type").$type<LeaveType>().notNull(),
    startOn: date("start_on", { mode: "string" }).notNull(),
    endOn: date("end_on", { mode: "string" }).notNull(),
    unit: text("unit").$type<LeaveUnit>().notNull().default("full"),
    days: days("days").notNull(),
    reason: text("reason"),
    status: text("status").$type<LeaveRequestStatus>().notNull().default("requested"),
    requestedBy: integer("requested_by")
      .notNull()
      .references(() => appUser.id),
    decidedBy: integer("decided_by").references(() => appUser.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decideNote: text("decide_note"),
    ...timestamps,
  },
  (t) => [
    check("leave_request_type_check", sql`${t.leaveType} in ('annual','paid','unpaid')`),
    check("leave_request_period_check", sql`${t.endOn} >= ${t.startOn}`),
    check("leave_request_unit_check", sql`${t.unit} in ('full','am','pm') and (${t.unit} = 'full' or ${t.endOn} = ${t.startOn})`),
    check(
      "leave_request_days_check",
      sql`${t.days} > 0 and ((${t.unit} = 'full' and ${t.days} = trunc(${t.days})) or (${t.unit} <> 'full' and ${t.days} = 0.5))`,
    ),
    check("leave_request_status_check", sql`${t.status} in ('requested','approved','rejected','cancelled')`),
    check(
      "leave_request_decided_check",
      sql`(${t.decidedBy} is null) = (${t.decidedAt} is null) and (${t.status} <> 'requested' or ${t.decidedBy} is null) and (${t.status} not in ('approved','rejected') or ${t.decidedBy} is not null)`,
    ),
    check("leave_request_decide_note_check", sql`${t.status} <> 'rejected' or btrim(coalesce(${t.decideNote}, '')) <> ''`),
    index("leave_request_employee_idx").on(t.employeeId, t.startOn),
    index("leave_request_status_idx").on(t.status, t.startOn),
  ],
);

/**
 * 연차 부여(수기). 자동 발생은 없다. 잔여는 저장하지 않고 부여와 승인된 annual 휴가에서 계산한다.
 * - kind: opening(도입 시점 잔여) · grant(부여) · adjust(조정). **음수는 adjust 만**, adjust 는 note(사유) 필수.
 * - granted_on ~ expires_on(둘 다 포함): 이 부여로 쓸 수 있는 기간. expires_on 이 null 이면 만료 없음.
 * - 수정은 없다. 잘못 넣은 행은 사유를 받아 지우고 `audit_log`에 남긴다.
 */
export const leaveGrant = pgTable(
  "leave_grant",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employee.id),
    kind: text("kind").$type<LeaveGrantKind>().notNull(),
    days: days("days").notNull(),
    grantedOn: date("granted_on", { mode: "string" }).notNull(),
    expiresOn: date("expires_on", { mode: "string" }),
    note: text("note"),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("leave_grant_kind_check", sql`${t.kind} in ('opening','grant','adjust')`),
    check("leave_grant_days_check", sql`${t.days} <> 0 and (${t.days} > 0 or ${t.kind} = 'adjust')`),
    check("leave_grant_expires_on_check", sql`${t.expiresOn} is null or ${t.expiresOn} > ${t.grantedOn}`),
    check("leave_grant_note_check", sql`${t.kind} <> 'adjust' or btrim(coalesce(${t.note}, '')) <> ''`),
    index("leave_grant_employee_idx").on(t.employeeId, t.grantedOn),
  ],
);
