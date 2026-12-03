import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { dailyReport, department, employee, manual, periodPlan, position, recurringTaskTemplate, task, type PeriodType, type TaskSource, type TaskStatus } from "@/db/schema";
import { addDays, seoulStartOfDay } from "@/lib/clock";
import { getDb, type DbOrTx } from "@/lib/db";
import { listResponsibleByPosition, type PositionResponsibility } from "@/modules/org/position-queries";

/**
 * 업무 조회(/today, /tasks, 직무 상세의 정기업무). 읽기 전용. 금액 컬럼은 없다.
 *
 * 날짜 규칙(한 벌):
 * - 업무의 날짜 = due_on(service 가 항상 채운다. 정기업무는 기준일).
 * - 이월·지연 = 미완료이면서 due_on < asOf. 저장하지 않고 여기서 계산한다.
 * - 미래 날짜의 업무(due_on > asOf)는 "오늘"과 현황판에 넣지 않는다(예정으로만 보인다).
 */
export type TaskRow = {
  id: number;
  title: string;
  description: string | null;
  source: TaskSource;
  status: TaskStatus;
  dueOn: string | null;
  doneAt: Date | null;
  positionId: number;
  positionName: string;
  departmentId: number;
  departmentName: string;
  directiveGroup: string | null;
  directedByEmployeeId: number | null;
  directedByName: string | null;
  doneByName: string | null;
  /** 정기업무 템플릿에 연결된 매뉴얼 */
  manualId: number | null;
  /** 미완료이면서 기한이 지남(이월) */
  overdue: boolean;
};

const director = alias(employee, "director");
const doer = alias(employee, "doer");

async function selectTasks(db: DbOrTx, where: SQL | undefined, asOf: string, order: SQL[], limit?: number, offset = 0): Promise<TaskRow[]> {
  const query = db
    .select({
      id: task.id,
      title: task.title,
      description: task.description,
      source: task.source,
      status: task.status,
      dueOn: task.dueOn,
      doneAt: task.doneAt,
      positionId: task.positionId,
      positionName: position.name,
      departmentId: position.departmentId,
      departmentName: department.name,
      directiveGroup: task.directiveGroup,
      directedByEmployeeId: task.directedByEmployeeId,
      directedByName: director.name,
      doneByName: doer.name,
      manualId: recurringTaskTemplate.manualId,
    })
    .from(task)
    .innerJoin(position, eq(position.id, task.positionId))
    .innerJoin(department, eq(department.id, position.departmentId))
    .leftJoin(director, eq(director.id, task.directedByEmployeeId))
    .leftJoin(doer, eq(doer.id, task.doneByEmployeeId))
    .leftJoin(recurringTaskTemplate, eq(recurringTaskTemplate.id, task.recurringTemplateId))
    .where(where)
    .orderBy(...order);
  const rows = limit === undefined ? await query : await query.limit(limit).offset(offset);
  return rows.map((r) => ({ ...r, overdue: r.status === "todo" && r.dueOn !== null && r.dueOn < asOf }));
}

/** asOf 하루의 시각 범위(서울) */
function dayRange(asOf: string): { start: Date; end: Date } {
  return { start: seoulStartOfDay(asOf), end: seoulStartOfDay(addDays(asOf, 1)) };
}

export type MyPosition = { positionId: number; positionName: string; departmentName: string; via: "holder" | "head" | "ceo" };

/** 이 직원이 asOf 에 책임지는 직무(직접 맡은 것 먼저, 그다음 공석이라 넘어온 것). */
export function myPositionsFrom(map: PositionResponsibility[], employeeId: number | null): MyPosition[] {
  if (employeeId === null) return [];
  const rank = { holder: 0, head: 1, ceo: 2 } as const;
  return map
    .filter((p) => p.responsible?.employeeId === employeeId)
    .map((p) => ({ positionId: p.positionId, positionName: p.positionName, departmentName: p.departmentName, via: p.responsible!.via }))
    .sort((a, b) => rank[a.via] - rank[b.via]);
}

export type TodayBoard = {
  /** 내가 책임지는 직무. 첫 번째가 한 줄 추가의 기본값(주 직무) */
  positions: MyPosition[];
  /** 오늘까지의 미완료(이월 포함). 업무지시 → 이월 → 나머지 순 */
  todo: TaskRow[];
  /** 오늘 완료한 것(완료 취소할 수 있게 함께 보여 준다) */
  done: TaskRow[];
  /** 기한이 내일 이후인 미완료(가까운 순, 최대 20건) */
  upcoming: TaskRow[];
};

