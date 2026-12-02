import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { appUser, department, employee, leaveRequest, payrollRun, payrollSlip, type PayrollRunStatus, type PayrollSlipItem } from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";
import { dec, toAmount } from "@/lib/decimal";
import { monthRange, shiftDate, type PeriodSummary } from "./calc";
import { blockedOwnSlip, canPayroll, type PayrollViewer } from "./payroll-access";
import { readFrozenAttendance, visibleRevision, type FrozenAttendance } from "./payroll-labels";
import { getPayrollOfficerIds, getSlipHoldUserIds, listSlipHoldAccounts, type OfficerCandidate, type SlipHoldRow } from "./payroll-officers";
import { getMonthlySummary, type Anomaly, type HrClock } from "./queries";

/**
 * 급여(M14) 조회. **`payroll_slip`을 읽는 코드는 `modules/hr/payroll-*.ts`뿐이다**(`tests/unit/payroll.test.ts`의 "급여 명세의 읽기 경로").
 *
 * - 급여대장·급여 월 상세는 `canPayroll`(대표 + 지정된 담당자)이 아니면 **통째로 null** 이다(행 자체를 돌려주지 않는다).
 *   시스템 관리자·관리 부서장·`view_amount`는 통과하지 않는다. 담당자 목록은 조회할 때마다 DB 에서 읽는다(인자로 받지 않는다).
 * - 본인 명세는 **급여 월 단위로 정한 "직원이 보는 차수"**(확정이면 그 차수, 입력 중이면 직전 차수)의 줄만 돌려준다.
 *   직원별로 가장 큰 차수의 줄을 고르지 않는다(2차 확정에서 빠진 직원에게 1차 명세가 되살아난다).
 * - 본인 명세는 **계정이 열람 보류 중이면 주지 않는다**(`payroll-officers.ts`의 `SLIP_HOLD_KEY` — 대표가 아닌 사람이 그 계정을
 *   발급했거나 비밀번호를 재설정해 임시 비밀번호를 아는 사람이 있다. 대표가 풀 때까지 목록은 비고 PDF 는 404 다).
 * - 금액은 AI 스냅샷·현황판·월 손익·공용 내보내기·알림 본문 어디에도 싣지 않는다 — 이 파일의 함수는 급여 화면과 급여 핸들러만 부른다.
 * - 트랜잭션을 넘겨받을 수 있어 질의를 차례로 보낸다(Promise.all 금지).
 */
export type PayrollAccess = { canPayroll: boolean; isOwner: boolean; officerIds: number[] };

export async function getPayrollAccess(viewer: PayrollViewer | null | undefined, db: DbOrTx = getDb()): Promise<PayrollAccess> {
  const officerIds = await getPayrollOfficerIds(db);
  return { canPayroll: canPayroll(viewer, officerIds), isOwner: !!viewer && viewer.role === "ceo" && !viewer.mustChangePassword, officerIds };
}

export type RunListRow = { id: number; month: string; status: PayrollRunStatus; revision: number; payOn: string | null; confirmedAt: Date | null; slipCount: number; gross: string; deduction: string; net: string };

/** 급여 월 목록(최근 달부터). 합계는 지금 차수(초안이면 입력 중인 값)의 것이다. */
export async function listPayrollRuns(viewer: PayrollViewer | null | undefined, db: DbOrTx = getDb()): Promise<RunListRow[] | null> {
  if (!(await getPayrollAccess(viewer, db)).canPayroll) return null;
  const rows = await db
    .select({
      id: payrollRun.id,
      payMonth: payrollRun.payMonth,
      status: payrollRun.status,
      revision: payrollRun.revision,
      payOn: payrollRun.payOn,
      confirmedAt: payrollRun.confirmedAt,
      slipCount: sql<number>`count(${payrollSlip.id})::int`,
      gross: sql<string>`coalesce(sum(${payrollSlip.grossAmount}), 0)::text`,
      deduction: sql<string>`coalesce(sum(${payrollSlip.deductionAmount}), 0)::text`,
      net: sql<string>`coalesce(sum(${payrollSlip.netAmount}), 0)::text`,
    })
    .from(payrollRun)
    .leftJoin(payrollSlip, and(eq(payrollSlip.runId, payrollRun.id), eq(payrollSlip.revision, payrollRun.revision)))
    .groupBy(payrollRun.id)
    .orderBy(desc(payrollRun.payMonth));
  return rows.map((r) => ({ id: r.id, month: r.payMonth.slice(0, 7), status: r.status, revision: r.revision, payOn: r.payOn, confirmedAt: r.confirmedAt, slipCount: r.slipCount, gross: toAmount(r.gross), deduction: toAmount(r.deduction), net: toAmount(r.net) }));
}

