import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { can } from "@/lib/authz";
import { formatQty } from "@/lib/decimal";
import { loadProductionProgress } from "@/modules/production/dashboard";
import type { ProgressItem } from "@/modules/production/result-queries";
import type { DashboardPanel } from "../types";

function Progress({ title, items, testId }: { title: string; items: ProgressItem[]; testId: string }) {
  return (
    <div data-testid={testId}>
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-muted">계획이 없습니다.</p>
      ) : (
        <ul className="mt-2 flex flex-col divide-y divide-line">
          {items.map((i) => (
            <li key={i.itemId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2 text-sm first:pt-0 last:pb-0" data-testid={`${testId}-${i.itemCode}`}>
              <span className="min-w-0 break-words text-ink">{i.itemName}</span>
              <span className="tabular-nums text-muted">
                양품 {formatQty(i.goodQty)} / 계획 {formatQty(i.plannedQty)} {i.unit} · <span className="font-medium text-ink">{i.achievementPct === null ? "—" : `${i.achievementPct}%`}</span> · 완료 {i.completed}/{i.workOrders}건
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * 생산 계획 대비 실적 패널(M7): 예정일이 오늘·이번 주(월~일)인 지시의 품목별 계획 수량과 양품 수량, 달성률.
 * 단위가 다른 품목을 합치지 않는다. 금액은 없다.
 */
export const productionResultsPanel: DashboardPanel = {
  key: "production-results",
  zone: "main",
  visible: (ctx) => can(ctx.user, "production.view"),
  Component: async ({ ctx }) => {
    const progress = await loadProductionProgress(ctx);
    return (
      <Card data-testid="panel-production-results">
        <CardHeader title="생산 계획 대비 실적" action={<Link href="/production?tab=results" className="text-sm whitespace-nowrap text-primary underline underline-offset-2">실적 분석</Link>} />
        <CardBody className="flex flex-col gap-4">
          <Progress title="오늘" items={progress.today} testId="production-progress-today" />
          <Progress title="이번 주" items={progress.week} testId="production-progress-week" />
        </CardBody>
      </Card>
    );
  },
};
