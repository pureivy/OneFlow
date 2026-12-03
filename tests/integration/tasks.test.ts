import { and, asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  appSetting,
  appUser,
  auditLog,
  dailyReport,
  employee,
  notification,
  periodPlan,
  position,
  positionAssignment,
  recurringTaskTemplate,
  task,
  type DepartmentFunction,
  type Role,
} from "@/db/schema";
import { ForbiddenError } from "@/lib/authz";
import { addDays } from "@/lib/clock";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { getTaskProgress, listHighlightReports, listVacantPositions } from "@/modules/dashboard/queries";
import { getNotificationSummary } from "@/modules/notification/queries";
import { markAllNotificationsRead, markNotificationRead } from "@/modules/notification/service";
import { listResponsibleByPosition, resolveResponsible } from "@/modules/org/position-queries";
import { confirmHandover } from "@/modules/org/position-service";
import type { WorkActor } from "@/modules/work/service";
import { completionRate, countTasks, getPeriodPlan, getTodayBoard, listDirectives, listRecurringTemplates, searchTasks, summarizeTaskCounts } from "@/modules/work/task-queries";
import {
  createDirective,
  createTask,
  DAILY_JOBS_KEY,
  deleteTask,
  ensureDailyJobs,
  saveDailyReport,
  savePeriodPlan,
  saveRecurringTemplate,
  setRecurringTemplateActive,
  setTaskDone,
} from "@/modules/work/task-service";
import { directiveSchema, recurringTemplateSchema } from "@/modules/work/task-validators";
import { createTestUser, resetData, testDb, testPasswordHash } from "../helpers/db";

/**
 * M3 일일업무: 정기업무 생성(ensureDailyJobs), 업무 완료·삭제, 업무지시와 알림, 공석 승계, 업무일지, 주간·월간 메모, 현황판 완료율.
 * 날짜는 모두 인자로 넘긴다(주입 시계와 같은 값. 시작 = 2026-12-01 화요일).
 */
const TODAY = "2026-12-01";
const at = (date: string, time = "09:00:00") => new Date(`${date}T${time}+09:00`);
const NOW = at(TODAY);

function tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return testDb().transaction(fn);
}

async function expectError(promise: Promise<unknown>, type: typeof UserError | typeof ForbiddenError, message: string | RegExp): Promise<void> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `${type.name} 가 나야 합니다`).toBeInstanceOf(type);
  expect((error as Error).message).toMatch(message);
}

type Person = { actor: WorkActor & { id: number }; userId: number; employeeId: number; departmentId: number | null };

/** 새 부서 + 직원 + 계정 */
async function person(role: Role, fn: DepartmentFunction | null, isAdmin = false): Promise<Person> {
  const created = await createTestUser({ role, departmentFunction: fn, isAdmin });
  return {
    userId: created.userId,
    employeeId: created.employeeId!,
    departmentId: created.departmentId,
    actor: { id: created.userId, role, isAdmin, departmentFunction: fn, departmentId: created.departmentId, employeeId: created.employeeId },
  };
}

let seq = 0;
/** 이미 있는 부서에 직원을 더한다. role 이 null 이면 계정 없는 직원. */
async function member(departmentId: number, role: Role | null = "staff", options: { isActive?: boolean } = {}): Promise<Person> {
  const db = testDb();
  const no = `K${String(++seq).padStart(4, "0")}`;
  const [e] = await db.insert(employee).values({ employeeNo: no, name: `[테스트] 구성원 ${no}`, departmentId }).returning({ id: employee.id });
  let userId = 0;
  if (role) {
    const [u] = await db
      .insert(appUser)
      .values({ loginId: no, employeeId: e.id, passwordHash: await testPasswordHash(), role, mustChangePassword: false, isActive: options.isActive ?? true })
      .returning({ id: appUser.id });
    userId = u.id;
  }
  return { userId, employeeId: e.id, departmentId, actor: { id: userId, role: role ?? "staff", isAdmin: false, departmentFunction: "production", departmentId, employeeId: e.id } };
}

async function mkPosition(departmentId: number, options: { isHead?: boolean; holder?: number; isActive?: boolean } = {}): Promise<number> {
  const db = testDb();
  const code = `TP-${++seq}`;
  const [p] = await db
    .insert(position)
    .values({ code, departmentId, name: `[테스트] 직무 ${code}`, isHead: options.isHead ?? false, isActive: options.isActive ?? true })
    .returning({ id: position.id });
  if (options.holder !== undefined) {
    await db.insert(positionAssignment).values({ positionId: p.id, employeeId: options.holder, startedOn: "2026-11-01" });
  }
  return p.id;
}

/** 검증용 업무를 직접 넣는다(service 를 거치지 않고 상태·날짜를 마음대로 만든다). */
async function rawTask(positionId: number, values: { dueOn: string | null; doneAt?: Date; title?: string }): Promise<number> {
  const [row] = await testDb()
    .insert(task)
    .values({
      positionId,
      title: values.title ?? `[테스트] 업무 ${++seq}`,
      dueOn: values.dueOn,
      status: values.doneAt ? "done" : "todo",
      doneAt: values.doneAt ?? null,
    })
    .returning({ id: task.id });
  return row.id;
}

async function taskDates(templateId: number): Promise<string[]> {
  const rows = await testDb()
    .select({ periodDate: task.periodDate, dueOn: task.dueOn })
    .from(task)
    .where(eq(task.recurringTemplateId, templateId))
    .orderBy(asc(task.periodDate));
  for (const r of rows) expect(r.dueOn, "정기업무의 기한은 기준일이다").toBe(r.periodDate);
  return rows.map((r) => r.periodDate!);
}

async function duplicateRecurring(): Promise<number> {
  const rows = await testDb().execute(
    sql`select recurring_template_id, period_date from task where recurring_template_id is not null group by 1, 2 having count(*) > 1`,
  );
  return rows.rows.length;
}

async function audits(entityTable: string, entityId: number) {
  return testDb()
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityTable, entityTable), eq(auditLog.entityId, String(entityId))))
    .orderBy(asc(auditLog.id));
}

function templateInput(positionId: number, fields: Record<string, string>) {
  return recurringTemplateSchema.parse({ positionId: String(positionId), ...fields });
}

beforeEach(async () => {
  await resetData();
});

