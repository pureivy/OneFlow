import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { completionRate } from "@/modules/work/task-queries";
import { loadTaskProgress } from "../loaders";
import type { ProgressCounts } from "../queries";
import type { DashboardPanel } from "../types";

function Bar({ counts }: { counts: ProgressCounts }) {
  const rate = completionRate(counts);
  return (
    <span className="block h-2 w-full overflow-hidden rounded-full bg-subtle" role="img" aria-label={rate === null ? "대상 업무 없음" : `완료율 ${rate}%`}>
      <span className="block h-full rounded-full bg-primary" style={{ width: `${rate ?? 0}%` }} />
    </span>
  );
}

function Numbers({ counts }: { counts: ProgressCounts }) {
  const rate = completionRate(counts);
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-sm tabular-nums">
      <span className="font-semibold text-ink">{rate === null ? "—" : `${rate}%`}</span>
      <span className="text-muted">{counts.done}/{counts.total}</span>
      {counts.overdue > 0 ? <Badge tone="danger">지연 {counts.overdue}</Badge> : null}
    </span>
  );
}

/**
 * 부서별·직원별 오늘 업무 진행. 부서 줄을 누르면 직원별로 펼쳐지고(드릴다운), 직원 줄을 누르면 그 사람의 업무 목록으로 간다.
 * 대표는 전 부서, 부서장은 자기 부서, 직원은 자기 줄만 본다(조회 함수가 범위를 강제한다).
 */
export const taskProgressPanel: DashboardPanel = {
  key: "task-progress",
  zone: "main",
  wide: true,
  Component: async ({ ctx }) => {
    const progress = await loadTaskProgress(ctx);
    const drill = ctx.scope.kind === "all" || ctx.scope.kind === "department";
    return (
      <Card data-testid="panel-task-progress">
        <CardHeader title="업무 진행" description="오늘 기한인 업무와 이월된 업무 기준. 부서를 누르면 직원별로 펼쳐집니다." />
        <CardBody className="p-0">
          {progress.departments.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted">맡은 직무가 없어 보여 줄 업무가 없습니다.</p>
          ) : (
            <ul className="divide-y divide-line">
              {progress.departments.map((d) => (
                <li key={d.departmentId}>
                  <details open={progress.departments.length === 1} data-testid="progress-department" data-department={d.departmentName} data-total={d.total} data-done={d.done} data-overdue={d.overdue}>
                    <summary className="flex cursor-pointer flex-col gap-1.5 px-4 py-3 select-none hover:bg-subtle">
                      <span className="flex items-center justify-between gap-3">
                        <span className="min-w-0 truncate text-sm font-semibold text-ink">{d.departmentName}</span>
                        <Numbers counts={d} />
                      </span>
                      <Bar counts={d} />
                    </summary>
                    <ul className="divide-y divide-line border-t border-line bg-canvas/50">
                      {d.employees.map((e) => (
                        <li key={e.employeeId ?? "none"}>
                          <Link
                            href={drill && e.employeeId !== null ? `/tasks?tab=all&dept=${d.departmentId}&person=${e.employeeId}` : "/tasks"}
                            className="flex flex-col gap-1.5 py-2.5 pr-4 pl-7 hover:bg-subtle"
                            data-testid="progress-employee"
                            data-total={e.total}
                            data-done={e.done}
                          >
                            <span className="flex items-center justify-between gap-3">
                              <span className="min-w-0">
                                <span className="block truncate text-sm font-medium text-ink">{e.name}</span>
                                <span className="block truncate text-xs text-muted">{e.positionNames.join(", ")}</span>
                              </span>
                              <Numbers counts={e} />
                            </span>
                            <Bar counts={e} />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    );
  },
};