/** /today: 내 직무들의 업무 + 공석이라 넘어온 직무의 업무. */
export async function getTodayBoard(employeeId: number | null, asOf: string, db: DbOrTx = getDb()): Promise<TodayBoard> {
  const positions = myPositionsFrom(await listResponsibleByPosition(asOf, db), employeeId);
  if (positions.length === 0) return { positions, todo: [], done: [], upcoming: [] };
  const mine = inArray(task.positionId, positions.map((p) => p.positionId));
  const { start, end } = dayRange(asOf);
  const [todo, done, upcoming] = await Promise.all([
    selectTasks(
      db,
      and(mine, eq(task.status, "todo"), or(lte(task.dueOn, asOf), sql`${task.dueOn} is null`)),
      asOf,
      [sql`${task.source} = 'directive' desc`, sql`${task.dueOn} asc nulls last`, asc(task.id)],
    ),
    selectTasks(db, and(mine, eq(task.status, "done"), gte(task.doneAt, start), lt(task.doneAt, end)), asOf, [asc(task.doneAt), asc(task.id)]),
    selectTasks(db, and(mine, eq(task.status, "todo"), gt(task.dueOn, asOf)), asOf, [asc(task.dueOn), asc(task.id)], 20),
  ]);
  return { positions, todo, done, upcoming };
}

export async function getDailyReport(employeeId: number, workDate: string, db: DbOrTx = getDb()) {
  const [row] = await db
    .select({
      id: dailyReport.id,
      content: dailyReport.content,
      issuesText: dailyReport.issuesText,
      tomorrowText: dailyReport.tomorrowText,
      isHighlight: dailyReport.isHighlight,
      updatedAt: dailyReport.updatedAt,
    })
    .from(dailyReport)
    .where(and(eq(dailyReport.employeeId, employeeId), eq(dailyReport.workDate, workDate)))
    .limit(1);
  return row ?? null;
}
export type DailyReportRow = NonNullable<Awaited<ReturnType<typeof getDailyReport>>>;

export const TASK_STATUS_FILTERS = ["all", "todo", "done", "overdue"] as const;
export type TaskStatusFilter = (typeof TASK_STATUS_FILTERS)[number];

export type TaskFilter = {
  /** 볼 수 있는 직무. null 이면 제한 없음(대표). 빈 배열이면 결과가 없다. */
  positionIds: number[] | null;
  departmentId?: number | null;
  positionId?: number | null;
  status?: TaskStatusFilter;
  /** due_on 범위(양 끝 포함). 주·월 보기 */
  from?: string;
  to?: string;
  asOf: string;
  limit?: number;
  offset?: number;
};

export const TASK_LIST_LIMIT = 200;

function taskConditions(filter: TaskFilter): SQL | undefined {
  const conditions: (SQL | undefined)[] = [
    filter.positionIds !== null ? inArray(task.positionId, filter.positionIds) : undefined,
    filter.departmentId ? eq(position.departmentId, filter.departmentId) : undefined,
    filter.positionId ? eq(task.positionId, filter.positionId) : undefined,
    filter.from ? gte(task.dueOn, filter.from) : undefined,
    filter.to ? lte(task.dueOn, filter.to) : undefined,
  ];
  if (filter.status === "todo") conditions.push(eq(task.status, "todo"));
  if (filter.status === "done") conditions.push(eq(task.status, "done"));
  if (filter.status === "overdue") conditions.push(and(eq(task.status, "todo"), lt(task.dueOn, filter.asOf)));
  return and(...conditions);
}

/** 목록 보기의 건수(쪽 나누기, 2026-12-04): searchTasks 와 같은 조건 전체를 DB 에서 센다(목록의 한 쪽만 세지 않는다). */
export async function summarizeTaskCounts(filter: TaskFilter, db: DbOrTx = getDb()): Promise<TaskCounts> {
  if (filter.positionIds !== null && filter.positionIds.length === 0) return { total: 0, done: 0, todo: 0, overdue: 0 };
  const [r] = await db
    .select({
      total: sql<number>`count(*)::int`,
      done: sql<number>`(count(*) filter (where ${task.status} = 'done'))::int`,
      overdue: sql<number>`(count(*) filter (where ${task.status} = 'todo' and ${task.dueOn} < ${filter.asOf}))::int`,
    })
    .from(task)
    .innerJoin(position, eq(position.id, task.positionId))
    .where(taskConditions(filter));
  return { total: r.total, done: r.done, todo: r.total - r.done, overdue: r.overdue };
}

/** /tasks 목록·주·월 보기. 목록은 미완료 먼저·기한 빠른 순, 기간 보기는 날짜순. */
export async function searchTasks(filter: TaskFilter, db: DbOrTx = getDb()): Promise<TaskRow[]> {
  if (filter.positionIds !== null && filter.positionIds.length === 0) return [];
  const ranged = filter.from !== undefined || filter.to !== undefined;
  const order = ranged
    ? [asc(task.dueOn), sql`${task.status} = 'done'`, asc(task.id)]
    : [sql`${task.status} = 'done'`, sql`${task.dueOn} asc nulls last`, desc(task.id)];
  return selectTasks(db, taskConditions(filter), filter.asOf, order, filter.limit ?? (ranged ? undefined : TASK_LIST_LIMIT), filter.offset ?? 0);
}

export type TaskCounts = { total: number; done: number; todo: number; overdue: number };

export function countTasks(rows: Pick<TaskRow, "status" | "overdue">[]): TaskCounts {
  const done = rows.filter((r) => r.status === "done").length;
  return { total: rows.length, done, todo: rows.length - done, overdue: rows.filter((r) => r.overdue).length };
}

