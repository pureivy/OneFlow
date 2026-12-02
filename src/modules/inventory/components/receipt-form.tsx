"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { Table, TBody, TD, TH, THead } from "@/components/ui/table";
import { formatQty } from "@/lib/decimal";
import type { OpenPurchaseLine } from "@/modules/finance/queries";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { registerPurchaseReceiptAction } from "../actions";
import type { SupplierOption } from "../ops-queries";
import type { ItemOption, WarehouseOption } from "../queries";
import { isExpiredOn, suggestExpiresOn } from "../scan";

type Line = {
  key: number;
  itemId: string;
  warehouseId: string;
  qty: string;
  manufacturedOn: string;
  expiresOn: string;
  expiresTouched: boolean;
  supplierLotNo: string;
  unitPrice: string;
  /** 골라 받는 구매발주 줄(없으면 "") */
  poLineId: string;
};

const blank = (key: number): Line => ({ key, poLineId: "", itemId: "", warehouseId: "", qty: "", manufacturedOn: "", expiresOn: "", expiresTouched: false, supplierLotNo: "", unitPrice: "" });
const isEmpty = (l: Line) => l.itemId === "" && l.qty.trim() === "";

/**
 * 구매 입고(사무 화면). 공급처 1곳에서 받은 것을 여러 줄로 한 번에 넣는다. 줄마다 LOT 이 하나씩 만들어진다.
 * 패드 입고와 같은 처리(receivePurchase)를 쓴다. 단가 칸은 금액 권한자에게만 보인다.
 * 진행 중인 구매발주가 있는 공급처면 줄마다 발주 줄을 고를 수 있다: 품목이 채워지고, 단가는 서버가 발주 줄에서 읽는다.
 * 요청 번호는 성공한 뒤에만 바꾼다(두 번 눌러도 한 번만 입고된다).
 */
