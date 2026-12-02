import { and, asc, desc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { attendanceRecord, companyHoliday, department, employee, leaveGrant, leaveRequest, workTerm, type AttendanceSource, type LeaveGrantKind, type LeaveRequestStatus, type LeaveType, type LeaveUnit } from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";
import { canDecideLeave, canRegisterLeave, canSeeLeaveReason, isSelf, type AttendanceScope, type HrViewer } from "./access";
import {
  computeLeaveBalance,
  judgeRange,
  minutesFromSeoulMidnight,
  monthRange,
  shiftDate,
  summarize,
  termOn,
  weeklyReadRange,
  weeklyTable,
  weekStartOf,
  type AttendanceSettings,
  type DayResult,
  type LeaveBalance,
  type PeriodSummary,
  type WeekRow,
} from "./calc";
import { loadLeaveLedger } from "./leave-service";
import { getAttendanceSettings, type AttendanceSettingsView } from "./settings";
import { loadApprovedLeaves, loadAttendanceRows, loadHolidays, loadTermRows, toPunchSpec, toTermSpec, type AttendanceRow, type WorkTermRow } from "./store";

/**
 * 근태·휴가 조회(M13). 읽기 전용이고, 판정·시간 집계는 저장된 것이 아니라 여기서 `calc.ts`로 계산한 값이다.
 * - 날짜는 `clock`({ today, now })으로 받는다(서버 코드가 `lib/clock`에서 읽어 넘긴다).
 * - **근태 설정이 하나라도 빠지면 판정·집계를 0 으로 채우지 않고 null 로 돌려준다**(화면이 "설정 필요"와 빠진 항목을 보여 준다).
 *   출퇴근 기록 자체는 그대로 보인다.
 * - 범위(scope)는 부르는 쪽이 `access.ts`의 `attendanceScopeFor`로 정해 넘긴다. 금액은 어디에도 없다.
 * - 개인정보: `attendance_record.note`는 `includeNote`일 때만, 휴가 사유는 `canSeeLeaveReason`일 때만 돌려준다.
 * - 트랜잭션을 넘겨받을 수 있어 질의를 차례로 보낸다(Promise.all 금지).
 */
export type HrClock = { today: string; now: Date };

export type AttendanceEmployee = {
  id: number;
  employeeNo: string;
  name: string;
  departmentId: number | null;
  departmentName: string | null;
  hiredOn: string | null;
  resignedOn: string | null;
  isFieldWorker: boolean;
};

const employeeColumns = {
  id: employee.id,
  employeeNo: employee.employeeNo,
  name: employee.name,
  departmentId: employee.departmentId,
  departmentName: department.name,
  hiredOn: employee.hiredOn,
  resignedOn: employee.resignedOn,
  isFieldWorker: employee.isFieldWorker,
};

function scopeFilter(scope: AttendanceScope) {
  if (scope.kind === "department") return eq(employee.departmentId, scope.departmentId);
  if (scope.kind === "self") return eq(employee.id, scope.employeeId);
  return undefined;
}

/**
 * 근태 대상 직원 = 근무 형태가 하나라도 있는 직원. `activeFrom`을 주면 그 날 전에 퇴사한 사람은 뺀다.
 * 부서 순서 → 사번 순.
 */
export async function listAttendanceEmployees(scope: AttendanceScope, options: { activeFrom?: string } = {}, db: DbOrTx = getDb()): Promise<AttendanceEmployee[]> {
  if (scope.kind === "none") return [];
  const withTerm = db.select({ id: workTerm.employeeId }).from(workTerm);
  return db
    .select(employeeColumns)
    .from(employee)
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(and(inArray(employee.id, withTerm), scopeFilter(scope), options.activeFrom ? or(isNull(employee.resignedOn), gte(employee.resignedOn, options.activeFrom)) : undefined))
    .orderBy(asc(department.sortOrder), asc(employee.employeeNo));
}

/** 직원 고르기용(근무 형태 등록 등): 퇴사하지 않은 전 직원 */
export async function listEmployeeOptions(scope: AttendanceScope, db: DbOrTx = getDb()): Promise<AttendanceEmployee[]> {
  if (scope.kind === "none") return [];
  return db
    .select(employeeColumns)
    .from(employee)
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(and(scopeFilter(scope), isNull(employee.resignedOn)))
    .orderBy(asc(department.sortOrder), asc(employee.employeeNo));
}

export type RecordView = {
  id: number;
  workDate: string;
  /** 출근·퇴근(근무일 자정 기준 분. 다음 날이면 1440 이상) */
  inMin: number;
  outMin: number | null;
  inSource: AttendanceSource;
  outSource: AttendanceSource | null;
  breakMinutes: number | null;
  /** includeNote 일 때만 */
  note: string | null;
};

function toRecordView(row: AttendanceRow, includeNote: boolean): RecordView {
  return {
    id: row.id,
    workDate: row.workDate,
    inMin: minutesFromSeoulMidnight(row.workDate, row.clockInAt),
    outMin: row.clockOutAt ? minutesFromSeoulMidnight(row.workDate, row.clockOutAt) : null,
    inSource: row.inSource,
    outSource: row.outSource,
    breakMinutes: row.breakMinutes,
    note: includeNote ? row.note : null,
  };
}

export type DayView = DayResult & { record: RecordView | null };

type Judged = { days: DayView[]; records: RecordView[] };

/**
 * 직원들의 from ~ to 를 한 번에 읽어 판정한다. 주 누적 연장 때문에 from 이 속한 주의 월요일부터 읽는다(전월 포함).
 * settings 가 null 이면 days 는 비우고 records(찍힌 기록)만 돌려준다.
 */
async function judgeEmployees(
  db: DbOrTx,
  employees: readonly AttendanceEmployee[],
  from: string,
  to: string,
  clock: HrClock,
  settings: AttendanceSettings | null,
  includeNote: boolean,
): Promise<Map<number, Judged>> {
  const ids = employees.map((e) => e.id);
  const readFrom = weekStartOf(from);
  const records = await loadAttendanceRows(db, ids, readFrom, to);
  const out = new Map<number, Judged>();
  if (!settings) {
    for (const e of employees) out.set(e.id, { days: [], records: (records.get(e.id) ?? []).filter((r) => r.workDate >= from).map((r) => toRecordView(r, includeNote)) });
    return out;
  }
  const terms = await loadTermRows(db, ids);
  const leaves = await loadApprovedLeaves(db, ids, readFrom, to);
  const holidays = await loadHolidays(db, readFrom, to);
  const nowMin = minutesFromSeoulMidnight(clock.today, clock.now);
  for (const e of employees) {
    const rows = records.get(e.id) ?? [];
    const views = new Map(rows.map((r) => [r.workDate, toRecordView(r, includeNote)]));
    const days = judgeRange(
      {
        hiredOn: e.hiredOn,
        resignedOn: e.resignedOn,
        terms: (terms.get(e.id) ?? []).map(toTermSpec),
        punches: rows.map(toPunchSpec),
        leaves: leaves.get(e.id) ?? [],
        holidays,
        settings,
        today: clock.today,
        nowMin,
      },
      from,
      to,
    );
    out.set(e.id, { days: days.map((d) => ({ ...d, record: views.get(d.date) ?? null })), records: rows.filter((r) => r.workDate >= from).map((r) => toRecordView(r, includeNote)) });
  }
  return out;
}

async function getEmployee(employeeId: number, db: DbOrTx): Promise<AttendanceEmployee | null> {
  const [row] = await db.select(employeeColumns).from(employee).leftJoin(department, eq(department.id, employee.departmentId)).where(eq(employee.id, employeeId)).limit(1);
  return row ?? null;
}

export type EmployeeMonth = {
  employee: AttendanceEmployee;
  month: string;
  /** 근무 형태가 하나라도 있는가(없으면 근태 대상이 아니다) */
  hasTerm: boolean;
  /** 빠진 설정 항목 이름. 비어 있지 않으면 days·summary 는 null */
  missingSettings: string[];
  days: DayView[] | null;
  summary: PeriodSummary | null;
  /** 그 달에 찍힌 기록(설정이 없어도 보인다) */
  records: RecordView[];
};

/** 한 직원의 한 달(YYYY-MM) 근태. 합계는 그 달의 날만 더한다(주 누적 연장은 전월에서 이어 계산). */
export async function getEmployeeMonth(employeeId: number, month: string, clock: HrClock, options: { includeNote?: boolean } = {}, db: DbOrTx = getDb()): Promise<EmployeeMonth | null> {
  const target = await getEmployee(employeeId, db);
  if (!target) return null;
  const { from, to } = monthRange(month);
  const view = await getAttendanceSettings(db);
  const hasTerm = ((await loadTermRows(db, [employeeId])).get(employeeId) ?? []).length > 0;
  const judged = (await judgeEmployees(db, [target], from, to, clock, view.settings, options.includeNote ?? false)).get(employeeId) as Judged;
  return {
    employee: target,
    month,
    hasTerm,
    missingSettings: view.missingLabels,
    days: view.settings ? judged.days : null,
    summary: view.settings ? summarize(judged.days) : null,
    records: judged.records,
  };
}

export type DayBoardRow = { employee: AttendanceEmployee; day: DayView | null; record: RecordView | null };

/** 날짜별 부서 근태: 범위 안 근태 대상의 그 날 판정. 설정이 빠졌으면 day 는 null 이고 찍힌 기록만 있다. */
export async function getDayBoard(scope: AttendanceScope, date: string, clock: HrClock, options: { includeNote?: boolean } = {}, db: DbOrTx = getDb()): Promise<{ rows: DayBoardRow[]; missingSettings: string[] }> {
  const employees = await listAttendanceEmployees(scope, { activeFrom: date }, db);
  const view = await getAttendanceSettings(db);
  const judged = await judgeEmployees(db, employees, date, date, clock, view.settings, options.includeNote ?? false);
  return {
    missingSettings: view.missingLabels,
    rows: employees.map((e) => {
      const j = judged.get(e.id) as Judged;
      return { employee: e, day: j.days[0] ?? null, record: j.days[0]?.record ?? j.records[0] ?? null };
    }),
  };
}

export type AnomalyKind = "missing_out" | "absent" | "over_max_shift" | "cross_midnight" | "worked_on_leave";
export type Anomaly = { employeeId: number; employeeName: string; date: string; kind: AnomalyKind };
export const ANOMALY_LABELS: Record<AnomalyKind, string> = { missing_out: "퇴근 누락", absent: "결근", over_max_shift: "최대 근무 시간 초과", cross_midnight: "자정을 넘긴 근무", worked_on_leave: "휴가일 근무" };

export type SummaryRow = { employee: AttendanceEmployee; summary: PeriodSummary };
export type MonthlySummary = {
  month: string;
  missingSettings: string[];
  /** 설정이 빠졌으면 null */
  rows: SummaryRow[] | null;
  total: PeriodSummary | null;
  anomalies: Anomaly[];
  /** 정정된 기록 건수(그 달) */
  correctedCount: number;
  /** 최대 근무 시간 설정(이상 목록의 문구용) */
  maxShiftHours: number | null;
  /** 주별 근로시간 표(직원별). 설정이 빠졌으면 null */
  weekly: WeeklyRow[] | null;
  /** 이 집계에 쓴 근태 설정(급여 확정 때 요약과 함께 얼린다). 설정이 빠졌으면 null */
  settings: AttendanceSettings | null;
};
export type WeeklyRow = { employee: AttendanceEmployee; weeks: WeekRow[] };

function anomaliesOf(e: AttendanceEmployee, days: readonly DayView[]): Anomaly[] {
  const out: Anomaly[] = [];
  for (const d of days) {
    const base = { employeeId: e.id, employeeName: e.name, date: d.date };
    if (d.flags.missingOut) out.push({ ...base, kind: "missing_out" });
    if (d.flags.absent) out.push({ ...base, kind: "absent" });
    if (d.flags.overMaxShift) out.push({ ...base, kind: "over_max_shift" });
    if (d.flags.crossMidnight) out.push({ ...base, kind: "cross_midnight" });
    if (d.flags.workedOnLeave) out.push({ ...base, kind: "worked_on_leave" });
  }
  return out;
}

/**
 * 월 근태 집계표(hr.manage). 화면과 CSV 가 이 함수 하나를 쓴다. 금액은 없다.
 * 주별 근로시간 표(`weekly` — M14, 시급제 직원의 주휴 판단 자료)도 **같은 일별 판정**에서 묶는다: 그 달 1일이 속한 주의 월요일부터
 * 말일이 속한 주의 일요일까지 한 번에 판정하고(달을 넘는 주는 앞뒤 달의 기록을 읽는다), 월 합계는 그 가운데 그 달의 날만 더한다.
 */
export async function getMonthlySummary(month: string, clock: HrClock, scope: AttendanceScope = { kind: "all" }, db: DbOrTx = getDb()): Promise<MonthlySummary> {
  const { from, to } = monthRange(month);
  const employees = await listAttendanceEmployees(scope, { activeFrom: from }, db);
  const view = await getAttendanceSettings(db);
  if (!view.settings) return { month, missingSettings: view.missingLabels, rows: null, total: null, anomalies: [], correctedCount: 0, maxShiftHours: view.raw.maxShiftHours ?? null, weekly: null, settings: null };
  const read = weeklyReadRange(month);
  const judged = await judgeEmployees(db, employees, read.from, read.to, clock, view.settings, false);
  const termRows = await loadTermRows(db, employees.map((e) => e.id));
  const rows: SummaryRow[] = [];
  const weekly: WeeklyRow[] = [];
  const anomalies: Anomaly[] = [];
  const all: DayView[] = [];
  for (const e of employees) {
    const wide = (judged.get(e.id) as Judged).days;
    const days = wide.filter((d) => d.date >= from && d.date <= to);
    rows.push({ employee: e, summary: summarize(days) });
    weekly.push({ employee: e, weeks: weeklyTable(wide, (termRows.get(e.id) ?? []).map(toTermSpec), month, clock.today) });
    anomalies.push(...anomaliesOf(e, days));
    all.push(...days);
  }
  const total = summarize(all);
  anomalies.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.employeeId - b.employeeId));
  return { month, missingSettings: [], rows, total, anomalies, correctedCount: total.correctedCount, maxShiftHours: view.settings.maxShiftHours, weekly, settings: view.settings };
}

