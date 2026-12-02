import type { Metadata } from "next";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { AutoRefresh } from "@/hooks/use-auto-refresh";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { formatKoreanDate, today } from "@/lib/clock";
import { cn } from "@/lib/utils";
import { scopeFor } from "@/modules/dashboard/queries";
import { DASHBOARD_PANELS } from "@/modules/dashboard/registry";
import type { DashboardContext } from "@/modules/dashboard/types";
import { runDailyJobs } from "@/modules/work/daily-jobs";

export const metadata: Metadata = { title: "현황판" };

const SCOPE_LABELS = { all: "전체", department: "우리 부서", employee: "내 업무", none: "" } as const;

/**
 * 현황판. 패널은 modules/dashboard/registry.ts 의 목록 순서대로 그린다(패널 1개 = panels/ 의 파일 1개).
 * 390 폭 기준: 첫 화면은 "주의 필요"와 숫자 몇 개(zone "top"), 나머지는 아래로. 탭이 보이는 동안 15초마다 새로 읽는다.
 */
export default async function DashboardPage() {
  const user = await requireOfficeUser();
  if (!can(user, "dashboard.view")) return <Forbidden />;
  await runDailyJobs();
  const ctx: DashboardContext = { user, asOf: await today(), scope: scopeFor(user) };
  const panels = DASHBOARD_PANELS.filter((panel) => panel.visible?.(ctx) ?? true);
  const top = panels.filter((panel) => panel.zone === "top");
  const main = panels.filter((panel) => panel.zone === "main");
  const scopeLabel = SCOPE_LABELS[ctx.scope.kind];

  return (
    <>
      <AutoRefresh />
      <PageHeader title="현황판" description={`${formatKoreanDate(ctx.asOf)}${scopeLabel ? ` · ${scopeLabel}` : ""}`} />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 lg:gap-4" data-testid="dashboard-top">
        {top.map(({ key, Component }) => (
          <div key={key} className="min-w-0">
            <Component ctx={ctx} />
          </div>
        ))}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 lg:mt-4 lg:grid-cols-2 lg:gap-4" data-testid="dashboard-main">
        {main.map(({ key, wide, Component }) => (
          <div key={key} className={cn("min-w-0 empty:hidden", wide ? "lg:col-span-2" : "")}>
            <Component ctx={ctx} />
          </div>
        ))}
      </div>
    </>
  );
}
