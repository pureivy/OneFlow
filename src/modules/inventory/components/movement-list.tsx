import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatDateTime } from "@/lib/clock";
import { formatQty } from "@/lib/decimal";
import { MOVE_TYPE_LABELS } from "../labels";
import type { MovementRow } from "../queries";

/** 입출고 내역(원장). 한 번 기록된 줄은 고치거나 지울 수 없고, 바로잡을 때는 조정 줄을 더한다. */
export function MovementList({ rows }: { rows: MovementRow[] }) {
  if (rows.length === 0) return <EmptyState title="입출고 내역이 없습니다" description="기초재고를 등록하면 여기에 기록이 쌓입니다." />;
  return (
    <Table data-testid="movement-table">
      <THead>
        <tr><TH>일시</TH><TH>구분</TH><TH>품목</TH><TH>LOT 번호</TH><TH>창고</TH><TH numeric>수량</TH><TH>사유</TH><TH>처리자</TH></tr>
      </THead>
      <TBody>
        {rows.map((r) => (
          <TR key={r.id}>
            <TD className="tabular-nums whitespace-nowrap">{formatDateTime(r.movedAt)}</TD>
            <TD className="whitespace-nowrap">{MOVE_TYPE_LABELS[r.moveType]}</TD>
            <TD>{r.itemName}</TD>
            <TD className="tabular-nums">{r.lotNo}</TD>
            <TD>{r.warehouseName}</TD>
            <TD numeric className={Number(r.qty) < 0 ? "text-danger" : undefined}>{Number(r.qty) > 0 ? "+" : ""}{formatQty(r.qty)} {r.unit}</TD>
            <TD>{r.reason ?? ""}</TD>
            <TD>{r.actorName ?? "시스템"}</TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}
