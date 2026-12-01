import { and, asc, desc, eq, gt, isNull, lte, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { appUser, department, employee, position, positionAssignment } from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";

/**
 * 조직도·직무·담당자 이력 조회(/duties). 비밀 컬럼은 select 하지 않는다. 금액 컬럼은 없다.
 *
 * "현재 담당자"는 `assignment_role = 'primary' and ended_on is null` 인 행이다(직무당 1명 유니크).
 * 특정 날짜 기준 담당자(resolveResponsible)는 반열림 구간 [started_on, ended_on) 으로 판단한다.
 */

export type OrgChartPosition = {
  id: number;
  code: string;
  name: string;
  summary: string | null;
  isHead: boolean;
  isActive: boolean;
  sortOrder: number;
  /** 현재 담당자. 없으면 공석 */
  holder: { assignmentId: number; employeeId: number; name: string; jobTitle: string | null; startedOn: string } | null;
  /** 현재 담당자가 인계를 작성 중인가 */
  handoverDrafted: boolean;
};

export type OrgChartDepartment = {
  id: number;
  code: string;
  name: string;
  /** 부서장 직무의 현재 담당자 이름. 부서장 직무가 없거나 공석이면 null */
  headName: string | null;
  hasHeadPosition: boolean;
  positions: OrgChartPosition[];
};

/** 조직도: 사용 중인 부서 → 직무 → 현재 담당자. includeInactive 면 사용 중지된 직무도 포함한다(편집 권한자용). */
export async function getOrgChart(options: { includeInactive?: boolean } = {}, db: DbOrTx = getDb()): Promise<OrgChartDepartment[]> {
  const departments = await db
    .select({ id: department.id, code: department.code, name: department.name })
    .from(department)
    .where(eq(department.isActive, true))
    .orderBy(asc(department.sortOrder), asc(department.code));
  const rows = await db
    .select({
      id: position.id,
      departmentId: position.departmentId,
      code: position.code,
      name: position.name,
      summary: position.summary,
      isHead: position.isHead,
      isActive: position.isActive,
      sortOrder: position.sortOrder,
      assignmentId: positionAssignment.id,
      employeeId: employee.id,
      employeeName: employee.name,
      jobTitle: employee.jobTitle,
      startedOn: positionAssignment.startedOn,
      handoverDraftedAt: positionAssignment.handoverDraftedAt,
    })
    .from(position)
    .leftJoin(
      positionAssignment,
      and(
        eq(positionAssignment.positionId, position.id),
        eq(positionAssignment.assignmentRole, "primary"),
        isNull(positionAssignment.endedOn),
      ),
    )
    .leftJoin(employee, eq(employee.id, positionAssignment.employeeId))
    .where(options.includeInactive ? undefined : eq(position.isActive, true))
    .orderBy(desc(position.isHead), asc(position.sortOrder), asc(position.code));

  return departments.map((d) => {
    const positions: OrgChartPosition[] = rows
      .filter((r) => r.departmentId === d.id)
      .map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        summary: r.summary,
        isHead: r.isHead,
        isActive: r.isActive,
        sortOrder: r.sortOrder,
        holder:
          r.assignmentId !== null && r.employeeId !== null && r.employeeName !== null && r.startedOn !== null
            ? { assignmentId: r.assignmentId, employeeId: r.employeeId, name: r.employeeName, jobTitle: r.jobTitle, startedOn: r.startedOn }
            : null,
        handoverDrafted: r.handoverDraftedAt !== null,
      }));
    const head = positions.find((p) => p.isHead && p.isActive);
    return { ...d, headName: head?.holder?.name ?? null, hasHeadPosition: head !== undefined, positions };
  });
}

export type AssignmentHistoryRow = {
  id: number;
  employeeId: number;
  employeeName: string;
  employeeStatus: "active" | "on_leave" | "resigned";
  assignmentRole: "primary" | "backup";
  startedOn: string;
  endedOn: string | null;
  endReason: string | null;
  handoverNote: string | null;
  handoverToEmployeeId: number | null;
  handoverToName: string | null;
  /** 인계 작성(초안) 시각. 현재 담당자 행에 값이 있으면 "인계 작성 중" */
  handoverDraftedAt: Date | null;
  handoverConfirmedAt: Date | null;
  /** 행 버전(updated_at 의 epoch ms). 인계 확정 폼이 "화면을 연 뒤 초안이 바뀌었는지" 확인하는 데 쓴다. */
  version: number;
};

