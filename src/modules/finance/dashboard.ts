import "server-only";
import { cache } from "react";
import { can } from "@/lib/authz";
import type { AttentionSource, DashboardContext } from "@/modules/dashboard/types";
import { countUnpricedReceipts, getFinanceSummary } from "./queries";

/**
 * 현황판이 쓰는 재무 조회(M10): 매출(오늘·이번 달, 공급가)·미수금·미지급금. 금액 권한이 없으면 null 이다.
 * 회사 전체의 숫자라 범위(ctx.scope)로 좁히지 않는다. 한 요청 안에서는 한 번만 읽는다(React cache).
 */
const financeSummary = cache((asOf: string, includeAmount: boolean) => getFinanceSummary(asOf, { includeAmount }));

export function loadFinanceSummary(ctx: DashboardContext) {
  return financeSummary(ctx.asOf, can(ctx.user, "view_amount"));
}

/** 단가 미입력 입고(매입이 아직 만들어지지 않은 구매 입고). 단가를 넣을 수 있는 사람(finance.edit)에게만 보인다. */
export const unpricedReceiptAttention: AttentionSource = async (ctx) => {
  if (!can(ctx.user, "finance.edit") || !can(ctx.user, "view_amount")) return [];
  const count = await countUnpricedReceipts();
  if (count === 0) return [];
  return [{ key: "receipt-unpriced", tone: "warning", label: "단가를 넣지 않은 구매 입고", count, href: "/finance?tab=unpriced" }];
};
