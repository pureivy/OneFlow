import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { Button, buttonClass } from "@/components/ui/button";
import { Forbidden } from "@/components/ui/forbidden";
import { Input, Select } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { AutoRefresh } from "@/hooks/use-auto-refresh";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { addDays, formatKoreanDate, isDateString, today } from "@/lib/clock";
import { cn } from "@/lib/utils";
import { firstParam, idParam, pickParam } from "@/modules/master/filters";
import { getOrderDemand } from "@/modules/orders/queries";
import { PlanBoard, WorkOrderList } from "@/modules/production/components/plan-board";
import { PLAN_VIEWS, PLAN_VIEW_LABELS, WORK_ORDER_FILTERS, WORK_ORDER_FILTER_LABELS, WORK_ORDER_LIST_LIMIT, type PlanView } from "@/modules/production/labels";
import { getMaterialOutlook, getPlanTable, linkableLines, listProducibleItems, listWorkOrders, planRange } from "@/modules/production/plan-queries";
import { ExecutionDetail, QcRecordTable, ResultAnalysisTable } from "@/modules/production/components/result-views";
import { getResultAnalysis, getWorkOrderExecution, listQcRecords, QC_RECORD_FILTERS, QC_RECORD_FILTER_LABELS, QC_RECORD_LIMIT, RESULT_ANALYSIS_LIMIT } from "@/modules/production/result-queries";

export const metadata: Metadata = { title: "생산" };

const TAB_KEYS = ["plan", "list", "results", "qc"] as const;
const TABS: TabItem[] = [
  { key: "plan", label: "계획" },
  { key: "list", label: "지시 목록" },
  { key: "results", label: "실적 분석" },
  { key: "qc", label: "품질기록" },
];
/** 실적 분석의 기본 기간: 예정일이 오늘 앞뒤 30일 */
const RESULT_RANGE_DAYS = 30;

function rangeTitle(view: PlanView, anchor: string, from: string, to: string): string {
  if (view === "day") return formatKoreanDate(anchor);
  if (view === "month") return `${Number(anchor.slice(0, 4))}년 ${Number(anchor.slice(5, 7))}월`;
  return `${Number(from.slice(5, 7))}/${Number(from.slice(8, 10))} ~ ${Number(to.slice(5, 7))}/${Number(to.slice(8, 10))}`;
}

/**
 * 생산계획·지시. "계획" 탭은 품목별 필요수량 표(지시 만들기), 자재 과부족, 일·주·월 일정이고
 * "지시 목록" 탭은 상태로 거른 생산지시 표다. "실적 분석" 탭은 계획 대비 실적(달성률·불량률·로스·자재 차이·작업시간)과
 * 지시별 실적·LOT 계보(?tab=results&wo=ID), "품질기록" 탭은 품질 점검 기록과 부서장 확인이다(M7). 조회는 사무 전원, 등록·수정·확정·취소는 생산 부서(production.plan).
 * 보기·기준일·상태는 URL 에 둔다(?view=week&date=2026-12-01, ?tab=list&status=open). ?wo=ID 로 들어오면 그 지시 패널이 열린다.
 */