export type PositionDetail = {
  id: number;
  code: string;
  name: string;
  summary: string | null;
  isHead: boolean;
  isActive: boolean;
  sortOrder: number;
  departmentId: number;
  departmentName: string;
  /** 현재 담당자의 배정 행(없으면 공석) */
  current: AssignmentHistoryRow | null;
  /** 현재 담당자가 전임자에게서 받은 인계(전임자 행의 메모). 인계 없이 지정됐으면 null */
  received: { fromName: string; note: string | null; endedOn: string } | null;
  /** 담당 이력 전체(최근 것부터). 현재 담당자 포함 */
  history: AssignmentHistoryRow[];
};

export async function getPositionDetail(positionId: number, db: DbOrTx = getDb()): Promise<PositionDetail | null> {
  const [pos] = await db
    .select({
      id: position.id,
      code: position.code,
      name: position.name,
      summary: position.summary,
      isHead: position.isHead,
      isActive: position.isActive,
      sortOrder: position.sortOrder,
      departmentId: position.departmentId,
      departmentName: department.name,
    })
    .from(position)
    .innerJoin(department, eq(department.id, position.departmentId))
    .where(eq(position.id, positionId))
    .limit(1);
  if (!pos) return null;

  const successor = alias(employee, "successor");
  const historyRows = await db
    .select({
      id: positionAssignment.id,
      employeeId: positionAssignment.employeeId,
      employeeName: employee.name,
      employeeStatus: employee.status,
      assignmentRole: positionAssignment.assignmentRole,
      startedOn: positionAssignment.startedOn,
      endedOn: positionAssignment.endedOn,
      endReason: positionAssignment.endReason,
      handoverNote: positionAssignment.handoverNote,
      handoverToEmployeeId: positionAssignment.handoverToEmployeeId,
      handoverToName: successor.name,
      handoverDraftedAt: positionAssignment.handoverDraftedAt,
      handoverConfirmedAt: positionAssignment.handoverConfirmedAt,
      updatedAt: positionAssignment.updatedAt,
    })
    .from(positionAssignment)
    .innerJoin(employee, eq(employee.id, positionAssignment.employeeId))
    .leftJoin(successor, eq(successor.id, positionAssignment.handoverToEmployeeId))
    .where(eq(positionAssignment.positionId, positionId))
    .orderBy(desc(positionAssignment.startedOn), desc(positionAssignment.id));
  const history: AssignmentHistoryRow[] = historyRows.map(({ updatedAt, ...row }) => ({ ...row, version: updatedAt.getTime() }));

  const current = history.find((h) => h.assignmentRole === "primary" && h.endedOn === null) ?? null;
  const predecessor = current
    ? history.find(
        (h) =>
          h.assignmentRole === "primary" &&
          h.id < current.id &&
          h.endedOn === current.startedOn &&
          h.handoverToEmployeeId === current.employeeId,
      )
    : undefined;
  return {
    ...pos,
    current,
    received: predecessor ? { fromName: predecessor.employeeName, note: predecessor.handoverNote, endedOn: predecessor.endedOn! } : null,
    history,
  };
}

/** 담당자·후임으로 고를 수 있는 직원(퇴사자 제외). 계정 역할은 부서장 직무의 역할 선택 기본값에 쓴다. */
export async function listAssignableEmployees(db: DbOrTx = getDb()) {
  return db
    .select({
      id: employee.id,
      employeeNo: employee.employeeNo,
      name: employee.name,
      departmentId: employee.departmentId,
      departmentName: department.name,
      accountRole: appUser.role,
    })
    .from(employee)
    .leftJoin(department, eq(department.id, employee.departmentId))
    .leftJoin(appUser, eq(appUser.employeeId, employee.id))
    .where(ne(employee.status, "resigned"))
    .orderBy(asc(department.sortOrder), asc(employee.employeeNo));
}
export type AssignableEmployee = Awaited<ReturnType<typeof listAssignableEmployees>>[number];

/** 이 직원이 인수 확인을 아직 하지 않은 직무(인계를 받아 맡게 된 현재 배정). */
export async function listPendingAcknowledgements(employeeId: number, db: DbOrTx = getDb()) {
  const prev = alias(positionAssignment, "prev");
  return db
    .select({ assignmentId: positionAssignment.id, positionId: position.id, positionName: position.name, startedOn: positionAssignment.startedOn })
    .from(positionAssignment)
    .innerJoin(position, eq(position.id, positionAssignment.positionId))
    .where(
      and(
        eq(positionAssignment.employeeId, employeeId),
        eq(positionAssignment.assignmentRole, "primary"),
        isNull(positionAssignment.endedOn),
        isNull(positionAssignment.handoverConfirmedAt),
        sql`exists (
          select 1 from ${positionAssignment} as "prev"
          where ${prev.positionId} = ${positionAssignment.positionId}
            and ${prev.assignmentRole} = 'primary'
            and ${prev.id} < ${positionAssignment.id}
            and ${prev.endedOn} = ${positionAssignment.startedOn}
            and ${prev.handoverToEmployeeId} = ${positionAssignment.employeeId}
        )`,
      ),
    )
    .orderBy(asc(position.sortOrder), asc(position.id));
}
export type PendingAcknowledgement = Awaited<ReturnType<typeof listPendingAcknowledgements>>[number];

