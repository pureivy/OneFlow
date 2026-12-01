"use client";

import * as React from "react";
import { Plus, RotateCcw, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { formatAmount, formatQty, parseDecimal } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { PARTNER_REGION_LABELS } from "@/modules/master/labels";
import { createOrderAction, updateOrderAction } from "../actions";
import type { BoardOrder, CustomerOption, PartnerItemPriceRow } from "../queries";
import { MAX_ORDER_LINES } from "../labels";

export type OrderItemOption = { id: number; code: string; name: string; unit: string };

type LineState = {
  key: number;
  /** 기존 줄이면 그 id */
  id: number | null;
  lineNo: number | null;
  itemId: string;
  qty: string;
  unitPrice: string;
  /** 단가를 사람이 직접 고쳤는가(고쳤으면 거래처·품목을 바꿔도 기본 단가로 덮어쓰지 않는다) */
  priceTouched: boolean;
  dueOn: string;
  isCancelled: boolean;
  /** 이 줄의 감량 하한(기출고 + 출고계획). 안내용 */
  floor: string | null;
};

function blankLine(key: number): LineState {
  return { key, id: null, lineNo: null, itemId: "", qty: "", unitPrice: "", priceTouched: false, dueOn: "", isCancelled: false, floor: null };
}

/** 입력란에 넣을 숫자 글자(천 단위 쉼표 없이, 끝자리 0 은 버린다) */
function plain(value: string, kind: "qty" | "amount"): string {
  return (kind === "qty" ? formatQty(value) : formatAmount(value)).replace(/,/g, "");
}

/**
 * 발주 등록·수정 폼(옆 패널 안).
 * - 등록: 거래처를 고르면 국내/해외와 통화가 보이고, 원화가 아니면 환율을 받는다. 품목을 고르면 거래처별 판매 단가가 기본값으로 들어간다.
 * - 수정: 거래처·발주일·품목은 바꿀 수 없다. 줄은 수량·단가·납기를 고치거나 취소하고, 새 줄을 더할 수 있다. 사유가 필수다.
 * 줄 목록은 JSON 한 칸(lines)으로 보낸다.
 */
export function OrderForm({
  order,
  customers,
  items,
  prices,
  today,
  onDone,
}: {
  /** 있으면 수정, 없으면 새로 등록 */
  order: BoardOrder | null;
  customers: CustomerOption[];
  items: OrderItemOption[];
  prices: PartnerItemPriceRow[];
  today: string;
  onDone: () => void;
}) {
  const [partnerId, setPartnerId] = React.useState(order ? String(order.partnerId) : "");
  // 폼을 연 시점의 revision. 열어 둔 동안 자동 갱신이 order 를 새로 내려도 이 값은 그대로 보내야,
  // 그 사이 다른 사람이 바꾼 발주에 내 옛 줄 목록이 덮어써지지 않는다(서버가 revision 이 다르면 거부한다).
  const [openedRevision] = React.useState(order?.revision ?? null);
  const [lines, setLines] = React.useState<LineState[]>(() =>
    order
      ? order.lines
          .filter((l) => !l.isCancelled)
          .map((l, index) => {
            const floor = parseDecimal(l.shipped)?.plus(l.openPlanned) ?? null;
            return {
              key: index,
              id: l.id,
              lineNo: l.lineNo,
              itemId: String(l.itemId),
              qty: plain(l.qty, "qty"),
              unitPrice: l.unitPrice === null ? "" : plain(l.unitPrice, "amount"),
              priceTouched: true,
              dueOn: l.ownDueOn ?? "",
              isCancelled: false,
              floor: floor && floor.gt(0) ? floor.toString() : null,
            };
          })
      : [blankLine(0)],
  );
  // 새 줄의 key. 처음 줄들이 0..n-1 을 쓰므로 그 뒤 번호부터 준다.
  const [nextKey, setNextKey] = React.useState(() => Math.max(lines.length, 1));
  const addLine = () => {
    setLines((current) => [...current, blankLine(nextKey)]);
    setNextKey((k) => k + 1);
  };

  const partner = customers.find((c) => String(c.id) === partnerId) ?? null;
  const currency = order ? order.currency : (partner?.currency ?? "KRW");
  const region = order ? order.region : (partner?.region ?? null);
  const itemById = React.useMemo(() => new Map(items.map((i) => [String(i.id), i])), [items]);
  const defaultPrice = React.useCallback(
    (pId: string, iId: string): string | null => {
      const found = prices.find((p) => String(p.partnerId) === pId && String(p.itemId) === iId);
      return found ? plain(found.unitPrice, "amount") : null;
    },
    [prices],
  );

  const patch = (key: number, change: Partial<LineState>) => setLines((current) => current.map((l) => (l.key === key ? { ...l, ...change } : l)));
  const onItem = (line: LineState, itemId: string) => {
    const price = line.priceTouched ? null : defaultPrice(partnerId, itemId);
    patch(line.key, { itemId, ...(price !== null ? { unitPrice: price } : line.priceTouched ? {} : { unitPrice: "" }) });
  };
  const onPartner = (value: string) => {
    setPartnerId(value);
    // 단가를 직접 고치지 않은 줄은 새 거래처의 판매 단가로 다시 채운다.
    setLines((current) => current.map((l) => (l.priceTouched || l.itemId === "" ? l : { ...l, unitPrice: defaultPrice(value, l.itemId) ?? "" })));
  };

  const payload = JSON.stringify(
    lines
      .filter((l) => !(l.id === null && l.isCancelled))
      .map((l) => ({ id: l.id, itemId: l.itemId, qty: l.qty, unitPrice: l.unitPrice, dueOn: l.dueOn, isCancelled: l.isCancelled })),
  );
  const liveCount = lines.filter((l) => !l.isCancelled).length;

  return (
    <ActionForm action={order ? updateOrderAction : createOrderAction} onSuccess={onDone}>
      {(errors) => (
        <>
          {order ? (
            <>
              <input type="hidden" name="id" value={order.id} />
              <input type="hidden" name="revision" value={openedRevision ?? 0} />
            </>
          ) : null}
          <input type="hidden" name="lines" value={payload} />

          {order ? null : (
            <Field label="거래처" htmlFor="order-partner" required error={errors?.partnerId} hint={partner ? `${PARTNER_REGION_LABELS[partner.region]} · 통화 ${partner.currency}` : "판매 거래처로 등록된 곳만 나옵니다."}>
              <Select id="order-partner" name="partnerId" value={partnerId} onChange={(e) => onPartner(e.target.value)}>
                <option value="">거래처 선택</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>{c.name} ({PARTNER_REGION_LABELS[c.region]})</option>
                ))}
              </Select>
            </Field>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {order ? null : (
              <Field label="발주일" htmlFor="order-ordered-on" required error={errors?.orderedOn}>
                <Input id="order-ordered-on" name="orderedOn" type="date" defaultValue={today} />
              </Field>
            )}
            <Field label="납기일" htmlFor="order-due-on" required error={errors?.dueOn}>
              <Input id="order-due-on" name="dueOn" type="date" defaultValue={order?.dueOn ?? ""} min={order?.orderedOn} />
            </Field>
            {currency !== "KRW" ? (
              <Field label={`환율 (1 ${currency} = 원)`} htmlFor="order-exchange-rate" required error={errors?.exchangeRate}>
                <Input id="order-exchange-rate" name="exchangeRate" inputMode="decimal" autoComplete="off" defaultValue={order ? order.exchangeRate.replace(/\.?0+$/, "") : ""} />
              </Field>
            ) : null}
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium text-ink">
              품목 <span className="font-normal text-muted">({liveCount}줄{region ? ` · ${PARTNER_REGION_LABELS[region]} ${currency}` : ""})</span>
            </legend>
            {lines.map((line, index) => {
              const it = itemById.get(line.itemId);
              const n = index + 1;
              return (
                <div key={line.key} className={`rounded-lg border px-3 py-3 ${line.isCancelled ? "border-line bg-subtle" : "border-line bg-surface"}`} data-testid="order-line">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-ink">
                      <span className="shrink-0 tabular-nums text-muted">{n}</span>
                      {line.id !== null ? <span className="truncate">{it?.name ?? ""}</span> : null}
                      {line.isCancelled ? <Badge>취소 예정</Badge> : null}
                    </span>
                    {line.id !== null ? (
                      <Button variant="ghost" size="sm" onClick={() => patch(line.key, { isCancelled: !line.isCancelled })} aria-label={line.isCancelled ? `${n}번째 줄 취소 되돌리기` : `${n}번째 줄 취소`}>
                        {line.isCancelled ? <RotateCcw className="size-4" aria-hidden="true" /> : <X className="size-4" aria-hidden="true" />}
                        {line.isCancelled ? "되돌리기" : "줄 취소"}
                      </Button>
                    ) : lines.length > 1 ? (
                      <Button variant="ghost" size="sm" onClick={() => setLines((current) => current.filter((l) => l.key !== line.key))} aria-label={`${n}번째 줄 빼기`}>
                        <X className="size-4" aria-hidden="true" />
                        빼기
                      </Button>
                    ) : null}
                  </div>
                  {line.isCancelled ? (
                    <p className="text-sm text-muted">저장하면 이 줄이 취소됩니다({formatQty(line.qty)} {it?.unit ?? ""}).</p>
                  ) : (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {line.id === null ? (
                        <Select className="col-span-2 sm:col-span-4" aria-label={`${n}번째 줄 품목`} value={line.itemId} onChange={(e) => onItem(line, e.target.value)}>
                          <option value="">품목 선택</option>
                          {items.map((i) => (
                            <option key={i.id} value={i.id}>{i.name} ({i.code})</option>
                          ))}
                        </Select>
                      ) : null}
                      <label className="flex flex-col gap-1 text-xs text-muted">
                        수량{it ? ` (${it.unit})` : ""}
                        <Input aria-label={`${n}번째 줄 수량`} inputMode="decimal" autoComplete="off" value={line.qty} onChange={(e) => patch(line.key, { qty: e.target.value })} />
                      </label>
                      <label className="flex flex-col gap-1 text-xs text-muted">
                        단가 ({currency})
                        <Input aria-label={`${n}번째 줄 단가`} inputMode="decimal" autoComplete="off" value={line.unitPrice} onChange={(e) => patch(line.key, { unitPrice: e.target.value, priceTouched: true })} />
                      </label>
                      <label className="col-span-2 flex flex-col gap-1 text-xs text-muted">
                        줄 납기(비우면 발주 납기)
                        <Input aria-label={`${n}번째 줄 납기`} type="date" value={line.dueOn} onChange={(e) => patch(line.key, { dueOn: e.target.value })} />
                      </label>
                      {line.floor !== null ? (
                        <p className="col-span-2 text-xs text-muted sm:col-span-4">이미 출고됐거나 출고계획에 잡힌 수량이 {formatQty(line.floor)} {it?.unit ?? ""} 입니다. 그 아래로는 줄일 수 없습니다.</p>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            })}
            {lines.length < MAX_ORDER_LINES ? (
              <Button variant="secondary" size="sm" className="self-start" onClick={addLine}>
                <Plus className="size-4" aria-hidden="true" />
                품목 줄 추가
              </Button>
            ) : null}
          </fieldset>

          <Field label="배송지" htmlFor="order-ship-to" error={errors?.shipTo}>
            <Input id="order-ship-to" name="shipTo" maxLength={200} defaultValue={order?.shipTo ?? ""} />
          </Field>
          <Field label="거래처 발주번호" htmlFor="order-partner-ref" error={errors?.partnerOrderRef}>
            <Input id="order-partner-ref" name="partnerOrderRef" maxLength={50} defaultValue={order?.partnerOrderRef ?? ""} />
          </Field>
          <Field label="메모" htmlFor="order-note" error={errors?.note}>
            <Textarea id="order-note" name="note" maxLength={500} rows={2} defaultValue={order?.note ?? ""} />
          </Field>

          {order ? (
            <Field label="변경 사유" htmlFor="order-reason" required error={errors?.reason} hint="변경 이력에 남고 생산·물류 담당에게 알림이 갑니다.">
              <Input id="order-reason" name="reason" maxLength={200} />
            </Field>
          ) : null}

          <ActionSubmit className="self-start" pendingText={order ? "변경 중…" : "등록 중…"}>{order ? "변경 저장" : "발주 등록"}</ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}
