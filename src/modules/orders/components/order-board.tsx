"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatAmount, formatQty } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { PanelSection, RowOpenButton } from "@/modules/master/components/master-parts";
import { PARTNER_REGION_LABELS } from "@/modules/master/labels";
import { cancelOrderAction } from "../actions";
import { BOARD_STATUS_LABELS, BOARD_STATUS_TONES, CHANGE_TYPE_LABELS } from "../labels";
import type { BoardLine, BoardOrder, CustomerOption, PartnerItemPriceRow } from "../queries";
import { OrderForm, type OrderItemOption } from "./order-form";

type PanelState = { orderId: number | null; nonce: number } | null;

function dueText(dueOn: string): string {
  return dueOn.slice(5).replace("-", "/");
}

function LineStatusCell({ line }: { line: BoardLine }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Badge tone={BOARD_STATUS_TONES[line.status]} data-testid="line-status">{BOARD_STATUS_LABELS[line.status]}</Badge>
      {line.delayed ? <Badge tone="danger" data-testid="line-delayed">지연 {line.daysLate}일</Badge> : null}
    </span>
  );
}

/**
 * 발주 현황 보드: 전 부서가 같이 보는 표 하나. 줄(품목) 단위로 보여 주고 발주번호로 묶는다.
 * 발주를 누르면 옆 패널에서 내용·변경 이력을 보고, 영업은 같은 패널에서 변경·취소한다(사유 필수).
 */
export function OrderBoard({
  orders,
  customers,
  items,
  prices,
  today,
  canEdit,
  showAmount,
  initialOrderId,
  limited,
}: {
  orders: BoardOrder[];
  customers: CustomerOption[];
  items: OrderItemOption[];
  /** 거래처별 판매 단가. 수정 권한이 없으면 빈 배열이 온다 */
  prices: PartnerItemPriceRow[];
  today: string;
  canEdit: boolean;
  showAmount: boolean;
  /** 알림에서 넘어왔을 때 처음부터 열어 둘 발주 */
  initialOrderId: number | null;
  limited: boolean;
}) {
  const [panel, setPanel] = React.useState<PanelState>(() =>
    initialOrderId !== null && orders.some((o) => o.id === initialOrderId) ? { orderId: initialOrderId, nonce: 0 } : null,
  );
  const open = React.useCallback((orderId: number | null) => setPanel((p) => ({ orderId, nonce: (p?.nonce ?? 0) + 1 })), []);
  const close = React.useCallback(() => setPanel(null), []);
  const selected = panel && panel.orderId !== null ? (orders.find((o) => o.id === panel.orderId) ?? null) : null;
  const creating = panel !== null && panel.orderId === null;
  const columns = showAmount ? 10 : 9;

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-muted" data-testid="order-count">발주 {orders.length}건</span>
        {canEdit ? <Button onClick={() => open(null)}>발주 등록</Button> : null}
      </div>

      {orders.length === 0 ? (
        <EmptyState
          title="조건에 맞는 발주가 없습니다"
          description={canEdit ? "조건을 바꾸거나 새 발주를 등록해 주세요." : "조건을 바꿔 보세요. 발주는 영업 부서에서 등록합니다."}
          action={canEdit ? <Button onClick={() => open(null)}>발주 등록</Button> : undefined}
        />
      ) : (
        <Table data-testid="order-table">
          <THead>
            <tr>
              <TH>발주번호</TH><TH>거래처</TH><TH>납기</TH><TH>품목</TH>
              <TH numeric>수량</TH><TH numeric>출고</TH><TH numeric>잔량</TH><TH>상태</TH>
              {showAmount ? <TH numeric>발주 금액</TH> : null}
              <TH>비고</TH>
            </tr>
          </THead>
          <TBody>
            {orders.map((o) =>
              o.lines.map((l, index) => (
                <TR
                  key={l.id}
                  data-testid={index === 0 ? `order-row-${o.orderNo}` : undefined}
                  data-order={o.orderNo}
                  className={cn("cursor-pointer", l.delayed ? "bg-danger-soft/50 hover:bg-danger-soft" : undefined, l.status === "cancelled" ? "text-faint" : undefined)}
                  onClick={() => open(o.id)}
                >
                  {index === 0 ? (
                    <>
                      <TD rowSpan={o.lines.length} className="align-top">
                        <span className="flex flex-col items-start gap-1">
                          <RowOpenButton onOpen={() => open(o.id)}>{o.orderNo}</RowOpenButton>
                          <span className="flex flex-wrap gap-1">
                            {o.status === "cancelled" || o.status === "closed" ? <Badge tone={BOARD_STATUS_TONES[o.status]} data-testid="order-status">{BOARD_STATUS_LABELS[o.status]}</Badge> : null}
                            {o.revision > 0 ? <Badge tone="warning" data-testid="order-changed">변경됨</Badge> : null}
                          </span>
                        </span>
                      </TD>
                      <TD rowSpan={o.lines.length} className="align-top">
                        <span className="flex items-center gap-1.5">
                          {o.partnerName}
                          <Badge tone={o.region === "overseas" ? "primary" : "neutral"}>{PARTNER_REGION_LABELS[o.region]}</Badge>
                        </span>
                      </TD>
                    </>
                  ) : null}
                  <TD className="tabular-nums">{dueText(l.dueOn)}</TD>
                  <TD className={l.isCancelled ? "line-through" : undefined}>{l.itemName}</TD>
                  <TD numeric data-testid="line-qty">{formatQty(l.qty)} {l.unit}</TD>
                  <TD numeric data-testid="line-shipped">{formatQty(l.shipped)}</TD>
                  <TD numeric className="font-medium" data-testid="line-remaining">{l.status === "cancelled" ? "" : formatQty(l.remaining)}</TD>
                  <TD><LineStatusCell line={l} /></TD>
                  {showAmount && index === 0 ? (
                    <TD numeric rowSpan={o.lines.length} className="align-top" data-testid="order-amount">
                      {o.amount === null ? "" : `${formatAmount(o.amount)} ${o.currency === "KRW" ? "원" : o.currency}`}
                    </TD>
                  ) : null}
                  <TD className="max-w-48 truncate text-muted">{l.note ?? (index === 0 ? (o.note ?? "") : "")}</TD>
                </TR>
              )),
            )}
            {limited ? (
              <tr>
                <td colSpan={columns} className="px-3 py-2 text-sm text-muted">발주가 많아 일부만 보여 줍니다. 조건을 좁혀 조회해 주세요.</td>
              </tr>
            ) : null}
          </TBody>
        </Table>
      )}

      <SidePanel open={creating} onClose={close} title="발주 등록" description="등록하면 바로 확정됩니다. 이후 변경은 사유와 함께 이력이 남습니다." wide>
        {creating ? <OrderForm key={panel?.nonce} order={null} customers={customers} items={items} prices={prices} today={today} onDone={close} /> : null}
      </SidePanel>

      <SidePanel
        open={selected !== null}
        onClose={close}
        title={selected ? `발주 ${selected.orderNo}` : "발주"}
        description={selected ? `${selected.partnerName} · ${PARTNER_REGION_LABELS[selected.region]}` : undefined}
        wide
      >
        {selected ? (
          <OrderPanel key={`${selected.id}-${panel?.nonce}`} order={selected} customers={customers} items={items} prices={prices} today={today} canEdit={canEdit} showAmount={showAmount} onDone={close} />
        ) : null}
      </SidePanel>
    </>
  );
}

