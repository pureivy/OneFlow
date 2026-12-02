import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { can } from "@/lib/authz";
import { dec, formatWon } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { loadMonthPnl, loadSalesTrend } from "@/modules/reports/dashboard";
import type { TrendPoint } from "@/modules/reports/queries";
import type { DashboardPanel } from "../types";

/** 막대 길이(%)는 화면 표시용 비율일 뿐이다(금액 계산이 아니다). */
function barWidth(value: string, max: string): number {
  if (dec(max).lte(0) || dec(value).lte(0)) return 0;
  return Math.max(2, Math.round(dec(value).times(100).div(max).toNumber()));
}

function TrendTable({ title, points, label, testId }: { title: string; points: TrendPoint[]; label: (period: string) => string; testId: string }) {
  const max = points.flatMap((p) => [p.sales, p.orders]).reduce((m, v) => (dec(v).gt(m) ? v : m), "0");
  const bar = (value: string, tone: string) => <span className={cn("block h-1.5 rounded-full", tone)} style={{ width: `${barWidth(value, max)}%` }} aria-hidden="true" />;
  return (
    <div className="min-w-0" data-testid={testId}>
      <h3 className="mb-1.5 text-xs font-medium text-muted">{title}</h3>
      <Table>
        <THead>
          <tr><TH>{title.startsWith("월") ? "월" : "일자"}</TH><TH numeric>매출</TH><TH numeric>발주 금액</TH></tr>
        </THead>
        <TBody>
          {[...points].reverse().map((p) => (
            <TR key={p.period} data-testid={`${testId}-${label(p.period)}`}>
              <TD className="tabular-nums">{label(p.period)}</TD>
              <TD numeric className="min-w-28">
                <span data-testid="trend-sales">{formatWon(p.sales)}</span>
                {bar(p.sales, "bg-primary ml-auto mt-1")}
              </TD>
              <TD numeric className="min-w-28">
                <span data-testid="trend-orders">{formatWon(p.orders)}</span>
                {bar(p.orders, "bg-faint ml-auto mt-1")}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

function Tile({ label, value, sub, negative, testId }: { label: string; value: string; sub?: string; negative?: boolean; testId: string }) {
  return (
    <Link href="/reports" className="flex min-w-0 flex-col rounded-lg border border-line bg-surface px-3 py-3 hover:bg-subtle" data-testid={testId}>
      <span className="truncate text-xs font-medium text-muted">{label}</span>
      <span className={cn("mt-1 truncate text-xl font-semibold tracking-tight tabular-nums", negative ? "text-danger" : "text-ink")}>{value}</span>
      {sub ? <span className="mt-0.5 truncate text-xs text-muted">{sub}</span> : null}
    </Link>
  );
}

/**
 * 손익·추이 패널(현황판 v4, M11). view_amount 권한자에게만 나온다.
 * - 이번 달(1일 ~ 오늘) 매출총이익·영업이익: `/reports` 의 월 손익과 같은 조회(`getMonthlyPnl`)다.
 * - 일별(최근 14일)·월별(최근 6개월) 매출과 발주 금액. 매출은 출고 확정일 기준 공급가, 발주 금액은 발주일 기준(취소 제외)이다.
 * 미수금·미지급금과 거래처별·제품별 매출 상위는 바로 위의 출고·매출 패널에 있다.
 */
export const financeTrendPanel: DashboardPanel = {
  key: "finance-trend",
  zone: "main",
  wide: true,
  visible: (ctx) => can(ctx.user, "view_amount"),
  Component: async ({ ctx }) => {
    const [trend, pnl] = await Promise.all([loadSalesTrend(ctx), loadMonthPnl(ctx)]);
    if (!trend || !pnl) return null;
    const canReport = can(ctx.user, "report.view");
    return (
      <Card data-testid="panel-finance-trend">
        <CardHeader
          title="손익·추이"
          description="이번 달 손익(1일 ~ 오늘)과 매출·발주 금액의 흐름입니다. 매출·이익은 공급가(부가세 제외) 기준이고 원 단위로 반올림해 보여 줍니다."
          action={canReport ? <Link href="/reports?tab=sales" className="text-sm font-medium text-primary hover:underline">기간을 골라 보기</Link> : undefined}
        />
        <CardBody className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Tile label="이번 달 매출" value={`${formatWon(pnl.sales)}원`} sub={`매출원가 ${formatWon(pnl.cost)}원`} testId="trend-month-sales" />
            <Tile label="이번 달 매출총이익" value={`${formatWon(pnl.grossProfit)}원`} sub={pnl.grossPct === null ? "매출 없음" : `이익률 ${pnl.grossPct}%`} negative={pnl.grossProfit.startsWith("-")} testId="trend-gross" />
            <Tile label="이번 달 기타비용" value={`${formatWon(pnl.otherCost)}원`} sub={`항목 ${pnl.costs.length}건`} testId="trend-other" />
            <Tile label="이번 달 영업이익" value={`${formatWon(pnl.operatingProfit)}원`} sub="매출총이익 − 기타비용" negative={pnl.operatingProfit.startsWith("-")} testId="trend-operating" />
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <TrendTable title="월별(최근 6개월)" points={trend.monthly} label={(p) => p.slice(0, 7)} testId="trend-monthly" />
            <TrendTable title="일별(최근 14일)" points={trend.daily} label={(p) => p.slice(5)} testId="trend-daily" />
          </div>
        </CardBody>
      </Card>
    );
  },
};