export type PayrollEmployee = { id: number; employeeNo: string; name: string; departmentName: string | null; jobTitle: string | null };
export type SlipView = { id: number; revision: number; gross: string; deduction: string; net: string; items: PayrollSlipItem[]; note: string | null };

export type RunEmployeeRow = {
  employee: PayrollEmployee;
  slip: SlipView | null;
  /** 보는 사람이 이 직원의 명세를 쓸 수 없다(담당자 본인) */
  ownBlocked: boolean;
  /** 월 근태 요약(금액 없음). 초안이면 지금의 집계, 확정이면 줄에 얼린 값. 근태 대상이 아니거나 설정이 없으면 null */
  attendance: PeriodSummary | null;
};

export type RunDetail = {
  id: number;
  month: string;
  status: PayrollRunStatus;
  revision: number;
  payOn: string | null;
  note: string | null;
  confirmedAt: Date | null;
  rows: RunEmployeeRow[];
  totals: { slipCount: number; gross: string; deduction: string; net: string };
  /** 직전 급여 월 명세의 항목 이름(금액 없음) — 입력 칸의 제안 */
  suggestions: { pay: string[]; deduction: string[] };
  checks: {
    /** 이 날부터 확정할 수 있다(그 달 말일의 다음 날) */
    confirmFrom: string;
    canConfirmToday: boolean;
    missingOut: Anomaly[];
    pendingLeaves: number;
    /** 빠진 근태 설정(있으면 근태 요약 없이 확정된다) */
    missingSettings: string[];
    /** 확정 대상 줄에 급여 담당자 본인의 명세가 들어 있다 */
    includesOfficer: boolean;
  };
};

const employeeColumns = { id: employee.id, employeeNo: employee.employeeNo, name: employee.name, departmentName: department.name, jobTitle: employee.jobTitle };

/** 그 달에 재직한 직원 전원(근무 형태 유무와 무관). 부서 순서 → 사번 순 */
export async function listPayrollEmployees(month: string, db: DbOrTx): Promise<PayrollEmployee[]> {
  const { from, to } = monthRange(month);
  return db
    .select(employeeColumns)
    .from(employee)
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(and(or(isNull(employee.hiredOn), lte(employee.hiredOn, to)), or(isNull(employee.resignedOn), gte(employee.resignedOn, from))))
    .orderBy(asc(department.sortOrder), asc(employee.employeeNo));
}

const toSlipView = (s: typeof payrollSlip.$inferSelect): SlipView => ({ id: s.id, revision: s.revision, gross: toAmount(s.grossAmount), deduction: toAmount(s.deductionAmount), net: toAmount(s.netAmount), items: s.items, note: s.note });

function totalsOf(slips: readonly SlipView[]) {
  let gross = dec(0);
  let deduction = dec(0);
  for (const s of slips) {
    gross = gross.plus(dec(s.gross));
    deduction = deduction.plus(dec(s.deduction));
  }
  return { slipCount: slips.length, gross: toAmount(gross), deduction: toAmount(deduction), net: toAmount(gross.minus(deduction)) };
}

/** 직전 급여 월(가장 가까운 앞 달)의 지금 차수 명세에서 항목 이름만 모은다. **금액은 읽지 않는다.** */
async function labelSuggestions(db: DbOrTx, payMonth: string): Promise<{ pay: string[]; deduction: string[] }> {
  const [prev] = await db.select({ id: payrollRun.id, revision: payrollRun.revision }).from(payrollRun).where(lt(payrollRun.payMonth, payMonth)).orderBy(desc(payrollRun.payMonth)).limit(1);
  const out = { pay: [] as string[], deduction: [] as string[] };
  if (!prev) return out;
  const rows = await db.select({ items: payrollSlip.items }).from(payrollSlip).where(and(eq(payrollSlip.runId, prev.id), eq(payrollSlip.revision, prev.revision))).orderBy(asc(payrollSlip.employeeId));
  for (const row of rows) for (const item of row.items) if (!out[item.kind].includes(item.label)) out[item.kind].push(item.label);
  return out;
}

