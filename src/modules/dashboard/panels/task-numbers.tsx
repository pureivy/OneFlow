import Link from "next/link";
import { cn } from "@/lib/utils";
import { completionRate } from "@/modules/work/task-queries";
import { loadTaskProgress } from "../loaders";
import type { DashboardPanel } from "../types";

function Tile({ label, value, sub, tone, href, testId }: { label: string; value: string; sub?: string; tone?: "danger"; href: string; testId: string }) {
  return (
    <Link href={href} className="flex min-w-0 flex-col rounded-lg border border-line bg-surface px-3 py-3 hover:bg-subtle" data-testid={testId}>
      <span className="truncate text-xs font-medium text-muted">{label}</span>
      <span className={cn("mt-1 text-2xl font-semibold tracking-tight tabular-nums", tone === "danger" ? "text-danger" : "text-ink")}>{value}</span>
      {sub ? <span className="mt-0.5 truncate text-xs text-muted">{sub}</span> : null}
    </Link>
  );
}

/** 오늘 업무 숫자 4개: 완료율, 완료/대상, 미완료, 지연. 범위는 보는 사람에 따라(전체·우리 부서·내 업무). */
export const taskNumbersPanel: DashboardPanel = {
  key: "task-numbers",
  zone: "top",
  Component: async ({ ctx }) => {
    const { totals } = await loadTaskProgress(ctx);
    const rate = completionRate(totals);
    const base = ctx.scope.kind === "employee" || ctx.scope.kind === "none" ? "/tasks?" : "/tasks?tab=all&";
    const scopeLabel = ctx.scope.kind === "all" ? "전체" : ctx.scope.kind === "department" ? "우리 부서" : "내 업무";
    return (
      <section aria-label="오늘 업무 숫자" className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-2" data-testid="panel-task-numbers" data-total={totals.total} data-done={totals.done}>
        <Tile label={`오늘 완료율 · ${scopeLabel}`} value={rate === null ? "—" : `${rate}%`} sub={rate === null ? "오늘 대상 업무 없음" : undefined} href={`${base}view=week`} testId="number-rate" />
        <Tile label="완료 / 대상" value={`${totals.done} / ${totals.total}`} href={`${base}view=week`} testId="number-done" />
        <Tile label="미완료" value={String(totals.todo)} href={`${base}status=todo`} testId="number-todo" />
        <Tile label="지연(이월)" value={String(totals.overdue)} tone={totals.overdue > 0 ? "danger" : undefined} href={`${base}status=overdue`} testId="number-overdue" />
      </section>
    );
  },
};