/** 직원이 지금 맡고 있는 직무(주담당·부담당). /master 직원 패널의 "담당 직무"와 퇴사 처리 안내에 쓴다. */
export async function listCurrentPositionsByEmployee(db: DbOrTx = getDb()) {
  const rows = await db
    .select({
      employeeId: positionAssignment.employeeId,
      positionId: position.id,
      positionName: position.name,
      isHead: position.isHead,
      assignmentRole: positionAssignment.assignmentRole,
    })
    .from(positionAssignment)
    .innerJoin(position, eq(position.id, positionAssignment.positionId))
    .where(isNull(positionAssignment.endedOn))
    .orderBy(desc(position.isHead), asc(position.sortOrder), asc(position.id));
  const byEmployee = new Map<number, { positionId: number; positionName: string; isHead: boolean; assignmentRole: "primary" | "backup" }[]>();
  for (const { employeeId, ...rest } of rows) {
    const list = byEmployee.get(employeeId) ?? [];
    list.push(rest);
    byEmployee.set(employeeId, list);
  }
  return byEmployee;
}

// ───────────────────────── 책임자 승계 ─────────────────────────

export type Responsible = {
  employeeId: number;
  name: string;
  /** holder = 그 직무의 담당자, head = 공석이라 부서장 직무의 담당자, ceo = 부서장도 없어 대표 */
  via: "holder" | "head" | "ceo";
};

/** asOf 날짜에 그 직무를 맡고 있는 주담당. 퇴사한 직원은 담당자로 보지 않는다(퇴사 처리 즉시 계정이 꺼지므로). */
async function holderAt(positionId: number, asOf: string, db: DbOrTx): Promise<{ employeeId: number; name: string } | null> {
  const [row] = await db
    .select({ employeeId: employee.id, name: employee.name })
    .from(positionAssignment)
    .innerJoin(employee, eq(employee.id, positionAssignment.employeeId))
    .where(
      and(
        eq(positionAssignment.positionId, positionId),
        eq(positionAssignment.assignmentRole, "primary"),
        lte(positionAssignment.startedOn, asOf),
        or(isNull(positionAssignment.endedOn), gt(positionAssignment.endedOn, asOf)),
        ne(employee.status, "resigned"),
      ),
    )
    .orderBy(desc(positionAssignment.id))
    .limit(1);
  return row ?? null;
}

/** 대표: 사용 중인 대표(ceo) 계정의 직원. 여러 명이면 계정 id 가 가장 작은 사람. */
async function findCeo(db: DbOrTx): Promise<{ employeeId: number; name: string } | null> {
  const [row] = await db
    .select({ employeeId: employee.id, name: employee.name })
    .from(appUser)
    .innerJoin(employee, eq(employee.id, appUser.employeeId))
    .where(and(eq(appUser.role, "ceo"), eq(appUser.isActive, true), ne(employee.status, "resigned")))
    .orderBy(asc(appUser.id))
    .limit(1);
  return row ?? null;
}

/**
 * 그 직무의 일을 asOf 날짜에 누가 책임지는가. 담당자 → (공석이면) 같은 부서의 부서장 직무 담당자 → 대표 순.
 * 아무도 없으면(대표 계정도 없음) null. 직무가 없어도 null.
 * M3 의 "공석 직무의 업무가 부서장에게 보인다"가 이 함수를 쓴다.
 */
export async function resolveResponsible(positionId: number, asOf: string, db: DbOrTx = getDb()): Promise<Responsible | null> {
  const [pos] = await db
    .select({ id: position.id, departmentId: position.departmentId, isHead: position.isHead })
    .from(position)
    .where(eq(position.id, positionId))
    .limit(1);
  if (!pos) return null;

  const holder = await holderAt(positionId, asOf, db);
  if (holder) return { ...holder, via: "holder" };

  if (!pos.isHead) {
    const [head] = await db
      .select({ id: position.id })
      .from(position)
      .where(and(eq(position.departmentId, pos.departmentId), eq(position.isHead, true)))
      .limit(1);
    const headHolder = head ? await holderAt(head.id, asOf, db) : null;
    if (headHolder) return { ...headHolder, via: "head" };
  }

  const ceo = await findCeo(db);
  return ceo ? { ...ceo, via: "ceo" } : null;
}