export type PunchState = {
  /** 오늘 적용되는 근무 형태가 있고 재직 중인가. false 면 카드·버튼을 그리지 않는다 */
  eligible: boolean;
  /** 오늘 기록 */
  today: { inMin: number; outMin: number | null } | null;
  /** 지금 "퇴근"으로 닫을 수 있는 열린 기록(오늘 것 또는 max_shift_hours 안의 어제 것) */
  open: { workDate: string; inMin: number } | null;
  canClockIn: boolean;
  canClockOut: boolean;
};

const NOT_ELIGIBLE: PunchState = { eligible: false, today: null, open: null, canClockIn: false, canClockOut: false };

export async function getPunchState(employeeId: number | null, clock: HrClock, db: DbOrTx = getDb()): Promise<PunchState> {
  if (employeeId === null) return NOT_ELIGIBLE;
  const terms = (await loadTermRows(db, [employeeId])).get(employeeId) ?? [];
  if (!termOn(terms.map(toTermSpec), clock.today)) return NOT_ELIGIBLE;
  const target = await getEmployee(employeeId, db);
  if (!target || (target.resignedOn !== null && target.resignedOn < clock.today) || (target.hiredOn !== null && target.hiredOn > clock.today)) return NOT_ELIGIBLE;
  const rows = (await loadAttendanceRows(db, [employeeId], shiftDate(clock.today, -2), clock.today)).get(employeeId) ?? [];
  const todayRow = rows.find((r) => r.workDate === clock.today) ?? null;
  const { raw } = await getAttendanceSettings(db);
  // 퇴근으로 닫을 수 있는 것은 가장 최근 기록뿐이다(`clockOut`과 같은 조건 — 그 앞의 열린 기록은 정정 대상)
  const latest = rows.at(-1) ?? null;
  const lastOpen = latest && latest.clockOutAt === null ? latest : null;
  let open: PunchState["open"] = null;
  if (lastOpen) {
    const elapsed = clock.now.getTime() - lastOpen.clockInAt.getTime();
    const closable = raw.maxShiftHours !== null && raw.maxShiftHours !== undefined ? elapsed <= raw.maxShiftHours * 3_600_000 : lastOpen.workDate === clock.today;
    if (closable) open = { workDate: lastOpen.workDate, inMin: minutesFromSeoulMidnight(lastOpen.workDate, lastOpen.clockInAt) };
  }
  const beforeStart = raw.startOn !== null && raw.startOn !== undefined && clock.today < raw.startOn;
  return {
    eligible: true,
    today: todayRow ? { inMin: minutesFromSeoulMidnight(todayRow.workDate, todayRow.clockInAt), outMin: todayRow.clockOutAt ? minutesFromSeoulMidnight(todayRow.workDate, todayRow.clockOutAt) : null } : null,
    open,
    canClockIn: todayRow === null && !beforeStart,
    canClockOut: open !== null,
  };
}

