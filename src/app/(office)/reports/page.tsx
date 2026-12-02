import type { Metadata } from "next";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { EmptyState } from "@/components/ui/empty-state";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { formatKoreanDate, today } from "@/lib/clock";
import { isDateString } from "@/lib/dates";
import { canUseAi } from "@/modules/ai/access";
import { ChatPanel } from "@/modules/ai/components/chat-panel";
import { GenerateReportForm } from "@/modules/ai/components/generate-form";
import { Narrative, ReportPeriodForm, SnapshotTables } from "@/modules/ai/components/report-view";
import { REPORT_KIND_LABELS } from "@/modules/ai/labels";
import { REPORT_TAB_KINDS, formatReportPeriod, reportPeriod } from "@/modules/ai/period";
import { getReport } from "@/modules/ai/queries";
import { buildReportSnapshot } from "@/modules/ai/snapshot";
import { firstParam } from "@/modules/master/filters";
import { DownloadLink } from "@/modules/reports/components/download-link";
import { EcountView } from "@/modules/reports/components/ecount-view";
import { CashFlowView, ItemProfitTable, MonthForm, PartnerProfitTable, PnlStatement, PnlTrendTable, ProductionCostTable, RangeForm, SalesTrendView } from "@/modules/reports/components/report-tables";
import { ECOUNT_KINDS } from "@/modules/reports/ecount-format";
import { canEditEcount, canUseEcount } from "@/modules/reports/ecount-queries";
import { canExport } from "@/modules/reports/export";
import { monthStartOf, parseMonth, parseRange } from "@/modules/reports/period";
import { TREND_MONTHS, getCashFlow, getItemProfitability, getMonthlyPnl, getPartnerProfitability, getPnlTrend, getProductionCosts, getSalesByPeriod } from "@/modules/reports/queries";

export const metadata: Metadata = { title: "보고" };

const TAB_KEYS = ["pnl", "sales", "items", "partners", "cost", "cash", "ecount", "ai", "ask"] as const;
const TABS: TabItem[] = [
  { key: "pnl", label: "월 손익" },
  { key: "sales", label: "매출 추이" },
  { key: "items", label: "제품별 수익성" },
  { key: "partners", label: "거래처별 수익성" },
  { key: "cost", label: "생산원가" },
  { key: "cash", label: "자금 현황" },
  { key: "ecount", label: "이카운트 올리기" },
  { key: "ai", label: "AI 보고" },
  { key: "ask", label: "질의응답" },
];

/**
 * 보고(M11): 월 손익 · 매출 추이(일별·월별) · 제품별·거래처별 수익성 · 생산원가 · 자금 현황. 전부 금액이라 `report.view` + `view_amount`(대표·관리·영업)만 본다.
 * 기타비용 입력은 `finance.edit`(관리). 기간은 주소(`from`·`to`, 월 손익은 `month`)로 갖고, 기본은 이번 달 1일 ~ 오늘이다.
 *
 * "이카운트 올리기" 탭: 매출·매입을 이카운트(ECOUNT ERP)의 웹자료올리기에 붙여넣을 탭 구분 글로 만든다. 보기·만들기는
 * `export.run` + `view_amount`(`canUseEcount`), 서식·공통 설정 저장은 `finance.edit` + `view_amount`(`canEditEcount`).
 *
 * AI 보고·질의응답(M12) 탭도 같은 권한이다(`canUseAi`). **이 페이지는 모델을 부르지 않는다**: AI 보고 탭은 저장된 보고
 * (`ai_report`)만 읽고, 생성은 버튼(Server Action)이다. 질의응답 탭의 숫자 표는 지금의 스냅샷을 코드가 그린 것이고
 * 모델 호출은 질문을 보낼 때(`/api/ai/chat`)만 일어난다.
 */
