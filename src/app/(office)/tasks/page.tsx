import { Pager } from "@/components/ui/pager";
import { PAGE_SIZE, parsePageParam, resolvePage } from "@/lib/paging";
import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Forbidden } from "@/components/ui/forbidden";
import { Select } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { addDays, dayOfWeek, formatDateTime, isDateString, today } from "@/lib/clock";
import { cn } from "@/lib/utils";
import { firstParam, idParam } from "@/modules/master/filters";
import { listResponsibleByPosition } from "@/modules/org/position-queries";
import { DirectiveForm } from "@/modules/work/components/directive-form";
import { PeriodPlanForm } from "@/modules/work/components/period-plan-form";
import { shortDate, TaskItem } from "@/modules/work/components/task-item";
import { runDailyJobs } from "@/modules/work/daily-jobs";
import { monthEndOf, monthStartOf, shiftMonth, weekStartOf } from "@/modules/work/recurrence";
import {
  completionRate,
  countTasks,
  getPeriodPlan,
  listDirectives,
  myPositionsFrom,
  searchTasks,
  summarizeTaskCounts,
  TASK_STATUS_FILTERS,
  type PeriodPlanRow,
  type TaskRow,
} from "@/modules/work/task-queries";

export const metadata: Metadata = { title: "업무" };

const TAB_KEYS = ["mine", "all", "directed"] as const;
const VIEW_KEYS = ["list", "week", "month"] as const;
type TabKey = (typeof TAB_KEYS)[number];
type ViewKey = (typeof VIEW_KEYS)[number];
const VIEW_LABELS: Record<ViewKey, string> = { list: "목록", week: "주", month: "월" };
const STATUS_LABELS = { all: "전체", todo: "미완료", done: "완료", overdue: "지연(이월)" } as const;
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

type Query = { tab: TabKey; view: ViewKey; status: string; dept: number | null; position: number | null; person: number | null; date: string };

/** 기본값은 주소에서 뺀다. */
function tasksHref(base: Query, patch: Partial<Query>, todayStr: string): string {
  const q = { ...base, ...patch };
  const params = new URLSearchParams();
  if (q.tab !== "mine") params.set("tab", q.tab);
  if (q.view !== "list") params.set("view", q.view);
  if (q.status !== "all") params.set("status", q.status);
  if (q.dept !== null) params.set("dept", String(q.dept));
  if (q.position !== null) params.set("position", String(q.position));
  if (q.person !== null) params.set("person", String(q.person));
  if (q.view !== "list" && q.date !== todayStr) params.set("date", q.date);
  const qs = params.toString();
  return qs ? `/tasks?${qs}` : "/tasks";
}

function PlanText({ title, plan }: { title: string; plan: PeriodPlanRow | null }) {
  if (!plan || (!plan.goalsText && !plan.resultText)) return null;
  return (
    <div className="grid grid-cols-1 gap-3 text-sm md:grid-cols-2" data-testid="period-plan-readonly">
      <div>
        <p className="font-medium text-ink">{title} 목표</p>
        <p className="mt-1 break-words whitespace-pre-wrap text-ink">{plan.goalsText ?? "—"}</p>
      </div>
      <div>
        <p className="font-medium text-ink">{title} 실적</p>
        <p className="mt-1 break-words whitespace-pre-wrap text-ink">{plan.resultText ?? "—"}</p>
      </div>
    </div>
  );
}

