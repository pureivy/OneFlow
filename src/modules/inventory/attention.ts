import "server-only";
import { can } from "@/lib/authz";
import type { AttentionSource } from "@/modules/dashboard/types";
import { listBelowSafetyStock, listScrapDue } from "./queries";

/**
 * 현황판 "주의 필요"의 재고 출처(M8). 저장하지 않고 조회 때 기준일(ctx.asOf)로 계산한다.
 * 재고를 볼 수 있는 사람(inventory.view)에게 보인다. 둘 다 /inventory 의 "주의 재고" 탭으로 간다.
 */
export const stockShortage: AttentionSource = async (ctx) => {
  if (!can(ctx.user, "inventory.view")) return [];
  const rows = await listBelowSafetyStock(ctx.asOf);
  if (rows.length === 0) return [];
  return [{ key: "stock-shortage", tone: "warning", label: "안전재고보다 적은 품목", count: rows.length, href: "/inventory?tab=alerts" }];
};

export const scrapDue: AttentionSource = async (ctx) => {
  if (!can(ctx.user, "inventory.view")) return [];
  const rows = await listScrapDue(ctx.asOf);
  if (rows.length === 0) return [];
  return [{ key: "stock-scrap-due", tone: "danger", label: "폐기할 LOT(기한 지남·부적합)", count: rows.length, href: "/inventory?tab=alerts" }];
};
