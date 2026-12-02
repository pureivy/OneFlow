import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { dec, formatAmount, formatQty, formatWon } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { formatMonth, type DateRange } from "../period";
import type { CashFlow, ItemProfitability, MonthlyPnl, PartnerProfitability, ProductionCosts, SalesByPeriod, TrendPoint } from "../queries";
import { PeriodCostDelete, PeriodCostForm } from "./period-cost-form";

/**
 * 보고(M11) 화면의 표들(서버 컴포넌트). 금액은 조회 함수가 권한을 확인한 뒤 준 값만 그린다.
 * 합계·손익 금액은 **원 단위로 반올림해** 보여 준다(`formatWon`. LOT 단가가 소수 둘째 자리라 원가에 원 미만이 생긴다).
 * 줄마다 반올림하므로 줄의 합이 합계 줄과 1원 안팎 다를 수 있다. 정확한 값은 내려받기(CSV)에 있다.
 * 단위원가와 사람이 넣은 기타비용 항목은 넣은 그대로(소수 둘째 자리까지) 보여 준다.
 */

const won = (value: string) => formatWon(value);
const pct = (value: string | null) => (value === null ? "–" : `${value}%`);
const UNCOSTED = "원가 미확정 포함";

/** 기간 고르기(주소의 from·to 를 바꾼다. GET 폼이라 스크립트 없이 동작한다). */
export function RangeForm({ tab, range }: { tab: string; range: DateRange }) {
  return (
    <form method="get" action="/reports" className="mb-3 flex flex-wrap items-end gap-2" data-testid="report-range">
      <input type="hidden" name="tab" value={tab} />
      <label className="flex flex-col gap-1 text-xs font-medium text-muted">
        시작일
        <Input type="date" name="from" defaultValue={range.from} className="w-40" />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted">
        종료일
        <Input type="date" name="to" defaultValue={range.to} className="w-40" />
      </label>
      <Button type="submit" variant="secondary">조회</Button>
    </form>
  );
}

export function MonthForm({ tab, month }: { tab: string; month: string }) {
  return (
    <form method="get" action="/reports" className="mb-3 flex flex-wrap items-end gap-2" data-testid="report-month">
      <input type="hidden" name="tab" value={tab} />
      <label className="flex flex-col gap-1 text-xs font-medium text-muted">
        월
        <Input type="month" name="month" defaultValue={month.slice(0, 7)} className="w-40" />
      </label>
      <Button type="submit" variant="secondary">조회</Button>
    </form>
  );
}

function Tiles({ tiles }: { tiles: { id: string; label: string; value: string; sub?: string; tone?: "danger" }[] }) {
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.id} className="min-w-0 rounded-lg border border-line bg-surface px-4 py-3" data-testid={t.id}>
          <p className="truncate text-xs text-muted">{t.label}</p>
          <p className={cn("mt-1 truncate text-lg font-semibold tabular-nums", t.tone === "danger" ? "text-danger" : "text-ink")}>{t.value}</p>
          {t.sub ? <p className="mt-0.5 truncate text-xs text-muted">{t.sub}</p> : null}
        </div>
      ))}
    </div>
  );
}

// ───────────────────────── 매출 추이 ─────────────────────────

/** 막대 길이(%)는 화면 표시용 비율일 뿐이다(금액 계산이 아니다). */
function barWidth(value: string, max: string): number {
  if (dec(max).lte(0) || dec(value).lte(0)) return 0;
  return Math.max(2, Math.round(dec(value).times(100).div(max).toNumber()));
}

