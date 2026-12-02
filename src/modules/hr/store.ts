import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { attendanceRecord, companyHoliday, leaveRequest, workTerm, WORK_WEEKDAY_COLUMNS } from "@/db/schema";
import type { DbOrTx } from "@/lib/db";
import { minutesFromSeoulMidnight, type HolidaySpec, type LeaveSpec, type PunchSpec, type WorkTermSpec } from "./calc";

/**
 * 근태 계산에 넣을 행을 읽어 calc 의 입력 모양으로 바꾼다(읽기 전용. service 와 queries 가 함께 쓴다).
 * 트랜잭션을 넘겨받을 수 있으므로 **질의를 겹쳐 보내지 않는다**(Promise.all 금지 — 부르는 쪽도 차례로 부른다).
 */
export type WorkTermRow = typeof workTerm.$inferSelect;
export type AttendanceRow = typeof attendanceRecord.$inferSelect;

export function toTermSpec(row: WorkTermRow): WorkTermSpec {
  return {
    effectiveFrom: row.effectiveFrom,
    workdays: WORK_WEEKDAY_COLUMNS.map((column) => row[column]),
    weeklyRestWeekday: row.weeklyRestWeekday,
    startMin: row.startMin,
    endMin: row.endMin,
    breakStartMin: row.breakStartMin,
    breakEndMin: row.breakEndMin,
  };
}

export function toPunchSpec(row: Pick<AttendanceRow, "workDate" | "clockInAt" | "clockOutAt" | "breakMinutes" | "inSource" | "outSource">): PunchSpec {
  return {
    workDate: row.workDate,
    inMin: minutesFromSeoulMidnight(row.workDate, row.clockInAt),
    outMin: row.clockOutAt ? minutesFromSeoulMidnight(row.workDate, row.clockOutAt) : null,
    breakMinutes: row.breakMinutes,
    corrected: row.inSource === "manual" || row.outSource === "manual",
  };
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => number): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const row of rows) {
    const list = out.get(keyOf(row));
    if (list) list.push(row);
    else out.set(keyOf(row), [row]);
  }
  return out;
}

/** 직원별 근무 형태 이력(시작일 오름차순). 근무 형태가 없는 직원은 지도에 없다 */
export async function loadTermRows(db: DbOrTx, employeeIds?: readonly number[]): Promise<Map<number, WorkTermRow[]>> {
  if (employeeIds && employeeIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(workTerm)
    .where(employeeIds ? inArray(workTerm.employeeId, [...employeeIds]) : undefined)
    .orderBy(asc(workTerm.employeeId), asc(workTerm.effectiveFrom));
  return groupBy(rows, (r) => r.employeeId);
}

export async function loadTerms(db: DbOrTx, employeeId: number): Promise<WorkTermSpec[]> {
  return ((await loadTermRows(db, [employeeId])).get(employeeId) ?? []).map(toTermSpec);
}

export async function loadHolidays(db: DbOrTx, from: string, to: string): Promise<HolidaySpec[]> {
  const rows = await db
    .select({ date: companyHoliday.holidayOn, isPaid: companyHoliday.isPaid })
    .from(companyHoliday)
    .where(and(gte(companyHoliday.holidayOn, from), lte(companyHoliday.holidayOn, to)))
    .orderBy(asc(companyHoliday.holidayOn));
  return rows;
}

export async function loadAttendanceRows(db: DbOrTx, employeeIds: readonly number[], from: string, to: string): Promise<Map<number, AttendanceRow[]>> {
  if (employeeIds.length === 0) return new Map();
  const rows = await db
    .select()
    .from(attendanceRecord)
    .where(and(inArray(attendanceRecord.employeeId, [...employeeIds]), gte(attendanceRecord.workDate, from), lte(attendanceRecord.workDate, to)))
    .orderBy(asc(attendanceRecord.workDate));
  return groupBy(rows, (r) => r.employeeId);
}

/** 기간에 걸친 승인된 휴가(직원별) */
export async function loadApprovedLeaves(db: DbOrTx, employeeIds: readonly number[], from: string, to: string): Promise<Map<number, (LeaveSpec & { id: number })[]>> {
  if (employeeIds.length === 0) return new Map();
  const rows = await db
    .select({ id: leaveRequest.id, employeeId: leaveRequest.employeeId, startOn: leaveRequest.startOn, endOn: leaveRequest.endOn, unit: leaveRequest.unit, type: leaveRequest.leaveType })
    .from(leaveRequest)
    .where(and(inArray(leaveRequest.employeeId, [...employeeIds]), eq(leaveRequest.status, "approved"), lte(leaveRequest.startOn, to), gte(leaveRequest.endOn, from)))
    .orderBy(asc(leaveRequest.startOn), asc(leaveRequest.id));
  return groupBy(rows, (r) => r.employeeId);
}