// ── 휴가 ────────────────────────────────────────────────────────────────────
export type LeaveView = {
  id: number;
  employeeId: number;
  employeeName: string;
  departmentName: string | null;
  leaveType: LeaveType;
  unit: LeaveUnit;
  startOn: string;
  endOn: string;
  days: number;
  status: LeaveRequestStatus;
  /** 대리 등록(신청과 승인이 같은 계정) */
  registered: boolean;
  /** 볼 수 있는 사람에게만(본인·승인 권한자). 아니면 null */
  reason: string | null;
  decideNote: string | null;
  /** 사유를 볼 수 있는 사람인가(없어서 null 인 것과 가려서 null 인 것을 화면이 구분한다) */
  reasonVisible: boolean;
  canDecide: boolean;
  /** 취소할 수 있는가: 승인 대기는 본인, 승인된 것은 승인 권한자·관리 담당 */
  canCancel: boolean;
};

const leaveColumns = {
  id: leaveRequest.id,
  employeeId: leaveRequest.employeeId,
  employeeName: employee.name,
  departmentId: employee.departmentId,
  departmentName: department.name,
  leaveType: leaveRequest.leaveType,
  unit: leaveRequest.unit,
  startOn: leaveRequest.startOn,
  endOn: leaveRequest.endOn,
  days: leaveRequest.days,
  status: leaveRequest.status,
  requestedBy: leaveRequest.requestedBy,
  decidedBy: leaveRequest.decidedBy,
  reason: leaveRequest.reason,
  decideNote: leaveRequest.decideNote,
};