/** 급여 월 상세(입력 표). 권한이 없거나 없는 급여 월이면 null. */
export async function getPayrollRunDetail(viewer: PayrollViewer | null | undefined, runId: number, clock: HrClock, db: DbOrTx = getDb()): Promise<RunDetail | null> {
  const access = await getPayrollAccess(viewer, db);
  if (!access.canPayroll || !viewer) return null;
  const [run] = await db.select().from(payrollRun).where(eq(payrollRun.id, runId)).limit(1);
  if (!run) return null;
  const month = run.payMonth.slice(0, 7);
  const { from, to } = monthRange(month);
  const slips = await db.select().from(payrollSlip).where(and(eq(payrollSlip.runId, run.id), eq(payrollSlip.revision, run.revision)));
  const slipOf = new Map(slips.map((s) => [s.employeeId, s]));
  const employees = await listPayrollEmployees(month, db);
  // 재직 기간이 바뀌어 대상에서 빠진 직원의 줄도 보여 준다(줄이 있는데 표에서 사라지지 않게)
  const missingIds = slips.map((s) => s.employeeId).filter((id) => !employees.some((e) => e.id === id));
  if (missingIds.length > 0) {
    employees.push(...(await db.select(employeeColumns).from(employee).leftJoin(department, eq(department.id, employee.departmentId)).where(inArray(employee.id, missingIds)).orderBy(asc(employee.employeeNo))));
  }

  const live = run.status === "draft" ? await getMonthlySummary(month, clock, { kind: "all" }, db) : null;
  const liveOf = new Map((live?.rows ?? []).map((r) => [r.employee.id, r.summary]));
  const rows: RunEmployeeRow[] = employees.map((e) => {
    const slip = slipOf.get(e.id) ?? null;
    const attendance = run.status === "draft" ? (liveOf.get(e.id) ?? null) : (readFrozenAttendance(slip?.attendance)?.summary ?? null);
    return { employee: e, slip: slip ? toSlipView(slip) : null, ownBlocked: blockedOwnSlip(viewer, e.id), attendance };
  });

  let pendingLeaves = 0;
  let includesOfficer = false;
  if (run.status === "draft") {
    const pending = await db.select({ id: leaveRequest.id }).from(leaveRequest).where(and(eq(leaveRequest.status, "requested"), lte(leaveRequest.startOn, to), gte(leaveRequest.endOn, from)));
    pendingLeaves = pending.length;
  }
  if (slips.length > 0 && access.officerIds.length > 0) {
    const officers = await db.select({ id: appUser.id }).from(appUser).where(and(inArray(appUser.id, access.officerIds), inArray(appUser.employeeId, slips.map((s) => s.employeeId)), eq(appUser.isActive, true)));
    includesOfficer = officers.length > 0;
  }
  const confirmFrom = shiftDate(to, 1);
  return {
    id: run.id,
    month,
    status: run.status,
    revision: run.revision,
    payOn: run.payOn,
    note: run.note,
    confirmedAt: run.confirmedAt,
    rows,
    totals: totalsOf(slips.map(toSlipView)),
    suggestions: run.status === "draft" ? await labelSuggestions(db, run.payMonth) : { pay: [], deduction: [] },
    checks: { confirmFrom, canConfirmToday: clock.today >= confirmFrom, missingOut: (live?.anomalies ?? []).filter((a) => a.kind === "missing_out"), pendingLeaves, missingSettings: live?.missingSettings ?? [], includesOfficer },
  };
}

export type LedgerRow = { employee: PayrollEmployee; slip: SlipView; attendance: FrozenAttendance | null };
export type Ledger = {
  month: string;
  status: PayrollRunStatus;
  /** 대장에 실린 차수(가장 최근에 확정된 차수) */
  revision: number;
  /** 확정 뒤 마감이 해제돼 다시 입력 중인가(대장은 직전 확정본이다) */
  reopened: boolean;
  payOn: string | null;
  rows: LedgerRow[];
  totals: { slipCount: number; gross: string; deduction: string; net: string };
};

/**
 * 급여대장: 그 달의 **가장 최근 확정 차수**의 직원 줄과 합계. 권한이 없으면 null, 급여 월이 없거나 한 번도 확정되지 않았으면 null.
 * 화면과 CSV 가 이 함수 하나를 쓴다.
 */
