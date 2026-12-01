import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { can } from "@/lib/authz";
import { dec, formatQty } from "@/lib/decimal";
import { listBelowSafetyStock } from "@/modules/inventory/queries";
import { loadOrderSummary } from "@/modules/orders/dashboard";
import type { DashboardPanel } from "../types";

const TOP = 5;

/**
 * 납기 지연·재고 부족 패널(M9): 납기가 지난 미출고 발주 줄(납기 빠른 순 상위 5)과 안전재고보다 적은 품목(부족 큰 순 상위 5).
 * 건수는 "주의 필요"와 같은 조회에서 나온다(발주 요약·안전재고 미만). 금액은 보여 주지 않는다.
 */
export const risksPanel: DashboardPanel = {
  key: "risks",
  zone: "main",
  wide: true,
  visible: (ctx) => can(ctx.user, "order.view") && can(ctx.user, "inventory.view"),
  Component: async ({ ctx }) => {
    const [orders, shortages] = await Promise.all([loadOrderSummary(ctx), listBelowSafetyStock(ctx.asOf)]);
    const delayed = orders.attention.delayedLines;
    const worst = [...shortages].sort((a, b) => dec(b.shortage).cmp(a.shortage)).slice(0, TOP);
    return (
      <Card data-testid="panel-risks">
        <CardHeader title="납기 지연·재고 부족" />
        <CardBody className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="min-w-0" data-testid="risks-delayed" data-count={orders.attention.delayed.orders}>
            <h3 className="text-sm font-semibold text-ink">
              납기 지연 <span className={orders.attention.delayed.orders > 0 ? "tabular-nums text-danger" : "tabular-nums"}>{orders.attention.delayed.orders}</span>건
            </h3>
            {delayed.length === 0 ? (
              <p className="mt-2 text-sm text-muted">납기가 지난 미출고 발주가 없습니다.</p>
            ) : (
              <ul className="mt-2 flex flex-col divide-y divide-line">
                {delayed.slice(0, TOP).map((l) => (
                  <li key={l.lineId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2 text-sm first:pt-0 last:pb-0">
                    <Link href={`/orders?status=delayed&order=${l.orderId}`} className="min-w-0 break-words text-ink hover:underline">
                      {l.partnerName} · {l.itemName}
                    </Link>
                    <span className="tabular-nums text-muted">
                      납기 {l.dueOn} · <span className="font-medium text-danger">{l.daysLate}일 지남</span> · 잔량 {formatQty(l.remaining)} {l.unit}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {delayed.length > TOP ? <Link href="/orders?status=delayed" className="mt-2 inline-block text-sm text-primary underline underline-offset-2">전체 {delayed.length}줄 보기</Link> : null}
          </div>
          <div className="min-w-0" data-testid="risks-shortage" data-count={shortages.length}>
            <h3 className="text-sm font-semibold text-ink">
              재고 부족 <span className={shortages.length > 0 ? "tabular-nums text-danger" : "tabular-nums"}>{shortages.length}</span>품목
            </h3>
            {worst.length === 0 ? (
              <p className="mt-2 text-sm text-muted">안전재고보다 적은 품목이 없습니다.</p>
            ) : (
              <ul className="mt-2 flex flex-col divide-y divide-line">
                {worst.map((s) => (
                  <li key={s.itemId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2 text-sm first:pt-0 last:pb-0">
                    <span className="min-w-0 break-words text-ink">{s.name}</span>
                    <span className="tabular-nums text-muted">
                      가용 {formatQty(s.available)} / 안전 {formatQty(s.safetyStock)} {s.unit} · <span className="font-medium text-danger">부족 {formatQty(s.shortage)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {shortages.length > 0 ? <Link href="/inventory?tab=alerts" className="mt-2 inline-block text-sm text-primary underline underline-offset-2">주의 재고 보기</Link> : null}
          </div>
        </CardBody>
      </Card>
    );
  },
};