describe("정기업무: ensureDailyJobs", () => {
  it("2026-12-01 ~ 12-31 진행: 매일 31건, 매주 화요일 5건, 매월 1건. 건너뛴 날도 채우고 다시 돌려도 중복이 없다", async () => {
    const ceo = await person("ceo", null);
    const head = await person("manager", "production");
    const positionId = await mkPosition(head.departmentId!, { holder: head.employeeId });
    const daily = await tx((t) =>
      saveRecurringTemplate(t, { actor: ceo.actor, input: templateInput(positionId, { title: "[테스트] 매일", frequency: "daily" }), today: TODAY, now: NOW }),
    );
    const weekly = await tx((t) =>
      saveRecurringTemplate(t, { actor: ceo.actor, input: templateInput(positionId, { title: "[테스트] 매주 화요일", frequency: "weekly", weekday: "2" }), today: TODAY, now: NOW }),
    );
    const monthly = await tx((t) =>
      saveRecurringTemplate(t, { actor: ceo.actor, input: templateInput(positionId, { title: "[테스트] 매월 1일", frequency: "monthly", monthDay: "1" }), today: TODAY, now: NOW }),
    );
    // 저장한 자리에서 오늘분이 바로 생긴다(12-01 은 화요일이자 1일).
    expect(await taskDates(daily)).toEqual([TODAY]);
    expect(await taskDates(weekly)).toEqual([TODAY]);
    expect(await taskDates(monthly)).toEqual([TODAY]);

    // 아무도 접속하지 않은 날(주말 12-05~06, 연휴 12-24~27)은 부르지 않는다. 다음 접속일에 빠진 날이 채워져야 한다.
    const skipped = new Set(["2026-12-05", "2026-12-06", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]);
    let createdTotal = 0;
    for (let day = TODAY; day <= "2026-12-31"; day = addDays(day, 1)) {
      if (skipped.has(day)) continue;
      const first = await ensureDailyJobs(testDb(), day, at(day));
      createdTotal += first.created;
      // 같은 날 다시(화면을 열 때마다 불린다): 표식을 보고 바로 끝난다.
      expect(await ensureDailyJobs(testDb(), day, at(day, "15:00:00")), day).toEqual({ created: 0, ran: false });
    }
    const dailyDates = await taskDates(daily);
    expect(dailyDates).toHaveLength(31);
    expect(dailyDates[0]).toBe("2026-12-01");
    expect(dailyDates.at(-1)).toBe("2026-12-31");
    expect(dailyDates).toContain("2026-12-06");
    expect(dailyDates).toContain("2026-12-25");
    expect(await taskDates(weekly)).toEqual(["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22", "2026-12-29"]);
    expect(await taskDates(monthly)).toEqual(["2026-12-01"]);
    // 저장 때 만든 3건을 뺀 나머지를 ensureDailyJobs 가 만들었다.
    expect(createdTotal).toBe(31 + 5 + 1 - 3);
    const [marker] = await testDb().select().from(appSetting).where(eq(appSetting.key, DAILY_JOBS_KEY));
    expect(marker.value).toBe("2026-12-31");

    // 표식을 지우고 처음부터 다시 돌려도(= 유니크 키만으로) 한 건도 더 생기지 않는다.
    await testDb().delete(appSetting).where(eq(appSetting.key, DAILY_JOBS_KEY));
    expect(await ensureDailyJobs(testDb(), "2026-12-31", at("2026-12-31"))).toEqual({ created: 0, ran: true });
    expect(await testDb().select().from(task)).toHaveLength(37);
    expect(await duplicateRecurring()).toBe(0);

    // 시계가 뒤로 가도(E2E) 아무것도 하지 않는다.
    expect(await ensureDailyJobs(testDb(), "2026-12-10", at("2026-12-10"))).toEqual({ created: 0, ran: false });
    // 정기업무가 만든 행은 만든 계정이 없고 직무에 붙는다.
    const [sample] = await testDb().select().from(task).where(eq(task.recurringTemplateId, daily)).limit(1);
    expect(sample).toMatchObject({ source: "recurring", createdBy: null, positionId, status: "todo", title: "[테스트] 매일" });
  });

  it("동시에 여러 요청이 불러도 한 벌만 생긴다", async () => {
    const head = await person("manager", "production");
    const positionId = await mkPosition(head.departmentId!, { holder: head.employeeId });
    await testDb()
      .insert(recurringTaskTemplate)
      .values([
        { positionId, title: "[테스트] 매일", frequency: "daily", startOn: TODAY },
        { positionId, title: "[테스트] 매주", frequency: "weekly", weekday: 2, startOn: TODAY },
        { positionId, title: "[테스트] 매월", frequency: "monthly", monthDay: 1, startOn: TODAY },
      ]);
    const results = await Promise.all(Array.from({ length: 8 }, () => ensureDailyJobs(testDb(), "2026-12-31", at("2026-12-31"))));
    expect(results.reduce((sum, r) => sum + r.created, 0)).toBe(37);
    expect(results.filter((r) => r.created > 0)).toHaveLength(1);
    expect(await testDb().select().from(task)).toHaveLength(37);
    expect(await duplicateRecurring()).toBe(0);
  });

  it("유니크 (템플릿, 기준일)이 DB 에서 중복을 막는다(lock·표식과 무관하게)", async () => {
    const head = await person("manager", "production");
    const positionId = await mkPosition(head.departmentId!, { holder: head.employeeId });
    const [template] = await testDb().insert(recurringTaskTemplate).values({ positionId, title: "[테스트] 매일", frequency: "daily", startOn: TODAY }).returning();
    const row = { positionId, title: "x", source: "recurring" as const, recurringTemplateId: template.id, periodDate: TODAY, dueOn: TODAY };
    await testDb().insert(task).values(row);
    await expect(testDb().insert(task).values(row)).rejects.toThrow();
    expect(await ensureDailyJobs(testDb(), TODAY, NOW)).toEqual({ created: 0, ran: true });
    expect(await taskDates(template.id)).toEqual([TODAY]);
  });

  it("매월 31일 템플릿은 그 날이 없는 달에 말일로 생긴다(2월 28일, 4월 30일). 종료일 뒤에는 생기지 않는다", async () => {
    const ceo = await person("ceo", null);
    const head = await person("manager", "production");
    const positionId = await mkPosition(head.departmentId!, { holder: head.employeeId });
    const id = await tx((t) =>
      saveRecurringTemplate(t, {
        actor: ceo.actor,
        input: templateInput(positionId, { title: "[테스트] 월말 마감", frequency: "monthly", monthDay: "31", startOn: "2027-01-01", endOn: "2027-04-30" }),
        today: "2027-01-01",
        now: at("2027-01-01"),
      }),
    );
    await ensureDailyJobs(testDb(), "2027-06-30", at("2027-06-30"));
    expect(await taskDates(id)).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
  });

  it("사용 중지한 템플릿·사용 중지한 직무·시작 전 템플릿은 만들지 않고, 다시 켜면 그날부터 생긴다(꺼져 있던 날은 채우지 않는다)", async () => {
    const ceo = await person("ceo", null);
    const head = await person("manager", "production");
    const positionId = await mkPosition(head.departmentId!, { holder: head.employeeId });
    const closed = await mkPosition(head.departmentId!, { isActive: false });
    const mk = (pos: number, title: string, startOn = TODAY) =>
      testDb().insert(recurringTaskTemplate).values({ positionId: pos, title, frequency: "daily", startOn }).returning({ id: recurringTaskTemplate.id });
    const [paused] = await mk(positionId, "[테스트] 멈춤");
    const [onClosed] = await mk(closed, "[테스트] 사용 중지 직무");
    const [future] = await mk(positionId, "[테스트] 다음 주 시작", "2026-12-08");

    await tx((t) => setRecurringTemplateActive(t, { actor: ceo.actor, id: paused.id, isActive: false, today: TODAY, now: NOW }));
    await ensureDailyJobs(testDb(), "2026-12-03", at("2026-12-03"));
    expect(await taskDates(paused.id)).toEqual([]);
    expect(await taskDates(onClosed.id)).toEqual([]);
    expect(await taskDates(future.id)).toEqual([]);

    await tx((t) => setRecurringTemplateActive(t, { actor: ceo.actor, id: paused.id, isActive: true, today: "2026-12-03", now: at("2026-12-03") }));
    expect(await taskDates(paused.id)).toEqual(["2026-12-03"]);
    await ensureDailyJobs(testDb(), "2026-12-09", at("2026-12-09"));
    expect(await taskDates(paused.id)).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]);
    expect(await taskDates(future.id)).toEqual(["2026-12-08", "2026-12-09"]);
    expect(await taskDates(onClosed.id)).toEqual([]);
    expect((await audits("recurring_task_template", paused.id)).map((a) => a.action)).toEqual(["status", "status"]);
  });

  it("템플릿 저장 규칙: 부서장은 자기 부서 직무만, 직원은 불가, 지난 시작일 거부, 주기에 맞는 값만 저장한다", async () => {
    const head = await person("manager", "production");
    const otherHead = await person("manager", "sales");
    const staff = await member(head.departmentId!);
    const positionId = await mkPosition(head.departmentId!, { holder: staff.employeeId });
    const input = templateInput(positionId, { title: "[테스트] 주간 점검", frequency: "weekly", weekday: "5", monthDay: "9", skipWeekends: "on" });
    expect(input).toMatchObject({ weekday: 5, monthDay: null, skipWeekends: false });
    expect(recurringTemplateSchema.safeParse({ positionId: "1", title: "x", frequency: "weekly" }).success).toBe(false);
    expect(recurringTemplateSchema.safeParse({ positionId: "1", title: "x", frequency: "monthly", monthDay: "32" }).success).toBe(false);

    await expectError(tx((t) => saveRecurringTemplate(t, { actor: staff.actor, input, today: TODAY, now: NOW })), ForbiddenError, /권한/);
    await expectError(tx((t) => saveRecurringTemplate(t, { actor: otherHead.actor, input, today: TODAY, now: NOW })), ForbiddenError, /자기 부서/);
    await expectError(
      tx((t) => saveRecurringTemplate(t, { actor: head.actor, input: { ...input, startOn: "2026-11-30" }, today: TODAY, now: NOW })),
      UserError,
      /시작일은 오늘 이후/,
    );
    const id = await tx((t) => saveRecurringTemplate(t, { actor: head.actor, input, today: TODAY, now: NOW }));
    // 12-01 은 화요일이라 금요일 템플릿의 오늘분은 없다.
    expect(await taskDates(id)).toEqual([]);
    // 화요일로 바꾸면 저장한 자리에서 오늘분이 생긴다. 시작일은 바뀌지 않는다.
    await tx((t) =>
      saveRecurringTemplate(t, {
        actor: head.actor,
        input: { ...templateInput(positionId, { title: "[테스트] 주간 점검(화)", frequency: "weekly", weekday: "2", startOn: "2027-01-01" }), id },
        today: TODAY,
        now: NOW,
      }),
    );
    expect(await taskDates(id)).toEqual([TODAY]);
    const [row] = await listRecurringTemplates(positionId, {}, testDb());
    expect(row).toMatchObject({ title: "[테스트] 주간 점검(화)", weekday: 2, startOn: TODAY, isActive: true });
    expect((await audits("recurring_task_template", id)).map((a) => a.action)).toEqual(["create", "update"]);
  });
});