export async function getPayrollLedger(viewer: PayrollViewer | null | undefined, month: string, db: DbOrTx = getDb()): Promise<Ledger | null> {
  if (!(await getPayrollAccess(viewer, db)).canPayroll) return null;
  const [run] = await db.select().from(payrollRun).where(eq(payrollRun.payMonth, `${month}-01`)).limit(1);
  if (!run) return null;
  const revision = visibleRevision(run);
  if (revision === null) return null;
  const rows = await db
    .select({ slip: payrollSlip, employee: employeeColumns })
    .from(payrollSlip)
    .innerJoin(employee, eq(employee.id, payrollSlip.employeeId))
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(and(eq(payrollSlip.runId, run.id), eq(payrollSlip.revision, revision)))
    .orderBy(asc(department.sortOrder), asc(employee.employeeNo));
  const ledgerRows = rows.map((r) => ({ employee: r.employee, slip: toSlipView(r.slip), attendance: readFrozenAttendance(r.slip.attendance) }));
  return { month, status: run.status, revision, reopened: run.status === "draft", payOn: run.payOn, rows: ledgerRows, totals: totalsOf(ledgerRows.map((r) => r.slip)) };
}

/** 확정된 적이 있는 급여 월(급여대장의 달 고르기). 권한이 없으면 null */
export async function listLedgerMonths(viewer: PayrollViewer | null | undefined, db: DbOrTx = getDb()): Promise<string[] | null> {
  if (!(await getPayrollAccess(viewer, db)).canPayroll) return null;
  const rows = await db.select({ payMonth: payrollRun.payMonth }).from(payrollRun).where(or(eq(payrollRun.status, "confirmed"), sql`${payrollRun.revision} > 1`)).orderBy(desc(payrollRun.payMonth));
  return rows.map((r) => r.payMonth.slice(0, 7));
}

export type MySlip = { id: number; month: string; payOn: string | null; revision: number; gross: string; deduction: string; net: string; items: PayrollSlipItem[]; attendance: FrozenAttendance | null };

/** 직원이 보는 차수의 조건(급여 월 단위): 확정이면 그 차수, 입력 중이면 직전 차수 */
const VISIBLE_REVISION = sql`${payrollSlip.revision} = case when ${payrollRun.status} = 'confirmed' then ${payrollRun.revision} else ${payrollRun.revision} - 1 end`;

/** 그 계정의 "내 명세" 열람이 보류 중인가(대표가 아닌 사람이 계정을 발급했거나 비밀번호를 재설정한 뒤 대표가 아직 허용하지 않음) */
export async function isSlipViewHeld(userId: number, db: DbOrTx = getDb()): Promise<boolean> {
  return (await getSlipHoldUserIds(db)).includes(userId);
}

/**
 * 본인 명세 목록(최근 달부터). 확정된 것만 — 입력 중인 초안은 보이지 않고, 마감이 해제된 달은 직전 확정본이 보인다.
 * 보는 계정(`viewer.id`)이 열람 보류 중이면 빈 목록이다(화면은 `isSlipViewHeld`로 안내를 따로 보여 준다).
 */
export async function listMySlips(viewer: { id: number; employeeId?: number | null } | null | undefined, db: DbOrTx = getDb()): Promise<MySlip[]> {
  const employeeId = viewer?.employeeId;
  if (!viewer || employeeId === null || employeeId === undefined) return [];
  if (await isSlipViewHeld(viewer.id, db)) return [];
  const rows = await db
    .select({ slip: payrollSlip, payMonth: payrollRun.payMonth, payOn: payrollRun.payOn })
    .from(payrollSlip)
    .innerJoin(payrollRun, eq(payrollRun.id, payrollSlip.runId))
    .where(and(eq(payrollSlip.employeeId, employeeId), VISIBLE_REVISION))
    .orderBy(desc(payrollRun.payMonth));
  return rows.map((r) => ({ id: r.slip.id, month: r.payMonth.slice(0, 7), payOn: r.payOn, revision: r.slip.revision, gross: toAmount(r.slip.grossAmount), deduction: toAmount(r.slip.deductionAmount), net: toAmount(r.slip.netAmount), items: r.slip.items, attendance: readFrozenAttendance(r.slip.attendance) }));
}

export type SlipDocument = MySlip & { employee: PayrollEmployee; /** 본인이 여는가(아니면 급여 권한자가 남의 명세를 연다) */ self: boolean };

