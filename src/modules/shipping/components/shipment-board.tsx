"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { dec, formatAmount, formatQty } from "@/lib/decimal";
import { buildPageHref } from "@/lib/paging";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { PanelSection } from "@/modules/master/components/master-parts";
import { cancelSaleAction } from "@/modules/finance/actions";
import { cancelShipmentAction, createReturnAction, createShipmentAction, inspectReturnAction, officeConfirmShipmentAction, reallocateShipmentAction, receiveReturnAction, saveShipmentInfoAction } from "../actions";
import {
  CARRIERS,
  DELIVERY_METHOD_LABELS,
  DELIVERY_STATUS_LABELS,
  DELIVERY_STATUS_TONES,
  DISPOSITION_LABELS,
  RETURN_KIND_LABELS,
  RETURN_STATUS_LABELS,
  RETURN_STATUS_TONES,
  SHIPMENT_KIND_LABELS,
  SHIPMENT_STATUS_LABELS,
  SHIPMENT_STATUS_TONES,
} from "../labels";
import type { ReturnView, ShippableOrder, ShipmentView } from "../ship-queries";

export type ShipTab = "plan" | "done" | "returns";
type Option = { id: number; code: string; name: string };
type ItemOption = Option & { unit: string };
type ExchangePreset = { returnId: number; returnNo: string; partnerName: string; lines: { itemId: number; itemName: string; unit: string; qty: string }[] };
type CreateState = { nonce: number; exchange: ExchangePreset | null } | null;

const plain = (qty: string) => dec(qty).toString();
const DELIVERY_METHOD_OPTIONS = Object.entries(DELIVERY_METHOD_LABELS);

function StatusBadges({ s }: { s: ShipmentView }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      <Badge tone={SHIPMENT_STATUS_TONES[s.status]} data-testid="shipment-status">{SHIPMENT_STATUS_LABELS[s.status]}</Badge>
      {s.isPartial ? <Badge tone="warning" data-testid="shipment-partial">부분출고</Badge> : null}
      {s.officeConfirmReason ? <Badge tone="neutral" data-testid="shipment-office-confirmed" title={s.officeConfirmReason}>사무 확정</Badge> : null}
      {s.overdue ? <Badge tone="danger" data-testid="shipment-overdue">예정일 지남</Badge> : null}
      {s.status === "confirmed" ? <Badge tone={DELIVERY_STATUS_TONES[s.deliveryStatus]}>{DELIVERY_STATUS_LABELS[s.deliveryStatus]}</Badge> : null}
      {s.deliveryLate ? <Badge tone="danger" data-testid="shipment-delivery-late">배송 확인 필요</Badge> : null}
      {s.returnCount > 0 ? <Badge tone="warning">반품 {s.returnCount}</Badge> : null}
    </span>
  );
}

// ───────────────────────── 출고계획 등록 ─────────────────────────