/**
 * asOf 날짜에 이 직원이 책임지는 직무 전체: 직접 맡은 직무 + 공석이라 넘어온 직무(부서장·대표).
 * 사용 중인 직무만 본다.
 */
export async function listResponsiblePositions(
  employeeId: number,
  asOf: string,
  db: DbOrTx = getDb(),
): Promise<{ positionId: number; via: Responsible["via"] }[]> {
  const positions = await db.select({ id: position.id }).from(position).where(eq(position.isActive, true)).orderBy(asc(position.id));
  const out: { positionId: number; via: Responsible["via"] }[] = [];
  for (const p of positions) {
    const responsible = await resolveResponsible(p.id, asOf, db);
    if (responsible?.employeeId === employeeId) out.push({ positionId: p.id, via: responsible.via });
  }
  return out;
}

export type PositionResponsibility = {
  positionId: number;
  positionName: string;
  positionCode: string;
  isHead: boolean;
  departmentId: number;
  departmentName: string;
  /** asOf 날짜의 책임자. 담당자도 부서장도 대표도 없으면 null */
  responsible: Responsible | null;
  /** 그 직무의 담당자가 없는가(공석) */
  vacant: boolean;
};

/**
 * 사용 중인 모든 직무의 asOf 날짜 책임자를 한 번에 구한다(resolveResponsible 과 같은 규칙: 담당자 → 부서장 직무 담당자 → 대표).
 * 직무마다 쿼리를 도는 listResponsiblePositions 대신, 목록·현황판처럼 전 직무를 훑는 화면이 쓴다(쿼리 3번).
 * 결과는 부서 정렬 → 부서장 직무 먼저 → 정렬 순서.
 */
export async function listResponsibleByPosition(asOf: string, db: DbOrTx = getDb()): Promise<PositionResponsibility[]> {
  const positions = await db
    .select({
      positionId: position.id,
      positionName: position.name,
      positionCode: position.code,
      isHead: position.isHead,
      departmentId: position.departmentId,
      departmentName: department.name,
    })
    .from(position)
    .innerJoin(department, eq(department.id, position.departmentId))
    .where(eq(position.isActive, true))
    .orderBy(asc(department.sortOrder), asc(department.code), desc(position.isHead), asc(position.sortOrder), asc(position.code));
  const holders = await db
    .select({ id: positionAssignment.id, positionId: positionAssignment.positionId, employeeId: employee.id, name: employee.name })
    .from(positionAssignment)
    .innerJoin(employee, eq(employee.id, positionAssignment.employeeId))
    .where(
      and(
        eq(positionAssignment.assignmentRole, "primary"),
        lte(positionAssignment.startedOn, asOf),
        or(isNull(positionAssignment.endedOn), gt(positionAssignment.endedOn, asOf)),
        ne(employee.status, "resigned"),
      ),
    )
    .orderBy(asc(positionAssignment.id));
  // 같은 직무에 겹치는 행이 있으면(없어야 한다) holderAt 과 같이 id 가 큰 행을 쓴다.
  const holderByPosition = new Map<number, { employeeId: number; name: string }>();
  for (const h of holders) holderByPosition.set(h.positionId, { employeeId: h.employeeId, name: h.name });
  const ceo = await findCeo(db);

  // 부서장 직무는 사용 중지된 것도 본다(resolveResponsible 이 is_active 를 따지지 않는다).
  const heads = await db.select({ id: position.id, departmentId: position.departmentId }).from(position).where(eq(position.isHead, true));
  const headByDepartment = new Map(heads.map((h) => [h.departmentId, h.id]));

  return positions.map((p) => {
    const holder = holderByPosition.get(p.positionId);
    let responsible: Responsible | null = null;
    if (holder) responsible = { ...holder, via: "holder" };
    else {
      const headId = p.isHead ? undefined : headByDepartment.get(p.departmentId);
      const headHolder = headId === undefined ? undefined : holderByPosition.get(headId);
      if (headHolder) responsible = { ...headHolder, via: "head" };
      else if (ceo) responsible = { ...ceo, via: "ceo" };
    }
    return { ...p, responsible, vacant: holder === undefined };
  });
}
