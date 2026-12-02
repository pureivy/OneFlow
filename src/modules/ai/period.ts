import type { AiReportKind } from "@/db/schema";
import { addDays, isDateString } from "@/lib/dates";
import { monthEndOf, monthStartOf, type DateRange } from "@/modules/reports/period";
import { weekStartOf } from "@/modules/work/recurrence";

/**
 * AI 보고(M12)의 기간 계산. 순수 함수(클라이언트도 쓴다).
 * - daily·dashboard: 그 날 하루. weekly: 그 날짜가 속한 주(월~일). monthly: 그 날짜가 속한 달.
 * - `periodStart`가 `ai_report.period_start`다(weekly = 월요일, monthly = 1일 — DB CHECK 와 같다).
 */
export const AI_REPORT_KIND_LIST = ["daily", "weekly", "monthly", "dashboard"] as const satisfies readonly AiReportKind[];
/** 보고 화면에서 고르는 종류(현황판 요약은 현황판 패널에서만 만든다) */
export const REPORT_TAB_KINDS = ["daily", "weekly", "monthly"] as const satisfies readonly AiReportKind[];
export type ReportTabKind = (typeof REPORT_TAB_KINDS)[number];

export type ReportPeriod = { kind: AiReportKind; periodStart: string; /** 기간 전체(끝이 미래일 수 있다) */ range: DateRange };

export function isReportKind(value: unknown): value is AiReportKind {
  return typeof value === "string" && (AI_REPORT_KIND_LIST as readonly string[]).includes(value);
}

/** 날짜가 속한 기간. 날짜 모양이 아니면 null */
export function reportPeriod(kind: AiReportKind, date: string | null | undefined): ReportPeriod | null {
  if (!isDateString(date)) return null;
  if (kind === "weekly") {
    const from = weekStartOf(date);
    return { kind, periodStart: from, range: { from, to: addDays(from, 6) } };
  }
  if (kind === "monthly") {
    const from = monthStartOf(date);
    return { kind, periodStart: from, range: { from, to: monthEndOf(from) } };
  }
  return { kind, periodStart: date, range: { from: date, to: date } };
}

/** 화면 표시: "2026-12-01", "2026-11-30 ~ 2026-12-06", "2026년 12월" */
export function formatReportPeriod(period: Pick<ReportPeriod, "kind" | "range">): string {
  if (period.kind === "monthly") return `${Number(period.range.from.slice(0, 4))}년 ${Number(period.range.from.slice(5, 7))}월`;
  if (period.kind === "weekly") return `${period.range.from} ~ ${period.range.to}`;
  return period.range.from;
}