function CreateForm({
  exchange,
  shippable,
  partners,
  items,
  today,
  requestId,
  onDone,
}: {
  exchange: ExchangePreset | null;
  shippable: ShippableOrder[];
  partners: Option[];
  items: ItemOption[];
  today: string;
  /** 서버가 발급한 요청 번호(재전송 방지). 성공한 뒤에만 부모가 새 번호로 바꾼다 */
  requestId: string;
  onDone: (id: number, nextRequestId: string) => void;
}) {
  const [kind, setKind] = React.useState<"normal" | "sample">("normal");
  const [orderId, setOrderId] = React.useState(shippable[0] ? String(shippable[0].orderId) : "");
  const [orderQty, setOrderQty] = React.useState<Record<number, string>>({});
  const [freeLines, setFreeLines] = React.useState<{ itemId: string; qty: string }[]>(
    exchange ? exchange.lines.map((l) => ({ itemId: String(l.itemId), qty: plain(l.qty) })) : [{ itemId: "", qty: "" }],
  );
  const order = shippable.find((o) => String(o.orderId) === orderId) ?? null;
  const effectiveKind = exchange ? "exchange" : kind;

  const lines =
    effectiveKind === "normal"
      ? (order?.lines ?? []).map((l) => ({ salesOrderLineId: l.lineId, qty: (orderQty[l.lineId] ?? plain(l.room)).trim() })).filter((l) => l.qty !== "" && !/^0*(\.0*)?$/.test(l.qty))
      : freeLines.filter((l) => l.itemId !== "" && l.qty.trim() !== "").map((l) => ({ itemId: Number(l.itemId), qty: l.qty.trim() }));

  return (
    <ActionForm action={createShipmentAction} onSuccess={(result) => onDone(result.data!.id, result.data!.nextRequestId)}>
      {(errors) => (
        <>
          <input type="hidden" name="requestId" value={requestId} />
          <input type="hidden" name="kind" value={effectiveKind} />
          <input type="hidden" name="lines" value={JSON.stringify(lines)} />
          {exchange ? (
            <>
              <input type="hidden" name="salesReturnId" value={exchange.returnId} />
              <p className="rounded-md bg-subtle px-3 py-2 text-sm text-ink">
                {exchange.returnNo} · {exchange.partnerName} 의 교환 출고입니다. 발주와 무관하게 나가고 명세서 금액은 0 입니다.
              </p>
            </>
          ) : (
            <Field label="출고 구분" htmlFor="ship-kind">
              <Select id="ship-kind" value={kind} onChange={(e) => setKind(e.target.value as "normal" | "sample")}>
                <option value="normal">{SHIPMENT_KIND_LABELS.normal}</option>
                <option value="sample">{SHIPMENT_KIND_LABELS.sample}</option>
              </Select>
            </Field>
          )}

          {effectiveKind === "normal" ? (
            shippable.length === 0 ? (
              <p className="rounded-md bg-subtle px-3 py-2 text-sm text-muted" data-testid="ship-no-orders">출고계획을 세울 잔량이 있는 발주가 없습니다.</p>
            ) : (
              <>
                <Field label="발주" htmlFor="ship-order" required error={errors?.salesOrderId}>
                  <Select id="ship-order" name="salesOrderId" value={orderId} onChange={(e) => { setOrderId(e.target.value); setOrderQty({}); }}>
                    {shippable.map((o) => (
                      <option key={o.orderId} value={o.orderId}>{o.orderNo} · {o.partnerName} · 납기 {o.dueOn}</option>
                    ))}
                  </Select>
                </Field>
                {order ? (
                  <div className="flex flex-col gap-3" data-testid="ship-order-lines">
                    {order.lines.map((l) => (
                      <Field
                        key={l.lineId}
                        label={`${l.itemName} (${l.unit})`}
                        htmlFor={`ship-line-${l.lineId}`}
                        hint={`발주 ${formatQty(l.qty)} · 출고 ${formatQty(l.shipped)} · 계획 중 ${formatQty(l.openPlanned)} · 계획 가능 ${formatQty(l.room)} · 가용재고 ${formatQty(l.available)}`}
                      >
                        <Input
                          id={`ship-line-${l.lineId}`}
                          inputMode="decimal"
                          value={orderQty[l.lineId] ?? plain(l.room)}
                          onChange={(e) => setOrderQty((q) => ({ ...q, [l.lineId]: e.target.value }))}
                          data-testid="ship-line-qty"
                        />
                      </Field>
                    ))}
                  </div>
                ) : null}
              </>
            )
          ) : (
            <>
              {effectiveKind === "sample" ? (
                <Field label="거래처" htmlFor="ship-partner" required error={errors?.partnerId}>
                  <Select id="ship-partner" name="partnerId" defaultValue="">
                    <option value="" disabled>거래처를 골라 주세요</option>
                    {partners.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </Select>
                </Field>
              ) : null}
              <div className="flex flex-col gap-2" data-testid="ship-free-lines">
                {freeLines.map((line, index) => (
                  <div key={index} className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
                    <Select
                      aria-label={`품목 ${index + 1}`}
                      value={line.itemId}
                      disabled={exchange !== null}
                      onChange={(e) => setFreeLines((rows) => rows.map((r, i) => (i === index ? { ...r, itemId: e.target.value } : r)))}
                    >
                      <option value="" disabled>품목</option>
                      {items.map((it) => (
                        <option key={it.id} value={it.id}>{it.name} ({it.unit})</option>
                      ))}
                    </Select>
                    <Input
                      aria-label={`수량 ${index + 1}`}
                      inputMode="decimal"
                      placeholder="수량"
                      value={line.qty}
                      onChange={(e) => setFreeLines((rows) => rows.map((r, i) => (i === index ? { ...r, qty: e.target.value } : r)))}
                    />
                  </div>
                ))}
                {exchange === null ? (
                  <Button variant="secondary" size="sm" className="self-start" onClick={() => setFreeLines((rows) => [...rows, { itemId: "", qty: "" }])}>품목 추가</Button>
                ) : null}
              </div>
            </>
          )}

          <Field label="출고 예정일" htmlFor="ship-planned" required error={errors?.plannedOn}>
            <Input id="ship-planned" type="date" name="plannedOn" defaultValue={today} min={today} />
          </Field>
          <Field label="배송지" htmlFor="ship-to" error={errors?.shipTo} hint="비우면 발주의 배송지를 씁니다.">
            <Input id="ship-to" name="shipTo" defaultValue="" maxLength={200} />
          </Field>
          <Field label="배송 방식" htmlFor="ship-method" error={errors?.deliveryMethod}>
            <Select id="ship-method" name="deliveryMethod" defaultValue="">
              <option value="">정하지 않음</option>
              {DELIVERY_METHOD_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </Select>
          </Field>
          <Field label="메모" htmlFor="ship-note" error={errors?.note}>
            <Textarea id="ship-note" name="note" rows={2} maxLength={500} />
          </Field>
          {errors?.lines ? <p className="text-sm text-danger" role="alert">{errors.lines[0]}</p> : null}
          <p className="text-sm text-muted">저장하면 소비기한이 빠른 LOT 부터 재고를 잡아 둡니다. 출고 확정은 현장 패드에서 LOT 을 찍어 합니다.</p>
          <ActionSubmit disabled={lines.length === 0} data-testid="ship-create-submit">출고계획 만들기</ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}

// ───────────────────────── 출고 상세 ─────────────────────────

function ReturnForm({ shipment, requestId, onDone }: { shipment: ShipmentView; requestId: string; onDone: (nextRequestId: string) => void }) {
  const picks = shipment.lines.flatMap((l) => l.picks.filter((p) => dec(p.pickedQty).gt(0)).map((p) => ({ ...p, itemName: l.itemName, unit: l.unit, room: dec(p.pickedQty).minus(p.returnedQty) })));
  const [qty, setQty] = React.useState<Record<number, string>>({});
  const lines = picks.map((p) => ({ shipmentPickId: p.id, qty: (qty[p.id] ?? "").trim() })).filter((l) => l.qty !== "");
  return (
    <ActionForm action={createReturnAction} onSuccess={(result) => onDone(result.data!.nextRequestId)}>
      {(errors) => (
        <>
          <input type="hidden" name="requestId" value={requestId} />
          <input type="hidden" name="shipmentId" value={shipment.id} />
          <input type="hidden" name="lines" value={JSON.stringify(lines)} />
          <Field label="구분" htmlFor="return-kind" error={errors?.kind}>
            <Select id="return-kind" name="kind" defaultValue="return">
              <option value="return">{RETURN_KIND_LABELS.return}</option>
              <option value="exchange">{RETURN_KIND_LABELS.exchange}(검수 뒤 교환 출고를 만든다)</option>
            </Select>
          </Field>
          {picks.map((p) => (
            <Field key={p.id} label={`${p.itemName} · LOT ${p.lotNo}`} htmlFor={`return-qty-${p.id}`} hint={`출고 ${formatQty(p.pickedQty)} · 반품 접수 ${formatQty(p.returnedQty)} · 더 받을 수 있는 수량 ${formatQty(p.room.toFixed(3))} ${p.unit}`}>
              <Input id={`return-qty-${p.id}`} inputMode="decimal" placeholder="0" value={qty[p.id] ?? ""} disabled={p.room.lte(0)} onChange={(e) => setQty((q) => ({ ...q, [p.id]: e.target.value }))} data-testid="return-qty" />
            </Field>
          ))}
          <Field label="사유" htmlFor="return-reason" required error={errors?.reason}>
            <Input id="return-reason" name="reason" maxLength={200} />
          </Field>
          {errors?.lines ? <p className="text-sm text-danger" role="alert">{errors.lines[0]}</p> : null}
          <ActionSubmit variant="secondary" disabled={lines.length === 0} pendingText="접수 중…" data-testid="return-submit">반품·교환 접수</ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}

function Detail({
  s,
  canPlan,
  canCancelSale,
  canReturn,
  canViewAmount,
  today,
  returnRequestId,
  onReturned,
  onChanged,
}: {
  s: ShipmentView;
  canPlan: boolean;
  /** 매출 취소(finance.edit, 2026-12-04) */
  canCancelSale: boolean;
  canReturn: boolean;
  canViewAmount: boolean;
  today: string;
  returnRequestId: string;
  onReturned: (nextRequestId: string) => void;
  onChanged: () => void;
}) {
  const open = s.status === "planned" || s.status === "picking";
  const confirmed = s.status === "confirmed";
  const short = s.lines.some((l) => dec(l.unallocated).gt(0));
  return (
    <div data-testid="shipment-detail">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="neutral">{SHIPMENT_KIND_LABELS[s.kind]}</Badge>
        <StatusBadges s={s} />
      </div>
      <dl className="mt-3 grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted">거래처</dt><dd className="break-words text-ink">{s.partnerName}</dd>
        {s.orderNo ? (<><dt className="text-muted">발주</dt><dd><Link href={`/orders?order=${s.orderId}`} className="text-primary hover:underline">{s.orderNo}</Link></dd></>) : null}
        <dt className="text-muted">출고 예정일</dt><dd className="tabular-nums text-ink">{s.plannedOn}</dd>
        {s.confirmedOn ? (<><dt className="text-muted">출고 확정일</dt><dd className="tabular-nums text-ink" data-testid="shipment-confirmed-on">{s.confirmedOn}</dd></>) : null}
        {s.shipTo ? (<><dt className="text-muted">배송지</dt><dd className="break-words text-ink">{s.shipTo}</dd></>) : null}
        {s.deliveredOn ? (<><dt className="text-muted">배송 완료일</dt><dd className="tabular-nums text-ink">{s.deliveredOn}</dd></>) : null}
        {s.note ? (<><dt className="text-muted">메모</dt><dd className="break-words text-ink">{s.note}</dd></>) : null}
        {s.statementNo ? (
          <>
            <dt className="text-muted">거래명세서</dt>
            <dd className="flex flex-wrap items-center gap-2 text-ink">
              <span className="tabular-nums">{s.statementNo}</span>
              {canViewAmount && s.totalAmount !== null ? <span className="tabular-nums" data-testid="shipment-total">{formatAmount(s.totalAmount)} {s.currency}</span> : null}
              {canViewAmount ? (
                <a href={`/api/shipments/${s.id}/statement.pdf`} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")} data-testid="statement-link">명세서 PDF</a>
              ) : null}
            </dd>
          </>
        ) : null}
      </dl>

      <PanelSection title="품목과 LOT" description={open ? "소비기한이 빠른 순서로 잡아 둔 LOT 입니다. 패드에서 LOT 라벨을 찍어 수량을 담습니다." : undefined}>
        {short ? <p className="mb-3 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" role="status" data-testid="shipment-shortage">재고가 모자라 잡지 못한 수량이 있습니다. 입고·생산 뒤 「다시 할당」을 눌러 주세요.</p> : null}
        <ul className="flex flex-col gap-3">
          {s.lines.map((l) => (
            <li key={l.id} className="rounded-md border border-line p-3" data-testid="shipment-line">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <p className="min-w-0 break-words text-sm font-medium text-ink">{l.itemName} <span className="text-faint">{l.itemCode}</span></p>
                <p className="text-sm tabular-nums text-ink">{confirmed ? "출고" : "담음"} {formatQty(l.picked)} / 계획 {formatQty(l.plannedQty)} {l.unit}</p>
              </div>
              {dec(l.unallocated).gt(0) ? <p className="mt-1 text-sm text-danger">미할당 {formatQty(l.unallocated)} {l.unit}</p> : null}
              <ul className="mt-2 flex flex-col gap-1 text-sm">
                {l.picks.map((p) => (
                  <li key={p.id} className="flex flex-wrap justify-between gap-x-3 text-muted" data-testid="shipment-pick">
                    <span className="min-w-0 break-all tabular-nums">{p.lotNo} · {p.warehouseName} · 기한 {p.expiresOn ?? "없음"}</span>
                    <span className="tabular-nums">
                      {confirmed ? `출고 ${formatQty(p.pickedQty)}` : `할당 ${formatQty(p.allocatedQty)} · 담음 ${formatQty(p.pickedQty)}`}
                      {dec(p.returnedQty).gt(0) ? ` · 반품 ${formatQty(p.returnedQty)}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        {open && canPlan ? (
          <ActionForm action={reallocateShipmentAction} onSuccess={onChanged} className="mt-3 flex flex-col items-start gap-2">
            {() => (
              <>
                <input type="hidden" name="shipmentId" value={s.id} />
                <ActionSubmit variant="secondary" size="sm" pendingText="할당 중…" data-testid="shipment-reallocate">다시 할당</ActionSubmit>
              </>
            )}
          </ActionForm>
        ) : null}
      </PanelSection>

      {canPlan && s.status !== "cancelled" ? (
        <PanelSection title={confirmed ? "배송" : "출고·배송 정보"}>
          <ActionForm action={saveShipmentInfoAction} onSuccess={onChanged}>
            {(errors) => (
              <>
                <input type="hidden" name="shipmentId" value={s.id} />
                {open ? (
                  <>
                    <Field label="출고 예정일" htmlFor="info-planned" error={errors?.plannedOn}>
                      <Input id="info-planned" type="date" name="plannedOn" defaultValue={s.plannedOn} min={today < s.plannedOn ? today : s.plannedOn} />
                    </Field>
                    <Field label="배송지" htmlFor="info-shipto" error={errors?.shipTo}>
                      <Input id="info-shipto" name="shipTo" defaultValue={s.shipTo ?? ""} maxLength={200} />
                    </Field>
                  </>
                ) : null}
                <Field label="배송 방식" htmlFor="info-method" error={errors?.deliveryMethod}>
                  <Select id="info-method" name="deliveryMethod" defaultValue={s.deliveryMethod ?? ""}>
                    <option value="">정하지 않음</option>
                    {DELIVERY_METHOD_OPTIONS.map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="운송사" htmlFor="info-carrier" error={errors?.carrier} hint="목록에 있는 운송사는 송장 조회 링크가 붙습니다.">
                  <Input id="info-carrier" name="carrier" list="carrier-options" defaultValue={s.carrier ?? ""} maxLength={50} />
                </Field>
                <datalist id="carrier-options">
                  {CARRIERS.map((c) => (
                    <option key={c.name} value={c.name} />
                  ))}
                </datalist>
                <Field label="송장 번호" htmlFor="info-tracking" error={errors?.trackingNo}>
                  <Input id="info-tracking" name="trackingNo" defaultValue={s.trackingNo ?? ""} maxLength={50} />
                </Field>
                {s.trackingUrl ? (
                  <a href={s.trackingUrl} target="_blank" rel="noreferrer" className="self-start text-sm text-primary hover:underline" data-testid="tracking-link">{s.carrier} 에서 배송 조회</a>
                ) : null}
                {confirmed ? (
                  <Field label="배송 상태" htmlFor="info-delivery" error={errors?.deliveryStatus} hint="배송 완료로 바꾸면 오늘이 배송 완료일로 남습니다.">
                    <Select id="info-delivery" name="deliveryStatus" defaultValue={s.deliveryStatus}>
                      {Object.entries(DELIVERY_STATUS_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </Select>
                  </Field>
                ) : null}
                <Field label="메모" htmlFor="info-note" error={errors?.note}>
                  <Textarea id="info-note" name="note" rows={2} defaultValue={s.note ?? ""} maxLength={500} />
                </Field>
                <ActionSubmit variant="secondary" data-testid="shipment-info-submit">저장</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : s.carrier || s.trackingNo ? (
        <PanelSection title="배송">
          <p className="text-sm text-ink">
            {s.deliveryMethod ? `${DELIVERY_METHOD_LABELS[s.deliveryMethod]} · ` : ""}{s.carrier ?? ""} {s.trackingNo ?? ""}
          </p>
          {s.trackingUrl ? <a href={s.trackingUrl} target="_blank" rel="noreferrer" className="text-sm text-primary hover:underline">배송 조회</a> : null}
        </PanelSection>
      ) : null}

      {confirmed && canReturn ? (
        <PanelSection title="반품·교환 접수" description="이 출고로 나간 LOT 과 수량 안에서만 받을 수 있습니다.">
          <ReturnForm key={s.returnCount} shipment={s} requestId={returnRequestId} onDone={onReturned} />
        </PanelSection>
      ) : null}

      {canPlan && !canCancelSale && confirmed && s.kind === "normal" ? (
        <p className="rounded-md bg-subtle px-3 py-2 text-sm text-muted" data-testid="shipment-cancel-blocked">
          확정한 발주 출고는 매출이 만들어져 여기서 취소할 수 없습니다. 물건이 돌아왔으면 위의 반품·교환 접수로, 단가·수량을 잘못 넣은 것이면 관리 부서(재무)에 &quot;매출 취소&quot;를 요청해 주세요.
        </p>
      ) : null}

      {canCancelSale && confirmed && s.kind === "normal" && s.returnCount === 0 ? (
        <PanelSection
          title="매출 취소"
          description="출고 확정과 매출을 함께 되돌립니다. 나간 수량은 원래 LOT 으로 돌아오고, 매출은 오늘 날짜의 취소 행으로 상쇄되며, 발주가 다시 열립니다. 맞는 내용(발주 단가 등)으로 고친 뒤 새 출고계획을 만들어 사무 확정합니다."
        >
          <ActionForm action={cancelSaleAction} onSuccess={onChanged}>
            {(errors) => (
              <>
                <input type="hidden" name="shipmentId" value={s.id} />
                <Field label="취소 사유" htmlFor="sale-cancel-reason" required error={errors?.reason}>
                  <Input id="sale-cancel-reason" name="reason" maxLength={200} />
                </Field>
                <ActionSubmit variant="danger" pendingText="취소 중…" data-testid="sale-cancel-submit">매출 취소</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : null}

      {canPlan && open ? (
        <PanelSection
          title="사무 PC 확정"
          description="LOT 을 찍지 않고 잡아 둔 할당대로 확정합니다(재고 차감·거래명세서·매출이 함께 만들어집니다). 물건이 이미 나갔거나 패드를 쓸 수 없을 때만 쓰고, 사유가 출고에 남습니다."
        >
          <ActionForm action={officeConfirmShipmentAction} onSuccess={onChanged}>
            {(errors) => (
              <>
                <input type="hidden" name="shipmentId" value={s.id} />
                <Field label="사유" htmlFor="office-confirm-reason" required error={errors?.reason}>
                  <Input id="office-confirm-reason" name="reason" maxLength={200} />
                </Field>
                <label className="flex items-center gap-2 text-sm text-ink">
                  <input type="checkbox" name="partial" value="on" /> 할당이 계획보다 적으면 부분출고로 확정
                </label>
                <ActionSubmit pendingText="확정 중…" data-testid="office-confirm-submit">사무 확정</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : null}

      {canPlan && s.status !== "cancelled" && !(confirmed && s.kind === "normal") ? (
        <PanelSection
          title="출고 취소"
          description={
            confirmed
              ? "확정한 교환·샘플 출고를 취소하면 나간 수량이 원래 LOT 으로 돌아옵니다. 반품·교환이 접수된 출고는 취소할 수 없습니다."
              : "취소하면 잡아 둔 재고가 풀립니다."
          }
        >
          <ActionForm action={cancelShipmentAction} onSuccess={onChanged}>
            {(errors) => (
              <>
                <input type="hidden" name="shipmentId" value={s.id} />
                <Field label="취소 사유" htmlFor="cancel-reason" required error={errors?.reason}>
                  <Input id="cancel-reason" name="reason" maxLength={200} />
                </Field>
                <ActionSubmit variant="danger" pendingText="취소 중…" data-testid="shipment-cancel-submit">출고 취소</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : null}
    </div>
  );
}

// ───────────────────────── 반품·교환 ─────────────────────────

function ReturnCard({ r, warehouses, canReturn, canPlan, onExchange, onChanged }: { r: ReturnView; warehouses: Option[]; canReturn: boolean; canPlan: boolean; onExchange: (preset: ExchangePreset) => void; onChanged: () => void }) {
  const [decisions, setDecisions] = React.useState<Record<number, { disposition: string; warehouseId: string }>>({});
  const decided = r.lines.map((l) => ({ lineId: l.id, disposition: decisions[l.id]?.disposition ?? "", warehouseId: decisions[l.id]?.warehouseId ?? "" }));
  const ready = decided.every((d) => d.disposition === "scrap" || (d.disposition === "restock" && d.warehouseId !== ""));
  const payload = decided.map((d) => ({ lineId: d.lineId, disposition: d.disposition, warehouseId: d.disposition === "restock" ? Number(d.warehouseId) : null }));
  const byItem = new Map<number, { itemId: number; itemName: string; unit: string; qty: string }>();
  for (const l of r.lines) byItem.set(l.itemId, { itemId: l.itemId, itemName: l.itemName, unit: l.unit, qty: dec(byItem.get(l.itemId)?.qty ?? "0").plus(l.qty).toFixed(3) });

  return (
    <li className="rounded-lg border border-line bg-surface p-4" data-testid="return-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-ink"><span className="tabular-nums">{r.returnNo}</span> · {r.partnerName}</p>
        <span className="flex flex-wrap items-center gap-1">
          <Badge tone="neutral">{RETURN_KIND_LABELS[r.kind]}</Badge>
          <Badge tone={RETURN_STATUS_TONES[r.status]} data-testid="return-status">{RETURN_STATUS_LABELS[r.status]}</Badge>
        </span>
      </div>
      <p className="mt-1 text-sm text-muted">
        원 출고 <Link href={`/shipments?tab=done&sh=${r.shipmentId}`} className="text-primary hover:underline">{r.shipmentNo}</Link> · 접수 {r.createdOn} · 사유 {r.reason}
      </p>
      <ul className="mt-3 flex flex-col gap-2">
        {r.lines.map((l) => (
          <li key={l.id} className="flex flex-col gap-2 rounded-md bg-subtle px-3 py-2 text-sm text-ink">
            <span className="flex flex-wrap justify-between gap-x-3">
              <span className="min-w-0 break-all">{l.itemName} · LOT {l.lotNo}</span>
              <span className="tabular-nums">
                {formatQty(l.qty)} {l.unit}
                {l.disposition ? ` · ${DISPOSITION_LABELS[l.disposition]}${l.warehouseName ? `(${l.warehouseName})` : ""}` : ""}
              </span>
            </span>
            {r.status === "received" && canReturn ? (
              <span className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Select aria-label={`${l.lotNo} 처분`} value={decisions[l.id]?.disposition ?? ""} onChange={(e) => setDecisions((d) => ({ ...d, [l.id]: { disposition: e.target.value, warehouseId: d[l.id]?.warehouseId ?? "" } }))} data-testid="return-disposition">
                  <option value="" disabled>처분을 골라 주세요</option>
                  <option value="restock">재입고(원래 LOT 으로)</option>
                  <option value="scrap">폐기(재고로 들이지 않음)</option>
                </Select>
                {decisions[l.id]?.disposition === "restock" ? (
                  <Select aria-label={`${l.lotNo} 재입고 창고`} value={decisions[l.id]?.warehouseId ?? ""} onChange={(e) => setDecisions((d) => ({ ...d, [l.id]: { disposition: "restock", warehouseId: e.target.value } }))} data-testid="return-warehouse">
                    <option value="" disabled>재입고할 창고</option>
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>{w.name}</option>
                    ))}
                  </Select>
                ) : null}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {r.exchangeShipments.length > 0 ? (
        <p className="mt-2 text-sm text-muted">
          교환 출고{" "}
          {r.exchangeShipments.map((x) => (
            <Link key={x.id} href={`/shipments?tab=${x.status === "confirmed" ? "done" : "plan"}&sh=${x.id}`} className="mr-2 text-primary hover:underline">{x.shipmentNo}({SHIPMENT_STATUS_LABELS[x.status]})</Link>
          ))}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-start gap-2">
        {r.status === "requested" && canReturn ? (
          <ActionForm action={receiveReturnAction} onSuccess={onChanged} className="flex flex-col items-start gap-2">
            {() => (
              <>
                <input type="hidden" name="returnId" value={r.id} />
                <ActionSubmit size="sm" pendingText="처리 중…" data-testid="return-receive">입고 확인</ActionSubmit>
              </>
            )}
          </ActionForm>
        ) : null}
        {r.status === "received" && canReturn ? (
          <ActionForm action={inspectReturnAction} onSuccess={onChanged} className="flex flex-col items-start gap-2">
            {() => (
              <>
                <input type="hidden" name="returnId" value={r.id} />
                <input type="hidden" name="lines" value={JSON.stringify(payload)} />
                <ActionSubmit size="sm" disabled={!ready} pendingText="처리 중…" data-testid="return-inspect">검수 완료</ActionSubmit>
              </>
            )}
          </ActionForm>
        ) : null}
        {r.kind === "exchange" && r.status === "inspected" && canPlan ? (
          <Button size="sm" variant="secondary" onClick={() => onExchange({ returnId: r.id, returnNo: r.returnNo, partnerName: r.partnerName, lines: [...byItem.values()] })} data-testid="return-exchange">교환 출고 만들기</Button>
        ) : null}
      </div>
    </li>
  );
}

// ───────────────────────── 화면 ─────────────────────────

export function ShipmentBoard({
  tab,
  shipments,
  limited,
  opened,
  openMissing,
  returns,
  shippable,
  partners,
  items,
  warehouses,
  canPlan,
  canReturn,
  canViewAmount,
  today,
  requestIds: initialRequestIds,
  listParams = {},
  listPage = 1,
  canCancelSale = false,
}: {
  tab: ShipTab;
  shipments: ShipmentView[];
  limited: boolean;
  opened: ShipmentView | null;
  openMissing: boolean;
  returns: ReturnView[];
  shippable: ShippableOrder[];
  partners: Option[];
  items: ItemOption[];
  warehouses: Option[];
  canPlan: boolean;
  canReturn: boolean;
  canViewAmount: boolean;
  today: string;
  /** 서버가 발급한 요청 번호(출고계획 등록·반품 접수의 재전송 방지). 폼이 다시 만들어져도 유지되도록 여기서 들고 있는다 */
  requestIds: { shipment: string; salesReturn: string };
  /** 지금 탭의 목록 조건(출고 완료 탭의 기간·거래처)과 쪽. 패널을 열고 닫아도 목록이 그대로 있게 주소에 함께 싣는다 */
  listParams?: Record<string, string | null>;
  listPage?: number;
  /** 매출 취소(finance.edit + view_amount, 2026-12-04) */
  canCancelSale?: boolean;
}) {
  const router = useRouter();
  const [create, setCreate] = React.useState<CreateState>(null);
  // 자동 갱신으로 새 prop 이 와도 쓰던 번호를 유지하고, 성공한 뒤에만 응답의 다음 번호로 바꾼다.
  const [requestIds, setRequestIds] = React.useState(initialRequestIds);
  const href = (id: number | null, target: ShipTab = tab) =>
    target === tab
      ? buildPageHref("/shipments", { tab: target, ...listParams, sh: id === null ? null : String(id) }, listPage)
      : `/shipments?tab=${target}${id === null ? "" : `&sh=${id}`}`;
  const closeDetail = () => router.push(href(null), { scroll: false });
  const refresh = () => router.refresh();

  return (
    <>
      {canPlan && tab === "plan" ? (
        <div className="mb-3 flex justify-end">
          <Button onClick={() => setCreate((c) => ({ nonce: (c?.nonce ?? 0) + 1, exchange: null }))} data-testid="shipment-create">출고계획 만들기</Button>
        </div>
      ) : null}
      {openMissing ? <p className="mb-3 text-sm text-danger" data-testid="shipment-missing">출고를 찾을 수 없습니다.</p> : null}

      {tab === "returns" ? (
        returns.length === 0 ? (
          <EmptyState title="접수된 반품·교환이 없습니다" description="출고 완료 탭에서 출고를 열어 반품·교환을 접수합니다." />
        ) : (
          <ul className="flex flex-col gap-3" data-testid="return-list">
            {returns.map((r) => (
              <ReturnCard key={`${r.id}-${r.status}`} r={r} warehouses={warehouses} canReturn={canReturn} canPlan={canPlan} onChanged={refresh} onExchange={(exchange) => setCreate((c) => ({ nonce: (c?.nonce ?? 0) + 1, exchange }))} />
            ))}
          </ul>
        )
      ) : shipments.length === 0 ? (
        <EmptyState
          title={tab === "plan" ? "진행 중인 출고계획이 없습니다" : "확정된 출고가 없습니다"}
          description={tab === "plan" ? "발주의 잔량에서 출고계획을 만들면 여기에 나옵니다." : "패드에서 출고를 확정하면 여기에 나옵니다."}
        />
      ) : (
        <>
          <Table data-testid="shipment-table">
            <THead>
              <tr>
                <TH>출고 번호</TH><TH>거래처</TH><TH>구분</TH><TH>{tab === "plan" ? "예정일" : "확정일"}</TH><TH>품목</TH><TH numeric>{tab === "plan" ? "담음 / 계획" : "출고 / 계획"}</TH><TH>상태</TH>
                {tab === "done" && canViewAmount ? <TH numeric>명세서 합계</TH> : null}
              </tr>
            </THead>
            <TBody>
              {shipments.map((s) => (
                <TR key={s.id} data-testid="shipment-row">
                  <TD><Link href={href(s.id)} scroll={false} className="font-medium text-ink hover:underline" data-testid="shipment-open">{s.shipmentNo}</Link></TD>
                  <TD>{s.partnerName}</TD>
                  <TD>{SHIPMENT_KIND_LABELS[s.kind]}{s.orderNo ? <span className="ml-1 text-faint">{s.orderNo}</span> : null}</TD>
                  <TD className="tabular-nums">{tab === "plan" ? s.plannedOn : s.confirmedOn}</TD>
                  <TD>{s.lines[0]?.itemName}{s.lines.length > 1 ? ` 외 ${s.lines.length - 1}` : ""}</TD>
                  <TD numeric>{formatQty(s.pickedTotal)} / {formatQty(s.plannedTotal)}</TD>
                  <TD><StatusBadges s={s} /></TD>
                  {tab === "done" && canViewAmount ? <TD numeric>{s.totalAmount === null ? "" : `${formatAmount(s.totalAmount)} ${s.currency}`}</TD> : null}
                </TR>
              ))}
            </TBody>
          </Table>
          {limited ? <p className="mt-2 text-sm text-muted">최근 {shipments.length}건까지만 보여 줍니다.</p> : null}
        </>
      )}

      <SidePanel open={opened !== null} onClose={closeDetail} title={opened ? `출고 ${opened.shipmentNo}` : ""} wide>
        {opened ? (
          <Detail
            key={`${opened.id}-${opened.status}`}
            s={opened}
            canPlan={canPlan}
            canCancelSale={canCancelSale}
            canReturn={canReturn}
            canViewAmount={canViewAmount}
            today={today}
            returnRequestId={requestIds.salesReturn}
            onReturned={(next) => {
              setRequestIds((ids) => ({ ...ids, salesReturn: next }));
              refresh();
            }}
            onChanged={refresh}
          />
        ) : null}
      </SidePanel>
      <SidePanel open={create !== null} onClose={() => setCreate(null)} title={create?.exchange ? "교환 출고 만들기" : "출고계획 만들기"} wide>
        {create ? (
          <CreateForm
            key={create.nonce}
            exchange={create.exchange}
            shippable={shippable}
            partners={partners}
            items={items}
            today={today}
            requestId={requestIds.shipment}
            onDone={(id, next) => {
              setRequestIds((ids) => ({ ...ids, shipment: next }));
              setCreate(null);
              router.push(href(id, "plan"), { scroll: false });
              router.refresh();
            }}
          />
        ) : null}
      </SidePanel>
    </>
  );
}
