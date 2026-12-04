import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatAmount, formatQty } from "@/lib/decimal";
import { Badge } from "@/components/ui/badge";
import { ReasonActionButton } from "@/modules/master/components/reason-action-button";
import { cancelPurchaseReceiptAction } from "../actions";
import type { PurchaseReceiptRow } from "../ops-queries";

/** 최근 구매 입고 내역(줄 단위). 단가는 조회 함수가 금액 권한자에게만 채워 준다. */
/** canCancel(inventory.adjust): 입고 취소 버튼(2026-12-04). 그 LOT 에 다른 이동이 있으면 서버가 거부하고 이유를 보여 준다. */
export function ReceiptList({ rows, showCost, canCancel = false }: { rows: PurchaseReceiptRow[]; showCost: boolean; canCancel?: boolean }) {
  if (rows.length === 0) return <EmptyState title="구매 입고 내역이 없습니다" description="위에서 입고를 등록하거나 현장 패드의 입고 화면에서 등록하면 여기에 나옵니다." />;
  return (
    <Table data-testid="receipt-list">
      <THead>
        <tr>
          <TH>입고 번호</TH><TH>입고일</TH><TH>공급처</TH><TH>품목</TH><TH>LOT 번호</TH><TH>창고</TH><TH numeric>수량</TH>{showCost ? <TH numeric>단가(원)</TH> : null}<TH>등록</TH>{canCancel ? <TH /> : null}
        </tr>
      </THead>
      <TBody>
        {rows.map((r) => (
          <TR key={r.id} data-testid="receipt-row" className={r.cancelledAt ? "text-faint" : undefined}>
            <TD className="tabular-nums">
              {r.receiptNo}
              {r.cancelledAt ? (
                <span className="ml-1" title={r.cancelReason ?? undefined}>
                  <Badge tone="neutral">취소됨</Badge>
                </span>
              ) : null}
            </TD>
            <TD className="tabular-nums">{r.receivedOn}</TD>
            <TD>{r.partnerName}</TD>
            <TD>{r.itemName}</TD>
            <TD className="tabular-nums">{r.lotNo ?? ""}</TD>
            <TD>{r.warehouseName}</TD>
            <TD numeric>{formatQty(r.qty)} {r.unit}</TD>
            {showCost ? <TD numeric>{r.unitPrice === null ? "" : formatAmount(r.unitPrice)}</TD> : null}
            <TD>{r.actorName ?? ""}</TD>
            {canCancel ? (
              <TD>
                {r.cancelledAt ? null : (
                  <ReasonActionButton
                    action={cancelPurchaseReceiptAction}
                    hidden={{ receiptId: r.id }}
                    label="취소"
                    title="입고 취소"
                    description={`${r.receiptNo} · ${r.itemName} ${formatQty(r.qty)} ${r.unit}. 재고에서 빼고 매입을 되돌립니다. 그 LOT 을 이미 쓰거나 옮겼으면 취소할 수 없습니다(단가만 틀렸으면 재무의 "단가 정정").`}
                    submitLabel="입고 취소"
                    pendingText="취소 중…"
                    danger
                    testId="receipt-cancel-open"
                  />
                )}
              </TD>
            ) : null}
          </TR>
        ))}
      </TBody>
    </Table>
  );
}