describe("업무: 추가·완료·삭제", () => {
  it("직접 추가는 기한이 오늘이고, 완료·완료 취소가 기록되며 같은 상태로 두 번 눌러도 한 번만 바뀐다", async () => {
    const head = await person("manager", "production");
    const staff = await member(head.departmentId!);
    const positionId = await mkPosition(head.departmentId!, { holder: staff.employeeId });
    const id = await tx((t) => createTask(t, { actor: staff.actor, input: { positionId, title: "[테스트] 할 일", description: null, dueOn: null }, today: TODAY, now: NOW }));
    const [created] = await testDb().select().from(task).where(eq(task.id, id));
    expect(created).toMatchObject({ source: "manual", status: "todo", dueOn: TODAY, createdBy: staff.userId, positionId });

    const doneAt = at(TODAY, "10:00:00");
    expect(await tx((t) => setTaskDone(t, { actor: staff.actor, taskId: id, done: true, today: TODAY, now: doneAt }))).toEqual({ changed: true });
    expect(await tx((t) => setTaskDone(t, { actor: staff.actor, taskId: id, done: true, today: TODAY, now: at(TODAY, "11:00:00") }))).toEqual({ changed: false });
    const [done] = await testDb().select().from(task).where(eq(task.id, id));
    expect(done).toMatchObject({ status: "done", doneByEmployeeId: staff.employeeId });
    expect(done.doneAt?.toISOString()).toBe(doneAt.toISOString());

    await tx((t) => setTaskDone(t, { actor: staff.actor, taskId: id, done: false, today: TODAY, now: at(TODAY, "12:00:00") }));
    const [undone] = await testDb().select().from(task).where(eq(task.id, id));
    expect(undone).toMatchObject({ status: "todo", doneAt: null, doneByEmployeeId: null });
    expect((await audits("task", id)).map((a) => a.action)).toEqual(["create", "status", "status"]);
  });

  it("남의 직무의 업무는 추가·완료·삭제할 수 없다. 그 부서의 부서장과 대표는 할 수 있다", async () => {
    const ceo = await person("ceo", null);
    const head = await person("manager", "production");
    const otherHead = await person("manager", "sales");
    const owner = await member(head.departmentId!);
    const colleague = await member(head.departmentId!);
    const positionId = await mkPosition(head.departmentId!, { holder: owner.employeeId });
    await mkPosition(head.departmentId!, { holder: colleague.employeeId });
    const id = await rawTask(positionId, { dueOn: TODAY });

    for (const outsider of [colleague, otherHead]) {
      await expectError(tx((t) => setTaskDone(t, { actor: outsider.actor, taskId: id, done: true, today: TODAY, now: NOW })), ForbiddenError, /내가 맡은 직무/);
      await expectError(
        tx((t) => createTask(t, { actor: outsider.actor, input: { positionId, title: "x", description: null, dueOn: null }, today: TODAY, now: NOW })),
        ForbiddenError,
        /내가 맡은 직무/,
      );
      await expectError(tx((t) => deleteTask(t, { actor: outsider.actor, taskId: id, today: TODAY })), ForbiddenError, /내가 맡은 직무/);
    }
    const [untouched] = await testDb().select().from(task).where(eq(task.id, id));
    expect(untouched.status).toBe("todo");

    expect(await tx((t) => setTaskDone(t, { actor: head.actor, taskId: id, done: true, today: TODAY, now: NOW }))).toEqual({ changed: true });
    expect(await tx((t) => setTaskDone(t, { actor: ceo.actor, taskId: id, done: false, today: TODAY, now: NOW }))).toEqual({ changed: true });
    await tx((t) => deleteTask(t, { actor: owner.actor, taskId: id, today: TODAY }));
    expect(await testDb().select().from(task).where(eq(task.id, id))).toHaveLength(0);
    const log = await audits("task", id);
    expect(log.at(-1)).toMatchObject({ action: "delete" });
    expect((log.at(-1)!.before as { id: number }).id).toBe(id);
  });

  it("정기업무는 지울 수 없고, 업무지시는 지시한 사람·대표만 지울 수 있다", async () => {
    const ceo = await person("ceo", null);
    const head = await person("manager", "production");
    const staff = await member(head.departmentId!);
    const positionId = await mkPosition(head.departmentId!, { holder: staff.employeeId });
    const templateId = await tx((t) =>
      saveRecurringTemplate(t, { actor: head.actor, input: templateInput(positionId, { title: "[테스트] 매일", frequency: "daily" }), today: TODAY, now: NOW }),
    );
    const [recurring] = await testDb().select().from(task).where(eq(task.recurringTemplateId, templateId));
    await expectError(tx((t) => deleteTask(t, { actor: staff.actor, taskId: recurring.id, today: TODAY })), UserError, /정기업무는 지울 수 없습니다/);

    const directive = await tx((t) =>
      createDirective(t, { actor: head.actor, input: { title: "[테스트] 지시", description: null, dueOn: null, positionIds: [positionId] }, today: TODAY, now: NOW }),
    );
    await expectError(tx((t) => deleteTask(t, { actor: staff.actor, taskId: directive.taskIds[0], today: TODAY })), ForbiddenError, /지시한 사람만/);
    await tx((t) => deleteTask(t, { actor: head.actor, taskId: directive.taskIds[0], today: TODAY }));
    const second = await tx((t) =>
      createDirective(t, { actor: head.actor, input: { title: "[테스트] 지시 2", description: null, dueOn: null, positionIds: [positionId] }, today: TODAY, now: NOW }),
    );
    await tx((t) => deleteTask(t, { actor: ceo.actor, taskId: second.taskIds[0], today: TODAY }));
    expect(await testDb().select().from(task).where(eq(task.source, "directive"))).toHaveLength(0);
  });

  it("/today: 이월(기한 지난 미완료)·오늘 완료한 것·예정을 나눠 보여 주고, 어제 완료한 것과 남의 직무는 빼고, 업무지시가 맨 위다", async () => {
    const head = await person("manager", "production");
    const staff = await member(head.departmentId!);
    const colleague = await member(head.departmentId!);
    const positionId = await mkPosition(head.departmentId!, { holder: staff.employeeId });
    const otherPosition = await mkPosition(head.departmentId!, { holder: colleague.employeeId });
    const carried = await rawTask(positionId, { dueOn: "2026-11-30", title: "[테스트] 어제 못 한 일" });
    const todayTask = await rawTask(positionId, { dueOn: TODAY, title: "[테스트] 오늘 할 일" });
    const doneToday = await rawTask(positionId, { dueOn: "2026-11-30", doneAt: at(TODAY, "00:30:00"), title: "[테스트] 오늘 새벽에 끝낸 이월" });
    await rawTask(positionId, { dueOn: "2026-11-30", doneAt: at("2026-11-30", "23:30:00"), title: "[테스트] 어제 끝낸 일" });
    const upcoming = await rawTask(positionId, { dueOn: "2026-12-03", title: "[테스트] 모레 할 일" });
    await rawTask(otherPosition, { dueOn: TODAY, title: "[테스트] 동료의 일" });
    const directive = await tx((t) =>
      createDirective(t, { actor: head.actor, input: { title: "[테스트] 지시받은 일", description: null, dueOn: null, positionIds: [positionId] }, today: TODAY, now: NOW }),
    );

    const board = await getTodayBoard(staff.employeeId, TODAY, testDb());
    expect(board.positions.map((p) => [p.positionId, p.via])).toEqual([[positionId, "holder"]]);
    expect(board.todo.map((r) => r.id)).toEqual([directive.taskIds[0], carried, todayTask]);
    expect(board.todo.map((r) => r.overdue)).toEqual([false, true, false]);
    expect(board.todo[0]).toMatchObject({ source: "directive", directedByEmployeeId: head.employeeId });
    expect(board.done.map((r) => r.id)).toEqual([doneToday]);
    expect(board.upcoming.map((r) => r.id)).toEqual([upcoming]);
    // 직무가 없는 사람은 빈 화면이다.
    const idle = await member(head.departmentId!);
    expect(await getTodayBoard(idle.employeeId, TODAY, testDb())).toEqual({ positions: [], todo: [], done: [], upcoming: [] });
  });
});