function OrderPanel({
  order,
  customers,
  items,
  prices,
  today,
  canEdit,
  showAmount,
  onDone,
}: {
  order: BoardOrder;
  customers: CustomerOption[];
  items: OrderItemOption[];
  prices: PartnerItemPriceRow[];
  today: string;
  canEdit: boolean;
  showAmount: boolean;
  onDone: () => void;
}) {
  const [tab, setTab] = React.useState<"detail" | "history">("detail");
  // 패널을 연 시점의 revision(자동 갱신으로 order 가 바뀌어도 그대로). 그 사이 발주가 바뀌었으면 취소도 서버가 거부한다.
  const [openedRevision] = React.useState(order.revision);
  const editable = canEdit && order.rawStatus !== "cancelled";
  const cancellable = canEdit && order.rawStatus === "confirmed";
  const money = order.currency === "KRW" ? "원" : order.currency;

  return (
    <>
      <div role="tablist" aria-label="발주 패널" className="mb-4 flex gap-1 border-b border-line">
        {(
          [
            ["detail", "내용"],
            ["history", `변경 이력 ${order.changes.length}`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            data-testid={`order-tab-${key}`}
            className={cn("-mb-px h-10 border-b-2 px-3 text-sm font-medium whitespace-nowrap", tab === key ? "border-primary text-primary" : "border-transparent text-muted hover:text-ink")}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "history" ? (
        <History order={order} />
      ) : (
        <>
          <dl className="grid grid-cols-[6.5rem_1fr] gap-y-2 text-sm" data-testid="order-summary">
            <dt className="text-muted">상태</dt>
            <dd className="flex flex-wrap items-center gap-1.5">
              <Badge tone={BOARD_STATUS_TONES[order.status]} data-testid="order-panel-status">{BOARD_STATUS_LABELS[order.status]}</Badge>
              {order.delayed ? <Badge tone="danger">납기 지연</Badge> : null}
              {order.revision > 0 ? <Badge tone="warning">변경됨 {order.revision}회</Badge> : null}
            </dd>
            <dt className="text-muted">발주일</dt>
            <dd className="tabular-nums text-ink">{order.orderedOn}</dd>
            <dt className="text-muted">납기일</dt>
            <dd className="tabular-nums text-ink">{order.dueOn}</dd>
            <dt className="text-muted">통화</dt>
            <dd className="text-ink">{order.currency}{order.currency === "KRW" ? "" : ` (환율 ${formatQty(order.exchangeRate)})`}</dd>
            {showAmount && order.amount !== null ? (
              <>
                <dt className="text-muted">발주 금액</dt>
                <dd className="tabular-nums text-ink" data-testid="order-panel-amount">
                  {formatAmount(order.amount)} {money}
                  {order.currency !== "KRW" && order.amountKrw !== null ? <span className="text-muted"> (약 {formatAmount(order.amountKrw)}원)</span> : null}
                </dd>
              </>
            ) : null}
            {order.shipTo ? (<><dt className="text-muted">배송지</dt><dd className="text-ink">{order.shipTo}</dd></>) : null}
            {order.partnerOrderRef ? (<><dt className="text-muted">거래처 번호</dt><dd className="text-ink">{order.partnerOrderRef}</dd></>) : null}
            {order.note ? (<><dt className="text-muted">메모</dt><dd className="whitespace-pre-wrap text-ink">{order.note}</dd></>) : null}
          </dl>

          <PanelSection title="품목">
            <ul className="flex flex-col gap-2" data-testid="order-panel-lines">
              {order.lines.map((l) => (
                <li key={l.id} className="rounded-lg border border-line px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={cn("font-medium text-ink", l.isCancelled ? "line-through" : undefined)}>{l.lineNo}. {l.itemName}</span>
                    <LineStatusCell line={l} />
                  </div>
                  <p className="mt-1 tabular-nums text-muted">
                    수량 {formatQty(l.qty)} {l.unit} · 출고 {formatQty(l.shipped)}
                    {l.status === "cancelled" ? "" : ` · 잔량 ${formatQty(l.remaining)}`}
                    {Number(l.openPlanned) > 0 ? ` · 출고계획 ${formatQty(l.openPlanned)}` : ""}
                    {` · 납기 ${l.dueOn}`}
                    {showAmount && l.unitPrice !== null ? ` · 단가 ${formatAmount(l.unitPrice)} ${money}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          </PanelSection>

          {!canEdit ? <p className="mt-6 border-t border-line pt-4 text-sm text-muted">조회만 할 수 있습니다. 변경·취소는 영업 부서에서 합니다.</p> : null}

          {editable ? (
            <PanelSection title="발주 변경" description="수량·납기·줄을 고치고 사유를 적어 저장합니다. 출고됐거나 출고계획에 잡힌 수량 아래로는 줄일 수 없습니다.">
              <OrderForm order={order} customers={customers} items={items} prices={prices} today={today} onDone={onDone} />
            </PanelSection>
          ) : null}

          {cancellable ? (
            <PanelSection title="발주 취소" description="취소한 발주는 되돌릴 수 없고 잔량·필요수량·발주 금액 집계에서 빠집니다. 출고가 걸려 있으면 취소할 수 없습니다.">
              <ActionForm action={cancelOrderAction} onSuccess={onDone} className="flex flex-col gap-3">
                {(errors) => (
                  <>
                    <input type="hidden" name="id" value={order.id} />
                    <input type="hidden" name="revision" value={openedRevision} />
                    <Field label="취소 사유" htmlFor="order-cancel-reason" required error={errors?.reason}>
                      <Input id="order-cancel-reason" name="reason" maxLength={200} />
                    </Field>
                    <ActionSubmit variant="danger" className="self-start" pendingText="취소 중…">발주 취소</ActionSubmit>
                  </>
                )}
              </ActionForm>
            </PanelSection>
          ) : null}
        </>
      )}
    </>
  );
}

function History({ order }: { order: BoardOrder }) {
  if (order.changes.length === 0) {
    return <p className="text-sm text-muted" data-testid="order-history-empty">등록한 뒤 변경하거나 취소한 적이 없습니다.</p>;
  }
  return (
    <ol className="flex flex-col gap-3" data-testid="order-history">
      {order.changes.map((c) => (
        <li key={c.id} className="rounded-lg border border-line px-3 py-3 text-sm" data-testid="order-history-item">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5">
              <Badge tone={c.changeType === "order_cancel" ? "danger" : "warning"}>{CHANGE_TYPE_LABELS[c.changeType]}</Badge>
              <span className="text-muted">{c.revision}차</span>
            </span>
            <span className="text-xs text-muted">{c.changedAtText}{c.changedByName ? ` · ${c.changedByName}` : ""}</span>
          </div>
          <ul className="mt-2 flex flex-col gap-1">
            {c.entries.map((e, index) => (
              <li key={index} className="text-ink">
                <span className="text-muted">{e.label}: </span>
                {e.before !== null ? <span className="tabular-nums">{e.before} → </span> : null}
                <span className="font-medium tabular-nums">{e.after ?? ""}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-muted">사유: <span className="text-ink">{c.reason}</span></p>
        </li>
      ))}
    </ol>
  );
}
