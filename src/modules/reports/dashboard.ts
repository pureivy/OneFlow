import "server-only";
import { cache } from "react";
import { can } from "@/lib/authz";
import type { DashboardContext } from "@/modules/dashboard/types";
import { getMonthlyPnl, getSalesTrend } from "./queries";

/**
 * 현황판 v4(M11)가 쓰는 조회: 매출·발주 금액 추이(일별 14일·월별 6개월)와 이번 달 손익. 금액 권한이 없으면 null.
 * 회사 전체의 숫자라 범위(ctx.scope)로 좁히지 않는다. 한 요청 안에서는 한 번만 읽는다(React cache).
 */
const salesTrend = cache((asOf: string, includeAmount: boolean) => getSalesTrend(asOf, { includeAmount }));
const monthPnl = cache((asOf: string, includeAmount: boolean) => getMonthlyPnl(asOf, asOf, { includeAmount }));

export function loadSalesTrend(ctx: DashboardContext) {
  return salesTrend(ctx.asOf, can(ctx.user, "view_amount"));
}

export function loadMonthPnl(ctx: DashboardContext) {
  return monthPnl(ctx.asOf, can(ctx.user, "view_amount"));
}
