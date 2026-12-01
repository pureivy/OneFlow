import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { department, employee, manual, manualVersion, position, positionAssignment, positionDuty } from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";

/**
 * 업무분장·매뉴얼 조회(/duties). 금액 컬럼은 없다.
 * 업무분장과 매뉴얼은 직무에 붙어 있으므로, "직원의 담당업무"는 그 직원이 지금 맡은 직무를 거쳐 읽는다.
 */

export async function listPositionDuties(positionId: number, options: { includeInactive?: boolean } = {}, db: DbOrTx = getDb()) {
  return db
    .select({
      id: positionDuty.id,
      title: positionDuty.title,
      description: positionDuty.description,
      sortOrder: positionDuty.sortOrder,
      isActive: positionDuty.isActive,
    })
    .from(positionDuty)
    .where(and(eq(positionDuty.positionId, positionId), options.includeInactive ? undefined : eq(positionDuty.isActive, true)))
    .orderBy(asc(positionDuty.sortOrder), asc(positionDuty.id));
}
export type PositionDutyRow = Awaited<ReturnType<typeof listPositionDuties>>[number];

/**
 * 매뉴얼의 현재 버전 번호(가장 큰 version_no).
 * 컬럼 객체를 끼워 넣지 않고 이름을 직접 쓴다: drizzle 은 조인 없는 select 에서 sql 조각 안의 컬럼을 테이블 이름 없이
 * 찍으므로(`"id"`), 서브쿼리 안에서 바깥 manual.id 가 아니라 manual_version.id 로 풀린다.
 */
const currentVersionNo = sql<number>`(select max(mv.version_no) from manual_version mv where mv.manual_id = manual.id)`;

const MANUAL_LIST_COLUMNS = {
  id: manual.id,
  positionId: manual.positionId,
  departmentId: manual.departmentId,
  title: manual.title,
  category: manual.category,
  isActive: manual.isActive,
  versionNo: currentVersionNo.mapWith(Number),
  updatedAt: manual.updatedAt,
};

/** 직무 매뉴얼 목록(본문 제외) */
export async function listPositionManuals(positionId: number, options: { includeInactive?: boolean } = {}, db: DbOrTx = getDb()) {
  return db
    .select(MANUAL_LIST_COLUMNS)
    .from(manual)
    .where(and(eq(manual.positionId, positionId), options.includeInactive ? undefined : eq(manual.isActive, true)))
    .orderBy(asc(manual.sortOrder), asc(manual.id));
}
export type ManualListRow = Awaited<ReturnType<typeof listPositionManuals>>[number];

/** 부서 공통 매뉴얼 전체(조직도의 부서 카드용). 부서 id → 목록 */
export async function listDepartmentManuals(options: { includeInactive?: boolean } = {}, db: DbOrTx = getDb()): Promise<Map<number, ManualListRow[]>> {
  const rows = await db
    .select(MANUAL_LIST_COLUMNS)
    .from(manual)
    .where(and(isNotNull(manual.departmentId), options.includeInactive ? undefined : eq(manual.isActive, true)))
    .orderBy(asc(manual.sortOrder), asc(manual.id));
  const out = new Map<number, ManualListRow[]>();
  for (const row of rows) {
    if (row.departmentId === null) continue;
    out.set(row.departmentId, [...(out.get(row.departmentId) ?? []), row]);
  }
  return out;
}

/** 직무별 업무분장 항목 수·매뉴얼 수(사용 중인 것만). 조직도의 직무 줄에 쓴다. */
export async function countDutiesAndManuals(db: DbOrTx = getDb()): Promise<Map<number, { duties: number; manuals: number }>> {
  const out = new Map<number, { duties: number; manuals: number }>();
  const duties = await db
    .select({ positionId: positionDuty.positionId, n: sql<number>`count(*)`.mapWith(Number) })
    .from(positionDuty)
    .where(eq(positionDuty.isActive, true))
    .groupBy(positionDuty.positionId);
  for (const d of duties) out.set(d.positionId, { duties: d.n, manuals: 0 });
  const manuals = await db
    .select({ positionId: manual.positionId, n: sql<number>`count(*)`.mapWith(Number) })
    .from(manual)
    .where(and(isNotNull(manual.positionId), eq(manual.isActive, true)))
    .groupBy(manual.positionId);
  for (const m of manuals) {
    if (m.positionId === null) continue;
    out.set(m.positionId, { duties: out.get(m.positionId)?.duties ?? 0, manuals: m.n });
  }
  return out;
}

export type ManualDetail = {
  id: number;
  title: string;
  category: string | null;
  isActive: boolean;
  positionId: number | null;
  positionName: string | null;
  /** 매뉴얼이 속한 부서(직무 매뉴얼이면 그 직무의 부서) */
  departmentId: number;
  departmentName: string;
  currentVersionNo: number;
  /** 버전 목록(최신부터, 본문 제외) */
  versions: { versionNo: number; changeNote: string | null; authorName: string | null; createdAt: Date }[];
  /** 보고 있는 버전(요청한 버전이 없으면 현재 버전) */
  shown: { versionNo: number; content: string; changeNote: string | null; authorName: string | null; createdAt: Date };
};

