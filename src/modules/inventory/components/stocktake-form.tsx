"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { Table, TBody, TD, TH, THead } from "@/components/ui/table";
import { formatQty } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { stocktakeAction } from "../actions";
import { LOT_STATE_LABELS, LOT_STATE_TONES } from "../labels";
import type { StocktakeRow } from "../ops-queries";

const rowKey = (r: { lotId: number; warehouseId: number }) => `${r.lotId}:${r.warehouseId}`;

/**
 * 실사 조정: 세어 본 수량을 넣은 줄만 저장한다.
 * 화면의 "시스템 수량"은 참고용이다. 서버는 저장하는 순간의 수량을 다시 읽어 그 차이만 조정한다
 * (화면을 연 뒤 출고·투입이 있었어도 과다 조정되지 않는다).
 */
export function StocktakeForm({ rows }: { rows: StocktakeRow[] }) {
  const router = useRouter();
  const [counted, setCounted] = React.useState<Record<string, string>>({});
  const entered = rows.filter((r) => (counted[rowKey(r)] ?? "").trim() !== "");
  const payload = JSON.stringify(entered.map((r) => ({ lotId: String(r.lotId), warehouseId: String(r.warehouseId), countedQty: counted[rowKey(r)].trim() })));

  if (rows.length === 0) return <EmptyState title="실사할 재고가 없습니다" description="이 조건에 재고가 있는 LOT 이 없습니다. 조건을 바꿔 조회해 주세요." />;

  return (
    <ActionForm
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
      action={stocktakeAction}
      onSuccess={() => {
        setCounted({});
        router.refresh();
      }}
    >
      {(errors) => (
        <>
          <input type="hidden" name="lines" value={payload} />
          <Table data-testid="stocktake-lines">
            <THead>
              <tr><TH>품목</TH><TH>LOT 번호</TH><TH>창고</TH><TH>상태</TH><TH numeric>시스템 수량</TH><TH numeric>실사 수량</TH></tr>
            </THead>
            <TBody>
              {rows.map((r) => {
                const key = rowKey(r);
                return (
                  <tr key={key}>
                    <TD>{r.itemName}</TD>
                    <TD className="tabular-nums">{r.lotNo}</TD>
                    <TD>{r.warehouseName}</TD>
                    <TD><Badge tone={LOT_STATE_TONES[r.state]}>{LOT_STATE_LABELS[r.state]}</Badge></TD>
                    <TD numeric>{formatQty(r.qty)} {r.unit}</TD>
                    <TD>
                      <div className="flex justify-end">
                        <Input
                          aria-label={`${r.lotNo} ${r.warehouseName} 실사 수량`}
                          value={counted[key] ?? ""}
                          onChange={(e) => setCounted((current) => ({ ...current, [key]: e.target.value }))}
                          inputMode="decimal"
                          autoComplete="off"
                          className="w-28 text-right"
                        />
                      </div>
                    </TD>
                  </tr>
                );
              })}
            </TBody>
          </Table>
          <p className="text-sm text-muted">
            세어 본 줄만 수량을 넣으면 됩니다(비운 줄은 건드리지 않습니다). 저장하는 순간의 시스템 수량과 비교해 차이만 조정으로 기록합니다.
          </p>
          <Field label="사유" htmlFor="stocktake-reason" required error={errors?.reason} className="max-w-md">
            <Input id="stocktake-reason" name="reason" maxLength={200} autoComplete="off" placeholder="예: 12월 정기 실사" />
          </Field>
          <div>
            <ActionSubmit disabled={entered.length === 0} pendingText="저장 중…">실사 {entered.length}건 저장</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}
