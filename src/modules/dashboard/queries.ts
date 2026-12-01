import { and, asc, desc, eq, gte, inArray, lt, lte, or, type SQL } from "drizzle-orm";
import { dailyReport, department, employee, task } from "@/db/schema";
import { addDays, seoulDate, seoulStartOfDay } from "@/lib/clock";
import { getDb, type DbOrTx } from "@/lib/db";
import { listResponsibleByPosition, type PositionResponsibility } from "@/modules/org/position-queries";

/**
 * 현황판 조회(M3 업무). 읽기 전용, 날짜는 asOf 로 받는다. 금액은 다루지 않는다.
 * 범위(scope)는 조회 함수가 강제한다: 대표·시스템 관리자 = 전 부서, 부서장 = 자기 부서, 직원 = 자기가 책임지는 직무.
 */
export type DashboardScope = { kind: "all" } | { kind: "department"; departmentId: number } | { kind: "employee"; employeeId: number } | { kind: "none" };

export function scopeFor(user: { role: string; isAdmin: boolean; departmentId: number | null; employeeId: number | null }): DashboardScope {
  if (user.role === "ceo" || user.isAdmin) return { kind: "all" };
  if (user.role === "manager" && user.departmentId !== null) return { kind: "department", departmentId: user.departmentId };
  if (user.employeeId !== null) return { kind: "employee", employeeId: user.employeeId };
  return { kind: "none" };
}

function inScope(p: PositionResponsibility, scope: DashboardScope): boolean {
  if (scope.kind === "all") return true;
  if (scope.kind === "department") return p.departmentId === scope.departmentId;
  if (scope.kind === "employee") return p.responsible?.employeeId === scope.employeeId;
  return false;
}

export type ProgressCounts = { total: number; done: number; todo: number; overdue: number };
export type ProgressEmployee = ProgressCounts & { employeeId: number | null; name: string; positionNames: string[] };
export type ProgressDepartment = ProgressCounts & { departmentId: number; departmentName: string; employees: ProgressEmployee[] };
export type TaskProgress = { totals: ProgressCounts; departments: ProgressDepartment[] };

const zero = (): ProgressCounts => ({ total: 0, done: 0, todo: 0, overdue: 0 });

/**
 * 오늘(asOf) 업무 진행. 대상 업무:
 *   ① 기한이 오늘인 것(완료 여부 무관) ② 기한이 지났는데 아직 미완료인 것(이월) ③ 이월됐다가 오늘 완료한 것.
 * 완료 = 그중 status = done, 미완료 = todo, 지연 = todo 이면서 기한 < 오늘. 완료율 = 완료 / 대상.
 * 사용 중인 직무의 업무만 센다. 직원은 그 직무의 오늘 책임자(담당자, 공석이면 부서장 → 대표)다.
 * tests/integration/tasks.test.ts 가 같은 정의를 SQL 로 직접 계산해 맞춰 본다.
 */
export async function getTaskProgress(asOf: string, scope: DashboardScope, db: DbOrTx = getDb()): Promise<TaskProgress> {
  const positions = (await listResponsibleByPosition(asOf, db)).filter((p) => inScope(p, scope));
  const departments = new Map<number, ProgressDepartment>();
  const employeeKey = (p: PositionResponsibility) => `${p.departmentId}:${p.responsible?.employeeId ?? "none"}`;
  const employees = new Map<string, ProgressEmployee>();
  for (const p of positions) {
    let dept = departments.get(p.departmentId);
    if (!dept) {
      dept = { departmentId: p.departmentId, departmentName: p.departmentName, employees: [], ...zero() };
      departments.set(p.departmentId, dept);
    }
    let emp = employees.get(employeeKey(p));
    if (!emp) {
      emp = { employeeId: p.responsible?.employeeId ?? null, name: p.responsible?.name ?? "담당자 없음", positionNames: [], ...zero() };
      employees.set(employeeKey(p), emp);
      dept.employees.push(emp);
    }
    emp.positionNames.push(p.positionName);
  }
  const totals = zero();
  if (positions.length === 0) return { totals, departments: [] };

  const start = seoulStartOfDay(asOf);
  const end = seoulStartOfDay(addDays(asOf, 1));
  const rows = await db
    .select({ positionId: task.positionId, status: task.status, dueOn: task.dueOn, doneAt: task.doneAt })
    .from(task)
    .where(
      and(
        inArray(task.positionId, positions.map((p) => p.positionId)),
        lte(task.dueOn, asOf),
        or(eq(task.dueOn, asOf), eq(task.status, "todo"), and(gte(task.doneAt, start), lt(task.doneAt, end))),
      ),
    );
  const byPosition = new Map(positions.map((p) => [p.positionId, p]));
  for (const r of rows) {
    const p = byPosition.get(r.positionId);
    if (!p || r.dueOn === null) continue;
    const counted = r.dueOn === asOf || r.status === "todo" || (r.doneAt !== null && seoulDate(r.doneAt) === asOf);
    if (!counted) continue;
    for (const bucket of [totals, departments.get(p.departmentId)!, employees.get(employeeKey(p))!]) {
      bucket.total += 1;
      if (r.status === "done") bucket.done += 1;
      else {
        bucket.todo += 1;
        if (r.dueOn < asOf) bucket.overdue += 1;
      }
    }
  }
  return { totals, departments: [...departments.values()] };
}

export type HighlightReport = {
  id: number;
  workDate: string;
  employeeName: string;
  departmentName: string | null;
  issuesText: string | null;
  content: string | null;
};

/** 주요 업무보고·특이사항: is_highlight 인 업무일지(asOf 포함 최근 days 일, 최신순, 최대 20건). */
export async function listHighlightReports(asOf: string, scope: DashboardScope, days = 7, db: DbOrTx = getDb()): Promise<HighlightReport[]> {
  if (scope.kind === "none") return [];
  const scoped: SQL | undefined =
    scope.kind === "department" ? eq(employee.departmentId, scope.departmentId) : scope.kind === "employee" ? eq(employee.id, scope.employeeId) : undefined;
  return db
    .select({
      id: dailyReport.id,
      workDate: dailyReport.workDate,
      employeeName: employee.name,
      departmentName: department.name,
      issuesText: dailyReport.issuesText,
      content: dailyReport.content,
    })
    .from(dailyReport)
    .innerJoin(employee, eq(employee.id, dailyReport.employeeId))
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(and(eq(dailyReport.isHighlight, true), gte(dailyReport.workDate, addDays(asOf, -(days - 1))), lte(dailyReport.workDate, asOf), scoped))
    .orderBy(desc(dailyReport.workDate), asc(employee.employeeNo), desc(dailyReport.id))
    .limit(20);
}

export type VacantPosition = { positionId: number; positionName: string; departmentName: string; coveredBy: string | null; via: "head" | "ceo" | null };

/** 담당자 없는 직무(사용 중인 직무 중 공석). 직원 범위에서는 보여 주지 않는다. */
export async function listVacantPositions(asOf: string, scope: DashboardScope, db: DbOrTx = getDb()): Promise<VacantPosition[]> {
  if (scope.kind !== "all" && scope.kind !== "department") return [];
  return (await listResponsibleByPosition(asOf, db))
    .filter((p) => p.vacant && inScope(p, scope))
    .map((p) => ({
      positionId: p.positionId,
      positionName: p.positionName,
      departmentName: p.departmentName,
      coveredBy: p.responsible?.name ?? null,
      via: p.responsible && p.responsible.via !== "holder" ? p.responsible.via : null,
    }));
}
