import { and, desc, eq, lte, sql } from "drizzle-orm";
import { aiReport, appUser, employee, type AiReportKind, type AiReportSource } from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";
import { readSnapshot, type ReportSnapshot } from "./snapshot";

/**
 * 저장된 AI 보고 읽기(M12). 화면은 이 조회만 쓴다 — 렌더 경로에서 모델을 부르거나 스냅샷을 다시 만들지 않는다.
 * 스냅샷에 금액이 있으므로 `includeAmount`(= `canUseAi(user)`: report.view + view_amount)가 false 면 null 을 돌려준다.
 */
export type AiOptions = { includeAmount: boolean };

export type StoredReport = {
  id: number;
  kind: AiReportKind;
  periodStart: string;
  /** 모양(버전)을 읽을 수 없으면 null */
  snapshot: ReportSnapshot | null;
  narrative: string;
  source: AiReportSource;
  failureReason: string | null;
  model: string | null;
  generatedByName: string;
  generatedAt: Date;
};

const columns = {
  id: aiReport.id,
  kind: aiReport.kind,
  periodStart: aiReport.periodStart,
  snapshot: aiReport.snapshot,
  narrative: aiReport.narrative,
  source: aiReport.source,
  failureReason: aiReport.failureReason,
  model: aiReport.model,
  generatedByName: sql<string>`coalesce(${employee.name}, ${appUser.displayName}, ${appUser.loginId})`,
  generatedAt: aiReport.generatedAt,
};

/** 그 (종류, 기간 시작일)의 보고. 없으면 null */
export async function getReport(kind: AiReportKind, periodStart: string, options: AiOptions, db: DbOrTx = getDb()): Promise<StoredReport | null> {
  if (!options.includeAmount) return null;
  const [row] = await db.select(columns).from(aiReport).innerJoin(appUser, eq(appUser.id, aiReport.generatedBy)).leftJoin(employee, eq(employee.id, appUser.employeeId)).where(and(eq(aiReport.kind, kind), eq(aiReport.periodStart, periodStart))).limit(1);
  return row ? { ...row, snapshot: readSnapshot(row.snapshot) } : null;
}

/** 현황판 AI 요약: 기준일 이하에서 가장 최근의 것(오늘 만들지 않았으면 지난 요약이 날짜와 함께 보인다). */
export async function getLatestDashboardSummary(asOf: string, options: AiOptions, db: DbOrTx = getDb()): Promise<StoredReport | null> {
  if (!options.includeAmount) return null;
  const [row] = await db.select(columns).from(aiReport).innerJoin(appUser, eq(appUser.id, aiReport.generatedBy)).leftJoin(employee, eq(employee.id, appUser.employeeId)).where(and(eq(aiReport.kind, "dashboard"), lte(aiReport.periodStart, asOf))).orderBy(desc(aiReport.periodStart)).limit(1);
  return row ? { ...row, snapshot: readSnapshot(row.snapshot) } : null;
}
