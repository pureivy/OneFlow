import "server-only";
import { cache } from "react";
import { can } from "@/lib/authz";
import type { AttentionSource, DashboardContext } from "@/modules/dashboard/types";
import { getProductionSummary } from "./plan-queries";
import { countOpenNonconformances, getProductionProgress } from "./result-queries";

/**
 * 현황판이 쓰는 생산계획 조회. 생산계획 패널과 "주의 필요"가 같은 요약을 쓰므로 한 요청 안에서는 한 번만 읽는다(React cache).
 * 생산계획은 전 부서가 같이 보는 정보라 범위(ctx.scope)로 좁히지 않는다. 금액은 없다.
 */
const productionSummary = cache((asOf: string) => getProductionSummary(asOf));

export function loadProductionSummary(ctx: DashboardContext) {
  return productionSummary(ctx.asOf);
}

/**
 * 과잉 생산예정(생산예정 > 재고로 못 채우는 수요)과 예정일이 지난 미착수 지시. 저장하지 않고 조회 때 계산한다.
 * 손볼 수 있는 사람(production.plan: 생산 부서, 대표, 시스템 관리자)에게만 보인다.
 */
export const productionAttention: AttentionSource = async (ctx) => {
  if (!can(ctx.user, "production.plan")) return [];
  const summary = await loadProductionSummary(ctx);
  return [
    ...(summary.overdueWorkOrders > 0
      ? [{ key: "production-overdue", tone: "warning" as const, label: "예정일이 지난 미착수 생산지시", count: summary.overdueWorkOrders, href: "/production?tab=list" }]
      : []),
    ...(summary.overScheduledItems > 0
      ? [{ key: "production-over", tone: "warning" as const, label: "수요보다 생산예정이 많은 품목", count: summary.overScheduledItems, href: "/production" }]
      : []),
  ];
};

/** 계획 대비 실적(M7). 패널이 한 요청에서 한 번만 읽는다. */
const productionProgress = cache((asOf: string) => getProductionProgress(asOf));

export function loadProductionProgress(ctx: DashboardContext) {
  return productionProgress(ctx.asOf);
}

/** 미해결 품질 부적합(부적합인데 부서장 확인 전). 확인할 수 있는 사람(qc.verify)에게만 보인다. */
export const qcAttention: AttentionSource = async (ctx) => {
  if (!can(ctx.user, "qc.verify")) return [];
  const count = await countOpenNonconformances();
  return count > 0 ? [{ key: "qc-open", tone: "danger" as const, label: "확인하지 않은 품질 부적합", count, href: "/production?tab=qc&filter=open" }] : [];
};