type LeaveRaw = { id: number; employeeId: number; employeeName: string; departmentId: number | null; departmentName: string | null; leaveType: LeaveType; unit: LeaveUnit; startOn: string; endOn: string; days: string; status: LeaveRequestStatus; requestedBy: number; decidedBy: number | null; reason: string | null; decideNote: string | null };

/** 사유는 `canSeeLeaveReason`일 때만 싣는다. 그 밖에는 유형·기간만 나간다. */
function toLeaveView(row: LeaveRaw, viewer: HrViewer): LeaveView {
  const target = { employeeId: row.employeeId, departmentId: row.departmentId };
  const visible = canSeeLeaveReason(viewer, target);
  return {
    id: row.id,
    employeeId: row.employeeId,
    employeeName: row.employeeName,
    departmentName: row.departmentName,
    leaveType: row.leaveType,
    unit: row.unit,
    startOn: row.startOn,
    endOn: row.endOn,
    days: Number(row.days),
    status: row.status,
    registered: row.decidedBy !== null && row.decidedBy === row.requestedBy,
    reason: visible ? row.reason : null,
    decideNote: visible ? row.decideNote : null,
    reasonVisible: visible,
    canDecide: row.status === "requested" && canDecideLeave(viewer, target),
    canCancel: (row.status === "requested" && isSelf(viewer, target)) || (row.status === "approved" && canRegisterLeave(viewer, target)),
  };
}

