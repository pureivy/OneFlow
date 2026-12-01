import { randomUUID } from "node:crypto";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import {
  appUser,
  dailyReport,
  department,
  employee,
  manual,
  periodPlan,
  position,
  recurringTaskTemplate,
  task,
} from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { assertCan, assertCanForDepartment, ForbiddenError } from "@/lib/authz";
import { addDays, isDateString } from "@/lib/clock";
import type { Db, Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { getSetting, setSetting } from "@/lib/settings";
import { notify } from "@/modules/notification/service";
import { resolveResponsible } from "@/modules/org/position-queries";
import { monthStartOf, occurrenceDates, occursOn, weekStartOf, type RecurrenceRule } from "./recurrence";
import type { WorkActor } from "./service";
import type { DailyReportInput, DirectiveInput, PeriodPlanInput, RecurringTemplateInput, TaskInput } from "./task-validators";

/**
 * 업무(task)·업무지시·업무일지·주간/월간 메모·정기업무의 쓰기 로직(M3).
 *
 * - 업무는 항상 직무에 붙는다. "누가"는 완료자(done_by)·지시자(directed_by)로만 남는다.
 * - **모든 업무에 기한(due_on)을 넣는다**: 직접 추가·업무지시는 비우면 오늘, 정기업무는 기준일(period_date).
 *   그래서 "그 업무의 날짜"는 어디서나 due_on 하나다(오늘 업무, 이월, 주·월 보기, 완료율).
 * - 이월·지연은 저장하지 않는다: 미완료이면서 due_on < 오늘.
 * - 상태는 todo/done 둘뿐이다. /today 의 "취소"는 완료를 되돌리는 것이고, 잘못 만든 업무는 삭제한다(감사 로그).
 */
type PositionRow = { id: number; name: string; departmentId: number; isActive: boolean };

async function loadPosition(tx: Tx, positionId: number): Promise<PositionRow> {
  const [row] = await tx
    .select({ id: position.id, name: position.name, departmentId: position.departmentId, isActive: position.isActive })
    .from(position)
    .where(eq(position.id, positionId))
    .limit(1);
  if (!row) throw new UserError("직무를 찾을 수 없습니다.");
  return row;
}

/**
 * 이 직무의 업무를 처리(추가·완료·완료 취소·삭제)할 수 있는가.
 * 그 날짜의 책임자 본인(담당자, 공석이면 부서장 → 대표), 그 부서의 부서장, 대표·시스템 관리자.
 * 진입 권한(task.do)은 사무 전원이므로 "남의 직무"는 여기서 막는다.
 */
export async function canHandlePosition(tx: Tx, actor: WorkActor, pos: { id: number; departmentId: number }, asOf: string): Promise<boolean> {
  if (actor.role === "ceo" || actor.isAdmin) return true;
  if (actor.role === "manager" && actor.departmentId !== null && actor.departmentId === pos.departmentId) return true;
  if (actor.employeeId === null) return false;
  const responsible = await resolveResponsible(pos.id, asOf, tx);
  return responsible?.employeeId === actor.employeeId;
}

async function assertCanHandlePosition(tx: Tx, actor: WorkActor, pos: { id: number; departmentId: number }, asOf: string): Promise<void> {
  if (!(await canHandlePosition(tx, actor, pos, asOf))) throw new ForbiddenError("내가 맡은 직무의 업무만 처리할 수 있습니다.");
}

// ───────────────────────── 업무 ─────────────────────────

/** 직접 추가(/today 의 한 줄 추가). */
export async function createTask(tx: Tx, args: { actor: WorkActor; input: TaskInput; today: string; now: Date }): Promise<number> {
  const { actor, input, today, now } = args;
  assertCan(actor, "task.do");
  const pos = await loadPosition(tx, input.positionId);
  if (!pos.isActive) throw new UserError("사용 중지된 직무에는 업무를 추가할 수 없습니다.");
  await assertCanHandlePosition(tx, actor, pos, today);
  const [created] = await tx
    .insert(task)
    .values({
      positionId: pos.id,
      title: input.title,
      description: input.description,
      source: "manual",
      dueOn: input.dueOn ?? today,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  await writeAudit(tx, { actor, action: "create", entityTable: "task", entityId: created.id, after: created });
  return created.id;
}

/** 완료 / 완료 취소. 이미 그 상태면 아무것도 바꾸지 않는다(두 번 눌러도 기록이 한 번). */
export async function setTaskDone(
  tx: Tx,
  args: { actor: WorkActor; taskId: number; done: boolean; today: string; now: Date },
): Promise<{ changed: boolean }> {
  const { actor, taskId, done, today, now } = args;
  assertCan(actor, "task.do");
  const [before] = await tx.select().from(task).where(eq(task.id, taskId)).for("update").limit(1);
  if (!before) throw new UserError("업무를 찾을 수 없습니다.");
  const pos = await loadPosition(tx, before.positionId);
  await assertCanHandlePosition(tx, actor, pos, today);
  if ((before.status === "done") === done) return { changed: false };
  const [after] = await tx
    .update(task)
    .set(
      done
        ? { status: "done", doneAt: now, doneByEmployeeId: actor.employeeId, updatedAt: now }
        : { status: "todo", doneAt: null, doneByEmployeeId: null, updatedAt: now },
    )
    .where(eq(task.id, before.id))
    .returning();
  await writeAudit(tx, { actor, action: "status", entityTable: "task", entityId: after.id, before, after });
  return { changed: true };
}

/**
 * 잘못 만든 업무 삭제(감사 로그의 before 에 지운 행이 남는다).
 * - 직접 추가한 업무: 그 직무의 업무를 처리할 수 있는 사람.
 * - 업무지시: 지시한 본인 또는 대표·시스템 관리자(받은 사람은 지울 수 없다).
 * - 정기업무가 만든 업무는 지우지 않는다(템플릿을 사용 중지한다).
 */
export async function deleteTask(tx: Tx, args: { actor: WorkActor; taskId: number; today: string }): Promise<void> {
  const { actor, taskId, today } = args;
  assertCan(actor, "task.do");
  const [before] = await tx.select().from(task).where(eq(task.id, taskId)).for("update").limit(1);
  if (!before) throw new UserError("업무를 찾을 수 없습니다.");
  if (before.source === "recurring") throw new UserError("정기업무는 지울 수 없습니다. 필요 없으면 정기업무 템플릿을 사용 중지해 주세요.");
  if (before.source === "directive") {
    const isDirector = actor.employeeId !== null && before.directedByEmployeeId === actor.employeeId;
    if (!isDirector && actor.role !== "ceo" && !actor.isAdmin) throw new ForbiddenError("업무지시는 지시한 사람만 지울 수 있습니다.");
  } else {
    await assertCanHandlePosition(tx, actor, await loadPosition(tx, before.positionId), today);
  }
  await tx.delete(task).where(eq(task.id, before.id));
  await writeAudit(tx, { actor, action: "delete", entityTable: "task", entityId: before.id, before });
}

// ───────────────────────── 업무지시 ─────────────────────────

/**
 * 업무지시(대표·부서장, 부서 제한 없음). 지시 1건이 직무마다 task 1건으로 나뉘고 directive_group 이 같다.
 * 지시받은 직무의 그날 책임자(담당자, 공석이면 부서장 → 대표) 계정에 알림을 1건씩 만든다
 * (한 사람이 여러 직무로 받으면 1건으로 묶는다. 지시한 본인과 계정이 없는·꺼진 사람은 건너뛴다).
 */
export async function createDirective(
  tx: Tx,
  args: { actor: WorkActor; input: DirectiveInput; today: string; now: Date },
): Promise<{ directiveGroup: string; taskIds: number[]; notified: number }> {
  const { actor, input, today, now } = args;
  assertCan(actor, "task.assign");
  const dueOn = input.dueOn ?? today;
  if (dueOn < today) throw new UserError("기한은 오늘 이후로 정해 주세요.");
  const positionIds = [...new Set(input.positionIds)];
  const positions = await tx
    .select({ id: position.id, name: position.name, isActive: position.isActive })
    .from(position)
    .where(inArray(position.id, positionIds));
  if (positions.length !== positionIds.length) throw new UserError("지시할 직무를 찾을 수 없습니다. 화면을 새로 고친 뒤 다시 해 주세요.");
  const inactive = positions.find((p) => !p.isActive);
  if (inactive) throw new UserError(`사용 중지된 직무에는 지시할 수 없습니다: ${inactive.name}`);

  const directiveGroup = randomUUID();
  const created = await tx
    .insert(task)
    .values(
      positionIds.map((positionId) => ({
        positionId,
        title: input.title,
        description: input.description,
        source: "directive" as const,
        directiveGroup,
        directedByEmployeeId: actor.employeeId,
        dueOn,
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .returning();
  for (const row of created) {
    await writeAudit(tx, { actor, action: "create", entityTable: "task", entityId: row.id, after: row });
  }

  // 받는 사람: 직무별 책임자 → 계정. 사람 기준으로 묶는다.
  const namesByEmployee = new Map<number, string[]>();
  for (const p of positions) {
    const responsible = await resolveResponsible(p.id, today, tx);
    if (!responsible) continue;
    namesByEmployee.set(responsible.employeeId, [...(namesByEmployee.get(responsible.employeeId) ?? []), p.name]);
  }
  let directorName = "대표";
  if (actor.employeeId !== null) {
    const [me] = await tx.select({ name: employee.name }).from(employee).where(eq(employee.id, actor.employeeId)).limit(1);
    if (me) directorName = me.name;
  }
  let notified = 0;
  if (namesByEmployee.size > 0) {
    const accounts = await tx
      .select({ id: appUser.id, employeeId: appUser.employeeId })
      .from(appUser)
      .where(and(inArray(appUser.employeeId, [...namesByEmployee.keys()]), eq(appUser.isActive, true)))
      .orderBy(appUser.id);
    for (const account of accounts) {
      if (account.id === actor.id || account.employeeId === null) continue;
      await notify(tx, {
        recipientUserId: account.id,
        kind: "task_directive",
        title: `업무지시: ${input.title}`,
        body: `${directorName} · ${(namesByEmployee.get(account.employeeId) ?? []).join(", ")} · 기한 ${dueOn}`,
        link: "/today",
        now,
      });
      notified += 1;
    }
  }
  return { directiveGroup, taskIds: created.map((r) => r.id), notified };
}

// ───────────────────────── 업무일지 ─────────────────────────

/** 업무일지 저장(본인·그날 1건). 그날 한 일은 저장하지 않고 완료한 업무에서 읽는다. */
export async function saveDailyReport(
  tx: Tx,
  args: { actor: WorkActor; input: DailyReportInput; workDate: string; now: Date },
): Promise<number> {
  const { actor, input, workDate, now } = args;
  assertCan(actor, "task.do");
  if (actor.employeeId === null) throw new UserError("직원 정보가 없는 계정은 업무일지를 쓸 수 없습니다.");
  const [before] = await tx
    .select()
    .from(dailyReport)
    .where(and(eq(dailyReport.employeeId, actor.employeeId), eq(dailyReport.workDate, workDate)))
    .for("update")
    .limit(1);
  const values = { content: input.content, issuesText: input.issuesText, tomorrowText: input.tomorrowText, isHighlight: input.isHighlight };
  if (!before) {
    if (values.content === null && values.issuesText === null && values.tomorrowText === null) {
      throw new UserError("특이사항이나 내일 계획 중 하나는 적어 주세요.");
    }
    const [created] = await tx
      .insert(dailyReport)
      .values({ employeeId: actor.employeeId, workDate, ...values, createdAt: now, updatedAt: now })
      .returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "daily_report", entityId: created.id, after: created });
    return created.id;
  }
  const [after] = await tx.update(dailyReport).set({ ...values, updatedAt: now }).where(eq(dailyReport.id, before.id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "daily_report", entityId: after.id, before, after });
  return after.id;
}

// ───────────────────────── 주간·월간 목표·실적 메모 ─────────────────────────

/**
 * 주간·월간 메모 저장. 개인 메모는 본인 것만, 부서 메모는 그 부서의 부서장·대표만(task.assign + 자기 부서).
 * period_start 는 주간이면 그 주 월요일, 월간이면 1일이어야 한다.
 */
export async function savePeriodPlan(tx: Tx, args: { actor: WorkActor; input: PeriodPlanInput; now: Date }): Promise<number> {
  const { actor, input, now } = args;
  assertCan(actor, "task.do");
  const expected = input.periodType === "week" ? weekStartOf(input.periodStart) : monthStartOf(input.periodStart);
  if (expected !== input.periodStart) throw new UserError("기간의 시작일이 올바르지 않습니다.");

  let owner: { employeeId: number; departmentId: null } | { employeeId: null; departmentId: number };
  if (input.scope === "employee") {
    if (actor.employeeId === null) throw new UserError("직원 정보가 없는 계정은 개인 메모를 쓸 수 없습니다.");
    owner = { employeeId: actor.employeeId, departmentId: null };
  } else {
    if (input.departmentId === undefined) throw new UserError("부서를 찾을 수 없습니다.");
    const [dept] = await tx.select({ id: department.id }).from(department).where(eq(department.id, input.departmentId)).limit(1);
    if (!dept) throw new UserError("부서를 찾을 수 없습니다.");
    assertCanForDepartment(actor, "task.assign", dept.id);
    owner = { employeeId: null, departmentId: dept.id };
  }
  const [before] = await tx
    .select()
    .from(periodPlan)
    .where(
      and(
        owner.employeeId !== null ? eq(periodPlan.employeeId, owner.employeeId) : eq(periodPlan.departmentId, owner.departmentId),
        eq(periodPlan.periodType, input.periodType),
        eq(periodPlan.periodStart, input.periodStart),
      ),
    )
    .for("update")
    .limit(1);
  const values = { goalsText: input.goalsText, resultText: input.resultText, updatedBy: actor.id, updatedAt: now };
  if (!before) {
    const [created] = await tx
      .insert(periodPlan)
      .values({ scope: input.scope, ...owner, periodType: input.periodType, periodStart: input.periodStart, ...values, createdAt: now })
      .returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "period_plan", entityId: created.id, after: created });
    return created.id;
  }
  const [after] = await tx.update(periodPlan).set(values).where(eq(periodPlan.id, before.id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "period_plan", entityId: after.id, before, after });
  return after.id;
}

// ───────────────────────── 정기업무 ─────────────────────────

type TemplateRow = typeof recurringTaskTemplate.$inferSelect;

function ruleOf(t: TemplateRow): RecurrenceRule {
  return { frequency: t.frequency, weekday: t.weekday, monthDay: t.monthDay, skipWeekends: t.skipWeekends, startOn: t.startOn, endOn: t.endOn };
}

const INSERT_CHUNK = 500;

/**
 * 템플릿들의 from(템플릿마다) ~ to 사이 업무를 만든다. 유니크 (recurring_template_id, period_date) 와
 * ON CONFLICT DO NOTHING 으로 이미 있는 날은 건너뛴다(멱등). 새로 만든 건수를 돌려준다.
 */
async function generateTemplateTasks(
  tx: Tx,
  templates: { template: TemplateRow; from: string }[],
  to: string,
  now: Date,
): Promise<number> {
  const rows = templates.flatMap(({ template, from }) =>
    occurrenceDates(ruleOf(template), from, to).map((date) => ({
      positionId: template.positionId,
      title: template.title,
      description: template.description,
      source: "recurring" as const,
      recurringTemplateId: template.id,
      periodDate: date,
      dueOn: date,
      createdAt: now,
      updatedAt: now,
    })),
  );
  let created = 0;
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const inserted = await tx
      .insert(task)
      .values(rows.slice(i, i + INSERT_CHUNK))
      .onConflictDoNothing({ target: [task.recurringTemplateId, task.periodDate], where: sql`recurring_template_id is not null` })
      .returning({ id: task.id });
    created += inserted.length;
  }
  return created;
}

/** 정기업무를 어느 날짜까지 만들었는지(app_setting). 값은 "YYYY-MM-DD". */
export const DAILY_JOBS_KEY = "daily_jobs_through";
/** ensureDailyJobs 를 한 번에 하나만 돌게 하는 advisory lock 키(이 앱에서 이 용도로만 쓴다). */
const DAILY_JOBS_LOCK = 7_203_001;

/**
 * 정기업무 생성(스케줄러 없음). 사무 레이아웃이 화면을 그릴 때마다 부르고, 하루에 한 번만 실제로 일한다.
 *
 * - 표식(app_setting.daily_jobs_through)이 오늘 이상이면 조회 1번으로 끝난다.
 * - 아니면 한 트랜잭션에서: advisory lock → 표식 다시 읽기 → (표식 다음 날 ~ 오늘) 의 업무를 한꺼번에 INSERT → 표식을 오늘로.
 *   며칠 동안 아무도 접속하지 않았어도 그 사이 날짜가 빠지지 않는다. 표식이 없으면(첫 실행) 템플릿의 시작일부터 만든다.
 * - 동시에 여러 요청이 불러도 lock 으로 한 번만 만들고, lock 이 없더라도 유니크 (템플릿, 기준일)이 중복을 막는다.
 * - 사용 중인 템플릿 + 사용 중인 직무만 만든다. 사용 중지했다가 다시 켠 템플릿은 꺼져 있던 날을 채우지 않는다(그날 이후만).
 * - 시계가 뒤로 가면(E2E) 아무것도 하지 않는다. 이미 만든 미래 날짜의 업무는 조회 쪽이 asOf 로 걸러 낸다.
 */
export async function ensureDailyJobs(db: Db, today: string, now: Date): Promise<{ created: number; ran: boolean }> {
  const done = (marker: unknown) => typeof marker === "string" && isDateString(marker) && marker >= today;
  if (done(await getSetting(DAILY_JOBS_KEY, db))) return { created: 0, ran: false };
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${DAILY_JOBS_LOCK})`);
    const marker = await getSetting(DAILY_JOBS_KEY, tx);
    if (done(marker)) return { created: 0, ran: false };
    const after = typeof marker === "string" && isDateString(marker) ? addDays(marker, 1) : null;
    const templates = await tx
      .select({ template: recurringTaskTemplate })
      .from(recurringTaskTemplate)
      .innerJoin(position, eq(position.id, recurringTaskTemplate.positionId))
      .where(and(eq(recurringTaskTemplate.isActive, true), eq(position.isActive, true), lte(recurringTaskTemplate.startOn, today)))
      .orderBy(recurringTaskTemplate.id);
    const created = await generateTemplateTasks(
      tx,
      templates.map(({ template }) => ({ template, from: after !== null && after > template.startOn ? after : template.startOn })),
      today,
      now,
    );
    await setSetting(tx, DAILY_JOBS_KEY, today);
    return { created, ran: true };
  });
}

async function assertManualFits(tx: Tx, manualId: number, pos: PositionRow): Promise<void> {
  const [m] = await tx
    .select({ positionId: manual.positionId, departmentId: manual.departmentId, isActive: manual.isActive })
    .from(manual)
    .where(eq(manual.id, manualId))
    .limit(1);
  if (!m || !m.isActive) throw new UserError("매뉴얼을 찾을 수 없습니다.");
  if (m.positionId !== pos.id && m.departmentId !== pos.departmentId) {
    throw new UserError("이 직무 또는 이 부서의 매뉴얼만 연결할 수 있습니다.");
  }
}

/**
 * 정기업무 템플릿 저장(직무 상세의 정기업무 탭). 대표·부서장(task.assign)이고 부서장은 자기 부서의 직무만.
 * - 새 템플릿의 시작일은 오늘 이후(비우면 오늘). 지난 날짜의 업무를 한꺼번에 만들지 않기 위해서다.
 * - 수정할 때 시작일과 직무는 바꾸지 않는다. 이미 만들어진 업무는 그대로 두고, 이후 생기는 업무부터 새 내용이 쓰인다.
 * - 오늘분은 저장하는 자리에서 바로 만든다(ensureDailyJobs 가 오늘 이미 돌았으면 내일까지 생기지 않으므로).
 */
export async function saveRecurringTemplate(
  tx: Tx,
  args: { actor: WorkActor; input: RecurringTemplateInput; today: string; now: Date },
): Promise<number> {
  const { actor, input, today, now } = args;
  assertCan(actor, "task.assign");
  let saved: TemplateRow;
  if (input.id === undefined) {
    const pos = await loadPosition(tx, input.positionId);
    assertCanForDepartment(actor, "task.assign", pos.departmentId);
    if (!pos.isActive) throw new UserError("사용 중지된 직무에는 정기업무를 만들 수 없습니다.");
    const startOn = input.startOn ?? today;
    if (startOn < today) throw new UserError("시작일은 오늘 이후로 정해 주세요.");
    if (input.endOn !== null && input.endOn < startOn) throw new UserError("종료일은 시작일 이후로 정해 주세요.");
    if (input.manualId !== undefined) await assertManualFits(tx, input.manualId, pos);
    [saved] = await tx
      .insert(recurringTaskTemplate)
      .values({
        positionId: pos.id,
        title: input.title,
        description: input.description,
        manualId: input.manualId ?? null,
        frequency: input.frequency,
        weekday: input.weekday,
        monthDay: input.monthDay,
        skipWeekends: input.skipWeekends,
        startOn,
        endOn: input.endOn,
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "recurring_task_template", entityId: saved.id, after: saved });
  } else {
    const [before] = await tx.select().from(recurringTaskTemplate).where(eq(recurringTaskTemplate.id, input.id)).for("update").limit(1);
    if (!before) throw new UserError("정기업무를 찾을 수 없습니다.");
    const pos = await loadPosition(tx, before.positionId);
    assertCanForDepartment(actor, "task.assign", pos.departmentId);
    if (input.endOn !== null && input.endOn < before.startOn) throw new UserError("종료일은 시작일 이후로 정해 주세요.");
    if (input.manualId !== undefined && input.manualId !== before.manualId) await assertManualFits(tx, input.manualId, pos);
    [saved] = await tx
      .update(recurringTaskTemplate)
      .set({
        title: input.title,
        description: input.description,
        manualId: input.manualId ?? null,
        frequency: input.frequency,
        weekday: input.weekday,
        monthDay: input.monthDay,
        skipWeekends: input.skipWeekends,
        endOn: input.endOn,
        updatedAt: now,
      })
      .where(eq(recurringTaskTemplate.id, before.id))
      .returning();
    await writeAudit(tx, { actor, action: "update", entityTable: "recurring_task_template", entityId: saved.id, before, after: saved });
  }
  if (saved.isActive && occursOn(ruleOf(saved), today)) {
    await generateTemplateTasks(tx, [{ template: saved, from: today }], today, now);
  }
  return saved.id;
}

/** 정기업무 사용 중지 / 다시 사용. 다시 켜면 오늘분부터 다시 생긴다(꺼져 있던 날은 채우지 않는다). */
export async function setRecurringTemplateActive(
  tx: Tx,
  args: { actor: WorkActor; id: number; isActive: boolean; today: string; now: Date },
): Promise<void> {
  const { actor, id, isActive, today, now } = args;
  assertCan(actor, "task.assign");
  const [before] = await tx.select().from(recurringTaskTemplate).where(eq(recurringTaskTemplate.id, id)).for("update").limit(1);
  if (!before) throw new UserError("정기업무를 찾을 수 없습니다.");
  const pos = await loadPosition(tx, before.positionId);
  assertCanForDepartment(actor, "task.assign", pos.departmentId);
  if (before.isActive === isActive) return;
  const [after] = await tx
    .update(recurringTaskTemplate)
    .set({ isActive, updatedAt: now })
    .where(eq(recurringTaskTemplate.id, id))
    .returning();
  await writeAudit(tx, { actor, action: "status", entityTable: "recurring_task_template", entityId: id, before, after });
  if (isActive && pos.isActive && occursOn(ruleOf(after), today)) {
    await generateTemplateTasks(tx, [{ template: after, from: today }], today, now);
  }
}