/** 완료율(%) 소수 1자리. 대상이 없으면 null */
export function completionRate(counts: Pick<TaskCounts, "total" | "done">): number | null {
  return counts.total === 0 ? null : Math.round((counts.done / counts.total) * 1000) / 10;
}

export type DirectiveGroup = {
  directiveGroup: string;
  title: string;
  description: string | null;
  dueOn: string | null;
  createdAt: Date;
  total: number;
  done: number;
  targets: { taskId: number; positionId: number; positionName: string; departmentName: string; responsibleName: string | null; status: TaskStatus; doneAt: Date | null; doneByName: string | null; overdue: boolean }[];
};

/** "지시한 업무": 내가 지시한 업무를 지시 단위로 묶어 진행을 보여 준다(최근 지시 먼저, 최대 100건의 지시). */
export async function listDirectives(directedByEmployeeId: number, asOf: string, db: DbOrTx = getDb()): Promise<DirectiveGroup[]> {
  const rows = await db
    .select({
      id: task.id,
      directiveGroup: task.directiveGroup,
      title: task.title,
      description: task.description,
      dueOn: task.dueOn,
      createdAt: task.createdAt,
      status: task.status,
      doneAt: task.doneAt,
      doneByName: doer.name,
      positionId: task.positionId,
      positionName: position.name,
      departmentName: department.name,
    })
    .from(task)
    .innerJoin(position, eq(position.id, task.positionId))
    .innerJoin(department, eq(department.id, position.departmentId))
    .leftJoin(doer, eq(doer.id, task.doneByEmployeeId))
    .where(and(eq(task.source, "directive"), eq(task.directedByEmployeeId, directedByEmployeeId), isNotNull(task.directiveGroup)))
    .orderBy(desc(task.createdAt), desc(task.id))
    .limit(1000);
  const responsible = new Map((await listResponsibleByPosition(asOf, db)).map((p) => [p.positionId, p.responsible?.name ?? null]));
  const groups = new Map<string, DirectiveGroup>();
  for (const r of rows) {
    const key = r.directiveGroup!;
    let group = groups.get(key);
    if (!group) {
      if (groups.size >= 100) continue;
      group = { directiveGroup: key, title: r.title, description: r.description, dueOn: r.dueOn, createdAt: r.createdAt, total: 0, done: 0, targets: [] };
      groups.set(key, group);
    }
    group.total += 1;
    if (r.status === "done") group.done += 1;
    group.targets.push({
      taskId: r.id,
      positionId: r.positionId,
      positionName: r.positionName,
      departmentName: r.departmentName,
      responsibleName: responsible.get(r.positionId) ?? null,
      status: r.status,
      doneAt: r.doneAt,
      doneByName: r.doneByName,
      overdue: r.status === "todo" && r.dueOn !== null && r.dueOn < asOf,
    });
  }
  for (const group of groups.values()) group.targets.sort((a, b) => a.taskId - b.taskId);
  return [...groups.values()];
}

export type PeriodPlanRow = { goalsText: string | null; resultText: string | null; updatedAt: Date };

/** 주간·월간 목표·실적 메모 1건(개인 또는 부서). 없으면 null */
export async function getPeriodPlan(
  owner: { employeeId: number } | { departmentId: number },
  periodType: PeriodType,
  periodStart: string,
  db: DbOrTx = getDb(),
): Promise<PeriodPlanRow | null> {
  const [row] = await db
    .select({ goalsText: periodPlan.goalsText, resultText: periodPlan.resultText, updatedAt: periodPlan.updatedAt })
    .from(periodPlan)
    .where(
      and(
        "employeeId" in owner ? eq(periodPlan.employeeId, owner.employeeId) : eq(periodPlan.departmentId, owner.departmentId),
        eq(periodPlan.periodType, periodType),
        eq(periodPlan.periodStart, periodStart),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** 직무의 정기업무 템플릿(직무 상세의 정기업무 탭). */
export async function listRecurringTemplates(positionId: number, options: { includeInactive?: boolean } = {}, db: DbOrTx = getDb()) {
  return db
    .select({
      id: recurringTaskTemplate.id,
      title: recurringTaskTemplate.title,
      description: recurringTaskTemplate.description,
      manualId: recurringTaskTemplate.manualId,
      manualTitle: manual.title,
      frequency: recurringTaskTemplate.frequency,
      weekday: recurringTaskTemplate.weekday,
      monthDay: recurringTaskTemplate.monthDay,
      skipWeekends: recurringTaskTemplate.skipWeekends,
      startOn: recurringTaskTemplate.startOn,
      endOn: recurringTaskTemplate.endOn,
      isActive: recurringTaskTemplate.isActive,
    })
    .from(recurringTaskTemplate)
    .leftJoin(manual, eq(manual.id, recurringTaskTemplate.manualId))
    .where(and(eq(recurringTaskTemplate.positionId, positionId), options.includeInactive ? undefined : eq(recurringTaskTemplate.isActive, true)))
    .orderBy(desc(recurringTaskTemplate.isActive), asc(recurringTaskTemplate.id));
}
export type RecurringTemplateRow = Awaited<ReturnType<typeof listRecurringTemplates>>[number];
