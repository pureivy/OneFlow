import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { can } from "@/lib/authz";
import { formatAmount, formatQty } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { loadFinanceSummary } from "@/modules/finance/dashboard";
import { loadOrderSummary } from "@/modules/orders/dashboard";
import { loadShippingSummary } from "@/modules/shipping/dashboard";
import type { DashboardPanel } from "../types";

function Tile({ label, value, sub, tone, href, testId }: { label: string; value: string; sub?: string; tone?: "danger"; href: string; testId: string }) {
  return (
    <Link href={href} className="flex min-w-0 flex-col rounded-lg border border-line bg-surface px-3 py-3 hover:bg-subtle" data-testid={testId}>
      <span className="truncate text-xs font-medium text-muted">{label}</span>
      <span className={cn("mt-1 truncate text-xl font-semibold tracking-tight tabular-nums", tone === "danger" ? "text-danger" : "text-ink")}>{value}</span>
      {sub ? <span className="mt-0.5 truncate text-xs text-muted">{sub}</span> : null}
    </Link>
  );
}

/**
 * 출고·매출 패널. 출고 건수(오늘 예정·확정, 누락, 미출고 발주, 배송 미완료)는 출고를 보는 사람 모두에게,
 * 매출·미수금·미지급금과 이번 달 거래처별·제품별 매출은 view_amount 권한자에게만 나온다.
 * 매출은 M10 부터 sales_invoice 기준이다: 인식일 = 출고 확정일, 공급가(부가세 제외)·원화 환산, 반품 매출(음수)을 뺀 순액.
 * 교환·샘플 출고는 매출이 아니다. 미수금·미지급금은 부가세 포함 합계 기준이다.
 */
export const shippingPanel: DashboardPanel = {
  key: "shipping",
  zone: "main",
  wide: true,
  visible: (ctx) => can(ctx.user, "shipment.view"),
  Component: async ({ ctx }) => {
    const [summary, orders, finance] = await Promise.all([loadShippingSummary(ctx), can(ctx.user, "order.view") ? loadOrderSummary(ctx) : null, loadFinanceSummary(ctx)]);
    return (
      <Card data-testid="panel-shipping">
        <CardHeader
          title={finance === null ? "출고" : "출고·매출"}
          description={finance === null ? "출고계획과 확정 출고 건수입니다." : "매출은 출고 확정일 기준 공급가(부가세 제외, 원화 환산)이고 반품을 뺀 금액입니다. 미수금·미지급금은 부가세 포함입니다."}
        />
        <CardBody className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Tile label="오늘 출고 예정" value={`${summary.plannedToday}건`} sub={`오늘 확정 ${summary.confirmedToday}건`} href="/shipments" testId="shipping-planned-today" />
            <Tile label="출고 누락" value={`${summary.overdueOpen}건`} sub="예정일이 지난 출고계획" tone={summary.overdueOpen > 0 ? "danger" : undefined} href="/shipments" testId="shipping-overdue" />
            {orders ? <Tile label="미출고 발주" value={`${orders.attention.unshipped.orders}건`} sub={`품목 ${orders.attention.unshipped.lines}줄`} href="/orders" testId="shipping-unshipped" /> : null}
            <Tile label="배송 미완료" value={`${summary.deliveryLate}건`} sub={`출고 뒤 ${summary.deliveryAlertDays}일 경과`} tone={summary.deliveryLate > 0 ? "danger" : undefined} href="/shipments?tab=done" testId="shipping-delivery-late" />
          </div>
          {finance === null ? (
            <div className="grid grid-cols-2 gap-2">
              <Tile label="오늘 확정 출고" value={`${summary.confirmedToday}건`} href="/shipments?tab=done" testId="sales-today" />
              <Tile label="이번 달 확정 출고" value={`${summary.confirmedMonth}건`} href="/shipments?tab=done" testId="sales-month" />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              <Tile label="오늘 매출" value={`${formatAmount(finance.salesToday)}원`} sub={`오늘 확정 출고 ${summary.confirmedToday}건`} href="/finance" testId="sales-today" />
              <Tile label="이번 달 매출" value={`${formatAmount(finance.salesMonth)}원`} sub={`매출 ${finance.salesMonthCount}건`} href="/finance" testId="sales-month" />
              <Tile label="미수금" value={`${formatAmount(finance.receivable)}원`} sub="매출 합계 − 입금" href="/finance?tab=balance" testId="finance-receivable" />
              <Tile label="미지급금" value={`${formatAmount(finance.payable)}원`} sub="매입 합계 − 지급" href="/finance?tab=balance" testId="finance-payable" />
            </div>
          )}
          {finance ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="min-w-0" data-testid="sales-by-partner">
                <h3 className="mb-1.5 text-xs font-medium text-muted">이번 달 거래처별 매출</h3>
                {finance.byPartner.length === 0 ? (
                  <p className="text-sm text-muted">이번 달 매출이 없습니다.</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-line">
                    {finance.byPartner.map((p) => (
                      <li key={p.partnerId} className="flex flex-wrap justify-between gap-x-3 py-1.5 text-sm">
                        <span className="min-w-0 break-words text-ink">{p.name}</span>
                        <span className="font-medium tabular-nums text-ink">{formatAmount(p.amountKrw)}원</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="min-w-0" data-testid="sales-by-item">
                <h3 className="mb-1.5 text-xs font-medium text-muted">이번 달 제품별 매출</h3>
                {finance.byItem.length === 0 ? (
                  <p className="text-sm text-muted">이번 달 매출이 없습니다.</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-line">
                    {finance.byItem.map((i) => (
                      <li key={i.itemId} className="flex flex-wrap justify-between gap-x-3 py-1.5 text-sm">
                        <span className="min-w-0 break-words text-ink">{i.name}</span>
                        <span className="tabular-nums text-muted">{formatQty(i.qty)} {i.unit} · <span className="font-medium text-ink">{formatAmount(i.amountKrw)}원</span></span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : null}
        </CardBody>
      </Card>
    );
  },
};
