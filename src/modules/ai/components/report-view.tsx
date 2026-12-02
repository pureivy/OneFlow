import { Badge } from "@/components/ui/badge";
import { Input, Select } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatDateTime } from "@/lib/clock";
import { formatQty, formatWon } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { REPORT_KIND_LABELS, REPORT_SOURCE_LABELS, TEMPLATE_FALLBACK_MESSAGE } from "../labels";
import { REPORT_TAB_KINDS, type ReportTabKind } from "../period";
import type { StoredReport } from "../queries";
import type { ReportSnapshot } from "../snapshot";

/**
 * AI 보고(M12)의 표시 부품(서버 컴포넌트).
 * - 숫자 표(`SnapshotTables`)는 저장된 스냅샷에서만 그린다. 모델이 쓴 글에서 숫자를 읽지 않는다.
 * - 서술(`Narrative`)은 순수 텍스트로만 그린다(`whitespace-pre-wrap`. HTML·마크다운으로 바꾸지 않는다).
 */
const won = (value: string) => `${formatWon(value)}원`;
const pct = (value: string | null) => (value === null ? "–" : `${value}%`);

/** 보고 종류·날짜 선택(주소로 상태를 갖는다). 날짜는 기간 안의 아무 날이나 고르면 된다(주 보고 = 그 주, 월 보고 = 그 달). */
export function ReportPeriodForm({ kind, date, max }: { kind: ReportTabKind; date: string; max: string }) {
  return (
    <form method="get" action="/reports" className="mb-3 flex flex-wrap items-end gap-2" data-testid="ai-period-form">
      <input type="hidden" name="tab" value="ai" />
      <label className="flex flex-col gap-1 text-xs font-medium text-muted">
        보고 종류
        <Select name="kind" defaultValue={kind} className="w-32">
          {REPORT_TAB_KINDS.map((k) => (
            <option key={k} value={k}>{REPORT_KIND_LABELS[k]}</option>
          ))}
        </Select>
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted">
        기준 날짜
        <Input type="date" name="date" defaultValue={date} max={max} className="w-40" />
      </label>
      <Button type="submit" variant="secondary">조회</Button>
    </form>
  );
}

/** 서술 + 출처·생성 시각. 템플릿이면 실패 안내와 사유를 먼저 보여 준다(AI 가 쓴 글처럼 보이지 않게). */
export function Narrative({ report, className }: { report: Pick<StoredReport, "narrative" | "source" | "failureReason" | "model" | "generatedByName" | "generatedAt">; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      {report.source === "template" ? (
        <div className="rounded-md bg-warning-soft px-3 py-2 text-sm text-warning" data-testid="ai-fallback">
          <p className="font-medium">{TEMPLATE_FALLBACK_MESSAGE}</p>
          <p className="mt-0.5 break-words" data-testid="ai-failure-reason">사유: {report.failureReason}</p>
        </div>
      ) : null}
      <p className="whitespace-pre-wrap break-words text-sm leading-6 text-ink" data-testid="ai-narrative">{report.narrative}</p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <Badge tone={report.source === "ai" ? "primary" : "warning"} data-testid="ai-source">{REPORT_SOURCE_LABELS[report.source]}</Badge>
        {report.source === "ai" && report.model ? <span>모델 {report.model}</span> : null}
        <span data-testid="ai-generated-at">{formatDateTime(report.generatedAt)} 생성</span>
        <span>{report.generatedByName}</span>
      </p>
    </div>
  );
}

function Tile({ label, value, sub, testId, danger }: { label: string; value: string; sub?: string; testId: string; danger?: boolean }) {
  return (
    <div className="min-w-0 rounded-lg border border-line bg-surface px-3 py-3" data-testid={testId}>
      <p className="truncate text-xs text-muted">{label}</p>
      <p className={cn("mt-1 truncate text-lg font-semibold tabular-nums", danger ? "text-danger" : "text-ink")}>{value}</p>
      {sub ? <p className="mt-0.5 truncate text-xs text-muted">{sub}</p> : null}
    </div>
  );
}

