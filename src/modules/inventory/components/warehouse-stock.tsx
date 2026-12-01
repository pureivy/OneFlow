import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { dec, formatQty } from "@/lib/decimal";
import { ITEM_TYPE_LABELS, STORAGE_CONDITION_LABELS } from "@/modules/master/labels";
import type { WarehouseStockRow } from "../ops-queries";

/** 창고별 재고(냉장·냉동·상온). 창고마다 그 안에 있는 품목의 수량·가용 수량을 보여 준다. */
export function WarehouseStock({ rows }: { rows: WarehouseStockRow[] }) {
  if (rows.length === 0) return <EmptyState title="등록된 창고가 없습니다" description="기준정보에서 창고를 먼저 등록해 주세요." />;
  return (
    <div className="flex flex-col gap-6">
      {rows.map((w) => (
        <section key={w.warehouseId} className="flex min-w-0 flex-col gap-2" data-testid="warehouse-stock" data-warehouse={w.code}>
          <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-ink">
            {w.name}
            <Badge tone="primary">{STORAGE_CONDITION_LABELS[w.storageCondition]}</Badge>
            {w.isActive ? null : <Badge>사용 안 함</Badge>}
            <span className="text-sm font-normal text-muted">품목 {w.items.length}개</span>
          </h2>
          {w.items.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-6 text-center text-sm text-muted">이 창고에는 재고가 없습니다.</p>
          ) : (
            <Table>
              <THead>
                <tr><TH>코드</TH><TH>품목</TH><TH>유형</TH><TH numeric>수량</TH><TH numeric>가용</TH><TH numeric>LOT</TH></tr>
              </THead>
              <TBody>
                {w.items.map((i) => (
                  <TR key={i.itemId}>
                    <TD className="tabular-nums">{i.code}</TD>
                    <TD>
                      {i.name}
                      {i.conditionMismatch ? <Badge tone="warning" className="ml-2">보관 조건 다름</Badge> : null}
                    </TD>
                    <TD>{ITEM_TYPE_LABELS[i.itemType]}</TD>
                    <TD numeric>{formatQty(i.qty)} {i.unit}</TD>
                    <TD numeric className={dec(i.available).lt(i.qty) ? "text-warning" : undefined}>{formatQty(i.available)}</TD>
                    <TD numeric>{i.lotCount}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </section>
      ))}
    </div>
  );
}
