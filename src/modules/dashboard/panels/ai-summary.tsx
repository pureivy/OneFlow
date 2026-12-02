import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { canUseAi } from "@/modules/ai/access";
import { GenerateReportForm } from "@/modules/ai/components/generate-form";
import { Narrative } from "@/modules/ai/components/report-view";
import { getLatestDashboardSummary } from "@/modules/ai/queries";
import type { DashboardPanel } from "../types";

/**
 * AI 요약 패널(M12). report.view + view_amount 권한자에게만 나온다.
 * 현황판은 15초마다 다시 그려지므로 **여기서 모델을 부르지 않는다** — 저장된 요약(`ai_report`, kind = dashboard) 중
 * 오늘 이하에서 가장 최근 것을 읽기만 하고, 만드는 것은 버튼(Server Action)이다.
 */
export const aiSummaryPanel: DashboardPanel = {
  key: "ai-summary",
  zone: "main",
  wide: true,
  visible: (ctx) => canUseAi(ctx.user),
  Component: async ({ ctx }) => {
    const summary = await getLatestDashboardSummary(ctx.asOf, { includeAmount: canUseAi(ctx.user) });
    const isToday = summary?.periodStart === ctx.asOf;
    return (
      <Card data-testid="panel-ai-summary">
        <CardHeader
          title="AI 요약"
          description="버튼을 눌렀을 때의 숫자로 쓴 요약입니다. 자동으로 다시 쓰지 않습니다."
          action={<Link href="/reports?tab=ai" className="shrink-0 text-sm font-medium text-primary hover:underline">AI 보고</Link>}
        />
        <CardBody className="flex flex-col gap-3">
          {summary ? (
            <>
              {isToday ? null : <p className="text-sm text-muted" data-testid="ai-summary-stale">{summary.periodStart} 에 만든 요약입니다. 오늘 요약은 아직 만들지 않았습니다.</p>}
              <Narrative report={summary} />
            </>
          ) : (
            <p className="text-sm text-muted" data-testid="ai-summary-empty">아직 만든 요약이 없습니다. 아래 버튼으로 오늘 현황의 요약을 만듭니다.</p>
          )}
          <GenerateReportForm kind="dashboard" date={ctx.asOf} regenerate={Boolean(isToday)} label={isToday ? "오늘 요약 다시 만들기" : "오늘 요약 만들기"} testId="ai-summary-generate" />
        </CardBody>
      </Card>
    );
  },
};