export default async function ProductionPage({ searchParams }: PageProps<"/production">) {
  const user = await requireOfficeUser();
  if (!can(user, "production.view")) return <Forbidden />;

  const params = await searchParams;
  const tab = pickTab(params.tab, TAB_KEYS, "plan");
  const canPlan = can(user, "production.plan");
  const todayStr = await today();
  const openId = idParam(params.wo);

  /** 계획·지시 목록 탭이 쓰는 발주 수요와 등록 폼의 선택지 */
  const planInputs = async () => {
    const demand = await getOrderDemand(todayStr);
    return { demand, linkable: canPlan ? linkableLines(demand) : [], producible: canPlan ? await listProducibleItems(todayStr) : [] };
  };

  let content: React.ReactNode;
  if (tab === "results") {
    const [rawFrom, rawTo] = [firstParam(params.from), firstParam(params.to)];
    const from = isDateString(rawFrom) ? rawFrom : addDays(todayStr, -RESULT_RANGE_DAYS);
    const to = isDateString(rawTo) && rawTo >= from ? rawTo : addDays(todayStr, RESULT_RANGE_DAYS) >= from ? addDays(todayStr, RESULT_RANGE_DAYS) : from;
    const [rows, execution] = await Promise.all([
      getResultAnalysis({ from, to }),
      openId === null ? null : getWorkOrderExecution(openId, { includeAmount: can(user, "view_amount") }),
    ]);
    const query = `tab=results&from=${from}&to=${to}`;
    content = (
      <>
        {execution ? <ExecutionDetail execution={execution} closeHref={`/production?${query}`} canCancelResult={can(user, "production.plan")} /> : null}
        {openId !== null && !execution ? <p className="mb-4 text-sm text-danger" data-testid="wo-execution-missing">생산지시를 찾을 수 없습니다.</p> : null}
        <Form key={`${from}|${to}`} action="/production" className="mb-4 flex flex-wrap items-end gap-2" role="search">
          <input type="hidden" name="tab" value="results" />
          <Input type="date" name="from" defaultValue={from} aria-label="예정일 시작" className="w-auto" />
          <Input type="date" name="to" defaultValue={to} aria-label="예정일 끝" className="w-auto" />
          <Button type="submit" variant="secondary">조회</Button>
        </Form>
        <ResultAnalysisTable rows={rows} limited={rows.length >= RESULT_ANALYSIS_LIMIT} />
      </>
    );
  } else if (tab === "qc") {
    const filter = pickParam(params.filter, QC_RECORD_FILTERS, "all");
    const rows = await listQcRecords(filter);
    content = (
      <>
        <nav aria-label="품질기록 필터" className="mb-4 inline-flex rounded-md border border-line bg-surface p-0.5">
          {QC_RECORD_FILTERS.map((f) => (
            <Link
              key={f}
              href={`/production?tab=qc&filter=${f}`}
              aria-current={f === filter ? "page" : undefined}
              data-testid={`qc-filter-${f}`}
              className={cn("inline-flex h-8 items-center rounded px-3 text-sm font-medium", f === filter ? "bg-primary text-white" : "text-muted hover:text-ink")}
            >
              {QC_RECORD_FILTER_LABELS[f]}
            </Link>
          ))}
        </nav>
        <p className="mb-3 text-sm text-muted">부적합 기록은 부서장이 조치 내용을 적고 확인할 때까지 미해결입니다. 미해결 부적합이 남은 채 완료한 지시의 생산 LOT 은 보류되고, 해제는 재고 화면의 LOT 에서 합니다.</p>
        <QcRecordTable rows={rows} canVerify={can(user, "qc.verify")} limited={rows.length >= QC_RECORD_LIMIT} />
      </>
    );
  } else if (tab === "plan") {
    const { demand, linkable, producible } = await planInputs();
    const view = pickParam(params.view, PLAN_VIEWS, "week");
    const rawDate = firstParam(params.date);
    const anchor = isDateString(rawDate) ? rawDate : todayStr;
    const range = planRange(view, anchor);
    const days: string[] = [];
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) days.push(d);

    const [planRows, outlook, workOrders] = await Promise.all([
      getPlanTable(todayStr, { demand }),
      getMaterialOutlook(todayStr),
      listWorkOrders({ from: range.from, to: range.to, status: "all", includeId: openId, limit: 500 }, todayStr, { demand }),
    ]);
    const href = (v: PlanView, date: string) => `/production?view=${v}&date=${date}`;
    const controls = (
      <div className="flex flex-wrap items-center gap-2">
        <nav aria-label="보기" className="inline-flex rounded-md border border-line bg-surface p-0.5">
          {PLAN_VIEWS.map((v) => (
            <Link
              key={v}
              href={href(v, anchor)}
              aria-current={v === view ? "page" : undefined}
              data-testid={`view-${v}`}
              className={cn("inline-flex h-8 items-center rounded px-3 text-sm font-medium", v === view ? "bg-primary text-white" : "text-muted hover:text-ink")}
            >
              {PLAN_VIEW_LABELS[v]}
            </Link>
          ))}
        </nav>
        <Link href={href(view, range.prev)} className={buttonClass("secondary", "sm")} aria-label="이전 기간">이전</Link>
        <Link href={href(view, todayStr)} className={buttonClass("secondary", "sm")}>오늘</Link>
        <Link href={href(view, range.next)} className={buttonClass("secondary", "sm")} aria-label="다음 기간">다음</Link>
        <h2 className="text-sm font-semibold tabular-nums text-ink" data-testid="range-title">{rangeTitle(view, anchor, range.from, range.to)}</h2>
      </div>
    );
    content = (
      <PlanBoard
        key={`${view}|${anchor}|${openId ?? ""}`}
        view={view}
        anchor={anchor}
        days={days}
        today={todayStr}
        planRows={planRows}
        outlook={outlook}
        workOrders={workOrders}
        producible={producible}
        linkable={linkable}
        canPlan={canPlan}
        initialWorkOrderId={openId}
        controls={controls}
      />
    );
  } else {
    const { demand, linkable, producible } = await planInputs();
    const status = pickParam(params.status, WORK_ORDER_FILTERS, "open");
    const workOrders = await listWorkOrders({ status, includeId: openId }, todayStr, { demand });
    content = (
      <>
        <Form key={status} action="/production" className="mb-4 flex flex-wrap items-end gap-2" role="search">
          <input type="hidden" name="tab" value="list" />
          <Select name="status" defaultValue={status} aria-label="상태" className="w-auto">
            {WORK_ORDER_FILTERS.map((s) => (
              <option key={s} value={s}>{WORK_ORDER_FILTER_LABELS[s]}</option>
            ))}
          </Select>
          <Button type="submit" variant="secondary">조회</Button>
          {status !== "open" ? <Link href="/production?tab=list" className={buttonClass("ghost")}>초기화</Link> : null}
        </Form>
        <WorkOrderList
          key={`${status}|${openId ?? ""}`}
          workOrders={workOrders}
          producible={producible}
          linkable={linkable}
          today={todayStr}
          canPlan={canPlan}
          initialWorkOrderId={openId}
          limited={workOrders.length >= WORK_ORDER_LIST_LIMIT}
        />
      </>
    );
  }

  return (
    <>
      <PageHeader title="생산" description={`${formatKoreanDate(todayStr)} 기준`} />
      <LinkTabs tabs={TABS} current={tab} basePath="/production" />
      <AutoRefresh />
      {content}
    </>
  );
}
