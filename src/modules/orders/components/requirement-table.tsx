import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatQty } from "@/lib/decimal";
import type { RequirementRow } from "../queries";

/**
 * 품목별 생산 필요수량 = max(0, 발주 잔량 − 가용재고 − 생산예정). 진행 중인 발주의 잔량이 있는 품목만 나온다.
 * 가용재고는 출고 가능 상태이고 소비기한이 지나지 않은 LOT 만 센다(보류·만료·격리 재고는 빠진다).
 */
export function RequirementTable({ rows, canPlan = false }: { rows: RequirementRow[]; /** 생산계획 권한자에게는 생산 화면(지시 만들기)으로 가는 링크를 보인다 */ canPlan?: boolean }) {
  return (
    <section aria-label="품목별 필요수량" className="mb-5" data-testid="requirement-section">
      <h2 className="mb-2 text-sm font-semibold text-ink">
        품목별 필요수량 <span className="font-normal text-muted">발주 잔량 − 가용재고 − 생산예정</span>
        {canPlan && rows.some((r) => Number(r.required) > 0) ? (
          <Link href="/production" className="ml-2 font-normal text-primary underline underline-offset-2" data-testid="requirement-plan-link">생산 화면에서 지시 만들기</Link>
        ) : null}
      </h2>
      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-4 text-sm text-muted" data-testid="requirement-empty">출고를 기다리는 발주가 없습니다.</p>
      ) : (
        <Table data-testid="requirement-table">
          <THead>
            <tr>
              <TH>품목</TH><TH numeric>발주 잔량</TH><TH numeric>가용재고</TH><TH numeric>생산예정</TH><TH numeric>필요수량</TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => {
              const short = Number(r.required) > 0;
              return (
                <TR key={r.itemId} data-testid={`requirement-row-${r.itemCode}`}>
                  <TD>{r.itemName} <span className="text-faint">{r.itemCode}</span></TD>
                  <TD numeric data-testid="requirement-remaining">{formatQty(r.remaining)} {r.unit}</TD>
                  <TD numeric>
                    <span data-testid="requirement-available">{formatQty(r.available)}</span>
                    {Number(r.reservedOther) > 0 ? <span className="ml-1.5 text-xs text-muted" data-testid="requirement-reserved-other">교환·샘플 출고 {formatQty(r.reservedOther)} 제외</span> : null}
                  </TD>
                  <TD numeric data-testid="requirement-scheduled">{formatQty(r.scheduled)}</TD>
                  <TD numeric className="font-semibold">
                    <span data-testid="requirement-required" className={short ? "text-danger" : "text-ink"}>{formatQty(r.required)}</span>
                    {short ? <Badge tone="danger" className="ml-1.5">생산필요</Badge> : null}
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      )}
    </section>
  );
}