describe("공석 직무의 승계", () => {
  it("공석 직무의 업무가 부서장에게 보이고 부서장이 완료할 수 있다. 부서장도 없으면 대표에게 보인다", async () => {
    const ceo = await person("ceo", null);
    const head = await person("manager", "production");
    const staff = await member(head.departmentId!);
    const headPosition = await mkPosition(head.departmentId!, { isHead: true, holder: head.employeeId });
    const vacant = await mkPosition(head.departmentId!);
    const held = await mkPosition(head.departmentId!, { holder: staff.employeeId });
    const vacantTask = await rawTask(vacant, { dueOn: TODAY, title: "[테스트] 공석 직무의 일" });
    await rawTask(held, { dueOn: TODAY, title: "[테스트] 담당자가 있는 일" });

    expect(await resolveResponsible(vacant, TODAY, testDb())).toMatchObject({ employeeId: head.employeeId, via: "head" });
    const headBoard = await getTodayBoard(head.employeeId, TODAY, testDb());
    expect(headBoard.positions.map((p) => [p.positionId, p.via])).toEqual([
      [headPosition, "holder"],
      [vacant, "head"],
    ]);
    expect(headBoard.todo.map((r) => r.id)).toEqual([vacantTask]);
    // 같은 부서 직원에게는 보이지 않고, 직원은 완료할 수도 없다.
    expect((await getTodayBoard(staff.employeeId, TODAY, testDb())).todo.map((r) => r.title)).toEqual(["[테스트] 담당자가 있는 일"]);
    await expectError(tx((t) => setTaskDone(t, { actor: staff.actor, taskId: vacantTask, done: true, today: TODAY, now: NOW })), ForbiddenError, /내가 맡은 직무/);
    expect((await getTodayBoard(ceo.employeeId, TODAY, testDb())).todo).toEqual([]);

    await tx((t) => setTaskDone(t, { actor: head.actor, taskId: vacantTask, done: true, today: TODAY, now: NOW }));
    const [done] = await testDb().select().from(task).where(eq(task.id, vacantTask));
    expect(done).toMatchObject({ status: "done", doneByEmployeeId: head.employeeId });

    // 현황판의 "담당자 없는 직무"
    expect(await listVacantPositions(TODAY, { kind: "all" }, testDb())).toEqual([
      expect.objectContaining({ positionId: vacant, via: "head", coveredBy: expect.stringContaining("[테스트]") }),
    ]);
    expect(await listVacantPositions(TODAY, { kind: "employee", employeeId: staff.employeeId }, testDb())).toEqual([]);

    // 부서장 직무까지 비면 대표에게 간다.
    await testDb().update(positionAssignment).set({ endedOn: TODAY }).where(eq(positionAssignment.positionId, headPosition));
    const another = await rawTask(vacant, { dueOn: TODAY, title: "[테스트] 부서장도 없는 날의 일" });
    const ceoBoard = await getTodayBoard(ceo.employeeId, TODAY, testDb());
    expect(ceoBoard.positions.map((p) => p.via)).toEqual(["ceo", "ceo"]);
    expect(ceoBoard.todo.map((r) => r.id)).toEqual([another]);
    // 한 번에 구한 책임자 표가 직무별 조회(resolveResponsible)와 같다.
    for (const p of await listResponsibleByPosition(TODAY, testDb())) {
      expect(p.responsible, p.positionName).toEqual(await resolveResponsible(p.positionId, TODAY, testDb()));
    }
  });
});

