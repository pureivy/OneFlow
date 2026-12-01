import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { appUser, department, employee, position, timestamps } from "./master";

/**
 * M2~M3 조직·업무.
 *
 * - 업무·정기업무·매뉴얼은 사람이 아니라 직무(position)에 붙는다. 담당자가 바뀌어도 행은 그대로다.
 * - 사람은 "누가 했는가"로만 기록한다(done_by_employee_id, directed_by_employee_id, authored_by_employee_id).
 * - 인수인계는 테이블이 따로 없다. `position_assignment` 의 handover_* 컬럼을 쓴다(master.ts).
 */

export const TASK_SOURCES = ["manual", "directive", "recurring"] as const;
/** manual = 본인이 직접 추가, directive = 업무지시, recurring = 정기업무 템플릿이 만든 것 */
export type TaskSource = (typeof TASK_SOURCES)[number];

export const TASK_STATUSES = ["todo", "done"] as const;
/** todo = 미완료, done = 완료. 지연은 저장하지 않는다(미완료이면서 due_on < asOf). */
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const RECURRING_FREQUENCIES = ["daily", "weekly", "monthly"] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];

export const PERIOD_PLAN_SCOPES = ["employee", "department"] as const;
export type PeriodPlanScope = (typeof PERIOD_PLAN_SCOPES)[number];

export const PERIOD_TYPES = ["week", "month"] as const;
export type PeriodType = (typeof PERIOD_TYPES)[number];

/** 업무분장 항목(직무가 맡는 일의 목록). */
export const positionDuty = pgTable(
  "position_duty",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    positionId: integer("position_id")
      .notNull()
      .references(() => position.id),
    title: text("title").notNull(),
    description: text("description"),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [index("position_duty_position_idx").on(t.positionId)],
);

/**
 * 매뉴얼. 직무 매뉴얼(position_id) 또는 부서 공통 매뉴얼(department_id) 중 정확히 하나다.
 * 본문은 manual_version 에 쌓인다. 현재 본문 = version_no 가 가장 큰 행(현재 버전을 가리키는 컬럼은 없다).
 */
export const manual = pgTable(
  "manual",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    positionId: integer("position_id").references(() => position.id),
    departmentId: integer("department_id").references(() => department.id),
    title: text("title").notNull(),
    category: text("category"),
    sortOrder: integer("sort_order").notNull().default(0),
    /** false = 보관(목록에서 숨김). 버전 이력은 남는다. */
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    check("manual_owner_check", sql`num_nonnulls(${t.positionId}, ${t.departmentId}) = 1`),
    index("manual_position_idx").on(t.positionId),
    index("manual_department_idx").on(t.departmentId),
  ],
);

/** 매뉴얼 버전(추가만 한다. 개정 = 새 version_no 행). */
export const manualVersion = pgTable(
  "manual_version",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    manualId: integer("manual_id")
      .notNull()
      .references(() => manual.id),
    /** 1부터 1씩 증가 */
    versionNo: integer("version_no").notNull(),
    content: text("content").notNull(),
    /** 개정 사유 */
    changeNote: text("change_note"),
    authoredByEmployeeId: integer("authored_by_employee_id").references(() => employee.id),
    createdBy: integer("created_by").references(() => appUser.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("manual_version_no_uq").on(t.manualId, t.versionNo),
    check("manual_version_no_check", sql`${t.versionNo} >= 1`),
  ],
);

/**
 * 정기업무 템플릿. `ensureDailyJobs(today)` 가 start_on ~ end_on 안에서 해당하는 날마다 task 를 만든다.
 * - daily: 매일(skip_weekends 가 true 면 토·일 제외)
 * - weekly: weekday 요일마다. 값은 lib/clock 의 dayOfWeek 와 같다(0=일 … 6=토)
 * - monthly: 매월 month_day 일. 그 달에 그 날이 없으면 말일
 */
export const recurringTaskTemplate = pgTable(
  "recurring_task_template",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    positionId: integer("position_id")
      .notNull()
      .references(() => position.id),
    title: text("title").notNull(),
    description: text("description"),
    /** 이 업무를 할 때 볼 매뉴얼 */
    manualId: integer("manual_id").references(() => manual.id),
    frequency: text("frequency").$type<RecurringFrequency>().notNull(),
    weekday: smallint("weekday"),
    monthDay: smallint("month_day"),
    skipWeekends: boolean("skip_weekends").notNull().default(false),
    startOn: date("start_on", { mode: "string" }).notNull(),
    endOn: date("end_on", { mode: "string" }),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("recurring_task_template_frequency_check", sql`${t.frequency} in ('daily','weekly','monthly')`),
    check(
      "recurring_task_template_weekday_check",
      sql`(${t.frequency} = 'weekly') = (${t.weekday} is not null) and (${t.weekday} is null or ${t.weekday} between 0 and 6)`,
    ),
    check(
      "recurring_task_template_month_day_check",
      sql`(${t.frequency} = 'monthly') = (${t.monthDay} is not null) and (${t.monthDay} is null or ${t.monthDay} between 1 and 31)`,
    ),
    check(
      "recurring_task_template_period_check",
      sql`${t.endOn} is null or ${t.endOn} >= ${t.startOn}`,
    ),
    index("recurring_task_template_position_idx").on(t.positionId),
  ],
);

