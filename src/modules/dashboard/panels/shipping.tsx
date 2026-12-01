import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { can } from "@/lib/authz";
import { formatAmount, formatQty } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { loadOrderSummary } from "@/modules/orders/dashboard";
import { loadShippingSummary } from "@/modules/shipping/dashboard";
import type { SalesBucket } from "@/modules/shipping/ship-queries";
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

function salesTile(label: string, bucket: SalesBucket, testId: string) {
  if (bucket.amountKrw === null) return <Tile label={`${label} 확정 출고`} value={`${bucket.count}건`} href="/shipments?tab=done" testId={testId} />;
  return <Tile label={`${label} 확정 출고 금액`} value={`${formatAmount(bucket.amountKrw)}원`} sub={`확정 출고 ${bucket.count}건`} href="/shipments?tab=done" testId={testId} />;
}

/**
 * 출고 패널(M9): 오늘 출고 예정·확정, 미출고 발주, 출고 누락, 확정 출고 금액(출고 확정일 기준 = 출고 수량 × 발주 단가, 원화 환산·부가세 제외) 일·월,
 * 이번 달 거래처별·제품별 확정 출고 금액. 금액과 거래처별·제품별 표는 view_amount 권한자에게만 나온다. 교환·샘플 출고는 금액에 넣지 않는다.
 * 화면에는 "매출"이라 쓰지 않는다(정본: 2단계 화면에는 발주 금액만. 매출 테이블은 M10 에서 생긴다) — "확정 출고 금액(공급가)"라고 쓴다.
 */
export const shippingPanel: DashboardPanel = {
  key: "shipping",
  zone: "main",
  wide: true,
  visible: (ctx) => can(ctx.user, "shipment.view"),
  Component: async ({ ctx }) => {
    const [summary, orders] = await Promise.all([loadShippingSummary(ctx), can(ctx.user, "order.view") ? loadOrderSummary(ctx) : null]);
    return (
      <Card data-testid="panel-shipping">
        <CardHeader
          title={summary.salesMonth.amountKrw === null ? "출고" : "출고·확정 출고 금액"}
          description={summary.salesMonth.amountKrw === null ? "출고계획과 확정 출고 건수입니다." : "금액은 출고 확정일 기준 공급가(출고 수량 × 발주 단가, 원화 환산·부가세 제외)입니다. 교환·샘플 출고는 넣지 않습니다."}
        />
        <CardBody className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <Tile label="오늘 출고 예정" value={`${summary.plannedToday}건`} sub={`오늘 확정 ${summary.confirmedToday}건`} href="/shipments" testId="shipping-planned-today" />
            <Tile label="출고 누락" value={`${summary.overdueOpen}건`} sub="예정일이 지난 출고계획" tone={summary.overdueOpen > 0 ? "danger" : undefined} href="/shipments" testId="shipping-overdue" />
            {orders ? <Tile label="미출고 발주" value={`${orders.attention.unshipped.orders}건`} sub={`품목 ${orders.attention.unshipped.lines}줄`} href="/orders" testId="shipping-unshipped" /> : null}
            <Tile label="배송 미완료" value={`${summary.deliveryLate}건`} sub={`출고 뒤 ${summary.deliveryAlertDays}일 경과`} tone={summary.deliveryLate > 0 ? "danger" : undefined} href="/shipments?tab=done" testId="shipping-delivery-late" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            {salesTile("오늘", summary.salesToday, "sales-today")}
            {salesTile("이번 달", summary.salesMonth, "sales-month")}
          </div>
          {summary.byPartner && summary.byItem ? (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="min-w-0" data-testid="sales-by-partner">
                <h3 className="mb-1.5 text-xs font-medium text-muted">이번 달 거래처별 확정 출고 금액</h3>
                {summary.byPartner.length === 0 ? (
                  <p className="text-sm text-muted">이번 달 확정한 발주 출고가 없습니다.</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-line">
                    {summary.byPartner.map((p) => (
                      <li key={p.name} className="flex flex-wrap justify-between gap-x-3 py-1.5 text-sm">
                        <span className="min-w-0 break-words text-ink">{p.name}</span>
                        <span className="font-medium tabular-nums text-ink">{formatAmount(p.amountKrw)}원</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="min-w-0" data-testid="sales-by-item">
                <h3 className="mb-1.5 text-xs font-medium text-muted">이번 달 제품별 확정 출고 금액</h3>
                {summary.byItem.length === 0 ? (
                  <p className="text-sm text-muted">이번 달 확정한 발주 출고가 없습니다.</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-line">
                    {summary.byItem.map((i) => (
                      <li key={i.name} className="flex flex-wrap justify-between gap-x-3 py-1.5 text-sm">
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