describe("업무지시와 알림", () => {
  it("여러 직무에 한 번에 지시하면 직무마다 업무가 생기고, 그날의 책임자 계정에 알림이 1건씩 생긴다", async () => {
    const ceo = await person("ceo", null);
    const head = await person("manager", "production");
    const a = await member(head.departmentId!);
    const noAccount = await member(head.departmentId!, null);
    const disabled = await member(head.departmentId!, "staff", { isActive: false });
    await mkPosition(head.departmentId!, { isHead: true, holder: head.employeeId });
    const pA1 = await mkPosition(head.departmentId!, { holder: a.employeeId });
    const pA2 = await mkPosition(head.departmentId!, { holder: a.employeeId });
    const pVacant = await mkPosition(head.departmentId!);
    const pNoAccount = await mkPosition(head.departmentId!, { holder: noAccount.employeeId });
    const pDisabled = await mkPosition(head.departmentId!, { holder: disabled.employeeId });

    const input = directiveSchema.parse({ title: " [테스트] 월말 재고 실사 ", description: "", dueOn: "2026-12-03", positionIds: [String(pA1), String(pA2), String(pVacant), String(pNoAccount), String(pDisabled), String(pA1)] });
    expect(input.title).toBe("[테스트] 월말 재고 실사");
    const result = await tx((t) => createDirective(t, { actor: ceo.actor, input, today: TODAY, now: NOW }));
    expect(result.taskIds).toHaveLength(5);
    const tasks = await testDb().select().from(task).orderBy(asc(task.id));
    expect(tasks.map((r) => r.positionId).sort((x, y) => x - y)).toEqual([pA1, pA2, pVacant, pNoAccount, pDisabled].sort((x, y) => x - y));
    for (const row of tasks) {
      expect(row).toMatchObject({ source: "directive", directiveGroup: result.directiveGroup, directedByEmployeeId: ceo.employeeId, dueOn: "2026-12-03", status: "todo", createdBy: ceo.userId });
      expect((await audits("task", row.id)).map((x) => x.action)).toEqual(["create"]);
    }

    // 알림: A(직무 2개 → 1건), 공석 직무의 부서장. 계정 없는 사람·꺼진 계정은 없다.
    const notes = await testDb().select().from(notification).orderBy(asc(notification.recipientUserId));
    expect(result.notified).toBe(2);
    expect(notes.map((n) => n.recipientUserId).sort((x, y) => x - y)).toEqual([head.userId, a.userId].sort((x, y) => x - y));
    for (const n of notes) {
      expect(n).toMatchObject({ kind: "task_directive", title: "업무지시: [테스트] 월말 재고 실사", link: "/today", readAt: null });
      expect(n.body).toContain("기한 2026-12-03");
    }
    const forA = notes.find((n) => n.recipientUserId === a.userId)!;
    expect(forA.body).toContain(`[테스트] 직무 TP-`);
    expect(forA.body!.split(", ")).toHaveLength(2);

    // 받은 사람의 /today 에 지시가 맨 위로, 지시한 사람의 "지시한 업무"에 진행이 보인다.
    expect((await getTodayBoard(a.employeeId, TODAY, testDb())).upcoming.map((r) => r.source)).toEqual(["directive", "directive"]);
    await tx((t) => setTaskDone(t, { actor: a.actor, taskId: tasks.find((r) => r.positionId === pA1)!.id, done: true, today: TODAY, now: NOW }));
    const [group] = await listDirectives(ceo.employeeId, TODAY, testDb());
    expect(group).toMatchObject({ directiveGroup: result.directiveGroup, title: "[테스트] 월말 재고 실사", total: 5, done: 1, dueOn: "2026-12-03" });
    expect(group.targets.find((x) => x.positionId === pVacant)).toMatchObject({ status: "todo", responsibleName: expect.stringContaining("[테스트] 직원") });
    expect(group.targets.find((x) => x.positionId === pA1)).toMatchObject({ status: "done" });
    expect(await listDirectives(head.employeeId, TODAY, testDb())).toEqual([]);

    // 읽음 처리는 자기 알림만 바꾼다.
    const summary = await getNotificationSummary(a.userId, 10, testDb());
    expect(summary).toMatchObject({ unread: 1 });
    expect(await tx((t) => markNotificationRead(t, { userId: head.userId, id: forA.id, now: NOW }))).toBe(false);
    expect((await getNotificationSummary(a.userId, 10, testDb())).unread).toBe(1);
    expect(await tx((t) => markNotificationRead(t, { userId: a.userId, id: forA.id, now: NOW }))).toBe(true);
    expect((await getNotificationSummary(a.userId, 10, testDb())).unread).toBe(0);
    expect(await tx((t) => markAllNotificationsRead(t, { userId: head.userId, now: NOW }))).toBe(1);
    expect((await getNotificationSummary(head.userId, 10, testDb())).items[0].readAt).not.toBeNull();
  });

  it("직원은 지시할 수 없고, 자기에게 한 지시는 알림을 만들지 않으며, 지난 기한·없는 직무·사용 중지 직무는 거부한다", async () => {
    const head = await person("manager", "production");
    const staff = await member(head.departmentId!);
    const headPosition = await mkPosition(head.departmentId!, { isHead: true, holder: head.employeeId });
    const positionId = await mkPosition(head.departmentId!, { holder: staff.employeeId });
    const closed = await mkPosition(head.departmentId!, { isActive: false });
    const base = { title: "[테스트] 지시", description: null, dueOn: null };

    await expectError(tx((t) => createDirective(t, { actor: staff.actor, input: { ...base, positionIds: [positionId] }, today: TODAY, now: NOW })), ForbiddenError, /권한/);
    await expectError(
      tx((t) => createDirective(t, { actor: head.actor, input: { ...base, dueOn: "2026-11-30", positionIds: [positionId] }, today: TODAY, now: NOW })),
      UserError,
      /기한은 오늘 이후/,
    );
    await expectError(tx((t) => createDirective(t, { actor: head.actor, input: { ...base, positionIds: [positionId, 999_999] }, today: TODAY, now: NOW })), UserError, /찾을 수 없습니다/);
    await expectError(tx((t) => createDirective(t, { actor: head.actor, input: { ...base, positionIds: [closed] }, today: TODAY, now: NOW })), UserError, /사용 중지된 직무/);
    expect(directiveSchema.safeParse({ title: "x", positionIds: [] }).success).toBe(false);
    expect(await testDb().select().from(task)).toHaveLength(0);

    const self = await tx((t) => createDirective(t, { actor: head.actor, input: { ...base, positionIds: [headPosition] }, today: TODAY, now: NOW }));
    expect(self.notified).toBe(0);
    expect(await testDb().select().from(notification)).toHaveLength(0);
    const [row] = await testDb().select().from(task);
    expect(row.dueOn).toBe(TODAY);
  });
});