/**
 * 명세 한 건(PDF·상세). 볼 수 있는 사람:
 * - 본인: **직원이 보는 차수**의 자기 줄만(옛 차수·초안 줄의 id 는 없는 것으로 답한다). 계정이 열람 보류 중이면 본인 것도 주지 않는다.
 * - 급여 권한자(`canPayroll`): 얼어 있는 줄(확정된 차수와 옛 차수). 입력 중인 초안 줄은 명세로 내주지 않는다.
 * 그 밖에는 null(핸들러가 404 로 답한다 — 그 id 의 명세가 있는지조차 알려 주지 않는다).
 */
export async function getSlipDocument(viewer: (PayrollViewer & { employeeId: number | null }) | null | undefined, slipId: number, db: DbOrTx = getDb()): Promise<SlipDocument | null> {
  if (!viewer || viewer.role === "floor" || viewer.mustChangePassword) return null;
  const [row] = await db
    .select({ slip: payrollSlip, run: { status: payrollRun.status, revision: payrollRun.revision, payMonth: payrollRun.payMonth, payOn: payrollRun.payOn }, employee: employeeColumns })
    .from(payrollSlip)
    .innerJoin(payrollRun, eq(payrollRun.id, payrollSlip.runId))
    .innerJoin(employee, eq(employee.id, payrollSlip.employeeId))
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(eq(payrollSlip.id, slipId))
    .limit(1);
  if (!row) return null;
  const visible = visibleRevision(row.run);
  if (visible === null || row.slip.revision > visible) return null; // 초안 줄
  // 열람 보류 중인 계정은 본인으로 치지 않는다(급여 권한자라면 아래에서 권한자로서 본다)
  const self = viewer.employeeId !== null && viewer.employeeId === row.slip.employeeId && !(await isSlipViewHeld(viewer.id, db));
  if (self) {
    if (row.slip.revision !== visible) return null;
  } else if (!(await getPayrollAccess(viewer, db)).canPayroll) return null;
  return {
    id: row.slip.id,
    month: row.run.payMonth.slice(0, 7),
    payOn: row.run.payOn,
    revision: row.slip.revision,
    gross: toAmount(row.slip.grossAmount),
    deduction: toAmount(row.slip.deductionAmount),
    net: toAmount(row.slip.netAmount),
    items: row.slip.items,
    attendance: readFrozenAttendance(row.slip.attendance),
    employee: row.employee,
    self,
  };
}

/** 담당자 지정 화면(대표만): 사무 계정 목록과 지정 여부. 대표가 아니면 null */
export async function listOfficerCandidates(viewer: PayrollViewer | null | undefined, db: DbOrTx = getDb()): Promise<OfficerCandidate[] | null> {
  const access = await getPayrollAccess(viewer, db);
  if (!access.isOwner) return null;
  const rows = await db
    .select({ userId: appUser.id, loginId: appUser.loginId, role: appUser.role, name: employee.name, departmentName: department.name })
    .from(appUser)
    .innerJoin(employee, eq(employee.id, appUser.employeeId))
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(and(eq(appUser.isActive, true), sql`${appUser.role} in ('manager','staff')`))
    .orderBy(asc(department.sortOrder), asc(appUser.loginId));
  return rows.map((r) => ({ ...r, isOfficer: access.officerIds.includes(r.userId) }));
}

/** 명세 열람이 보류된 계정 목록(대표만 — 담당자 화면에서 푼다). 대표가 아니면 null */
export async function listSlipHolds(viewer: PayrollViewer | null | undefined, db: DbOrTx = getDb()): Promise<SlipHoldRow[] | null> {
  if (!(await getPayrollAccess(viewer, db)).isOwner) return null;
  return listSlipHoldAccounts(db, await getSlipHoldUserIds(db));
}

/** 그 날짜가 든 달의 급여가 확정됐는가(/hr 화면의 "급여 확정됨(잠김)" 표시용. 금액과 무관한 상태만 읽는다) */
export async function isMonthLocked(month: string, db: DbOrTx = getDb()): Promise<boolean> {
  const [row] = await db.select({ id: payrollRun.id }).from(payrollRun).where(and(eq(payrollRun.payMonth, `${month}-01`), eq(payrollRun.status, "confirmed"))).limit(1);
  return !!row;
}
