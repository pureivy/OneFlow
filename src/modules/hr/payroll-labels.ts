import type { PayrollItemKind, PayrollRunStatus } from "@/db/schema";
import type { AttendanceSettings, PeriodSummary, WeekRow } from "./calc";

/**
 * 급여(M14)의 용어·상수·순수 계산(클라이언트 컴포넌트도 쓴다 — import 는 타입뿐이다).
 * **시스템은 급여를 계산하지 않는다.** 세무사·노무사 사무실이 만든 월 급여 내역을 옮겨 적는 화면이고,
 * 통상시급·배율·보험요율·세액표 같은 값은 코드·설정 어디에도 없다.
 */
export const PAYROLL_STATUS_LABELS: Record<PayrollRunStatus, string> = { draft: "입력 중", confirmed: "확정" };
export const PAYROLL_KIND_LABELS: Record<PayrollItemKind, string> = { pay: "지급", deduction: "공제" };

export const MAX_SLIP_ITEMS = 40;
export const MAX_ITEM_LABEL = 40;
export const MAX_ITEM_BASIS = 200;
export const MAX_PAYROLL_NOTE = 500;

/** 급여 CSV 가져오기 양식(고정). 구분은 지급·공제, 그리고 대조용으로 실지급(선택 — 그 직원의 지급 − 공제와 다르면 오류) */
export const PAYROLL_IMPORT_HEADER = ["사번", "구분", "항목", "금액", "계산방법"] as const;
export const PAYROLL_IMPORT_NET_KIND = "실지급";
export const MAX_PAYROLL_IMPORT_ROWS = 2000;
export const MAX_PAYROLL_IMPORT_CHARS = 500_000;

export const PAYROLL_FORBIDDEN_MESSAGE = "급여는 대표와 대표가 지정한 급여 담당자만 다룰 수 있습니다.";
export const OWN_SLIP_MESSAGE = "급여 담당자 본인의 명세는 대표만 입력·수정할 수 있습니다.";
export const NET_NEGATIVE_MESSAGE = "공제 합계가 지급 합계보다 큽니다. 항목과 금액을 확인해 주세요.";
export const NET_MISMATCH_MESSAGE = "지급 합계에서 공제 합계를 뺀 값이 입력한 실지급액과 다릅니다. 항목 금액을 확인해 주세요.";
export const RUN_CONFIRMED_MESSAGE = "확정된 급여 월은 고칠 수 없습니다. 고치려면 대표가 마감을 해제해야 합니다.";
export const RUN_STALE_MESSAGE = "급여 월을 찾을 수 없습니다. 화면을 새로 고쳐 주세요.";

/** 확정 때 명세 줄에 얼리는 그 직원의 월 근태 요약(금액 없음). `payroll_slip.attendance` */
export type FrozenAttendance = {
  version: 1;
  /** "YYYY-MM" */
  month: string;
  /** 얼린 날(서울) */
  asOf: string;
  summary: PeriodSummary;
  weeks: WeekRow[];
  /** 그때의 근태 설정(같은 기록이라도 설정이 바뀌면 집계가 달라지므로 함께 남긴다) */
  settings: AttendanceSettings;
};

export function readFrozenAttendance(value: unknown): FrozenAttendance | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Partial<FrozenAttendance>;
  return v.version === 1 && typeof v.month === "string" && typeof v.summary === "object" && v.summary !== null && Array.isArray(v.weeks) ? (v as FrozenAttendance) : null;
}

/** "YYYY-MM" 인가 */
export function isPayMonth(text: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(text);
}

export function monthLabel(month: string): string {
  return `${month.slice(0, 4)}년 ${Number(month.slice(5, 7))}월`;
}

/** 직원이 볼 수 있는 차수: 확정이면 그 차수, 입력 중이면 직전 차수(1차 초안이면 없음). **급여 월 단위로 정한다.** */
export function visibleRevision(run: { status: PayrollRunStatus; revision: number }): number | null {
  if (run.status === "confirmed") return run.revision;
  return run.revision > 1 ? run.revision - 1 : null;
}

const hm = (minutes: number): string => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

/** 명세서·화면에 싣는 근태 요약 줄(이름, 값). 0 인 항목은 근로일수·실근로만 빼고 싣지 않는다. 금액 없음 */
export function attendanceLines(summary: PeriodSummary): [string, string][] {
  const lines: [string, string][] = [
    ["근로일수", `${summary.workDays}일`],
    ["실근로 시간", hm(summary.worked)],
  ];
  const optional: [string, number, (n: number) => string][] = [
    ["연장 근로", summary.overtime, hm],
    ["야간 근로", summary.night, hm],
    ["휴일 근로", summary.holiday, hm],
    ["유급휴가", summary.paidLeaveDays, (n) => `${n}일`],
    ["무급휴가", summary.unpaidLeaveDays, (n) => `${n}일`],
    ["결근", summary.absentDays, (n) => `${n}일`],
  ];
  for (const [label, value, format] of optional) if (value > 0) lines.push([label, format(value)]);
  return lines;
}