describe("업무일지와 주간·월간 메모", () => {
  it("업무일지는 직원·날짜당 1건으로 저장되고, 주요 보고로 올린 것만 범위에 맞게 현황판에 나온다", async () => {
    const head = await person("manager", "production");
    const otherHead = await person("manager", "sales");
    const staff = await member(head.departmentId!);
    const empty = { content: null, issuesText: null, tomorrowText: null, isHighlight: false };
    await expectError(tx((t) => saveDailyReport(t, { actor: staff.actor, input: empty, workDate: TODAY, now: NOW })), UserError, /하나는 적어 주세요/);

    const id = await tx((t) => saveDailyReport(t, { actor: staff.actor, input: { ...empty, issuesText: "[테스트] 설비 소음" }, workDate: TODAY, now: NOW }));
    expect(await listHighlightReports(TODAY, { kind: "all" }, 7, testDb())).toEqual([]);
    const again = await tx((t) =>
      saveDailyReport(t, { actor: staff.actor, input: { ...empty, issuesText: "[테스트] 설비 소음 — 점검 요청", tomorrowText: "[테스트] 재점검", isHighlight: true }, workDate: TODAY, now: NOW }),
    );
    expect(again).toBe(id);
    expect(await testDb().select().from(dailyReport)).toHaveLength(1);
    expect((await audits("daily_report", id)).map((a) => a.action)).toEqual(["create", "update"]);
    await tx((t) => saveDailyReport(t, { actor: otherHead.actor, input: { ...empty, issuesText: "[테스트] 다른 부서 보고", isHighlight: true }, workDate: "2026-11-20", now: NOW }));

    const all = await listHighlightReports(TODAY, { kind: "all" }, 7, testDb());
    expect(all.map((r) => r.issuesText)).toEqual(["[테스트] 설비 소음 — 점검 요청"]); // 11-20 은 최근 7일 밖
    expect((await listHighlightReports(TODAY, { kind: "all" }, 30, testDb())).map((r) => r.workDate)).toEqual([TODAY, "2026-11-20"]);
    expect(await listHighlightReports(TODAY, { kind: "department", departmentId: head.departmentId! }, 30, testDb())).toHaveLength(1);
    expect(await listHighlightReports(TODAY, { kind: "department", departmentId: otherHead.departmentId! }, 30, testDb())).toEqual([
      expect.objectContaining({ issuesText: "[테스트] 다른 부서 보고" }),
    ]);
    expect(await listHighlightReports(TODAY, { kind: "employee", employeeId: head.employeeId }, 30, testDb())).toEqual([]);
    expect(await listHighlightReports("2026-11-30", { kind: "all" }, 7, testDb())).toEqual([]); // 내일 날짜의 일지는 어제 기준에 없다
  });

  it("주간·월간 메모: 개인은 본인 것, 부서는 그 부서의 부서장·대표만. 기간 시작일은 월요일·1일이어야 한다", async () => {
    const ceo = await person("ceo", null);
    const head = await person("manager", "production");
    const otherHead = await person("manager", "sales");
    const staff = await member(head.departmentId!);
    const week = { scope: "employee" as const, departmentId: undefined, periodType: "week" as const, periodStart: "2026-11-30", goalsText: "[테스트] 주간 목표", resultText: null };

    const id = await tx((t) => savePeriodPlan(t, { actor: staff.actor, input: week, now: NOW }));
    expect(await tx((t) => savePeriodPlan(t, { actor: staff.actor, input: { ...week, resultText: "[테스트] 실적" }, now: NOW }))).toBe(id);
    expect(await getPeriodPlan({ employeeId: staff.employeeId }, "week", "2026-11-30", testDb())).toMatchObject({ goalsText: "[테스트] 주간 목표", resultText: "[테스트] 실적" });
    expect(await getPeriodPlan({ employeeId: head.employeeId }, "week", "2026-11-30", testDb())).toBeNull();
    await expectError(tx((t) => savePeriodPlan(t, { actor: staff.actor, input: { ...week, periodStart: TODAY }, now: NOW })), UserError, /시작일/);
    await expectError(tx((t) => savePeriodPlan(t, { actor: staff.actor, input: { ...week, periodType: "month", periodStart: "2026-12-02" }, now: NOW })), UserError, /시작일/);

    const dept = { ...week, scope: "department" as const, departmentId: head.departmentId!, periodType: "month" as const, periodStart: TODAY, goalsText: "[테스트] 부서 월간 목표" };
    await expectError(tx((t) => savePeriodPlan(t, { actor: staff.actor, input: dept, now: NOW })), ForbiddenError, /자기 부서/);
    await expectError(tx((t) => savePeriodPlan(t, { actor: otherHead.actor, input: dept, now: NOW })), ForbiddenError, /자기 부서/);
    const deptId = await tx((t) => savePeriodPlan(t, { actor: head.actor, input: dept, now: NOW }));
    expect(await tx((t) => savePeriodPlan(t, { actor: ceo.actor, input: { ...dept, resultText: "[테스트] 대표 메모" }, now: NOW }))).toBe(deptId);
    expect(await testDb().select().from(periodPlan)).toHaveLength(2);
    expect(await getPeriodPlan({ departmentId: head.departmentId! }, "month", TODAY, testDb())).toMatchObject({ goalsText: "[테스트] 부서 월간 목표", resultText: "[테스트] 대표 메모" });
  });
});

