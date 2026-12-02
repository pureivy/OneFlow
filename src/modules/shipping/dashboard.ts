import "server-only";
import { cache } from "react";
import { can } from "@/lib/authz";
import type { AttentionSource, DashboardContext } from "@/modules/dashboard/types";
import { getShippingSummary } from "./ship-queries";

/**
 * 현황판이 쓰는 출고 조회(M9). 출고 패널과 "주의 필요"가 같은 요약을 쓰므로 한 요청 안에서는 한 번만 읽는다(React cache).
 * 출고 현황은 전 부서가 같이 보는 정보라 범위(ctx.scope)로 좁히지 않는다. 건수만 있고 금액은 없다
 * (매출 금액은 `finance/dashboard.ts` 의 `loadFinanceSummary` 가 view_amount 권한자에게만 준다).
 */
const shippingSummary = cache((asOf: string) => getShippingSummary(asOf));

export function loadShippingSummary(ctx: DashboardContext) {
  return shippingSummary(ctx.asOf);
}

/** 출고 누락(예정일이 지났는데 확정하지 않은 출고)과 배송 미완료(확정 뒤 기준 일수 경과). 저장하지 않고 조회 때 계산한다. */
export const shippingAttention: AttentionSource = async (ctx) => {
  if (!can(ctx.user, "shipment.view")) return [];
  const summary = await loadShippingSummary(ctx);
  return [
    ...(summary.overdueOpen > 0 ? [{ key: "shipment-overdue", tone: "danger" as const, label: "출고 누락(예정일이 지난 출고계획)", count: summary.overdueOpen, href: "/shipments" }] : []),
    ...(summary.deliveryLate > 0
      ? [{ key: "shipment-delivery-late", tone: "warning" as const, label: `출고 뒤 ${summary.deliveryAlertDays}일이 지나도록 배송 미완료`, count: summary.deliveryLate, href: "/shipments?tab=done" }]
      : []),
  ];
};