function leaveSelect(db: DbOrTx) {
  return db.select(leaveColumns).from(leaveRequest).innerJoin(employee, eq(employee.id, leaveRequest.employeeId)).leftJoin(department, eq(department.id, employee.departmentId));
}

/** 내 휴가 신청 목록(최근 것부터 50건) */
export async function listMyLeaves(viewer: HrViewer, db: DbOrTx = getDb()): Promise<LeaveView[]> {
  if (viewer.employeeId === null) return [];
  const rows = await leaveSelect(db).where(eq(leaveRequest.employeeId, viewer.employeeId)).orderBy(desc(leaveRequest.startOn), desc(leaveRequest.id)).limit(50);
  return rows.map((r) => toLeaveView(r, viewer));
}

/** 내가 승인·반려할 수 있는 승인 대기 휴가 */
export async function listPendingLeaves(viewer: HrViewer, db: DbOrTx = getDb()): Promise<LeaveView[]> {
  if (viewer.role === "floor" || (viewer.role === "staff" && !viewer.isAdmin)) return [];
  const rows = await leaveSelect(db).where(eq(leaveRequest.status, "requested")).orderBy(asc(leaveRequest.startOn), asc(leaveRequest.id));
  return rows.map((r) => toLeaveView(r, viewer)).filter((l) => l.canDecide);
}

