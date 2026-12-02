import type { Metadata } from "next";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { formatKoreanDate, today } from "@/lib/clock";
import { firstParam } from "@/modules/master/filters";
import { DownloadLink } from "@/modules/reports/components/download-link";
import { CashFlowView, ItemProfitTable, MonthForm, PartnerProfitTable, PnlStatement, PnlTrendTable, ProductionCostTable, RangeForm, SalesTrendView } from "@/modules/reports/components/report-tables";
import { canExport } from "@/modules/reports/export";
import { monthStartOf, parseMonth, parseRange } from "@/modules/reports/period";
import { TREND_MONTHS, getCashFlow, getItemProfitability, getMonthlyPnl, getPartnerProfitability, getPnlTrend, getProductionCosts, getSalesByPeriod } from "@/modules/reports/queries";

export const metadata: Metadata = { title: "보고" };

const TAB_KEYS = ["pnl", "sales", "items", "partners", "cost", "cash"] as const;
const TABS: TabItem[] = [
  { key: "pnl", label: "월 손익" },
  { key: "sales", label: "매출 추이" },
  { key: "items", label: "제품별 수익성" },
  { key: "partners", label: "거래처별 수익성" },
  { key: "cost", label: "생산원가" },
  { key: "cash", label: "자금 현황" },
];

/**
 * 보고(M11): 월 손익 · 매출 추이(일별·월별) · 제품별·거래처별 수익성 · 생산원가 · 자금 현황. 전부 금액이라 `report.view` + `view_amount`(대표·관리·영업)만 본다.
 * 기타비용 입력은 `finance.edit`(관리). 기간은 주소(`from`·`to`, 월 손익은 `month`)로 갖고, 기본은 이번 달 1일 ~ 오늘이다.
 * AI 보고(M12)는 여기에 탭으로 더한다.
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
