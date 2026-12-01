import "server-only";
import { cache } from "react";
import { can } from "@/lib/authz";
import type { AttentionSource, DashboardContext } from "@/modules/dashboard/types";
import { DUE_SOON_DAYS, getOrderSummary } from "./queries";

/**
 * 현황판이 쓰는 발주 조회. 발주 패널과 "주의 필요"가 같은 요약을 쓰므로 한 요청 안에서는 한 번만 읽는다(React cache).
 * 발주 현황은 전 부서가 같이 보는 정보라 범위(ctx.scope)로 좁히지 않는다. 금액·영업 진행만 권한으로 가른다.
 */
const orderSummary = cache((asOf: string, includeAmount: boolean, includeLeads: boolean) => getOrderSummary(asOf, { includeAmount, includeLeads }));

export function loadOrderSummary(ctx: DashboardContext) {
  return orderSummary(ctx.asOf, can(ctx.user, "view_amount"), can(ctx.user, "lead.view"));
}

/** 납기 지연(미출고이면서 납기 경과)과 납기 임박 미출고. 건수는 발주 단위. 저장하지 않고 조회 때 계산한다. */
export const orderAttention: AttentionSource = async (ctx) => {
  if (!can(ctx.user, "order.view")) return [];
  const { attention } = await loadOrderSummary(ctx);
  return [
    ...(attention.delayed.orders > 0
      ? [{ key: "order-delayed", tone: "danger" as const, label: "납기가 지난 미출고 발주", count: attention.delayed.orders, href: "/orders?status=delayed" }]
      : []),
    ...(attention.dueSoon.orders > 0
      ? [{ key: "order-due-soon", tone: "warning" as const, label: `납기 ${DUE_SOON_DAYS}일 이내 미출고 발주`, count: attention.dueSoon.orders, href: "/orders" }]
      : []),
  ];
};