describe("현황판 업무 진행", () => {
  it("완료율·미완료·지연 건수가 SQL 로 직접 계산한 값과 같고, 범위(대표·부서장·직원)에 따라 달라진다", async () => {
    const ceo = await person("ceo", null);
    const prodHead = await person("manager", "production");
    const salesHead = await person("manager", "sales");
    const worker = await member(prodHead.departmentId!);
    const pHead = await mkPosition(prodHead.departmentId!, { isHead: true, holder: prodHead.employeeId });
    const pWorker = await mkPosition(prodHead.departmentId!, { holder: worker.employeeId });
    const pVacant = await mkPosition(prodHead.departmentId!);
    const pSales = await mkPosition(salesHead.departmentId!, { isHead: true, holder: salesHead.employeeId });
    const pClosed = await mkPosition(prodHead.departmentId!, { isActive: false });

    // 생산팀 — 대상 7건(완료 3): 오늘 기한 4(완료 2), 이월 미완료 2, 이월을 오늘 완료 1
    await rawTask(pWorker, { dueOn: TODAY });
    await rawTask(pWorker, { dueOn: TODAY, doneAt: at(TODAY, "10:00:00") });
    await rawTask(pWorker, { dueOn: TODAY, doneAt: at("2026-11-30", "18:00:00") }); // 오늘 기한을 어제 미리 끝냄
    await rawTask(pHead, { dueOn: TODAY });
    await rawTask(pWorker, { dueOn: "2026-11-28" }); // 이월
    await rawTask(pVacant, { dueOn: "2026-11-30" }); // 공석 직무의 이월 → 부서장 몫
    await rawTask(pHead, { dueOn: "2026-11-30", doneAt: at(TODAY, "00:10:00") }); // 서울 기준 오늘 새벽(UTC 로는 어제)에 완료
    // 대상이 아닌 것: 어제 끝난 어제 일, 내일 일, 기한 없는 일, 사용 중지 직무의 일
    await rawTask(pWorker, { dueOn: "2026-11-30", doneAt: at("2026-11-30", "23:50:00") });
    await rawTask(pWorker, { dueOn: "2026-12-02" });
    await rawTask(pWorker, { dueOn: "2026-12-02", doneAt: at(TODAY, "11:00:00") });
    await rawTask(pWorker, { dueOn: null });
    await rawTask(pClosed, { dueOn: TODAY });
    // 영업팀 — 대상 2건(완료 1)
    await rawTask(pSales, { dueOn: TODAY, doneAt: at(TODAY, "09:30:00") });
    await rawTask(pSales, { dueOn: "2026-11-25" });

    const progress = await getTaskProgress(TODAY, { kind: "all" }, testDb());

    // ① SQL 직접 계산(조회 함수와 따로 쓴 식)과 부서별·전체가 같다.
    const direct = await testDb().execute<{ department_id: number; total: number; done: number; todo: number; overdue: number }>(sql`
      select p.department_id,
             count(*)::int as total,
             count(*) filter (where t.status = 'done')::int as done,
             count(*) filter (where t.status = 'todo')::int as todo,
             count(*) filter (where t.status = 'todo' and t.due_on < ${TODAY}::date)::int as overdue
      from task t
      join position p on p.id = t.position_id
      where p.is_active
        and t.due_on <= ${TODAY}::date
        and (t.due_on = ${TODAY}::date or t.status = 'todo' or (t.done_at at time zone 'Asia/Seoul')::date = ${TODAY}::date)
      group by p.department_id
      order by p.department_id
    `);
    const fromQuery = progress.departments
      .map((d) => ({ department_id: d.departmentId, total: d.total, done: d.done, todo: d.todo, overdue: d.overdue }))
      .sort((x, y) => x.department_id - y.department_id);
    expect(fromQuery).toEqual(direct.rows);
    const sum = (key: "total" | "done" | "todo" | "overdue") => direct.rows.reduce((n, r) => n + r[key], 0);
    expect(progress.totals).toEqual({ total: sum("total"), done: sum("done"), todo: sum("todo"), overdue: sum("overdue") });

    // ② 손으로 센 값
    expect(progress.totals).toEqual({ total: 9, done: 4, todo: 5, overdue: 3 });
    expect(completionRate(progress.totals)).toBe(44.4);
    const prod = progress.departments.find((d) => d.departmentId === prodHead.departmentId)!;
    expect(prod).toMatchObject({ total: 7, done: 3, todo: 4, overdue: 2 });
    expect(completionRate(prod)).toBe(42.9);
    // 직원별: 공석 직무의 일은 부서장 줄에 들어간다.
    expect(prod.employees.find((e) => e.employeeId === worker.employeeId)).toMatchObject({ total: 4, done: 2, todo: 2, overdue: 1 });
    expect(prod.employees.find((e) => e.employeeId === prodHead.employeeId)).toMatchObject({ total: 3, done: 1, todo: 2, overdue: 1 });
    expect(prod.employees.reduce((n, e) => n + e.total, 0)).toBe(prod.total);
    expect(completionRate({ total: 0, done: 0 })).toBeNull();

    // ③ 범위: 부서장은 자기 부서만, 직원은 자기가 책임지는 직무만.
    const mine = await getTaskProgress(TODAY, { kind: "department", departmentId: salesHead.departmentId! }, testDb());
    expect(mine.departments.map((d) => d.departmentId)).toEqual([salesHead.departmentId]);
    expect(mine.totals).toEqual({ total: 2, done: 1, todo: 1, overdue: 1 });
    const own = await getTaskProgress(TODAY, { kind: "employee", employeeId: worker.employeeId }, testDb());
    expect(own.totals).toEqual({ total: 4, done: 2, todo: 2, overdue: 1 });
    expect(own.departments[0].employees.map((e) => e.employeeId)).toEqual([worker.employeeId]);
    expect((await getTaskProgress(TODAY, { kind: "employee", employeeId: ceo.employeeId }, testDb())).totals.total).toBe(0);
    expect((await getTaskProgress(TODAY, { kind: "none" }, testDb())).departments).toEqual([]);

    // ④ 완료하면 완료율이 오른다(직접 계산과 다시 대조).
    const [target] = await testDb().select().from(task).where(and(eq(task.positionId, pSales), eq(task.status, "todo")));
    await tx((t) => setTaskDone(t, { actor: salesHead.actor, taskId: target.id, done: true, today: TODAY, now: at(TODAY, "14:00:00") }));
    const after = await getTaskProgress(TODAY, { kind: "department", departmentId: salesHead.departmentId! }, testDb());
    expect(after.totals).toEqual({ total: 2, done: 2, todo: 0, overdue: 0 });
    expect(completionRate(after.totals)).toBe(100);

    // /tasks 목록: 필터가 같은 정의를 쓴다.
    const overdue = await searchTasks({ positionIds: null, status: "overdue", asOf: TODAY }, testDb());
    expect(overdue).toHaveLength(2);
    expect(await searchTasks({ positionIds: [], asOf: TODAY }, testDb())).toEqual([]);
    const week = await searchTasks({ positionIds: [pWorker], from: "2026-11-30", to: "2026-12-06", asOf: TODAY }, testDb());
    expect(week.map((r) => r.dueOn)).toEqual(["2026-11-30", TODAY, TODAY, TODAY, "2026-12-02", "2026-12-02"]);
    expect(await searchTasks({ positionIds: null, departmentId: salesHead.departmentId, status: "done", asOf: TODAY }, testDb())).toHaveLength(2);

    // 목록 쪽 나누기(2026-12-04): DB 건수 = 같은 조건의 전체 행을 센 값, offset 은 같은 순서의 다음 행
    for (const f of [{ positionIds: null }, { positionIds: null, status: "overdue" as const }, { positionIds: [pWorker] }, { positionIds: [] }]) {
      const all = await searchTasks({ ...f, asOf: TODAY }, testDb());
      expect(await summarizeTaskCounts({ ...f, asOf: TODAY }, testDb())).toEqual(countTasks(all));
    }
    const all = await searchTasks({ positionIds: null, asOf: TODAY }, testDb());
    expect((await searchTasks({ positionIds: null, asOf: TODAY, limit: 1, offset: 1 }, testDb())).map((r) => r.id)).toEqual([all[1].id]);
  });
});