/** 범위 안 직원들의 휴가(기간에 걸친 것, 취소·반려 포함). 사유는 볼 수 있는 사람에게만. */
export async function listLeavesInScope(scope: AttendanceScope, viewer: HrViewer, range: { from: string; to: string }, db: DbOrTx = getDb()): Promise<LeaveView[]> {
  if (scope.kind === "none") return [];
  const rows = await leaveSelect(db)
    .where(and(scopeFilter(scope), lte(leaveRequest.startOn, range.to), gte(leaveRequest.endOn, range.from)))
    .orderBy(desc(leaveRequest.startOn), desc(leaveRequest.id))
    .limit(200);
  return rows.map((r) => toLeaveView(r, viewer));
}

export type LeaveOverview = { balance: LeaveBalance; /** 승인 대기 중인 연차 일수 */ pendingDays: number };

/** 연차 잔여(asOf): 부여·귀속·초과 사용, 그리고 승인 대기 일수(잔여에서 빼지 않고 따로 보여 준다). */
export async function getLeaveOverview(employeeId: number, asOf: string, db: DbOrTx = getDb()): Promise<LeaveOverview | null> {
  const target = await getEmployee(employeeId, db);
  if (!target) return null;
  const terms = ((await loadTermRows(db, [employeeId])).get(employeeId) ?? []).map(toTermSpec);
  const ledger = await loadLeaveLedger(db, target, terms);
  const pending = await db
    .select({ days: leaveRequest.days })
    .from(leaveRequest)
    .where(and(eq(leaveRequest.employeeId, employeeId), eq(leaveRequest.status, "requested"), eq(leaveRequest.leaveType, "annual")));
  return { balance: computeLeaveBalance(ledger.grants, ledger.uses, asOf), pendingDays: pending.reduce((sum, p) => sum + Number(p.days), 0) };
}

// ── 기준 자료(설정 탭) ──────────────────────────────────────────────────────
export type WorkTermView = WorkTermRow & { employeeName: string; employeeNo: string; departmentName: string | null };

export async function listWorkTerms(db: DbOrTx = getDb()): Promise<WorkTermView[]> {
  const rows = await db
    .select({ term: workTerm, employeeName: employee.name, employeeNo: employee.employeeNo, departmentName: department.name })
    .from(workTerm)
    .innerJoin(employee, eq(employee.id, workTerm.employeeId))
    .leftJoin(department, eq(department.id, employee.departmentId))
    .orderBy(asc(employee.employeeNo), desc(workTerm.effectiveFrom));
  return rows.map((r) => ({ ...r.term, employeeName: r.employeeName, employeeNo: r.employeeNo, departmentName: r.departmentName }));
}

export async function listCompanyHolidays(db: DbOrTx = getDb()) {
  return db.select({ id: companyHoliday.id, holidayOn: companyHoliday.holidayOn, name: companyHoliday.name, isPaid: companyHoliday.isPaid }).from(companyHoliday).orderBy(desc(companyHoliday.holidayOn)).limit(200);
}
export type CompanyHolidayView = Awaited<ReturnType<typeof listCompanyHolidays>>[number];

export type LeaveGrantView = { id: number; employeeId: number; employeeName: string; employeeNo: string; kind: LeaveGrantKind; days: number; grantedOn: string; expiresOn: string | null; note: string | null };

export async function listLeaveGrants(db: DbOrTx = getDb()): Promise<LeaveGrantView[]> {
  const rows = await db
    .select({ id: leaveGrant.id, employeeId: leaveGrant.employeeId, employeeName: employee.name, employeeNo: employee.employeeNo, kind: leaveGrant.kind, days: leaveGrant.days, grantedOn: leaveGrant.grantedOn, expiresOn: leaveGrant.expiresOn, note: leaveGrant.note })
    .from(leaveGrant)
    .innerJoin(employee, eq(employee.id, leaveGrant.employeeId))
    .orderBy(asc(employee.employeeNo), desc(leaveGrant.grantedOn), desc(leaveGrant.id))
    .limit(500);
  return rows.map((r) => ({ ...r, days: Number(r.days) }));
}