const Heading = ({ children }: { children: React.ReactNode }) => <h3 className="mb-1.5 mt-5 text-sm font-semibold text-ink">{children}</h3>;

/** 스냅샷의 숫자 표. `sections`로 일부만 그릴 수 있다(질의응답 화면은 기간 실적 없이 월 손익·현재 현황만). */
export function SnapshotTables({ snapshot, sections = ["period", "pnl", "status"] }: { snapshot: ReportSnapshot; sections?: readonly ("period" | "pnl" | "status")[] }) {
  const { period, monthPnl, status } = snapshot;
  const negative = (value: string) => value.startsWith("-");
  return (
    <div className="min-w-0" data-testid="ai-tables">
      {sections.includes("period") ? (
        <>
          <Heading>기간 실적 ({snapshot.range.from === snapshot.range.to ? snapshot.range.from : `${snapshot.range.from} ~ ${snapshot.range.to}`})</Heading>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
            <Tile label="매출(공급가)" value={won(period.profit.sales)} testId="ai-period-sales" />
            <Tile label="매출원가" value={won(period.profit.cost)} sub={period.profit.hasUncosted ? "원가 미확정 포함" : undefined} testId="ai-period-cost" />
            <Tile label="매출총이익" value={won(period.profit.profit)} sub={`이익률 ${pct(period.profit.marginPct)}`} danger={negative(period.profit.profit)} testId="ai-period-profit" />
            <Tile label="발주 금액" value={won(period.orderAmount)} sub="발주일 기준, 취소 제외" testId="ai-period-orders" />
            <Tile label="입금" value={won(period.cash.inAmount)} sub="부가세 포함" testId="ai-period-cash-in" />
            <Tile label="지급" value={won(period.cash.outAmount)} sub="부가세 포함" testId="ai-period-cash-out" />
          </div>
          {period.items.length > 0 ? (
            <div className="mt-3">
              <Table data-testid="ai-items">
                <THead>
                  <tr><TH>제품</TH><TH numeric>수량</TH><TH numeric>매출</TH><TH numeric>매출원가</TH><TH numeric>이익</TH><TH numeric>이익률</TH></tr>
                </THead>
                <TBody>
                  {period.items.map((r) => (
                    <TR key={r.itemId} data-testid={`ai-item-${r.itemCode}`}>
                      <TD>{r.itemName}</TD>
                      <TD numeric>{formatQty(r.qty)} {r.unit}</TD>
                      <TD numeric>{formatWon(r.sales)}</TD>
                      <TD numeric>{formatWon(r.cost)}</TD>
                      <TD numeric>{formatWon(r.profit)}</TD>
                      <TD numeric>{pct(r.marginPct)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          ) : null}
          {period.partners.length > 0 ? (
            <div className="mt-3">
              <Table data-testid="ai-partners">
                <THead>
                  <tr><TH>거래처</TH><TH numeric>매출</TH><TH numeric>매출원가</TH><TH numeric>이익</TH><TH numeric>이익률</TH></tr>
                </THead>
                <TBody>
                  {period.partners.map((r) => (
                    <TR key={r.partnerId} data-testid={`ai-partner-${r.partnerCode}`}>
                      <TD>{r.partnerName}</TD>
                      <TD numeric>{formatWon(r.sales)}</TD>
                      <TD numeric>{formatWon(r.cost)}</TD>
                      <TD numeric>{formatWon(r.profit)}</TD>
                      <TD numeric>{pct(r.marginPct)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          ) : null}
          <p className="mt-2 text-sm text-muted" data-testid="ai-period-production">
            완료한 생산지시 {period.production.count}건 · 생산원가 합계 {won(period.production.totalCost)}
            {period.production.uncostedCount > 0 ? ` · 원가 미확정 자재 포함 ${period.production.uncostedCount}건` : ""}
          </p>
        </>
      ) : null}

      {sections.includes("pnl") ? (
        <>
          <Heading>{monthPnl.month.slice(0, 7)} 손익 (1일 ~ {snapshot.asOf})</Heading>
          <Table data-testid="ai-pnl">
            <TBody>
              <TR><TD>매출(공급가)</TD><TD numeric data-testid="ai-pnl-sales">{won(monthPnl.sales)}</TD></TR>
              <TR><TD>매출원가{monthPnl.hasUncosted ? " (원가 미확정 포함)" : ""}</TD><TD numeric data-testid="ai-pnl-cost">{won(monthPnl.cost)}</TD></TR>
              <TR><TD>매출총이익 <span className="text-muted" data-testid="ai-pnl-gross-pct">({pct(monthPnl.grossPct)})</span></TD><TD numeric data-testid="ai-pnl-gross">{won(monthPnl.grossProfit)}</TD></TR>
              <TR><TD>기타비용 <span className="text-muted">({monthPnl.costs.length}건)</span></TD><TD numeric data-testid="ai-pnl-other">{won(monthPnl.otherCost)}</TD></TR>
              <TR><TD className="font-semibold">영업이익 <span className="font-normal text-muted">({pct(monthPnl.operatingPct)})</span></TD><TD numeric className="font-semibold" data-testid="ai-pnl-operating">{won(monthPnl.operatingProfit)}</TD></TR>
            </TBody>
          </Table>
        </>
      ) : null}

      {sections.includes("status") ? (
        <>
          <Heading>현재 현황 ({status.asOf} 기준)</Heading>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Tile label="미수금" value={won(status.finance.receivable)} sub="부가세 포함" testId="ai-receivable" />
            <Tile label="미지급금" value={won(status.finance.payable)} sub="부가세 포함" testId="ai-payable" />
            <Tile label="납기 지난 미출고 발주" value={`${status.orders.delayed.orders}건`} sub={`미출고 ${status.orders.unshipped.orders}건 · 납기 임박 ${status.orders.dueSoon.orders}건`} danger={status.orders.delayed.orders > 0} testId="ai-delayed" />
            <Tile label="출고 누락" value={`${status.shipping.overdueOpen}건`} sub={`오늘 예정 ${status.shipping.plannedToday}건 · 배송 미완료 ${status.shipping.deliveryLate}건`} danger={status.shipping.overdueOpen > 0} testId="ai-ship-overdue" />
            <Tile label="안전재고 미만 품목" value={`${status.stock.belowSafetyCount}개`} sub={`폐기할 LOT ${status.stock.scrapDueCount}개`} danger={status.stock.belowSafetyCount > 0} testId="ai-stock-short" />
            <Tile label="생산" value={`오늘 ${status.production.todayWorkOrders}건`} sub={`이번 주 ${status.production.weekWorkOrders}건 · 미착수 지연 ${status.production.overdueWorkOrders}건`} testId="ai-production" />
            <Tile label="기한 지난 업무" value={`${status.tasks.overdue}건`} sub={`오늘 대상 ${status.tasks.total}건 중 완료 ${status.tasks.done}건`} danger={status.tasks.overdue > 0} testId="ai-tasks-overdue" />
            <Tile label="단가 미입력 입고" value={`${status.unpricedReceipts}건`} sub={`확인 안 한 품질 부적합 ${status.openNonconformances}건`} danger={status.openNonconformances > 0} testId="ai-unpriced" />
            <Tile label="담당자 없는 직무" value={`${status.vacantPositions}개`} sub={`만료·임박 인증 ${status.certificationsExpiring}건`} testId="ai-vacant" />
          </div>
          {status.stock.belowSafety.length > 0 ? (
            <div className="mt-3">
              <Table data-testid="ai-shortage">
                <THead>
                  <tr><TH>재고 부족 품목</TH><TH numeric>가용재고</TH><TH numeric>안전재고</TH><TH numeric>부족</TH></tr>
                </THead>
                <TBody>
                  {status.stock.belowSafety.map((r) => (
                    <TR key={r.itemId}>
                      <TD>{r.name}</TD>
                      <TD numeric>{formatQty(r.available)} {r.unit}</TD>
                      <TD numeric>{formatQty(r.safetyStock)} {r.unit}</TD>
                      <TD numeric>{formatQty(r.shortage)} {r.unit}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
