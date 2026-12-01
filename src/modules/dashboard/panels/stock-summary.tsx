import Link from "next/link";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { can } from "@/lib/authz";
import { formatQty } from "@/lib/decimal";
import { getStockSummary, type StockGroupSummary } from "@/modules/inventory/ops-queries";
import type { DashboardPanel } from "../types";

function Group({ title, group, testId }: { title: string; group: StockGroupSummary; testId: string }) {
  return (
    <div className="min-w-0" data-testid={testId} data-shortage={group.shortageCount}>
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      <p className="mt-1 text-sm text-muted">
        품목 <span className="font-semibold tabular-nums text-ink">{group.itemCount}</span>개 · 재고 있음{" "}
        <span className="font-semibold tabular-nums text-ink">{group.inStockCount}</span>개 · 부족{" "}
        <span className={group.shortageCount > 0 ? "font-semibold tabular-nums text-danger" : "font-semibold tabular-nums text-ink"}>{group.shortageCount}</span>개
      </p>
      {group.topShortages.length === 0 ? (
        <p className="mt-2 text-sm text-muted">안전재고보다 적은 품목이 없습니다.</p>
      ) : (
        <ul className="mt-2 flex flex-col divide-y divide-line">
          {group.topShortages.map((s) => (
            <li key={s.itemId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2 text-sm first:pt-0 last:pb-0">
              <span className="min-w-0 break-words text-ink">{s.name}</span>
              <span className="tabular-nums text-muted">
                가용 {formatQty(s.available)} / 안전 {formatQty(s.safetyStock)} {s.unit} · <span className="font-medium text-danger">부족 {formatQty(s.shortage)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 원부자재·제품 재고 요약: 품목 수와 안전재고 부족 상위 5(가용재고 기준). 금액은 보여 주지 않는다. */
export const stockSummaryPanel: DashboardPanel = {
  key: "stock-summary",
  zone: "main",
  visible: (ctx) => can(ctx.user, "inventory.view"),
  Component: async ({ ctx }) => {
    const summary = await getStockSummary(ctx.asOf);
    return (
      <Card data-testid="panel-stock">
        <CardHeader title="재고" action={<Link href="/inventory" className="text-sm whitespace-nowrap text-primary underline underline-offset-2">재고 화면</Link>} />
        <CardBody className="flex flex-col gap-5 p-4">
          <Group title="원부자재(원재료·부재료·포장재)" group={summary.materials} testId="panel-stock-materials" />
          <Group title="제품(완제품·반제품)" group={summary.products} testId="panel-stock-products" />
        </CardBody>
      </Card>
    );
  },
};