describe("인수인계 확정 알림", () => {
  beforeEach(async () => {
    await resetData();
  });

  it("부서장이 후임을 정해 확정하면 후임 계정에 알림이 1건 생기고, 확정한 본인이 후임이면 생기지 않는다", async () => {
    const head = await person("manager", "production");
    const holder = await member(head.departmentId!);
    const successor = await member(head.departmentId!);
    const first = await mkPosition(head.departmentId!, { holder: holder.employeeId });
    const second = await mkPosition(head.departmentId!, { holder: holder.employeeId });
    const assignmentOf = async (positionId: number) =>
      (await testDb().select({ id: positionAssignment.id }).from(positionAssignment).where(eq(positionAssignment.positionId, positionId)))[0].id;
    const base = { actor: head.actor, canManageUsers: false, note: "[테스트] 인계 메모", today: TODAY, now: NOW };

    await tx(async (t) => confirmHandover(t, { ...base, positionId: first, assignmentId: await assignmentOf(first), toEmployeeId: successor.employeeId }));
    const rows = await testDb().select().from(notification);
    expect(rows.map((n) => [n.recipientUserId, n.kind, n.link])).toEqual([[successor.userId, "handover", `/duties/${first}`]]);
    expect(rows[0].title).toContain("인수인계");

    // 부서장이 자기 자신을 후임으로 정하면 알림을 만들지 않는다.
    await tx(async (t) => confirmHandover(t, { ...base, positionId: second, assignmentId: await assignmentOf(second), toEmployeeId: head.employeeId }));
    expect(await testDb().select().from(notification)).toHaveLength(1);
  });
});