/** 매뉴얼 한 건과 버전 목록. versionNo 를 주면 그 버전의 본문을, 없으면 현재 버전의 본문을 돌려준다. */
export async function getManualDetail(manualId: number, versionNo: number | null = null, db: DbOrTx = getDb()): Promise<ManualDetail | null> {
  const [row] = await db
    .select({
      id: manual.id,
      title: manual.title,
      category: manual.category,
      isActive: manual.isActive,
      positionId: manual.positionId,
      positionName: position.name,
      positionDepartmentId: position.departmentId,
      departmentId: manual.departmentId,
    })
    .from(manual)
    .leftJoin(position, eq(position.id, manual.positionId))
    .where(eq(manual.id, manualId))
    .limit(1);
  if (!row) return null;
  const departmentId = row.departmentId ?? row.positionDepartmentId;
  if (departmentId === null) return null;
  const [dept] = await db.select({ name: department.name }).from(department).where(eq(department.id, departmentId)).limit(1);
  if (!dept) return null;

  const versions = await db
    .select({
      versionNo: manualVersion.versionNo,
      content: manualVersion.content,
      changeNote: manualVersion.changeNote,
      authorName: employee.name,
      createdAt: manualVersion.createdAt,
    })
    .from(manualVersion)
    .leftJoin(employee, eq(employee.id, manualVersion.authoredByEmployeeId))
    .where(eq(manualVersion.manualId, manualId))
    .orderBy(desc(manualVersion.versionNo));
  if (versions.length === 0) return null;
  const shown = versions.find((v) => v.versionNo === versionNo) ?? versions[0];
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    isActive: row.isActive,
    positionId: row.positionId,
    positionName: row.positionName,
    departmentId,
    departmentName: dept.name,
    currentVersionNo: versions[0].versionNo,
    versions: versions.map(({ versionNo: no, changeNote, authorName, createdAt }) => ({ versionNo: no, changeNote, authorName, createdAt })),
    shown,
  };
}

export type EmployeeDuties = {
  employeeId: number;
  employeeNo: string;
  name: string;
  jobTitle: string | null;
  departmentName: string | null;
  /** 지금 맡고 있는 직무(부서장 직무 먼저). 없으면 빈 배열 */
  positions: {
    positionId: number;
    positionName: string;
    departmentName: string;
    isHead: boolean;
    assignmentRole: "primary" | "backup";
    startedOn: string;
    duties: { id: number; title: string; description: string | null }[];
    manuals: { id: number; title: string; versionNo: number }[];
  }[];
};

/**
 * 직원 기준 "담당 직무·업무분장·매뉴얼"(읽기 전용). employeeId 를 주면 그 직원만, 없으면 퇴사자를 뺀 전 직원.
 * 직무에 붙은 것을 현재 배정(ended_on is null)을 거쳐 읽으므로, 담당자가 바뀌면 새 담당자에게 그대로 보인다.
 */
export async function listEmployeeDuties(options: { employeeId?: number } = {}, db: DbOrTx = getDb()): Promise<EmployeeDuties[]> {
  const employees = await db
    .select({
      employeeId: employee.id,
      employeeNo: employee.employeeNo,
      name: employee.name,
      jobTitle: employee.jobTitle,
      departmentName: department.name,
    })
    .from(employee)
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(and(ne(employee.status, "resigned"), options.employeeId === undefined ? undefined : eq(employee.id, options.employeeId)))
    .orderBy(asc(department.sortOrder), asc(employee.employeeNo));
  if (employees.length === 0) return [];

  const assignments = await db
    .select({
      employeeId: positionAssignment.employeeId,
      positionId: position.id,
      positionName: position.name,
      departmentName: department.name,
      isHead: position.isHead,
      assignmentRole: positionAssignment.assignmentRole,
      startedOn: positionAssignment.startedOn,
    })
    .from(positionAssignment)
    .innerJoin(position, eq(position.id, positionAssignment.positionId))
    .innerJoin(department, eq(department.id, position.departmentId))
    .where(
      and(
        isNull(positionAssignment.endedOn),
        options.employeeId === undefined ? undefined : eq(positionAssignment.employeeId, options.employeeId),
      ),
    )
    .orderBy(desc(position.isHead), asc(position.sortOrder), asc(position.id));

  const positionIds = [...new Set(assignments.map((a) => a.positionId))];
  const duties =
    positionIds.length === 0
      ? []
      : await db
          .select({ id: positionDuty.id, positionId: positionDuty.positionId, title: positionDuty.title, description: positionDuty.description })
          .from(positionDuty)
          .where(and(inArray(positionDuty.positionId, positionIds), eq(positionDuty.isActive, true)))
          .orderBy(asc(positionDuty.sortOrder), asc(positionDuty.id));
  const manuals =
    positionIds.length === 0
      ? []
      : await db
          .select({ id: manual.id, positionId: manual.positionId, title: manual.title, versionNo: currentVersionNo.mapWith(Number) })
          .from(manual)
          .where(and(inArray(manual.positionId, positionIds), eq(manual.isActive, true)))
          .orderBy(asc(manual.sortOrder), asc(manual.id));

  return employees.map((e) => ({
    ...e,
    positions: assignments
      .filter((a) => a.employeeId === e.employeeId)
      .map((a) => ({
        positionId: a.positionId,
        positionName: a.positionName,
        departmentName: a.departmentName,
        isHead: a.isHead,
        assignmentRole: a.assignmentRole,
        startedOn: a.startedOn,
        duties: duties.filter((d) => d.positionId === a.positionId).map(({ id, title, description }) => ({ id, title, description })),
        manuals: manuals.filter((m) => m.positionId === a.positionId).map(({ id, title, versionNo }) => ({ id, title, versionNo })),
      })),
  }));
}

/** 직원 한 명의 담당 직무·업무분장·매뉴얼. 퇴사자이거나 없으면 null */
export async function getEmployeeDuties(employeeId: number, db: DbOrTx = getDb()): Promise<EmployeeDuties | null> {
  return (await listEmployeeDuties({ employeeId }, db))[0] ?? null;
}
