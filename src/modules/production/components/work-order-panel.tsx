"use client";

import * as React from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { dec, formatQty } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { PanelSection } from "@/modules/master/components/master-parts";
import { cancelWorkOrderAction, createWorkOrderAction, releaseWorkOrderAction, updateWorkOrderAction } from "../actions";
import { EDITABLE_WORK_ORDER_STATUSES, WORK_ORDER_STATUS_LABELS, WORK_ORDER_STATUS_TONES, materialNeeds, type BomBasis, type MaterialNeed } from "../labels";
import type { LinkableLine, ProducibleItem, WorkOrderView } from "../plan-queries";

/** 옆 패널의 열림 상태. create = 새 계획(품목·수량·연결 발주를 미리 채울 수 있다), detail = 지시 상세 */
export type WorkOrderPanelState =
  | { kind: "create"; nonce: number; itemId: number | null; qty: string; lineId: number | null }
  | { kind: "detail"; nonce: number; id: number }
  | null;

export type CreatePreset = { itemId?: number | null; qty?: string; lineId?: number | null };

export function useWorkOrderPanel(initialId: number | null) {
  const [panel, setPanel] = React.useState<WorkOrderPanelState>(() => (initialId === null ? null : { kind: "detail", nonce: 0, id: initialId }));
  const openCreate = React.useCallback(
    (preset: CreatePreset = {}) =>
      setPanel((p) => ({ kind: "create", nonce: (p?.nonce ?? 0) + 1, itemId: preset.itemId ?? null, qty: preset.qty ?? "", lineId: preset.lineId ?? null })),
    [],
  );
  const openDetail = React.useCallback((id: number) => setPanel((p) => ({ kind: "detail", nonce: (p?.nonce ?? 0) + 1, id })), []);
  const close = React.useCallback(() => setPanel(null), []);
  return { panel, openCreate, openDetail, close };
}

/** 입력란에 넣을 수량 문자열("200.000" → "200") */
export function plainQty(value: string): string {
  return dec(value).toString();
}

function lineLabel(l: LinkableLine): string {
  return `${l.orderNo} · ${l.partnerName} · 납기 ${l.dueOn} · 잔량 ${formatQty(l.remaining)}`;
}

/** 자재 소요와 가용재고 대비 과부족 표 */
export function MaterialTable({ materials, testId }: { materials: MaterialNeed[]; testId: string }) {
  if (materials.length === 0) return <p className="text-sm text-muted">BOM 에 자재가 없습니다.</p>;
  return (
    <Table data-testid={testId}>
      <THead>
        <tr>
          <TH>자재</TH><TH numeric>소요량</TH><TH numeric>가용재고</TH><TH numeric>과부족</TH>
        </tr>
      </THead>
      <TBody>
        {materials.map((m) => {
          const short = dec(m.shortage).gt(0);
          return (
            <TR key={m.itemId} data-testid={`material-row-${m.code}`}>
              <TD>{m.name} <span className="text-faint">{m.code}</span></TD>
              <TD numeric data-testid="material-need">{formatQty(m.need)} {m.unit}</TD>
              <TD numeric data-testid="material-available">{formatQty(m.available)}</TD>
              <TD numeric>
                {short ? (
                  <Badge tone="danger" data-testid="material-shortage">부족 {formatQty(m.shortage)}</Badge>
                ) : (
                  <span className="text-success" data-testid="material-ok">충분</span>
                )}
              </TD>
            </TR>
          );
        })}
      </TBody>
    </Table>
  );
}

function ShortageNotice({ materials }: { materials: MaterialNeed[] }) {
  const short = materials.filter((m) => dec(m.shortage).gt(0));
  if (short.length === 0) return null;
  return (
    <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" role="status" data-testid="material-shortage-notice">
      자재가 부족합니다: {short.map((m) => `${m.name} ${formatQty(m.shortage)} ${m.unit}`).join(", ")}. 등록은 되지만 입고 전에는 생산할 수 없습니다.
    </p>
  );
}

/**
 * 생산계획 등록·수정 폼. 수량을 바꾸면 BOM 소요량과 과부족이 바로 다시 계산된다(서버와 같은 순수 함수).
 * 수정일 때는 품목을 바꿀 수 없고, 소요량은 그 지시가 만들어질 때의 BOM 버전으로 본다.
 */
