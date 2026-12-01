import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { can } from "@/lib/authz";
import { formatQty } from "@/lib/decimal";
import { loadProductionSummary } from "@/modules/production/dashboard";
import type { PlannedItemQty } from "@/modules/production/plan-queries";
import type { DashboardPanel } from "../types";

/** 오늘·이번 주 계획: 지시 건수와 품목별 계획 수량(단위가 다른 품목을 합치지 않는다). */
function Planned({ title, href, count, items, testId }: { title: string; href: string; count: number; items: PlannedItemQty[]; testId: string }) {
  return (
    <Link href={href} className="flex min-w-0 flex-col rounded-lg border border-line bg-surface px-3 py-3 hover:bg-subtle" data-testid={testId}>
      <span className="text-xs font-medium text-muted">{title}</span>
      <span className="mt-1 text-xl font-semibold tracking-tight tabular-nums text-ink">{count}건</span>
      {items.length === 0 ? (
        <span className="mt-0.5 text-xs text-muted">계획 없음</span>
      ) : (
        <ul className="mt-1 flex flex-col gap-0.5">
          {items.map((i) => (
            <li key={i.itemId} className="flex flex-wrap justify-between gap-x-2 text-xs text-muted">
              <span className="min-w-0 break-words">{i.itemName}</span>
              <span className="font-medium tabular-nums text-ink">{formatQty(i.qty)} {i.unit}</span>
            </li>
          ))}
        </ul>
      )}
    </Link>
  );
}

/**
 * 생산계획 패널(현황판 v2): 오늘·이번 주(월~일) 계획 수량과 필요수량 상위 품목.
 * 필요수량 = max(0, 발주 잔량 − 가용재고 − 생산예정)이고 발주 화면·생산 화면과 같은 숫자다. 금액은 없다.
 */
export const productionPanel: DashboardPanel = {
  key: "production",
  zone: "main",
  visible: (ctx) => can(ctx.user, "production.view"),
  Component: async ({ ctx }) => {
    const summary = await loadProductionSummary(ctx);
    return (
      <Card data-testid="panel-production">
        <CardHeader title="생산계획" action={<Link href="/production" className="text-sm whitespace-nowrap text-primary underline underline-offset-2">생산 화면</Link>} />
        <CardBody className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-2">
            <Planned title="오늘 계획" href={`/production?view=day&date=${summary.asOf}`} count={summary.today.workOrders} items={summary.today.items} testId="production-today" />
            <Planned title="이번 주 계획" href={`/production?view=week&date=${summary.asOf}`} count={summary.week.workOrders} items={summary.week.items} testId="production-week" />
          </div>
          <div data-testid="production-required">
            <h3 className="text-sm font-semibold text-ink">필요수량 상위</h3>
            {summary.topRequired.length === 0 ? (
              <p className="mt-2 text-sm text-muted">더 만들어야 할 품목이 없습니다.</p>
            ) : (
              <ul className="mt-2 flex flex-col divide-y divide-line">
                {summary.topRequired.map((r) => (
                  <li key={r.itemId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2 text-sm first:pt-0 last:pb-0" data-testid={`production-required-${r.itemCode}`}>
                    <span className="min-w-0 break-words text-ink">{r.itemName}</span>
                    <span className="tabular-nums text-muted">
                      잔량 {formatQty(r.remaining)} · 가용 {formatQty(r.available)} · 예정 {formatQty(r.scheduled)} ·{" "}
                      <span className="font-medium text-danger">필요 {formatQty(r.required)} {r.unit}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </CardBody>
      </Card>
    );
  },
};