export type LeaveBalanceRow = { employee: AttendanceEmployee; overview: LeaveOverview };

/** 근태 대상 직원들의 연차 잔여(설정 탭의 표) */
export async function listLeaveBalances(asOf: string, db: DbOrTx = getDb()): Promise<LeaveBalanceRow[]> {
  const employees = await listAttendanceEmployees({ kind: "all" }, { activeFrom: asOf }, db);
  const out: LeaveBalanceRow[] = [];
  for (const e of employees) {
    const overview = await getLeaveOverview(e.id, asOf, db);
    if (overview) out.push({ employee: e, overview });
  }
  return out;
}

// ── 현황판 ──────────────────────────────────────────────────────────────────
export type TodayAttendance = {
  /** 범위 안 근태 대상 수 */
  targets: number;
  /** 오늘 출근 기록이 있는 사람 */
  present: number;
  /** 소정근로일인데 아직 출근 기록이 없는 사람(종일 휴가 제외) */
  notIn: number;
  /** 종일 휴가 */
  onLeave: number;
  /** 퇴근 누락(최근 `ATTENTION_DAYS`일의 열린 기록 중 최대 근무 시간을 넘긴 것) */
  missingOut: number;
};

/** 결근·퇴근 누락을 찾는 범위: 근태 기록 시작일 이후 ~ 어제, 최근 31일까지만 */
export const ATTENTION_DAYS = 31;

export type AttendanceAttention = { missingSettings: string[]; hasTargets: boolean; today: TodayAttendance | null; missingOut: number; absent: number };

/**
 * 현황판의 근태 요약과 주의 필요. 근태 대상이 한 명도 없으면 아무것도 계산하지 않는다(hasTargets = false).
 * 설정이 빠졌으면 today 는 null 이고 건수는 0 이다(잘못된 판정을 띄우지 않는다).
 */
export async function getAttendanceAttention(scope: AttendanceScope, clock: HrClock, db: DbOrTx = getDb()): Promise<AttendanceAttention> {
  const from = shiftDate(clock.today, -ATTENTION_DAYS);
  const employees = await listAttendanceEmployees(scope, { activeFrom: from }, db);
  if (employees.length === 0) return { missingSettings: [], hasTargets: false, today: null, missingOut: 0, absent: 0 };
  const view = await getAttendanceSettings(db);
  if (!view.settings) return { missingSettings: view.missingLabels, hasTargets: true, today: null, missingOut: 0, absent: 0 };
  const judged = await judgeEmployees(db, employees, from, clock.today, clock, view.settings, false);
  const today: TodayAttendance = { targets: 0, present: 0, notIn: 0, onLeave: 0, missingOut: 0 };
  let absent = 0;
  for (const e of employees) {
    const days = (judged.get(e.id) as Judged).days;
    for (const d of days) {
      if (d.flags.missingOut) today.missingOut += 1;
      if (d.flags.absent) absent += 1;
      if (d.date !== clock.today || d.status === "not_employed" || d.status === "no_term" || d.status === "out_of_scope") continue;
      today.targets += 1;
      if (d.record) today.present += 1;
      else if (d.status === "leave") today.onLeave += 1;
      else if (d.status === "not_in") today.notIn += 1;
    }
  }
  return { missingSettings: [], hasTargets: true, today, missingOut: today.missingOut, absent };
}

/** 근태 대상(근무 형태)이 한 명이라도 있는가 — 설정 누락 경고를 띄울지 정한다 */
export async function hasAnyWorkTerm(db: DbOrTx = getDb()): Promise<boolean> {
  return (await db.select({ id: workTerm.id }).from(workTerm).limit(1)).length > 0;
}

/** 설정 화면용 */
export async function getSettingsView(db: DbOrTx = getDb()): Promise<AttendanceSettingsView> {
  return getAttendanceSettings(db);
}

/** 정정 화면용: 한 직원의 최근 기록(메모 포함 — hr.manage 만 부른다) */
export async function listRecentRecords(employeeId: number, limit = 40, db: DbOrTx = getDb()): Promise<RecordView[]> {
  const rows = await db.select().from(attendanceRecord).where(eq(attendanceRecord.employeeId, employeeId)).orderBy(desc(attendanceRecord.workDate)).limit(limit);
  return rows.map((r) => toRecordView(r, true));
}