function WorkOrderForm({
  workOrder,
  preset,
  producible,
  linkable,
  today,
  onDone,
}: {
  workOrder: WorkOrderView | null;
  preset: { itemId: number | null; qty: string; lineId: number | null };
  producible: ProducibleItem[];
  linkable: LinkableLine[];
  today: string;
  onDone: () => void;
}) {
  const [itemId, setItemId] = React.useState(workOrder ? String(workOrder.itemId) : preset.itemId === null ? "" : String(preset.itemId));
  const [qty, setQty] = React.useState(workOrder ? plainQty(workOrder.plannedQty) : preset.qty);
  const [lineId, setLineId] = React.useState(
    workOrder ? (workOrder.linkedLine ? String(workOrder.linkedLine.lineId) : "") : preset.lineId === null ? "" : String(preset.lineId),
  );
  // 폼을 연 시점의 버전. 열어 둔 동안 자동 갱신으로 지시가 새로 내려와도 이 값을 보내야 서버가 옛 폼의 덮어쓰기를 거부한다.
  const [openedVersion] = React.useState(workOrder?.version ?? null);

  const product = producible.find((p) => String(p.id) === itemId) ?? null;
  const basis: BomBasis | null = workOrder ? workOrder.basis : (product?.basis ?? null);
  const unit = workOrder ? workOrder.unit : (product?.unit ?? "");
  const materials = basis ? materialNeeds(basis, qty) : [];
  const lines = linkable.filter((l) => String(l.itemId) === itemId);
  // 이미 연결돼 있지만 지금은 고를 수 없는 줄(종결·취소된 발주)도 선택지에 남겨, 저장할 때 연결이 말없이 사라지지 않게 한다.
  const keptLine = workOrder?.linkedLine && !lines.some((l) => l.lineId === workOrder.linkedLine?.lineId) ? workOrder.linkedLine : null;

  return (
    <ActionForm action={workOrder ? updateWorkOrderAction : createWorkOrderAction} onSuccess={onDone}>
      {(errors) => (
        <>
          {workOrder ? (
            <>
              <input type="hidden" name="id" value={workOrder.id} />
              <input type="hidden" name="version" value={openedVersion ?? ""} />
            </>
          ) : (
            <Field label="품목" htmlFor="wo-item" required error={errors?.itemId} hint={producible.length === 0 ? "BOM 이 등록된 완제품·반제품이 없습니다. 재고 화면의 BOM 탭에서 먼저 등록해 주세요." : undefined}>
              <Select
                id="wo-item"
                name="itemId"
                value={itemId}
                onChange={(e) => {
                  setItemId(e.target.value);
                  setLineId("");
                }}
              >
                <option value="">품목 선택</option>
                {producible.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} ({p.code})</option>
                ))}
              </Select>
            </Field>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={unit ? `계획 수량 (${unit})` : "계획 수량"} htmlFor="wo-qty" required error={errors?.plannedQty}>
              <Input id="wo-qty" name="plannedQty" inputMode="decimal" autoComplete="off" value={qty} onChange={(e) => setQty(e.target.value)} />
            </Field>
            <Field label="생산 예정일" htmlFor="wo-date" required error={errors?.plannedOn}>
              <Input id="wo-date" name="plannedOn" type="date" min={workOrder ? undefined : today} defaultValue={workOrder ? workOrder.plannedOn : today} />
            </Field>
          </div>
          <Field label="연결 발주 (참고)" htmlFor="wo-line" error={errors?.salesOrderLineId} hint="어느 발주를 보고 만든 지시인지 남깁니다. 필요수량 계산에는 쓰지 않습니다.">
            <Select id="wo-line" name="salesOrderLineId" value={lineId} onChange={(e) => setLineId(e.target.value)}>
              <option value="">연결 안 함</option>
              {keptLine ? <option value={keptLine.lineId}>{keptLine.orderNo} · {keptLine.partnerName} ({keptLine.statusLabel})</option> : null}
              {lines.map((l) => (
                <option key={l.lineId} value={l.lineId}>{lineLabel(l)}</option>
              ))}
            </Select>
          </Field>
          <Field label="메모" htmlFor="wo-note" error={errors?.note}>
            <Textarea id="wo-note" name="note" maxLength={500} rows={2} defaultValue={workOrder?.note ?? ""} />
          </Field>

          {basis ? (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold text-ink">
                자재 소요 <span className="font-normal text-muted">BOM {basis.versionNo}차 · 가용재고 대비</span>
              </h3>
              <MaterialTable materials={materials} testId="wo-form-materials" />
              <ShortageNotice materials={materials} />
            </div>
          ) : null}

          <ActionSubmit className="self-start" disabled={!workOrder && producible.length === 0}>{workOrder ? "수정 저장" : "계획 등록"}</ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}

function WorkOrderDetail({
  workOrder,
  linkable,
  today,
  canPlan,
  onDone,
}: {
  workOrder: WorkOrderView;
  linkable: LinkableLine[];
  today: string;
  canPlan: boolean;
  onDone: () => void;
}) {
  const [openedVersion] = React.useState(workOrder.version);
  const editable = canPlan && EDITABLE_WORK_ORDER_STATUSES.includes(workOrder.status);
  const line = workOrder.linkedLine;

  return (
    <>
      <dl className="grid grid-cols-[6.5rem_1fr] gap-y-2 text-sm" data-testid="wo-summary">
        <dt className="text-muted">상태</dt>
        <dd className="flex flex-wrap items-center gap-1.5">
          <Badge tone={WORK_ORDER_STATUS_TONES[workOrder.status]} data-testid="wo-panel-status">{WORK_ORDER_STATUS_LABELS[workOrder.status]}</Badge>
          {workOrder.overdue ? <Badge tone="danger">예정일 지남</Badge> : null}
        </dd>
        <dt className="text-muted">품목</dt>
        <dd className="text-ink">{workOrder.itemName} <span className="text-faint">{workOrder.itemCode}</span></dd>
        <dt className="text-muted">계획 수량</dt>
        <dd className="tabular-nums text-ink" data-testid="wo-panel-qty">{formatQty(workOrder.plannedQty)} {workOrder.unit}</dd>
        <dt className="text-muted">생산 예정일</dt>
        <dd className="tabular-nums text-ink">{workOrder.plannedOn}</dd>
        {workOrder.createdByName ? (<><dt className="text-muted">등록</dt><dd className="text-ink">{workOrder.createdByName}</dd></>) : null}
        {workOrder.note ? (<><dt className="text-muted">메모</dt><dd className="whitespace-pre-wrap text-ink">{workOrder.note}</dd></>) : null}
      </dl>

      <PanelSection title="자재 소요" description={`BOM ${workOrder.basis.versionNo}차 기준 소요량과 오늘 가용재고 대비 과부족입니다. 이 지시 한 건만 본 숫자입니다.`}>
        <div className="flex flex-col gap-2">
          <MaterialTable materials={workOrder.materials} testId="wo-materials" />
          <ShortageNotice materials={workOrder.materials} />
        </div>
      </PanelSection>

      <PanelSection title="연결 발주">
        {line ? (
          <div className="rounded-lg border border-line px-3 py-2 text-sm" data-testid="wo-linked-line">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Link href={`/orders?status=all&order=${line.orderId}`} className="font-medium text-primary underline underline-offset-2">{line.orderNo}</Link>
              <Badge>{line.statusLabel}</Badge>
            </div>
            <p className="mt-1 tabular-nums text-muted">
              {line.partnerName} · {line.lineNo}번 줄 · 수량 {formatQty(line.qty)}
              {line.remaining !== null ? ` · 잔량 ${formatQty(line.remaining)}` : ""} · 납기 {line.dueOn}
            </p>
          </div>
        ) : (
          <p className="text-sm text-muted" data-testid="wo-linked-none">연결한 발주가 없습니다.</p>
        )}
      </PanelSection>

      {workOrder.status === "cancelled" ? (
        <PanelSection title="취소 사유">
          <p className="whitespace-pre-wrap text-sm" data-testid="wo-cancel-reason-text">{workOrder.cancelReason ?? "사유가 기록되지 않았습니다."}</p>
        </PanelSection>
      ) : null}

      {!canPlan ? <p className="mt-6 border-t border-line pt-4 text-sm text-muted">조회만 할 수 있습니다. 등록·수정·취소는 생산 부서에서 합니다.</p> : null}
      {workOrder.status === "in_progress" || workOrder.status === "completed" ? (
        <PanelSection title="실적" description="현장에서 등록한 실적, 투입·산출 LOT, 자재 차이를 봅니다.">
          <Link href={`/production?tab=results&wo=${workOrder.id}`} className="text-sm font-medium text-primary underline underline-offset-2" data-testid="wo-execution-link">
            실적·LOT 계보 보기
          </Link>
        </PanelSection>
      ) : null}

      {canPlan && !editable && workOrder.status !== "cancelled" ? (
        <p className="mt-6 border-t border-line pt-4 text-sm text-muted">작업을 시작한 지시는 여기서 고칠 수 없습니다. 완료는 현장 패드에서 합니다.</p>
      ) : null}

      {editable && workOrder.status === "planned" ? (
        <PanelSection title="지시 확정" description="확정하면 현장에 내려가는 생산지시가 됩니다. 확정한 뒤에도 작업을 시작하기 전까지는 고치거나 취소할 수 있습니다.">
          <ActionForm action={releaseWorkOrderAction} onSuccess={onDone} className="flex flex-col gap-3">
            {() => (
              <>
                <input type="hidden" name="id" value={workOrder.id} />
                <input type="hidden" name="version" value={openedVersion} />
                <ActionSubmit className="self-start" pendingText="확정 중…">지시 확정</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : null}

      {editable ? (
        <PanelSection title="수정" description="계획 수량·예정일·연결 발주·메모를 고칩니다.">
          <WorkOrderForm workOrder={workOrder} preset={{ itemId: null, qty: "", lineId: null }} producible={[]} linkable={linkable} today={today} onDone={onDone} />
        </PanelSection>
      ) : null}

      {editable || (canPlan && workOrder.status === "in_progress") ? (
        <PanelSection
          title="생산지시 취소"
          description={
            workOrder.status === "in_progress"
              ? "잘못 시작한 지시를 닫습니다. 실적이 한 건이라도 등록된 지시는 취소할 수 없습니다."
              : "취소한 지시는 되돌릴 수 없고 생산예정에서 빠집니다. 그만큼 필요수량이 다시 생깁니다."
          }
        >
          <ActionForm action={cancelWorkOrderAction} onSuccess={onDone} className="flex flex-col gap-3">
            {(errors) => (
              <>
                <input type="hidden" name="id" value={workOrder.id} />
                <input type="hidden" name="version" value={openedVersion} />
                <Field label="취소 사유" htmlFor="wo-cancel-reason" required error={errors?.reason}>
                  <Input id="wo-cancel-reason" name="reason" maxLength={200} />
                </Field>
                <ActionSubmit variant="danger" className="self-start" pendingText="취소 중…">생산지시 취소</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : null}
    </>
  );
}

/** 등록 패널과 상세 패널 한 벌. 계획 탭과 지시 목록 탭이 같이 쓴다. */
export function WorkOrderPanels({
  panel,
  onClose,
  workOrders,
  producible,
  linkable,
  today,
  canPlan,
}: {
  panel: WorkOrderPanelState;
  onClose: () => void;
  workOrders: WorkOrderView[];
  producible: ProducibleItem[];
  linkable: LinkableLine[];
  today: string;
  canPlan: boolean;
}) {
  const creating = panel?.kind === "create" && canPlan;
  const selected = panel?.kind === "detail" ? (workOrders.find((w) => w.id === panel.id) ?? null) : null;
  return (
    <>
      <SidePanel open={creating} onClose={onClose} title="생산계획 등록" description="등록하면 계획 상태입니다. 지시 확정은 상세에서 합니다." wide>
        {creating && panel?.kind === "create" ? (
          <WorkOrderForm key={panel.nonce} workOrder={null} preset={panel} producible={producible} linkable={linkable} today={today} onDone={onClose} />
        ) : null}
      </SidePanel>
      <SidePanel
        open={selected !== null}
        onClose={onClose}
        title={selected ? `생산지시 ${selected.woNo}` : "생산지시"}
        description={selected ? `${selected.itemName} · ${formatQty(selected.plannedQty)} ${selected.unit}` : undefined}
        wide
      >
        {selected ? <WorkOrderDetail key={`${selected.id}-${panel?.nonce}`} workOrder={selected} linkable={linkable} today={today} canPlan={canPlan} onDone={onClose} /> : null}
      </SidePanel>
    </>
  );
}
