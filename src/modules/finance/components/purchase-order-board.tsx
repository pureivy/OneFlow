"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { dec, formatAmount, formatQty } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { PanelSection, RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { cancelPurchaseOrderAction, closePurchaseOrderAction, savePurchaseOrderAction } from "../actions";
import { MAX_PURCHASE_ORDER_LINES, PURCHASE_ORDER_STATUS_LABELS, PURCHASE_ORDER_STATUS_TONES } from "../labels";
import type { PurchaseOrderView } from "../queries";

type SupplierOption = { id: number; code: string; name: string };
type ItemOption = { id: number; code: string; name: string; unit: string };

type Line = { key: number; id: number | null; itemId: string; qty: string; unitPrice: string; isCancelled: boolean; receivedQty: string };

const plain = (value: string | null) => (value === null ? "" : formatAmount(value).replace(/,/g, ""));
const plainQty = (value: string) => formatQty(value).replace(/,/g, "");

/**
 * 구매발주: 목록 + 옆 패널. 등록·수정·취소·종결은 purchase.edit(관리·생산·물류), 단가·금액은 금액 권한자에게만 보이고 그 사람만 넣는다.
 * 입고 수량·잔량은 구매 입고(재고 › 구매 입고, 패드 입고)에서 이 발주의 줄을 골라 받으면 쌓이고, 다 들어오면 자동으로 종결된다.
 */
export function PurchaseOrderBoard({
  orders,
  suppliers,
  items,
  canEdit,
  showAmount,
  today,
}: {
  orders: PurchaseOrderView[];
  suppliers: SupplierOption[];
  items: ItemOption[];
  canEdit: boolean;
  showAmount: boolean;
  today: string;
}) {
  const router = useRouter();
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (orders.find((o) => o.id === panel.id) ?? null) : null;
  const panelOpen = panel !== null && (panel.id === null || selected !== null);
  const done = React.useCallback(() => {
    close();
    router.refresh();
  }, [close, router]);

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-muted" data-testid="po-count">{orders.length}건</span>
        {canEdit ? <Button onClick={openNew} data-testid="po-create">구매발주 등록</Button> : null}
      </div>

      {orders.length === 0 ? (
        <EmptyState
          title="조건에 맞는 구매발주가 없습니다"
          description={canEdit ? "공급처에 넣은 주문을 등록해 두면 입고할 때 골라서 받을 수 있고, 남은 수량이 여기에 보입니다." : "관리·생산·물류 부서에서 등록하면 여기에 나옵니다."}
        />
      ) : (
        <Table data-testid="po-table">
          <THead>
            <tr>
              <TH>발주번호</TH><TH>공급처</TH><TH>발주일</TH><TH>입고 예정</TH><TH>상태</TH><TH>품목</TH><TH numeric>입고 / 발주</TH>
              {showAmount ? <TH numeric>발주 금액(공급가)</TH> : null}
            </tr>
          </THead>
          <TBody>
            {orders.map((o) => {
              const live = o.lines.filter((l) => !l.isCancelled);
              const head = live[0] ?? o.lines[0];
              return (
                <TR key={o.id} className="cursor-pointer" onClick={() => openRow(o.id)} data-testid={`po-row-${o.poNo}`}>
                  <TD className="tabular-nums"><RowOpenButton onOpen={() => openRow(o.id)}>{o.poNo}</RowOpenButton></TD>
                  <TD>{o.partnerName}</TD>
                  <TD className="tabular-nums">{o.orderedOn}</TD>
                  <TD className="tabular-nums">
                    {o.expectedOn ?? ""}
                    {o.isLate ? <Badge tone="danger" className="ml-1.5">지연</Badge> : null}
                  </TD>
                  <TD><Badge tone={PURCHASE_ORDER_STATUS_TONES[o.status]} data-testid="po-status">{PURCHASE_ORDER_STATUS_LABELS[o.status]}</Badge></TD>
                  <TD>{head ? `${head.itemName}${live.length > 1 ? ` 외 ${live.length - 1}` : ""}` : ""}</TD>
                  <TD numeric data-testid="po-progress">{head ? `${formatQty(head.receivedQty)} / ${formatQty(head.qty)} ${head.unit}` : ""}</TD>
                  {showAmount ? <TD numeric>{o.supplyAmount === null ? "" : formatAmount(o.supplyAmount)}</TD> : null}
                </TR>
              );
            })}
          </TBody>
        </Table>
      )}

      <SidePanel
        open={panelOpen}
        onClose={close}
        wide
        title={selected ? `구매발주 ${selected.poNo}` : "구매발주 등록"}
        description={selected ? `${selected.partnerName} · 발주일 ${selected.orderedOn}` : "공급처와 품목·수량을 넣습니다. 등록하면 바로 진행 중이 됩니다."}
      >
        {panelOpen ? <PurchaseOrderPanel key={panel?.nonce} order={selected} suppliers={suppliers} items={items} canEdit={canEdit} showAmount={showAmount} today={today} onDone={done} /> : null}
      </SidePanel>
    </>
  );
}