export default async function ReportsPage({ searchParams }: PageProps<"/reports">) {
  const user = await requireOfficeUser();
  const amount = { includeAmount: can(user, "view_amount") };
  if (!can(user, "report.view") || !amount.includeAmount) return <Forbidden />;

  const params = await searchParams;
  const tab = pickTab(params.tab, TAB_KEYS, "pnl");
  const todayStr = await today();
  const range = parseRange(firstParam(params.from), firstParam(params.to), todayStr);
  const canDownload = canExport(user, "sales");

  let content: React.ReactNode;
  if (tab === "pnl") {
    const month = parseMonth(firstParam(params.month)) ?? monthStartOf(todayStr);
    const [pnl, trend] = await Promise.all([getMonthlyPnl(month, todayStr, amount), getPnlTrend(month, TREND_MONTHS, todayStr, amount)]);
    content = (
      <>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <MonthForm tab={tab} month={month} />
          {canDownload ? <div className="mb-3"><DownloadLink dataset="pnl" params={{ month }} /></div> : null}
        </div>
        <PnlStatement pnl={pnl!} canEdit={can(user, "finance.edit")} />
        <h2 className="mb-1.5 mt-5 text-sm font-semibold text-ink">최근 {TREND_MONTHS}개월</h2>
        <PnlTrendTable trend={trend!} current={month} />
      </>
    );
  } else if (tab === "sales") {
    content = (
      <>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <RangeForm tab={tab} range={range} />
          {canDownload ? <div className="mb-3"><DownloadLink dataset="sales" params={range} /></div> : null}
        </div>
        <SalesTrendView data={(await getSalesByPeriod(range, amount))!} />
      </>
    );
  } else if (tab === "items" || tab === "partners") {
    content = (
      <>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <RangeForm tab={tab} range={range} />
          {canDownload ? <div className="mb-3"><DownloadLink dataset="sales" params={range} /></div> : null}
        </div>
        {tab === "items" ? <ItemProfitTable data={(await getItemProfitability(range, amount))!} /> : <PartnerProfitTable data={(await getPartnerProfitability(range, amount))!} />}
        <p className="mt-2 text-sm text-muted">매출은 매출 인식일(출고 확정일) 기준 공급가(부가세 제외, 원화 환산)이고 반품을 뺀 금액입니다. 이익 = 매출 − 매출원가.</p>
      </>
    );
  } else if (tab === "cost") {
    content = (
      <>
        <RangeForm tab={tab} range={range} />
        <ProductionCostTable data={(await getProductionCosts(range, amount))!} />
      </>
    );
  } else if (tab === "ecount") {
    content = canUseEcount(user) ? <EcountView kind={pickTab(params.kind, ECOUNT_KINDS, "sales")} range={range} canEdit={canEditEcount(user)} /> : <Forbidden />;
  } else if (tab === "ai") {
    const kind = pickTab(params.kind, REPORT_TAB_KINDS, "daily");
    const rawDate = firstParam(params.date);
    const date = isDateString(rawDate) ? rawDate : todayStr;
    const period = reportPeriod(kind, date)!;
    const notStarted = period.periodStart > todayStr;
    const report = notStarted ? null : await getReport(kind, period.periodStart, { includeAmount: canUseAi(user) });
    const title = `${REPORT_KIND_LABELS[kind]} · ${formatReportPeriod(period)}`;
    content = (
      <>
        <ReportPeriodForm kind={kind} date={date} max={todayStr} />
        <h2 className="mb-2 text-base font-semibold text-ink" data-testid="ai-report-title">{title}</h2>
        {notStarted ? (
          <EmptyState title="아직 시작하지 않은 기간입니다" description="오늘 이전의 날짜를 골라 주세요." />
        ) : report ? (
          <div className="flex min-w-0 flex-col gap-3" data-testid="ai-report">
            <Narrative report={report} />
            <GenerateReportForm kind={kind} date={period.periodStart} regenerate />
            {report.snapshot ? (
              <SnapshotTables snapshot={report.snapshot} />
            ) : (
              <p className="text-sm text-muted">이 보고서의 숫자 표는 예전 형식이라 보여 줄 수 없습니다. 다시 생성해 주세요.</p>
            )}
            <p className="text-sm text-muted">숫자 표는 보고서를 만든 시점의 집계를 저장한 것이고, 글은 그 숫자를 보고 쓴 것입니다. 그 뒤 바뀐 내용은 &ldquo;다시 생성&rdquo;을 눌러야 반영됩니다.</p>
          </div>
        ) : (
          <EmptyState title="아직 만든 보고서가 없습니다" description="생성 버튼을 누르면 지금의 집계로 숫자 표를 만들고 AI 가 서술을 씁니다. 수십 초가 걸릴 수 있습니다." action={<GenerateReportForm kind={kind} date={period.periodStart} regenerate={false} />} />
        )}
      </>
    );
  } else if (tab === "ask") {
    const snapshot = await buildReportSnapshot(reportPeriod("dashboard", todayStr)!, todayStr);
    content = (
      <>
        <p className="mb-3 text-sm text-muted">오늘 기준 숫자(아래 표)를 근거로 AI 가 답합니다. 대화는 저장되지 않고 이 화면을 떠나면 사라집니다.</p>
        <ChatPanel />
        <h2 className="mt-6 text-base font-semibold text-ink">답의 근거가 되는 숫자</h2>
        <SnapshotTables snapshot={snapshot} sections={["pnl", "status"]} />
      </>
    );
  } else {
    content = (
      <>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <RangeForm tab={tab} range={range} />
          {canDownload ? (
            <div className="mb-3 flex flex-wrap gap-2">
              <DownloadLink dataset="payments" params={range} />
              <DownloadLink dataset="partner-balances" params={{ to: range.to }} />
            </div>
          ) : null}
        </div>
        <CashFlowView data={(await getCashFlow(range, amount))!} />
      </>
    );
  }

  return (
    <>
      <PageHeader title="보고" description={`${formatKoreanDate(todayStr)} 기준 · 손익은 공급가(부가세 제외), 자금과 잔액은 부가세 포함 합계입니다.`} />
      <LinkTabs tabs={TABS} current={tab} basePath="/reports" />
      {content}
    </>
  );
}