export default async function TasksPage({ searchParams }: PageProps<"/tasks">) {
  const user = await requireOfficeUser();
  if (!can(user, "task.view")) return <Forbidden />;
  await runDailyJobs();

  const sp = await searchParams;
  const todayStr = await today();
  const map = await listResponsibleByPosition(todayStr);
  const myPositions = myPositionsFrom(map, user.employeeId);
  const myPositionIds = new Set(myPositions.map((p) => p.positionId));

  // 범위: 대표·시스템 관리자 = 전 부서, 부서장 = 자기 부서, 직원 = 자기가 책임지는 직무.
  const seesAll = user.role === "ceo" || user.isAdmin;
  const managedDepartmentId = !seesAll && user.role === "manager" ? user.departmentId : null;
  const canAll = seesAll || managedDepartmentId !== null;
  const canAssign = can(user, "task.assign");
  const canDo = can(user, "task.do");
  const canDirected = canAssign && user.employeeId !== null;

  let tab = pickTab(sp.tab, TAB_KEYS, "mine");
  if ((tab === "all" && !canAll) || (tab === "directed" && !canDirected)) tab = "mine";
  const view = pickTab(sp.view, VIEW_KEYS, "list");
  const status = pickTab(sp.status, TASK_STATUS_FILTERS, "all");
  const rawDate = firstParam(sp.date);
  const query: Query = {
    tab,
    view,
    status,
    dept: tab === "all" && seesAll ? idParam(sp.dept) : null,
    position: idParam(sp.position),
    person: tab === "all" ? idParam(sp.person) : null,
    date: isDateString(rawDate) ? rawDate : todayStr,
  };

  const tabs: TabItem[] = [
    { key: "mine", label: "내 업무" },
    ...(canAll ? [{ key: "all", label: seesAll ? "전체 업무" : "부서 업무" }] : []),
    ...(canDirected ? [{ key: "directed", label: "지시한 업무" }] : []),
  ];

  const header = (
    <>
      <PageHeader
        title="업무"
        description="업무는 직무에 붙습니다. 담당자가 바뀌어도 그대로 이어집니다."
        actions={
          canAssign ? (
            <DirectiveForm
              today={todayStr}
              positions={map.map((p) => ({
                id: p.positionId,
                name: p.positionName,
                departmentName: p.departmentName,
                holderEmployeeId: p.vacant ? null : (p.responsible?.employeeId ?? null),
                holderName: p.vacant ? null : (p.responsible?.name ?? null),
                coveredByName: p.vacant ? (p.responsible?.name ?? null) : null,
              }))}
            />
          ) : undefined
        }
      />
      <LinkTabs tabs={tabs} current={tab} basePath="/tasks" />
    </>
  );

  // ── 지시한 업무 ──
  if (tab === "directed") {
    const groups = await listDirectives(user.employeeId!, todayStr);
    return (
      <>
        {header}
        {groups.length === 0 ? (
          <EmptyState title="지시한 업무가 없습니다" description="오른쪽 위 “업무지시”로 직무(또는 사람)에 업무를 지시하면 여기에서 진행을 확인할 수 있습니다." />
        ) : (
          <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2" data-testid="directive-list">
            {groups.map((g) => (
              <li key={g.directiveGroup}>
                <Card data-testid="directive-group" data-done={g.done} data-total={g.total}>
                  <CardHeader
                    title={g.title}
                    description={`${formatDateTime(g.createdAt)} 지시${g.dueOn ? ` · 기한 ${g.dueOn}` : ""}`}
                    action={<Badge tone={g.done === g.total ? "success" : "primary"}>{g.done}/{g.total} 완료</Badge>}
                  />
                  <CardBody>
                    {g.description ? <p className="mb-2 text-sm break-words whitespace-pre-wrap text-muted">{g.description}</p> : null}
                    <ul className="flex flex-col divide-y divide-line">
                      {g.targets.map((t) => (
                        <li key={t.taskId} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                          <span className="min-w-0 text-sm">
                            <span className="font-medium break-words text-ink">{t.positionName}</span>
                            <span className="ml-2 text-muted">{t.responsibleName ?? "담당자 없음"}</span>
                          </span>
                          {t.status === "done" ? (
                            <Badge tone="success">완료{t.doneAt ? ` · ${formatDateTime(t.doneAt)}` : ""}</Badge>
                          ) : t.overdue ? (
                            <Badge tone="danger">지연</Badge>
                          ) : (
                            <Badge>진행 중</Badge>
                          )}
                        </li>
                      ))}
                    </ul>
                  </CardBody>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </>
    );
  }

  // ── 내 업무 / 부서·전체 업무 ──
  const scoped = tab === "mine" ? map.filter((p) => myPositionIds.has(p.positionId)) : seesAll ? map : map.filter((p) => p.departmentId === managedDepartmentId);
  const departments = [...new Map(scoped.map((p) => [p.departmentId, p.departmentName])).entries()].map(([id, name]) => ({ id, name }));
  const departmentId = tab === "all" ? (seesAll ? (departments.some((d) => d.id === query.dept) ? query.dept : null) : managedDepartmentId) : null;
  const narrowed = scoped
    .filter((p) => departmentId === null || p.departmentId === departmentId)
    .filter((p) => query.person === null || p.responsible?.employeeId === query.person);
  const positionId = narrowed.some((p) => p.positionId === query.position) ? query.position : null;
  // 대표의 전체 보기에서 아무것도 고르지 않았을 때만 직무 제한을 푼다(사용 중지된 직무의 지난 업무도 보인다).
  const unrestricted = tab === "all" && seesAll && departmentId === null && query.person === null;
  const positionIds = unrestricted ? null : narrowed.map((p) => p.positionId);
  const personName = query.person !== null ? (map.find((p) => p.responsible?.employeeId === query.person)?.responsible?.name ?? null) : null;

  const periodType = view === "month" ? "month" : "week";
  const from = view === "week" ? weekStartOf(query.date) : view === "month" ? monthStartOf(query.date) : undefined;
  const to = view === "week" ? addDays(from!, 6) : view === "month" ? monthEndOf(query.date) : undefined;

  // 목록 보기는 쪽 나누기(2026-12-04): 건수는 조건 전체를 DB 에서 세고, 한 쪽 100건만 읽는다. 주·월 보기는 기간 전체.
  const taskFilter = { positionIds, departmentId, positionId, status, from, to, asOf: todayStr };
  const listCounts = view === "list" ? await summarizeTaskCounts(taskFilter) : null;
  const listPage = resolvePage(parsePageParam(sp.page), listCounts?.total ?? 0);
  const rows = await searchTasks(view === "list" ? { ...taskFilter, limit: PAGE_SIZE, offset: listPage.offset } : taskFilter);
  const counts = listCounts ?? countTasks(rows);
  const rate = completionRate(counts);
  const showPosition = positionId === null && (tab === "all" || myPositions.length > 1);

  const canHandle = (t: TaskRow) => canDo && (seesAll || (managedDepartmentId !== null && t.departmentId === managedDepartmentId) || myPositionIds.has(t.positionId));
  const canDelete = (t: TaskRow) =>
    t.source === "manual" ? canHandle(t) : t.source === "directive" ? canDo && (seesAll || (user.employeeId !== null && t.directedByEmployeeId === user.employeeId)) : false;
  const renderItem = (t: TaskRow) => (
    <TaskItem key={t.id} task={t} asOf={todayStr} canHandle={canHandle(t)} canDelete={canDelete(t)} showPosition={showPosition} />
  );

  // 주·월 보기의 목표·실적 메모
  let myPlan: PeriodPlanRow | null = null;
  let deptPlan: PeriodPlanRow | null = null;
  const planDepartmentId = tab === "all" ? departmentId : user.departmentId;
  if (view !== "list" && from) {
    [myPlan, deptPlan] = await Promise.all([
      tab === "mine" && user.employeeId !== null ? getPeriodPlan({ employeeId: user.employeeId }, periodType, from) : Promise.resolve(null),
      planDepartmentId !== null ? getPeriodPlan({ departmentId: planDepartmentId }, periodType, from) : Promise.resolve(null),
    ]);
  }
  const canEditDeptPlan = tab === "all" && planDepartmentId !== null && canAssign && (seesAll || planDepartmentId === user.departmentId);
  const periodLabel = view === "week" ? "주간" : "월간";

  const byDate = new Map<string, TaskRow[]>();
  for (const r of rows) {
    if (r.dueOn === null) continue;
    byDate.set(r.dueOn, [...(byDate.get(r.dueOn) ?? []), r]);
  }

  return (
    <>
      {header}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="보기 전환" className="inline-flex rounded-md border border-line bg-surface p-0.5" data-testid="view-switch">
          {VIEW_KEYS.map((key) => (
            <Link
              key={key}
              href={tasksHref(query, { view: key }, todayStr)}
              aria-current={view === key ? "page" : undefined}
              className={cn("inline-flex h-9 min-w-12 items-center justify-center rounded px-3 text-sm font-medium", view === key ? "bg-primary text-white" : "text-muted hover:text-ink")}
            >
              {VIEW_LABELS[key]}
            </Link>
          ))}
        </nav>
        <p className="text-sm text-muted" data-testid="task-counts" data-total={counts.total} data-done={counts.done}>
          {counts.total}건 · 완료 {counts.done} · 미완료 {counts.todo}
          {counts.overdue > 0 ? <span className="text-danger"> · 지연 {counts.overdue}</span> : null}
          {rate !== null ? ` · 완료율 ${rate}%` : ""}
        </p>
      </div>

      <form method="get" action="/tasks" className="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center" data-testid="task-filter">
        {tab !== "mine" ? <input type="hidden" name="tab" value={tab} /> : null}
        {view !== "list" ? <input type="hidden" name="view" value={view} /> : null}
        {view !== "list" && query.date !== todayStr ? <input type="hidden" name="date" value={query.date} /> : null}
        {query.person !== null ? <input type="hidden" name="person" value={query.person} /> : null}
        <Select name="status" aria-label="완료 여부" defaultValue={status} className="sm:w-36">
          {TASK_STATUS_FILTERS.map((key) => (
            <option key={key} value={key}>{STATUS_LABELS[key]}</option>
          ))}
        </Select>
        {tab === "all" && seesAll ? (
          <Select name="dept" aria-label="부서" defaultValue={departmentId ?? ""} className="sm:w-40">
            <option value="">모든 부서</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>{d.name}</option>
            ))}
          </Select>
        ) : null}
        {narrowed.length > 1 ? (
          <Select name="position" aria-label="직무" defaultValue={positionId ?? ""} className="sm:w-48">
            <option value="">모든 직무</option>
            {narrowed.map((p) => (
              <option key={p.positionId} value={p.positionId}>{p.positionName}</option>
            ))}
          </Select>
        ) : null}
        <button type="submit" className={buttonClass("secondary", "md")}>적용</button>
      </form>

      {personName !== null ? (
        <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-ink" data-testid="person-filter">
          <Badge tone="primary">{personName}</Badge> 이(가) 책임지는 직무만 보는 중
          <Link href={tasksHref(query, { person: null }, todayStr)} className="text-primary underline underline-offset-2">해제</Link>
        </p>
      ) : null}

      {view !== "list" && from && to ? (
        <Card className="mb-4" data-testid="period-plan">
          <CardHeader
            title={view === "week" ? `${shortDate(from)} ~ ${shortDate(to)}` : `${Number(from.slice(0, 4))}년 ${Number(from.slice(5, 7))}월`}
            description={`${periodLabel} 목표·실적 메모. 실적 수치는 위의 업무 집계입니다.`}
            action={
              <span className="flex shrink-0 items-center gap-1">
                <Link
                  href={tasksHref(query, { date: view === "week" ? addDays(from, -7) : shiftMonth(from, -1) }, todayStr)}
                  aria-label={view === "week" ? "이전 주" : "이전 달"}
                  className={buttonClass("secondary", "sm")}
                >
                  ←
                </Link>
                <Link href={tasksHref(query, { date: todayStr }, todayStr)} className={buttonClass("secondary", "sm")}>오늘</Link>
                <Link
                  href={tasksHref(query, { date: view === "week" ? addDays(from, 7) : shiftMonth(from, 1) }, todayStr)}
                  aria-label={view === "week" ? "다음 주" : "다음 달"}
                  className={buttonClass("secondary", "sm")}
                >
                  →
                </Link>
              </span>
            }
          />
          <CardBody className="flex flex-col gap-4">
            {tab === "mine" && user.employeeId !== null && canDo ? (
              <div>
                <p className="mb-2 text-sm font-semibold text-ink">내 {periodLabel} 메모</p>
                <PeriodPlanForm scope="employee" periodType={periodType} periodStart={from} goalsText={myPlan?.goalsText ?? null} resultText={myPlan?.resultText ?? null} />
              </div>
            ) : null}
            {canEditDeptPlan && planDepartmentId !== null ? (
              <div>
                <p className="mb-2 text-sm font-semibold text-ink">부서 {periodLabel} 메모</p>
                <PeriodPlanForm
                  scope="department"
                  departmentId={planDepartmentId}
                  periodType={periodType}
                  periodStart={from}
                  goalsText={deptPlan?.goalsText ?? null}
                  resultText={deptPlan?.resultText ?? null}
                />
              </div>
            ) : (
              <PlanText title={`부서 ${periodLabel}`} plan={deptPlan} />
            )}
            {tab === "all" && planDepartmentId === null ? <p className="text-sm text-muted">부서를 고르면 그 부서의 {periodLabel} 목표·실적 메모를 쓸 수 있습니다.</p> : null}
          </CardBody>
        </Card>
      ) : null}

      {view === "list" ? (
        rows.length === 0 ? (
          <EmptyState
            title={tab === "mine" && myPositions.length === 0 ? "맡은 직무가 없습니다" : "조건에 맞는 업무가 없습니다"}
            description={tab === "mine" && myPositions.length === 0 ? "조직·직무에서 담당자로 지정되면 그 직무의 업무가 여기에 나옵니다." : "필터를 바꾸거나 오늘 업무에서 할 일을 추가해 보세요."}
          />
        ) : (
          <>
            <ul className="flex flex-col divide-y divide-line rounded-lg border border-line bg-surface px-3" data-testid="task-list">
              {rows.map(renderItem)}
            </ul>
            <Pager total={counts.total} page={listPage.page} basePath="/tasks" params={Object.fromEntries(new URLSearchParams(tasksHref(query, {}, todayStr).split("?")[1] ?? ""))} />
          </>
        )
      ) : null}

      {view === "week" && from ? (
        <div className="flex flex-col gap-3" data-testid="week-view">
          {Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((day) => {
            const items = byDate.get(day) ?? [];
            const c = countTasks(items);
            return (
              <section key={day} aria-label={day} data-testid="week-day" data-date={day} className="rounded-lg border border-line bg-surface">
                <h2 className={cn("flex items-center justify-between gap-2 px-3 py-2 text-sm font-semibold", day === todayStr ? "text-primary" : "text-ink")}>
                  <span>
                    {shortDate(day)} ({WEEKDAYS[dayOfWeek(day)]}){day === todayStr ? " · 오늘" : ""}
                  </span>
                  <span className="font-normal text-muted tabular-nums">{items.length === 0 ? "없음" : `${c.done}/${c.total} 완료`}</span>
                </h2>
                {items.length > 0 ? <ul className="flex flex-col divide-y divide-line border-t border-line px-3">{items.map(renderItem)}</ul> : null}
              </section>
            );
          })}
        </div>
      ) : null}

      {view === "month" && from && to ? (
        <div data-testid="month-view">
          <div className="grid grid-cols-7 gap-1 text-center text-xs font-medium text-muted">
            {["월", "화", "수", "목", "금", "토", "일"].map((label) => (
              <span key={label} className="py-1">{label}</span>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {(() => {
              const cells: string[] = [];
              for (let day = weekStartOf(from); day <= to || cells.length % 7 !== 0; day = addDays(day, 1)) cells.push(day);
              return cells.map((day) => {
                const inMonth = day >= from && day <= to;
                const c = countTasks(byDate.get(day) ?? []);
                return (
                  <Link
                    key={day}
                    href={tasksHref(query, { view: "week", date: day }, todayStr)}
                    aria-label={`${day} ${inMonth ? `업무 ${c.total}건, 완료 ${c.done}건` : ""}`}
                    data-testid={inMonth ? "month-day" : undefined}
                    data-date={day}
                    data-total={c.total}
                    className={cn(
                      "flex min-h-14 min-w-0 flex-col items-center gap-0.5 rounded-md border px-0.5 py-1 text-xs",
                      inMonth ? "border-line bg-surface text-ink hover:bg-subtle" : "border-transparent text-faint",
                      day === todayStr ? "border-primary" : "",
                    )}
                  >
                    <span className={cn("tabular-nums", day === todayStr ? "font-bold text-primary" : "")}>{Number(day.slice(8))}</span>
                    {inMonth && c.total > 0 ? (
                      <span className={cn("rounded px-1 tabular-nums", c.overdue > 0 ? "bg-danger-soft text-danger" : c.done === c.total ? "bg-success-soft text-success" : "bg-subtle text-muted")}>
                        {c.done}/{c.total}
                      </span>
                    ) : null}
                  </Link>
                );
              });
            })()}
          </div>
          <p className="mt-2 text-sm text-muted">날짜를 누르면 그 주의 업무가 열립니다. 숫자는 완료/전체입니다.</p>
        </div>
      ) : null}
    </>
  );
}
