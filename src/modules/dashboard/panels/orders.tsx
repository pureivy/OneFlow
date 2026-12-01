import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { can } from "@/lib/authz";
import { formatAmount } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { loadOrderSummary } from "@/modules/orders/dashboard";
import { LEAD_STAGE_LABELS } from "@/modules/orders/labels";
import type { AmountCount } from "@/modules/orders/queries";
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

/** 금액 권한이 있으면 "금액 + 건수", 없으면 건수만 */
function amountTile(label: string, data: AmountCount, href: string, testId: string) {
  if (data.amountKrw === null) return <Tile label={`${label} 발주`} value={`${data.count}건`} href={href} testId={testId} />;
  return <Tile label={`${label} 발주 금액`} value={`${formatAmount(data.amountKrw)}원`} sub={`${data.count}건`} href={href} testId={testId} />;
}

/**
 * 발주 패널: 오늘·이번 달 발주 금액(발주일 기준, 원화 환산), 납기 지연·미출고 건수, 국내/해외, 영업 진행 단계별 건수·예상 금액.
 * 2단계에서는 매출이 아니라 발주 금액만 보여 준다. 금액은 view_amount 권한자에게만, 영업 진행은 lead.view 권한자에게만 나온다.
 */
export const ordersPanel: DashboardPanel = {
  key: "orders",
  zone: "main",
  wide: true,
  visible: (ctx) => can(ctx.user, "order.view"),
  Component: async ({ ctx }) => {
    const summary = await loadOrderSummary(ctx);
    const { attention } = summary;
    return (
      <Card data-testid="panel-orders">
        <CardHeader title="발주" description="발주일 기준. 금액은 발주 금액(원화 환산)이며 취소한 발주는 뺍니다." />
        <CardBody className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {amountTile("오늘", summary.today, "/orders", "orders-today")}
            {amountTile("이번 달", summary.month, "/orders?status=all", "orders-month")}
            <Tile label="납기 지연" value={`${attention.delayed.orders}건`} tone={attention.delayed.orders > 0 ? "danger" : undefined} href="/orders?status=delayed" testId="orders-delayed" />
            <Tile label="미출고" value={`${attention.unshipped.orders}건`} sub={`품목 ${attention.unshipped.lines}줄`} href="/orders" testId="orders-unshipped" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            {amountTile("이번 달 국내", summary.domestic, "/orders?status=all&region=domestic", "orders-domestic")}
            {amountTile("이번 달 해외", summary.overseas, "/orders?status=all&region=overseas", "orders-overseas")}
          </div>
          {summary.leads ? (
            <div data-testid="orders-leads">
              <h3 className="mb-1.5 text-xs font-medium text-muted">영업 진행(진행 중)</h3>
              <ul className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                {summary.leads.map((l) => (
                  <li key={l.stage}>
                    <Link href={`/orders?tab=leads&stage=${l.stage}`} className="flex min-w-0 flex-col rounded-lg border border-line px-3 py-2 hover:bg-subtle" data-testid={`orders-lead-${l.stage}`}>
                      <span className="text-xs text-muted">{LEAD_STAGE_LABELS[l.stage]}</span>
                      <span className="text-base font-semibold tabular-nums text-ink">{l.count}건</span>
                      {l.amounts.map((a) => (
                        <span key={a.currency} className="truncate text-xs tabular-nums text-muted">예상 {formatAmount(a.amount)} {a.currency === "KRW" ? "원" : a.currency}</span>
                      ))}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </CardBody>
      </Card>
    );
  },
};