function SalesTable({ title, head, points, label, testId }: { title: string; head: string; points: TrendPoint[]; label: (period: string) => string; testId: string }) {
  const max = points.flatMap((p) => [p.sales, p.orders]).reduce((m, v) => (dec(v).gt(m) ? v : m), "0");
  const bar = (value: string, tone: string) => <span className={cn("ml-auto mt-1 block h-1.5 rounded-full", tone)} style={{ width: `${barWidth(value, max)}%` }} aria-hidden="true" />;
  return (
    <div className="min-w-0">
      <h2 className="mb-1.5 text-sm font-semibold text-ink">{title}</h2>
      <Table data-testid={testId}>
        <THead>
          <tr><TH>{head}</TH><TH numeric>매출(공급가)</TH><TH numeric>발주 금액</TH></tr>
        </THead>
        <TBody>
          {points.map((p) => (
            <TR key={p.period} data-testid={`${testId}-${label(p.period)}`}>
              <TD className="tabular-nums">{label(p.period)}</TD>
              <TD numeric className={cn("min-w-28", dangerIfNegative(p.sales))}>
                <span data-testid="sales-amount">{won(p.sales)}</span>
                {bar(p.sales, "bg-primary")}
              </TD>
              <TD numeric className="min-w-28">
                <span data-testid="orders-amount">{won(p.orders)}</span>
                {bar(p.orders, "bg-faint")}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

/** 매출 추이: 고른 기간의 일별·월별 매출과 발주 금액(막대는 그 표 안에서 가장 큰 값 대비 길이). */
export function SalesTrendView({ data }: { data: SalesByPeriod }) {
  return (
    <>
      <Tiles
        tiles={[
          { id: "sales-total", label: "매출 합계(공급가)", value: `${won(data.sales)}원`, sub: `${data.range.from} ~ ${data.range.to}`, tone: data.sales.startsWith("-") ? "danger" : undefined },
          { id: "orders-total", label: "발주 금액 합계", value: `${won(data.orders)}원`, sub: "발주일 기준 · 취소 제외" },
        ]}
      />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SalesTable title="월별" head="월" points={data.monthly} label={(p) => p.slice(0, 7)} testId="sales-monthly" />
        {data.daily.length === 0 ? (
          <div className="min-w-0">
            <h2 className="mb-1.5 text-sm font-semibold text-ink">일별</h2>
            <EmptyState title="이 기간에 매출이나 발주가 있는 날이 없습니다" description="기간이 길면 매출이나 발주가 있는 날만 보여 줍니다." />
          </div>
        ) : (
          <SalesTable title={data.dailySparse ? "일별(매출이나 발주가 있는 날만)" : "일별"} head="일자" points={data.daily} label={(p) => p} testId="sales-daily" />
        )}
      </div>
      <p className="mt-2 text-sm text-muted">
        매출은 매출 인식일(출고 확정일, 반품은 검수완료일) 기준 공급가(부가세 제외, 원화 환산)이고 반품을 뺀 금액입니다. 발주 금액은 발주일 기준 수량 × 단가 × 환율이며 취소한 발주·줄은 뺍니다.
        금액은 원 단위로 반올림해 보여 줍니다.
      </p>
    </>
  );
}

// ───────────────────────── 생산원가 ─────────────────────────

export function ProductionCostTable({ data }: { data: ProductionCosts }) {
  if (data.rows.length === 0) return <EmptyState title="이 기간에 완료한 생산지시가 없습니다" description="생산지시를 완료하면 그때의 자재 단가와 작업시간으로 원가가 한 번 확정됩니다." />;
  return (
    <>
      <Tiles
        tiles={[
          { id: "cost-material-total", label: "자재비 합계", value: `${won(data.materialCost)}원` },
          { id: "cost-labor-total", label: "가공비 합계", value: `${won(data.laborCost)}원` },
          { id: "cost-total", label: "생산원가 합계", value: `${won(data.totalCost)}원`, sub: `완료 지시 ${data.rows.length}건` },
          { id: "cost-uncosted-count", label: "원가 미확정 자재 포함", value: `${data.uncostedCount}건`, tone: data.uncostedCount > 0 ? "danger" : undefined },
        ]}
      />
      <Table data-testid="production-cost-table">
        <THead>
          <tr>
            <TH>완료일</TH><TH>지시번호</TH><TH>품목</TH><TH numeric>계획</TH><TH numeric>양품</TH><TH numeric>계획 대비</TH>
            <TH numeric>자재비</TH><TH numeric>가공비</TH><TH numeric>생산원가</TH><TH numeric>단위원가</TH>
          </tr>
        </THead>
        <TBody>
          {data.rows.map((r) => (
            <TR key={r.id} data-testid={`cost-row-${r.woNo}`}>
              <TD className="tabular-nums">{r.completedOn}</TD>
              <TD className="tabular-nums">{r.woNo}</TD>
              <TD>
                {r.itemName}
                {r.hasUncostedMaterial ? <Badge tone="warning" className="ml-1.5" data-testid="cost-uncosted">원가 미확정 자재 포함</Badge> : null}
              </TD>
              <TD numeric>{formatQty(r.plannedQty)} {r.unit}</TD>
              <TD numeric>{formatQty(r.goodQty)} {r.unit}</TD>
              <TD numeric>{pct(r.achievementPct)}</TD>
              <TD numeric>{won(r.materialCost)}</TD>
              <TD numeric>{won(r.laborCost)}<span className="ml-1 text-xs text-faint">({r.laborMinutes}분)</span></TD>
              <TD numeric>{won(r.totalCost)}</TD>
              <TD numeric data-testid="cost-unit">{r.unitCost === null ? "–" : formatAmount(r.unitCost)}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
      <p className="mt-2 text-sm text-muted">
        단위원가 = (투입 자재 × LOT 단가 + 작업시간 × 표준 가공비 단가) ÷ 양품. 지시를 완료할 때 한 번 확정하고 다시 계산하지 않습니다.
        &quot;원가 미확정 자재 포함&quot;은 단가 없이 입고된 자재를 0원으로 계산한 지시라, 실제 원가는 표의 값보다 큽니다.
      </p>
    </>
  );
}

// ───────────────────────── 수익성 ─────────────────────────

function ProfitCells({ row }: { row: { sales: string; cost: string; profit: string; marginPct: string | null; hasUncosted: boolean } }) {
  return (
    <>
      <TD numeric>{won(row.sales)}</TD>
      <TD numeric>
        {won(row.cost)}
        {row.hasUncosted ? <Badge tone="warning" className="ml-1.5">{UNCOSTED}</Badge> : null}
      </TD>
      <TD numeric className={dangerIfNegative(row.profit)}>{won(row.profit)}</TD>
      <TD numeric>{pct(row.marginPct)}</TD>
    </>
  );
}
const dangerIfNegative = (value: string) => (value.startsWith("-") ? "text-danger" : undefined);

export function ItemProfitTable({ data }: { data: ItemProfitability }) {
  if (data.rows.length === 0) return <EmptyState title="이 기간의 매출이 없습니다" description="출고를 확정하면 매출이 만들어지고 여기에 제품별로 모입니다." />;
  return (
    <Table data-testid="item-profit-table">
      <THead>
        <tr><TH>품목코드</TH><TH>제품</TH><TH numeric>수량</TH><TH numeric>매출(공급가)</TH><TH numeric>매출원가</TH><TH numeric>이익</TH><TH numeric>이익률</TH></tr>
      </THead>
      <TBody>
        {data.rows.map((r) => (
          <TR key={r.itemId} data-testid={`item-profit-${r.itemCode}`}>
            <TD className="tabular-nums">{r.itemCode}</TD>
            <TD>{r.itemName}</TD>
            <TD numeric>{formatQty(r.qty)} {r.unit}</TD>
            <ProfitCells row={r} />
          </TR>
        ))}
        <TR className="bg-subtle font-medium" data-testid="item-profit-total">
          <TD colSpan={3}>합계</TD>
          <ProfitCells row={data.total} />
        </TR>
      </TBody>
    </Table>
  );
}

export function PartnerProfitTable({ data }: { data: PartnerProfitability }) {
  if (data.rows.length === 0) return <EmptyState title="이 기간의 매출이 없습니다" description="출고를 확정하면 매출이 만들어지고 여기에 거래처별로 모입니다." />;
  return (
    <Table data-testid="partner-profit-table">
      <THead>
        <tr><TH>거래처코드</TH><TH>거래처</TH><TH numeric>매출 건수</TH><TH numeric>매출(공급가)</TH><TH numeric>매출원가</TH><TH numeric>이익</TH><TH numeric>이익률</TH></tr>
      </THead>
      <TBody>
        {data.rows.map((r) => (
          <TR key={r.partnerId} data-testid={`partner-profit-${r.partnerCode}`}>
            <TD className="tabular-nums">{r.partnerCode}</TD>
            <TD>{r.partnerName}</TD>
            <TD numeric>{r.saleCount}{r.returnCount > 0 ? <span className="ml-1 text-xs text-faint">(반품 {r.returnCount})</span> : null}</TD>
            <ProfitCells row={r} />
          </TR>
        ))}
        <TR className="bg-subtle font-medium" data-testid="partner-profit-total">
          <TD colSpan={3}>합계</TD>
          <ProfitCells row={data.total} />
        </TR>
      </TBody>
    </Table>
  );
}

// ───────────────────────── 월 손익 ─────────────────────────

function PnlLine({ label, value, sub, strong, testId, negative }: { label: string; value: string; sub?: string; strong?: boolean; testId: string; negative?: boolean }) {
  return (
    <div className={cn("flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-4 py-2.5", strong && "bg-subtle")}>
      <dt className={cn("text-sm", strong ? "font-semibold text-ink" : "text-muted")}>{label}</dt>
      <dd className={cn("tabular-nums", strong ? "text-base font-semibold" : "text-sm", negative ? "text-danger" : "text-ink")}>
        <span data-testid={testId}>{value}</span>
        {sub ? <span className="ml-2 text-xs font-normal text-muted" data-testid={`${testId}-pct`}>{sub}</span> : null}
      </dd>
    </div>
  );
}

export function PnlStatement({ pnl, canEdit }: { pnl: MonthlyPnl; canEdit: boolean }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="pnl-statement">
      <div className="min-w-0 rounded-lg border border-line bg-surface">
        <h2 className="border-b border-line px-4 py-3 text-sm font-semibold text-ink">
          {formatMonth(pnl.month)} 손익
          {pnl.range ? <span className="ml-2 text-xs font-normal text-muted">{pnl.range.from} ~ {pnl.range.to}</span> : <span className="ml-2 text-xs font-normal text-muted">아직 오지 않은 달입니다</span>}
        </h2>
        <dl className="divide-y divide-line">
          <PnlLine label="매출(공급가)" value={`${won(pnl.sales)}원`} testId="pnl-sales" />
          <PnlLine label="매출원가" value={`${won(pnl.cost)}원`} sub={pnl.hasUncosted ? UNCOSTED : undefined} testId="pnl-cost" />
          <PnlLine label="매출총이익" value={`${won(pnl.grossProfit)}원`} sub={pct(pnl.grossPct)} strong testId="pnl-gross" negative={pnl.grossProfit.startsWith("-")} />
          <PnlLine label="기타비용" value={`${won(pnl.otherCost)}원`} testId="pnl-other" />
          <PnlLine label="영업이익" value={`${won(pnl.operatingProfit)}원`} sub={pct(pnl.operatingPct)} strong testId="pnl-operating" negative={pnl.operatingProfit.startsWith("-")} />
        </dl>
        <p className="border-t border-line px-4 py-2.5 text-xs text-muted">매출은 출고 확정일 기준 공급가(부가세 제외, 원화 환산)이고 반품을 뺀 금액입니다. 매출원가는 출고한 LOT 의 단가 × 수량입니다.</p>
      </div>
      <div className="min-w-0 rounded-lg border border-line bg-surface">
        <h2 className="border-b border-line px-4 py-3 text-sm font-semibold text-ink">기타비용 항목</h2>
        {pnl.costs.length === 0 ? (
          <p className="px-4 py-3 text-sm text-muted" data-testid="cost-empty">이 달에 넣은 기타비용이 없습니다. 인건비·임차료처럼 원가에 들어가지 않는 비용을 넣으면 영업이익이 계산됩니다.</p>
        ) : (
          <ul className="divide-y divide-line">
            {pnl.costs.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2" data-testid="cost-row">
                <span className="min-w-0 break-words text-sm text-ink">
                  {c.label}
                  {c.note ? <span className="ml-2 text-xs text-muted">{c.note}</span> : null}
                </span>
                <span className="flex items-center gap-2">
                  <span className="text-sm tabular-nums text-ink">{formatAmount(c.amount)}원</span>
                  {canEdit ? <PeriodCostDelete id={c.id} label={c.label} amount={c.amount} month={formatMonth(pnl.month)} /> : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        {canEdit ? (
          <div className="border-t border-line px-4 py-3">
            <PeriodCostForm month={pnl.month} />
            <p className="mt-2 text-xs text-muted">같은 항목 이름으로 다시 저장하면 금액이 바뀝니다.</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function PnlTrendTable({ trend, current }: { trend: MonthlyPnl[]; current: string }) {
  return (
    <Table data-testid="pnl-trend">
      <THead>
        <tr><TH>월</TH><TH numeric>매출(공급가)</TH><TH numeric>매출원가</TH><TH numeric>매출총이익</TH><TH numeric>이익률</TH><TH numeric>기타비용</TH><TH numeric>영업이익</TH></tr>
      </THead>
      <TBody>
        {trend.map((m) => (
          <TR key={m.month} className={m.month === current ? "bg-primary-soft/40" : undefined} data-testid={`pnl-trend-${m.month.slice(0, 7)}`}>
            <TD className="tabular-nums">
              <a href={`/reports?tab=pnl&month=${m.month.slice(0, 7)}`} className="text-primary hover:underline">{m.month.slice(0, 7)}</a>
            </TD>
            <TD numeric>{won(m.sales)}</TD>
            <TD numeric>{won(m.cost)}</TD>
            <TD numeric className={dangerIfNegative(m.grossProfit)}>{won(m.grossProfit)}</TD>
            <TD numeric>{pct(m.grossPct)}</TD>
            <TD numeric>{won(m.otherCost)}</TD>
            <TD numeric className={dangerIfNegative(m.operatingProfit)}>{won(m.operatingProfit)}</TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

// ───────────────────────── 자금 현황 ─────────────────────────

export function CashFlowView({ data }: { data: CashFlow }) {
  const table = (title: string, rows: CashFlow["daily"], testId: string, show: (period: string) => string) => (
    <div className="min-w-0">
      <h2 className="mb-1.5 text-sm font-semibold text-ink">{title}</h2>
      <Table data-testid={testId}>
        <THead>
          <tr><TH>{title === "월별" ? "월" : "일자"}</TH><TH numeric>입금</TH><TH numeric>지급</TH><TH numeric>순유입</TH></tr>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.period}>
              <TD className="tabular-nums">{show(r.period)}</TD>
              <TD numeric>{won(r.inAmount)}</TD>
              <TD numeric>{won(r.outAmount)}</TD>
              <TD numeric className={dangerIfNegative(r.net)}>{won(r.net)}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </div>
  );
  return (
    <>
      <Tiles
        tiles={[
          { id: "cash-in", label: "입금 합계", value: `${won(data.inAmount)}원` },
          { id: "cash-out", label: "지급 합계", value: `${won(data.outAmount)}원` },
          { id: "cash-net", label: "순유입(입금 − 지급)", value: `${won(data.net)}원`, tone: data.net.startsWith("-") ? "danger" : undefined },
          { id: "cash-balance", label: `미수금 · 미지급금(${data.range.to})`, value: `${won(data.receivable)}원`, sub: `미지급금 ${won(data.payable)}원` },
        ]}
      />
      {data.daily.length === 0 ? (
        <EmptyState title="이 기간의 입금·지급이 없습니다" description="입금·지급은 구매·재무 화면의 '입금·지급' 탭에서 등록합니다." />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {table("월별", data.monthly, "cash-monthly", (p) => p.slice(0, 7))}
          {table("일별", data.daily, "cash-daily", (p) => p)}
        </div>
      )}
      <p className="mt-2 text-sm text-muted">거래처와 주고받은 돈(입금·지급, 부가세 포함) 기준입니다. 은행 잔고나 급여·세금 같은 그 밖의 지출은 들어 있지 않습니다.</p>
    </>
  );
}
