import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { AutoRefresh } from "@/hooks/use-auto-refresh";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { formatKoreanDate, now, today } from "@/lib/clock";
import { PunchCard } from "@/modules/hr/components/punch-card";
import { getPunchState } from "@/modules/hr/queries";
import { DailyReportForm } from "@/modules/work/components/daily-report-form";
import { TaskAddForm } from "@/modules/work/components/task-add-form";
import { TaskItem } from "@/modules/work/components/task-item";
import { runDailyJobs } from "@/modules/work/daily-jobs";
import { getDailyReport, getTodayBoard } from "@/modules/work/task-queries";

export const metadata: Metadata = { title: "오늘 업무" };

const VIA_LABELS = { holder: "", head: "공석 · 부서장 대행", ceo: "공석 · 대표 대행" } as const;

/**
 * 오늘 업무: 내 직무들의 업무(공석이라 넘어온 직무 포함) → 한 번 눌러 완료 → 화면 아래에서 업무일지.
 * 폰에서 들어와 바로 누를 수 있게 할 일 목록이 맨 위다.
 */
export default async function TodayPage() {
  const user = await requireOfficeUser();
  if (!can(user, "task.do")) return <Forbidden />;
  await runDailyJobs();

  const todayStr = await today();
  const [board, report] = await Promise.all([
    getTodayBoard(user.employeeId, todayStr),
    user.employeeId !== null ? getDailyReport(user.employeeId, todayStr) : Promise.resolve(null),
  ]);
  // 출퇴근 카드(M13): 근무 형태가 있는 본인에게만. 근태 대상이 아니면 아무것도 그리지 않는다.
  const punch = can(user, "attendance.punch") ? await getPunchState(user.employeeId, { today: todayStr, now: await now() }) : null;
  const showPosition = board.positions.length > 1;
  const carried = board.todo.filter((t) => t.overdue).length;
  const inherited = board.positions.filter((p) => p.via !== "holder");

  return (
    <>
      <AutoRefresh />
      <PageHeader title="오늘 업무" description={formatKoreanDate(todayStr)} />

      <div className="mx-auto flex max-w-2xl flex-col gap-4 lg:mx-0">
        {punch?.eligible ? <PunchCard state={punch} /> : null}
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted" data-testid="today-summary">
          <span>
            남은 일 <strong className="text-ink tabular-nums" data-testid="today-todo-count">{board.todo.length}</strong>건
          </span>
          <span>
            오늘 완료 <strong className="text-ink tabular-nums" data-testid="today-done-count">{board.done.length}</strong>건
          </span>
          {carried > 0 ? <Badge tone="danger">이월 {carried}건</Badge> : null}
        </p>

        {inherited.length > 0 ? (
          <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-ink" data-testid="today-inherited">
            담당자가 없어 넘어온 직무: {inherited.map((p) => `${p.positionName}(${VIA_LABELS[p.via]})`).join(", ")}
          </p>
        ) : null}

        {board.positions.length === 0 ? (
          <EmptyState
            title="맡은 직무가 없습니다"
            description={
              can(user, "task.assign")
                ? "업무는 직무에 붙습니다. 맡은 직무가 없으면 이 화면은 비어 있습니다. 직원들의 업무는 업무 현황에서 보고 지시합니다."
                : "업무는 직무에 붙습니다. 조직·직무에서 담당자로 지정되면 여기에 오늘 할 일이 나옵니다."
            }
            action={
              <span className="flex flex-wrap justify-center gap-4" data-testid="today-empty-links">
                {can(user, "task.assign") ? (
                  <Link href="/tasks" className="text-sm font-medium text-primary underline underline-offset-2">업무 현황 보기</Link>
                ) : null}
                <Link href="/duties" className="text-sm font-medium text-primary underline underline-offset-2">조직·직무 보기</Link>
              </span>
            }
          />
        ) : (
          <>
            <TaskAddForm
              positions={board.positions.map((p) => ({ id: p.positionId, label: p.via === "holder" ? p.positionName : `${p.positionName} (${VIA_LABELS[p.via]})` }))}
            />

            <section aria-label="할 일" data-testid="today-todo">
              {board.todo.length === 0 ? (
                <EmptyState
                  title={board.done.length > 0 ? "오늘 할 일을 모두 끝냈습니다" : "오늘 할 일이 없습니다"}
                  description="위 칸에 할 일을 적어 추가할 수 있습니다."
                />
              ) : (
                <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface px-3">
                  {board.todo.map((t) => (
                    <TaskItem key={t.id} task={t} asOf={todayStr} canHandle canDelete={t.source === "manual"} showPosition={showPosition} />
                  ))}
                </ul>
              )}
            </section>

            {board.done.length > 0 ? (
              <section aria-label="오늘 완료" data-testid="today-done">
                <h2 className="mb-1.5 text-sm font-semibold text-ink">오늘 완료</h2>
                <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface px-3">
                  {board.done.map((t) => (
                    <TaskItem key={t.id} task={t} asOf={todayStr} canHandle canDelete={false} showPosition={showPosition} />
                  ))}
                </ul>
              </section>
            ) : null}

            {board.upcoming.length > 0 ? (
              <details className="rounded-lg border border-line bg-surface" data-testid="today-upcoming">
                <summary className="cursor-pointer px-3 py-2.5 text-sm font-medium text-ink select-none">
                  다가오는 일 {board.upcoming.length}건{board.upcoming.length === 20 ? " 이상" : ""}
                </summary>
                <ul className="flex flex-col divide-y divide-line border-t border-line px-3">
                  {board.upcoming.map((t) => (
                    <TaskItem key={t.id} task={t} asOf={todayStr} canHandle canDelete={t.source === "manual"} showPosition={showPosition} />
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        )}

        {user.employeeId !== null ? (
          <Card data-testid="daily-report">
            <CardHeader
              title="업무일지"
              description={
                board.done.length > 0
                  ? `오늘 완료한 업무 ${board.done.length}건이 그대로 기록됩니다. 특이사항만 적으면 됩니다.`
                  : "완료한 업무는 따로 적지 않아도 기록됩니다. 특이사항만 적으면 됩니다."
              }
              action={report ? <Badge tone="success">저장됨</Badge> : undefined}
            />
            <CardBody>
              <DailyReportForm
                report={report ? { content: report.content, issuesText: report.issuesText, tomorrowText: report.tomorrowText, isHighlight: report.isHighlight } : null}
              />
            </CardBody>
          </Card>
        ) : null}
      </div>
    </>
  );
}
