import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatAmount, formatQty } from "@/lib/decimal";
import type { PurchaseReceiptRow } from "../ops-queries";

/** 최근 구매 입고 내역(줄 단위). 단가는 조회 함수가 금액 권한자에게만 채워 준다. */
export function ReceiptList({ rows, showCost }: { rows: PurchaseReceiptRow[]; showCost: boolean }) {
  if (rows.length === 0) return <EmptyState title="구매 입고 내역이 없습니다" description="위에서 입고를 등록하거나 현장 패드의 입고 화면에서 등록하면 여기에 나옵니다." />;
  return (
    <Table data-testid="receipt-list">
      <THead>
        <tr>
          <TH>입고 번호</TH><TH>입고일</TH><TH>공급처</TH><TH>품목</TH><TH>LOT 번호</TH><TH>창고</TH><TH numeric>수량</TH>{showCost ? <TH numeric>단가(원)</TH> : null}<TH>등록</TH>
        </tr>
      </THead>
      <TBody>
        {rows.map((r) => (
          <TR key={r.id}>
            <TD className="tabular-nums">{r.receiptNo}</TD>
            <TD className="tabular-nums">{r.receivedOn}</TD>
            <TD>{r.partnerName}</TD>
            <TD>{r.itemName}</TD>
            <TD className="tabular-nums">{r.lotNo ?? ""}</TD>
            <TD>{r.warehouseName}</TD>
            <TD numeric>{formatQty(r.qty)} {r.unit}</TD>
            {showCost ? <TD numeric>{r.unitPrice === null ? "" : formatAmount(r.unitPrice)}</TD> : null}
            <TD>{r.actorName ?? ""}</TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}