/**
 * 업무 한 건. 항상 직무에 붙는다(사람을 골라 지시해도 그 사람의 직무로 저장).
 * - 정기업무: (recurring_template_id, period_date) 유니크로 같은 날 두 번 만들어지지 않는다.
 * - 업무지시: 지시 1건이 직무별 task N건으로 나뉘고 directive_group 이 같다.
 * - 완료: status = 'done' + done_at(+ done_by_employee_id). 되돌리면 셋 다 비운다.
 */
export const task = pgTable(
  "task",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    positionId: integer("position_id")
      .notNull()
      .references(() => position.id),
    title: text("title").notNull(),
    description: text("description"),
    source: text("source").$type<TaskSource>().notNull().default("manual"),
    /** 같은 업무지시에서 나온 task 묶음 */
    directiveGroup: uuid("directive_group"),
    /** 지시자(업무지시일 때) */
    directedByEmployeeId: integer("directed_by_employee_id").references(() => employee.id),
    recurringTemplateId: integer("recurring_template_id").references(() => recurringTaskTemplate.id),
    /** 정기업무의 기준일(그 날의 몫) */
    periodDate: date("period_date", { mode: "string" }),
    /** 기한 */
    dueOn: date("due_on", { mode: "string" }),
    status: text("status").$type<TaskStatus>().notNull().default("todo"),
    doneAt: timestamp("done_at", { withTimezone: true }),
    /** 완료자 */
    doneByEmployeeId: integer("done_by_employee_id").references(() => employee.id),
    /** 완료 메모 */
    resultNote: text("result_note"),
    /** 만든 계정. 정기업무가 자동으로 만든 행은 비어 있다. */
    createdBy: integer("created_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("task_source_check", sql`${t.source} in ('manual','directive','recurring')`),
    check("task_status_check", sql`${t.status} in ('todo','done')`),
    check("task_done_check", sql`(${t.status} = 'done') = (${t.doneAt} is not null)`),
    check("task_done_by_check", sql`${t.doneByEmployeeId} is null or ${t.status} = 'done'`),
    check(
      "task_recurring_check",
      sql`(${t.source} = 'recurring') = (${t.recurringTemplateId} is not null) and (${t.recurringTemplateId} is null or ${t.periodDate} is not null)`,
    ),
    check(
      "task_directive_check",
      sql`(${t.source} = 'directive') = (${t.directiveGroup} is not null)`,
    ),
    uniqueIndex("task_recurring_period_uq")
      .on(t.recurringTemplateId, t.periodDate)
      .where(sql`${t.recurringTemplateId} is not null`),
    index("task_position_status_idx").on(t.positionId, t.status),
    index("task_due_on_idx").on(t.dueOn),
    index("task_directive_group_idx").on(t.directiveGroup),
    index("task_done_by_idx").on(t.doneByEmployeeId),
  ],
);

/**
 * 업무일지(직원·날짜당 1건). 그날 한 일은 저장하지 않고 완료한 task 에서 읽는다.
 * is_highlight 가 true 면 부서장·대표 현황판의 "주요 업무보고"에 올라간다.
 */
export const dailyReport = pgTable(
  "daily_report",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employee.id),
    workDate: date("work_date", { mode: "string" }).notNull(),
    /** 업무 내용 메모(완료 업무 목록 외에 적을 것) */
    content: text("content"),
    /** 특이사항 */
    issuesText: text("issues_text"),
    /** 내일 계획 */
    tomorrowText: text("tomorrow_text"),
    isHighlight: boolean("is_highlight").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("daily_report_employee_date_uq").on(t.employeeId, t.workDate),
    index("daily_report_work_date_idx").on(t.workDate),
  ],
);

/**
 * 주간·월간 계획의 목표·실적 메모(`/tasks` 주·월 보기 상단). 범위는 직원 개인 또는 부서.
 * 실적 수치는 저장하지 않고 같은 기간의 task 완료 집계로 보여 준다.
 * period_start: 주간은 그 주 월요일, 월간은 그 달 1일.
 */
export const periodPlan = pgTable(
  "period_plan",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    scope: text("scope").$type<PeriodPlanScope>().notNull(),
    employeeId: integer("employee_id").references(() => employee.id),
    departmentId: integer("department_id").references(() => department.id),
    periodType: text("period_type").$type<PeriodType>().notNull(),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    /** 목표 메모 */
    goalsText: text("goals_text"),
    /** 실적 메모 */
    resultText: text("result_text"),
    updatedBy: integer("updated_by").references(() => appUser.id),
    ...timestamps,
  },
  (t) => [
    check("period_plan_scope_check", sql`${t.scope} in ('employee','department')`),
    check("period_plan_period_type_check", sql`${t.periodType} in ('week','month')`),
    check(
      "period_plan_owner_check",
      sql`(${t.scope} = 'employee' and ${t.employeeId} is not null and ${t.departmentId} is null) or (${t.scope} = 'department' and ${t.departmentId} is not null and ${t.employeeId} is null)`,
    ),
    check(
      "period_plan_period_start_check",
      sql`(${t.periodType} = 'week' and extract(isodow from ${t.periodStart}) = 1) or (${t.periodType} = 'month' and extract(day from ${t.periodStart}) = 1)`,
    ),
    uniqueIndex("period_plan_employee_uq")
      .on(t.employeeId, t.periodType, t.periodStart)
      .where(sql`${t.employeeId} is not null`),
    uniqueIndex("period_plan_department_uq")
      .on(t.departmentId, t.periodType, t.periodStart)
      .where(sql`${t.departmentId} is not null`),
  ],
);