export function ReceiptForm({
  suppliers,
  lastSupplierId,
  items,
  warehouses,
  openPurchaseLines,
  showCost,
  today,
  requestId: initialRequestId,
}: {
  openPurchaseLines: OpenPurchaseLine[];
  suppliers: SupplierOption[];
  lastSupplierId: number | null;
  items: ItemOption[];
  warehouses: WarehouseOption[];
  showCost: boolean;
  today: string;
  requestId: string;
}) {
  const router = useRouter();
  const nextKey = React.useRef(2);
  const [lines, setLines] = React.useState<Line[]>([blank(1)]);
  const [requestId, setRequestId] = React.useState(initialRequestId);
  const [partnerId, setPartnerId] = React.useState(lastSupplierId === null ? "" : String(lastSupplierId));
  const itemById = React.useMemo(() => new Map(items.map((i) => [String(i.id), i])), [items]);
  const poLines = openPurchaseLines.filter((l) => String(l.partnerId) === partnerId);
  const poLineById = new Map(poLines.map((l) => [String(l.lineId), l]));

  const suggest = (line: Line): Line => {
    if (line.expiresTouched) return line;
    return { ...line, expiresOn: suggestExpiresOn(line.manufacturedOn || null, itemById.get(line.itemId)?.shelfLifeDays ?? null) ?? "" };
  };
  const update = (key: number, patch: Partial<Line>, resuggest = false) =>
    setLines((current) => current.map((l) => (l.key === key ? (resuggest ? suggest({ ...l, ...patch }) : { ...l, ...patch }) : l)));
  const removeLine = (key: number) => setLines((current) => (current.length === 1 ? [blank(nextKey.current++)] : current.filter((l) => l.key !== key)));

  const filled = lines.filter((l) => !isEmpty(l));
  const expiredCount = filled.filter((l) => isExpiredOn(l.expiresOn, today)).length;
  const payload = JSON.stringify(
    filled.map((l) => ({ purchaseOrderLineId: poLineById.has(l.poLineId) ? l.poLineId : "", itemId: l.itemId, warehouseId: l.warehouseId, qty: l.qty, manufacturedOn: l.manufacturedOn, expiresOn: l.expiresOn, supplierLotNo: l.supplierLotNo, unitPrice: showCost ? l.unitPrice : "" })),
  );

  if (suppliers.length === 0 || items.length === 0 || warehouses.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-muted" data-testid="receipt-empty">
        입고하려면 기준정보에 사용 중인 매입처(거래처의 매입 표시)·품목·창고가 먼저 있어야 합니다.
      </p>
    );
  }

  return (
    <ActionForm
      className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
      action={registerPurchaseReceiptAction}
      onSuccess={(result) => {
        if (result.data) setRequestId(result.data.nextRequestId);
        setLines([blank(nextKey.current++)]);
        router.refresh();
      }}
    >
      {(errors) => (
        <>
          <input type="hidden" name="requestId" value={requestId} />
          <input type="hidden" name="lines" value={payload} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="공급처" htmlFor="receipt-partner" required error={errors?.partnerId}>
              <Select id="receipt-partner" name="partnerId" value={partnerId} onChange={(e) => { setPartnerId(e.target.value); setLines((current) => current.map((l) => ({ ...l, poLineId: "" }))); }}>
                <option value="">공급처 선택</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="메모" htmlFor="receipt-note" error={errors?.note}>
              <Input id="receipt-note" name="note" maxLength={200} autoComplete="off" />
            </Field>
          </div>
          <Table data-testid="receipt-lines">
            <THead>
              <tr>
                {poLines.length > 0 ? <TH>구매발주</TH> : null}<TH>품목</TH><TH>창고</TH><TH numeric>수량</TH><TH>제조일자</TH><TH>소비기한</TH><TH>공급처 LOT</TH>{showCost ? <TH numeric>단가(원)</TH> : null}<TH aria-label="줄 삭제" />
              </tr>
            </THead>
            <TBody>
              {lines.map((l, index) => {
                const n = index + 1;
                const poLine = poLineById.get(l.poLineId);
                return (
                  <tr key={l.key}>
                    {poLines.length > 0 ? (
                      <TD>
                        <Select
                          aria-label={`${n}번째 줄 구매발주`}
                          value={poLine ? l.poLineId : ""}
                          onChange={(e) => {
                            const picked = poLineById.get(e.target.value);
                            update(l.key, picked ? { poLineId: e.target.value, itemId: String(picked.itemId), unitPrice: "" } : { poLineId: "" }, true);
                          }}
                          className="min-w-52"
                        >
                          <option value="">발주 없이 입고</option>
                          {poLines.map((p) => (
                            <option key={p.lineId} value={p.lineId}>{p.poNo} · {p.itemName} · 잔량 {formatQty(p.remainingQty)}{p.unit}</option>
                          ))}
                        </Select>
                      </TD>
                    ) : null}
                    <TD>
                      <Select aria-label={`${n}번째 줄 품목`} value={l.itemId} disabled={poLine !== undefined} onChange={(e) => update(l.key, { itemId: e.target.value }, true)} className="min-w-48">
                        <option value="">품목 선택</option>
                        {items.map((i) => (
                          <option key={i.id} value={i.id}>{i.code} · {i.name}</option>
                        ))}
                      </Select>
                    </TD>
                    <TD>
                      <Select aria-label={`${n}번째 줄 창고`} value={l.warehouseId} onChange={(e) => update(l.key, { warehouseId: e.target.value })} className="min-w-36">
                        <option value="">창고 선택</option>
                        {warehouses.map((w) => (
                          <option key={w.id} value={w.id}>{w.name}</option>
                        ))}
                      </Select>
                    </TD>
                    <TD>
                      <div className="flex items-center justify-end gap-1.5">
                        <Input aria-label={`${n}번째 줄 수량`} value={l.qty} onChange={(e) => update(l.key, { qty: e.target.value })} inputMode="decimal" autoComplete="off" className="w-28 text-right" />
                        <span className="w-8 text-sm text-muted">{itemById.get(l.itemId)?.unit ?? ""}</span>
                      </div>
                    </TD>
                    <TD>
                      <Input type="date" max={today} aria-label={`${n}번째 줄 제조일자`} value={l.manufacturedOn} onChange={(e) => update(l.key, { manufacturedOn: e.target.value }, true)} className="w-40" />
                    </TD>
                    <TD>
                      <Input type="date" aria-label={`${n}번째 줄 소비기한`} value={l.expiresOn} onChange={(e) => update(l.key, { expiresOn: e.target.value, expiresTouched: e.target.value !== "" })} className="w-40" />
                      {isExpiredOn(l.expiresOn, today) ? <p className="mt-1 text-xs font-medium text-danger">이미 지난 소비기한</p> : null}
                    </TD>
                    <TD>
                      <Input aria-label={`${n}번째 줄 공급처 LOT`} value={l.supplierLotNo} onChange={(e) => update(l.key, { supplierLotNo: e.target.value })} maxLength={50} autoComplete="off" className="w-32" />
                    </TD>
                    {showCost ? (
                      <TD>
                        <Input aria-label={`${n}번째 줄 단가`} disabled={poLine?.hasPrice === true} placeholder={poLine?.hasPrice ? "발주 단가" : undefined} value={poLine?.hasPrice ? "" : l.unitPrice} onChange={(e) => update(l.key, { unitPrice: e.target.value })} inputMode="decimal" autoComplete="off" className="w-28 text-right" />
                      </TD>
                    ) : null}
                    <TD>
                      <button type="button" onClick={() => removeLine(l.key)} aria-label={`${n}번째 줄 삭제`} className="rounded-md p-2 text-muted hover:bg-subtle hover:text-danger">
                        <Trash2 className="size-4" aria-hidden="true" />
                      </button>
                    </TD>
                  </tr>
                );
              })}
            </TBody>
          </Table>
          <p className="text-sm text-muted">
            줄마다 LOT 이 하나씩 만들어지고 LOT 번호·라벨 번호가 자동으로 붙습니다. 소비기한을 비우면 제조일자와 품목의 기준일수로 계산합니다. 포장재는 날짜와 공급처 LOT 을 비워 두면 됩니다.
            {poLines.length > 0 ? " 구매발주 줄을 고르면 발주한 단가로 매입이 만들어지고 발주의 잔량이 줄어듭니다." : ""}
          </p>
          {expiredCount > 0 ? (
            <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-ink" role="status">
              소비기한이 이미 지난 줄이 {expiredCount}건 있습니다(오늘 {today} 기준). 그대로 입고하면 가용재고에 들어가지 않습니다.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => setLines((current) => [...current, blank(nextKey.current++)])}>줄 추가</Button>
            <ActionSubmit disabled={filled.length === 0} pendingText="입고 중…">구매 입고 {filled.length}건 등록</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}