function PurchaseOrderPanel({
  order,
  suppliers,
  items,
  canEdit,
  showAmount,
  today,
  onDone,
}: {
  order: PurchaseOrderView | null;
  suppliers: SupplierOption[];
  items: ItemOption[];
  canEdit: boolean;
  showAmount: boolean;
  today: string;
  onDone: () => void;
}) {
  const nextKey = React.useRef(1000);
  const [lines, setLines] = React.useState<Line[]>(() =>
    order
      ? order.lines.map((l) => ({ key: l.id, id: l.id, itemId: String(l.itemId), qty: plainQty(l.qty), unitPrice: plain(l.unitPrice), isCancelled: l.isCancelled, receivedQty: l.receivedQty }))
      : [{ key: 1, id: null, itemId: "", qty: "", unitPrice: "", isCancelled: false, receivedQty: "0" }],
  );
  const editable = canEdit && (order === null || order.status === "open");
  const itemById = React.useMemo(() => {
    const map = new Map(items.map((i) => [String(i.id), i]));
    // 사용 중지된 품목이 걸린 기존 줄도 이름이 보이게 한다.
    for (const l of order?.lines ?? []) if (!map.has(String(l.itemId))) map.set(String(l.itemId), { id: l.itemId, code: l.itemCode, name: l.itemName, unit: l.unit });
    return map;
  }, [items, order]);
  const update = (key: number, patch: Partial<Line>) => setLines((current) => current.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const filled = lines.filter((l) => l.id !== null || l.itemId !== "" || l.qty.trim() !== "");
  const payload = JSON.stringify(filled.map((l) => ({ id: l.id ?? "", itemId: l.itemId, qty: l.qty, unitPrice: showAmount ? l.unitPrice : "", isCancelled: l.isCancelled })));
  const hasReceipt = order?.lines.some((l) => dec(l.receivedQty).gt(0)) ?? false;

  const lineTable = (
    <Table data-testid="po-lines">
      <THead>
        <tr>
          <TH>품목</TH><TH numeric>수량</TH>{showAmount ? <TH numeric>단가(원)</TH> : null}{order ? <TH numeric>입고</TH> : null}{order ? <TH numeric>잔량</TH> : null}{editable ? <TH>{order ? "줄 취소" : ""}</TH> : <TH>상태</TH>}
        </tr>
      </THead>
      <TBody>
        {lines.map((l, index) => {
          const n = index + 1;
          const view = order?.lines.find((v) => v.id === l.id);
          const info = itemById.get(l.itemId);
          return (
            <tr key={l.key} className={l.isCancelled ? "text-faint" : undefined}>
              <TD>
                {editable && l.id === null ? (
                  <Select aria-label={`${n}번째 줄 품목`} value={l.itemId} onChange={(e) => update(l.key, { itemId: e.target.value })} className="min-w-48">
                    <option value="">품목 선택</option>
                    {items.map((i) => (
                      <option key={i.id} value={i.id}>{i.code} · {i.name}</option>
                    ))}
                  </Select>
                ) : (
                  <span>{info?.name ?? ""}</span>
                )}
              </TD>
              <TD numeric>
                {editable ? (
                  <div className="flex items-center justify-end gap-1.5">
                    <Input aria-label={`${n}번째 줄 수량`} value={l.qty} onChange={(e) => update(l.key, { qty: e.target.value })} inputMode="decimal" autoComplete="off" disabled={l.isCancelled} className="w-28 text-right" />
                    <span className="w-8 text-left text-sm text-muted">{info?.unit ?? ""}</span>
                  </div>
                ) : (
                  `${formatQty(l.qty)} ${info?.unit ?? ""}`
                )}
              </TD>
              {showAmount ? (
                <TD numeric>
                  {editable ? (
                    <Input aria-label={`${n}번째 줄 단가`} value={l.unitPrice} onChange={(e) => update(l.key, { unitPrice: e.target.value })} inputMode="decimal" autoComplete="off" disabled={l.isCancelled} className="w-28 text-right" />
                  ) : l.unitPrice === "" ? (
                    "미정"
                  ) : (
                    formatAmount(l.unitPrice)
                  )}
                </TD>
              ) : null}
              {order ? <TD numeric data-testid="po-line-received">{view ? formatQty(view.receivedQty) : ""}</TD> : null}
              {order ? <TD numeric data-testid="po-line-remaining">{view ? formatQty(view.remainingQty) : ""}</TD> : null}
              <TD>
                {editable && l.id !== null ? (
                  <label className="flex items-center gap-1.5 text-sm text-ink">
                    <input type="checkbox" checked={l.isCancelled} disabled={dec(l.receivedQty).gt(0)} onChange={(e) => update(l.key, { isCancelled: e.target.checked })} aria-label={`${n}번째 줄 취소`} />
                    취소
                  </label>
                ) : editable ? (
                  <button type="button" onClick={() => setLines((current) => (current.length === 1 ? current : current.filter((x) => x.key !== l.key)))} aria-label={`${n}번째 줄 삭제`} className="rounded-md p-2 text-muted hover:bg-subtle hover:text-danger">
                    <Trash2 className="size-4" aria-hidden="true" />
                  </button>
                ) : l.isCancelled ? (
                  <Badge>취소</Badge>
                ) : view && !view.hasPrice ? (
                  <Badge tone="warning">단가 미정</Badge>
                ) : null}
              </TD>
            </tr>
          );
        })}
      </TBody>
    </Table>
  );

  if (!editable) {
    return (
      <div className="flex min-w-0 flex-col gap-4" data-testid="po-detail">
        <dl className="grid grid-cols-[6.5rem_1fr] gap-y-2 text-sm">
          <dt className="text-muted">상태</dt><dd>{order ? <Badge tone={PURCHASE_ORDER_STATUS_TONES[order.status]}>{PURCHASE_ORDER_STATUS_LABELS[order.status]}</Badge> : null}</dd>
          <dt className="text-muted">입고 예정</dt><dd className="tabular-nums text-ink">{order?.expectedOn ?? "정하지 않음"}</dd>
          <dt className="text-muted">메모</dt><dd className="whitespace-pre-wrap text-ink">{order?.note ?? ""}</dd>
        </dl>
        {lineTable}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-6" data-testid="po-detail">
      <ActionForm action={savePurchaseOrderAction} onSuccess={onDone} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        {(errors) => (
          <>
            {order ? <input type="hidden" name="id" value={order.id} /> : null}
            {order ? <input type="hidden" name="version" value={order.version} /> : null}
            <input type="hidden" name="lines" value={payload} />
            {order ? null : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Field label="공급처" htmlFor="po-partner" required error={errors?.partnerId}>
                  <Select id="po-partner" name="partnerId" defaultValue={suppliers.length === 1 ? String(suppliers[0].id) : ""}>
                    <option value="">공급처 선택</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>{s.code} · {s.name}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="발주일" htmlFor="po-ordered" required error={errors?.orderedOn}>
                  <Input id="po-ordered" name="orderedOn" type="date" defaultValue={today} />
                </Field>
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="입고 예정일" htmlFor="po-expected" error={errors?.expectedOn}>
                <Input id="po-expected" name="expectedOn" type="date" defaultValue={order?.expectedOn ?? ""} />
              </Field>
              <Field label="메모" htmlFor="po-note" error={errors?.note}>
                <Input id="po-note" name="note" maxLength={500} autoComplete="off" defaultValue={order?.note ?? ""} />
              </Field>
            </div>
            {lineTable}
            {showAmount ? (
              <p className="text-sm text-muted">단가는 부가세를 뺀 금액입니다. 이 발주의 줄을 골라 입고하면 이 단가로 매입이 만들어집니다. 비워 둔 줄의 입고는 &quot;단가 미입력 입고&quot;에 남습니다.</p>
            ) : (
              <p className="text-sm text-muted">단가는 금액을 볼 수 있는 담당자(관리 부서)가 넣습니다.</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" disabled={lines.length >= MAX_PURCHASE_ORDER_LINES} onClick={() => setLines((current) => [...current, { key: nextKey.current++, id: null, itemId: "", qty: "", unitPrice: "", isCancelled: false, receivedQty: "0" }])}>줄 추가</Button>
              <ActionSubmit disabled={filled.length === 0} data-testid="po-save">{order ? "변경 저장" : "등록"}</ActionSubmit>
            </div>
          </>
        )}
      </ActionForm>

      {order ? (
        <PanelSection title="종결" description="남은 수량을 더 받지 않을 때 마감합니다. 종결하면 입고에서 이 발주를 고를 수 없습니다.">
          <ActionForm action={closePurchaseOrderAction} onSuccess={onDone}>
            {(errors) => (
              <>
                <input type="hidden" name="id" value={order.id} />
                <Field label="종결 사유" htmlFor="po-close-reason" required error={errors?.reason}>
                  <Input id="po-close-reason" name="reason" maxLength={200} autoComplete="off" />
                </Field>
                <ActionSubmit variant="secondary" pendingText="종결 중…" className="self-start" data-testid="po-close">종결</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : null}

      {order && !hasReceipt ? (
        <PanelSection title="구매발주 취소" description="아직 입고가 없는 발주만 취소할 수 있습니다.">
          <ActionForm action={cancelPurchaseOrderAction} onSuccess={onDone}>
            {(errors) => (
              <>
                <input type="hidden" name="id" value={order.id} />
                <Field label="취소 사유" htmlFor="po-cancel-reason" required error={errors?.reason}>
                  <Input id="po-cancel-reason" name="reason" maxLength={200} autoComplete="off" />
                </Field>
                <ActionSubmit variant="danger" pendingText="취소 중…" className="self-start" data-testid="po-cancel">구매발주 취소</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : null}
    </div>
  );
}
