import { can, type AuthUser } from "@/lib/authz";
import { toCsv, type CsvCell } from "@/lib/csv";
import { getDb, type DbOrTx } from "@/lib/db";
import { formatHourMinute, type PeriodSummary } from "./calc";
import { getMonthlySummary, type HrClock, type MonthlySummary } from "./queries";

/**
 * 월 근태 집계표 CSV(M13). `GET /api/hr/summary` 가 부르는 본체이고 Next API 를 쓰지 않는다(통합 테스트가 직접 부른다).
 * - 순서: 로그인(401) → 비밀번호 변경 대상·현장 단말(403) → hr.manage 아니면 403 → 달 형식(400) → CSV.
 * - 화면(`/hr?tab=summary`)과 같은 `getMonthlySummary` 를 쓴다. 그래서 CSV 의 합계가 화면 합계와 같다.
 * - **금액은 없다.** 세무사·노무사에게 넘기는 시간·일수 자료다. 형식은 `lib/csv.ts`(UTF-8 BOM, CRLF, 수식 방어).
 * - 근태 설정이 빠졌으면 숫자를 0 으로 채우지 않고 409 와 빠진 항목 이름을 돌려준다(화면은 버튼 대신 "설정 필요"를 보여 주고,
 *   주소로 직접 온 사람은 핸들러가 적어 주는 안내 글을 본다).
 */
export const SUMMARY_CSV_HEADER = [
  "사번",
  "이름",
  "부서",
  "근로일수",
  "실근로(분)",
  "정규(분)",
  "법내 연장(분)",
  "연장(분)",
  "야간(분)",
  "휴일(분)",
  "휴일초과(분)",
  "유급휴가(일)",
  "무급휴가(일)",
  "결근(일)",
  "지각(회)",
  "지각(분)",
  "조퇴(회)",
  "조퇴(분)",
  "부족(분)",
  "퇴근 누락(건)",
  "정정(건)",
  "실근로(시간:분)",
  "연장(시간:분)",
] as const;

export function summaryCells(s: PeriodSummary): CsvCell[] {
  return [
    s.workDays,
    s.worked,
    s.regular,
    s.withinLegal,
    s.overtime,
    s.night,
    s.holiday,
    s.holidayOver,
    s.paidLeaveDays,
    s.unpaidLeaveDays,
    s.absentDays,
    s.lateCount,
    s.lateMinutes,
    s.earlyCount,
    s.earlyMinutes,
    s.shortfall,
    s.missingOutCount,
    s.correctedCount,
    formatHourMinute(s.worked),
    formatHourMinute(s.overtime),
  ];
}

export function summaryToCsv(summary: MonthlySummary): string {
  const rows = (summary.rows ?? []).map((r) => [r.employee.employeeNo, r.employee.name, r.employee.departmentName ?? "", ...summaryCells(r.summary)]);
  return toCsv(SUMMARY_CSV_HEADER, rows);
}

/** 주별 근로시간 표(M14 — 시급제 직원의 주휴 판단 자료. 판단·금액 없음). 직원 × 그 달에 주휴일이 든 주(월~일) */
export const WEEKLY_CSV_HEADER = ["사번", "이름", "부서", "주 시작(월)", "주 끝(일)", "주휴일", "소정근로일(일)", "근로일수", "실근로(분)", "실근로(시간:분)", "결근(일)", "무급휴가(일)", "유급휴가(일)", "퇴근 누락(건)", "소정근로일 개근"] as const;

export function perfectLabel(perfect: boolean | null): string {
  return perfect === null ? "판정 보류" : perfect ? "개근" : "개근 아님";
}

export function weeklyToCsv(summary: MonthlySummary): string {
  const rows = (summary.weekly ?? []).flatMap((r) =>
    r.weeks.map((w): CsvCell[] => [r.employee.employeeNo, r.employee.name, r.employee.departmentName ?? "", w.weekStart, w.weekEnd, w.restDate, w.scheduledDays, w.workDays, w.worked, formatHourMinute(w.worked), w.absentDays, w.unpaidLeaveDays, w.paidLeaveDays, w.missingOutCount, perfectLabel(w.perfect)]),
  );
  return toCsv(WEEKLY_CSV_HEADER, rows);
}

export function canExportAttendance(user: (AuthUser & { mustChangePassword?: boolean }) | null | undefined): boolean {
  return !!user && user.role !== "floor" && !user.mustChangePassword && can(user, "hr.manage");
}

export type AttendanceExportResponse = { status: 401 | 403 | 400 } | { status: 409; /** 빠진 근태 설정의 화면 이름 */ missing: string[] } | { status: 200; csv: string; asciiName: string; fileName: string; rowCount: number };

export async function runAttendanceExport(user: (AuthUser & { mustChangePassword?: boolean }) | null, month: string | null, clock: HrClock, db: DbOrTx = getDb(), table: "summary" | "weekly" = "summary"): Promise<AttendanceExportResponse> {
  if (!user) return { status: 401 };
  if (!canExportAttendance(user)) return { status: 403 };
  const target = month ?? clock.today.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(target)) return { status: 400 };
  const summary = await getMonthlySummary(target, clock, { kind: "all" }, db);
  if (summary.rows === null) return { status: 409, missing: summary.missingSettings };
  if (table === "weekly") {
    const csv = weeklyToCsv(summary);
    return { status: 200, csv, asciiName: `oneflow-attendance-weekly-${target.replace("-", "")}.csv`, fileName: `주별 근로시간 표 ${target}.csv`, rowCount: (summary.weekly ?? []).reduce((n, r) => n + r.weeks.length, 0) };
  }
  return { status: 200, csv: summaryToCsv(summary), asciiName: `oneflow-attendance-${target.replace("-", "")}.csv`, fileName: `월 근태 집계표 ${target}.csv`, rowCount: summary.rows.length };
}
