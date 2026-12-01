"use client";

import * as React from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { dayOfWeek } from "@/lib/dates";
import { dec, formatQty } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { RowOpenButton } from "@/modules/master/components/master-parts";
import { WORK_ORDER_STATUS_LABELS, WORK_ORDER_STATUS_TONES, type PlanView } from "../labels";
import type { LinkableLine, MaterialOutlookRow, PlanRow, ProducibleItem, WorkOrderView } from "../plan-queries";
import { plainQty, useWorkOrderPanel, WorkOrderPanels, type CreatePreset } from "./work-order-panel";

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

function dayLabel(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))} (${WEEKDAYS[dayOfWeek(date)]})`;
}

/**
 * 품목별 필요수량 표. 필요수량 = max(0, 발주 잔량 − 가용재고 − 생산예정)(발주 화면과 같은 숫자).
 * 생산 권한자는 필요수량이 남은 품목에서 바로 "지시 만들기"를 누른다(수량·연결 발주가 채워진 등록 패널이 열린다).
 */
function PlanTable({
  rows,
  producibleIds,
  linkable,
  canPlan,
  onCreate,
}: {
  rows: PlanRow[];
  producibleIds: Set<number>;
  linkable: LinkableLine[];
  canPlan: boolean;
  onCreate: (preset: CreatePreset) => void;
}) {
  return (
    <section aria-label="품목별 필요수량" data-testid="plan-section">
      <h2 className="mb-2 text-sm font-semibold text-ink">
        품목별 필요수량 <span className="font-normal text-muted">발주 잔량 − 가용재고 − 생산예정</span>
      </h2>
      {rows.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line bg-surface px-4 py-4 text-sm text-muted" data-testid="plan-empty">
          출고를 기다리는 발주도, 진행 중인 생산지시도 없습니다.
        </p>
      ) : (
        <Table data-testid="plan-table">
          <THead>
            <tr>
              <TH>품목</TH><TH numeric>발주 잔량</TH><TH numeric>가용재고</TH><TH numeric>생산예정</TH><TH numeric>필요수량</TH>
              {canPlan ? <TH aria-label="지시 만들기" /> : null}
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => {
              const needed = dec(r.required).gt(0);
              const over = dec(r.overScheduled).gt(0);
              // 부족분이 있는 가장 빠른 납기의 발주 줄을 참고로 미리 고른다.
              const line = linkable.find((l) => l.itemId === r.itemId && dec(l.shortage).gt(0)) ?? null;
              return (
                <TR key={r.itemId} data-testid={`plan-row-${r.itemCode}`}>
                  <TD>{r.itemName} <span className="text-faint">{r.itemCode}</span></TD>
                  <TD numeric data-testid="plan-remaining">{formatQty(r.remaining)} {r.unit}</TD>
                  <TD numeric>
                    <span data-testid="plan-available">{formatQty(r.available)}</span>
                    {dec(r.reservedOther).gt(0) ? <span className="ml-1.5 text-xs text-muted">교환·샘플 출고 {formatQty(r.reservedOther)} 제외</span> : null}
                  </TD>
                  <TD numeric>
                    <span data-testid="plan-scheduled">{formatQty(r.scheduled)}</span>
                    {over ? <Badge tone="warning" className="ml-1.5" data-testid="plan-over">과잉 {formatQty(r.overScheduled)}</Badge> : null}
                  </TD>
                  <TD numeric className="font-semibold">
                    <span data-testid="plan-required" className={needed ? "text-danger" : "text-ink"}>{formatQty(r.required)}</span>
                    {needed ? <Badge tone="danger" className="ml-1.5">생산필요</Badge> : null}
                  </TD>
                  {canPlan ? (
                    <TD>
                      {needed && producibleIds.has(r.itemId) ? (
                        <Button size="sm" variant="secondary" onClick={() => onCreate({ itemId: r.itemId, qty: plainQty(r.required), lineId: line?.lineId ?? null })}>
                          지시 만들기
                        </Button>
                      ) : needed ? (
                        <span className="text-xs text-muted">BOM 없음</span>
                      ) : null}
                    </TD>
                  ) : null}
                </TR>
              );
            })}
          </TBody>
        </Table>
      )}
      {rows.some((r) => dec(r.overScheduled).gt(0)) ? (
        <p className="mt-2 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning" role="status" data-testid="plan-over-notice">
          생산예정이 재고로 채우지 못하는 수요보다 많은 품목이 있습니다. 발주가 취소·감량됐다면 생산지시의 수량을 줄이거나 취소해 주세요.
        </p>
      ) : null}
    </section>
  );
}

/** 완료되지 않은 지시 전체의 자재 소요 합계와 과부족. 지시가 없으면 그리지 않는다. */
function MaterialOutlook({ rows }: { rows: MaterialOutlookRow[] }) {
  if (rows.length === 0) return null;
  return (
    <section aria-label="자재 과부족" data-testid="outlook-section">
      <h2 className="mb-2 text-sm font-semibold text-ink">
        자재 과부족 <span className="font-normal text-muted">완료되지 않은 생산지시 전체의 소요량 − 가용재고</span>
      </h2>
      <Table data-testid="outlook-table">
        <THead>
          <tr>
            <TH>자재</TH><TH numeric>소요 합계</TH><TH numeric>가용재고</TH><TH numeric>과부족</TH>
          </tr>
        </THead>
        <TBody>
          {rows.map((m) => {
            const short = dec(m.shortage).gt(0);
            return (
              <TR key={m.itemId} data-testid={`outlook-row-${m.code}`}>
                <TD>{m.name} <span className="text-faint">{m.code}</span></TD>
                <TD numeric data-testid="outlook-need">{formatQty(m.need)} {m.unit}</TD>
                <TD numeric data-testid="outlook-available">{formatQty(m.available)}</TD>
                <TD numeric>
                  {short ? <Badge tone="danger" data-testid="outlook-shortage">부족 {formatQty(m.shortage)}</Badge> : <span className="text-success">충분</span>}
                </TD>
              </TR>
            );
          })}
        </TBody>
      </Table>
    </section>
  );
}

function WorkOrderCard({ workOrder, onOpen }: { workOrder: WorkOrderView; onOpen: (id: number) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(workOrder.id)}
      data-testid={`wo-card-${workOrder.woNo}`}
      className={cn(
        "flex w-full min-w-0 flex-col gap-1 rounded-lg border border-line bg-surface px-3 py-2 text-left text-sm hover:bg-subtle",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
        workOrder.status === "cancelled" ? "opacity-60" : undefined,
      )}
    >
      <span className="break-words font-medium text-ink">{workOrder.itemName}</span>
      <span className="tabular-nums text-muted">{formatQty(workOrder.plannedQty)} {workOrder.unit} · {workOrder.woNo}</span>
      <span className="flex flex-wrap gap-1">
        <Badge tone={WORK_ORDER_STATUS_TONES[workOrder.status]}>{WORK_ORDER_STATUS_LABELS[workOrder.status]}</Badge>
        {workOrder.hasShortage && workOrder.status !== "cancelled" && workOrder.status !== "completed" ? <Badge tone="danger">자재 부족</Badge> : null}
        {workOrder.overdue ? <Badge tone="danger">예정일 지남</Badge> : null}
      </span>
    </button>
  );
}

/** 일·주·월 보기. 일 = 그날 목록, 주 = 요일 7칸(좁으면 세로로 쌓임), 월 = 달력 격자(좁으면 건수만, 날짜를 누르면 일 보기). */
function Schedule({
  view,
  anchor,
  days,
  today,
  workOrders,
  canPlan,
  onOpen,
  onCreate,
}: {
  view: PlanView;
  anchor: string;
  days: string[];
  today: string;
  workOrders: WorkOrderView[];
  canPlan: boolean;
  onOpen: (id: number) => void;
  onCreate: () => void;
}) {
  const byDay = React.useMemo(() => {
    const map = new Map<string, WorkOrderView[]>();
    for (const w of workOrders) map.set(w.plannedOn, [...(map.get(w.plannedOn) ?? []), w]);
    return map;
  }, [workOrders]);

  if (view === "day") {
    const list = byDay.get(anchor) ?? [];
    return list.length === 0 ? (
      <EmptyState
        title={`${dayLabel(anchor)} 에 예정된 생산지시가 없습니다`}
        description={canPlan ? "위 필요수량 표에서 지시를 만들거나 새 계획을 등록해 주세요." : "생산계획은 생산 부서에서 등록합니다."}
        action={canPlan ? <Button onClick={onCreate}>생산계획 등록</Button> : undefined}
      />
    ) : (
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3" data-testid="schedule-day">
        {list.map((w) => (
          <li key={w.id} className="min-w-0"><WorkOrderCard workOrder={w} onOpen={onOpen} /></li>
        ))}
      </ul>
    );
  }

  if (view === "week") {
    return (
      <ol className="grid grid-cols-1 gap-2 lg:grid-cols-7" data-testid="schedule-week">
        {days.map((d) => {
          const list = byDay.get(d) ?? [];
          return (
            <li key={d} className={cn("flex min-w-0 flex-col gap-2 rounded-lg border px-2 py-2", d === today ? "border-primary bg-primary-soft/40" : "border-line bg-subtle/40")} data-testid={`schedule-cell-${d}`}>
              <h3 className="flex items-center justify-between gap-1 text-xs font-medium text-muted">
                <span className={d === today ? "text-primary" : undefined}>{dayLabel(d)}</span>
                {list.length > 0 ? <span className="tabular-nums">{list.length}건</span> : null}
              </h3>
              {list.length === 0 ? <p className="text-xs text-faint">예정 없음</p> : list.map((w) => <WorkOrderCard key={w.id} workOrder={w} onOpen={onOpen} />)}
            </li>
          );
        })}
      </ol>
    );
  }

  const month = anchor.slice(0, 7);
  return (
    <div data-testid="schedule-month">
      <div className="grid grid-cols-7 gap-1 text-center text-xs font-medium text-muted" aria-hidden="true">
        {[1, 2, 3, 4, 5, 6, 0].map((dow) => (
          <span key={dow}>{WEEKDAYS[dow]}</span>
        ))}
      </div>
      <ol className="mt-1 grid grid-cols-7 gap-1">
        {days.map((d) => {
          const list = byDay.get(d) ?? [];
          const outside = d.slice(0, 7) !== month;
          return (
            <li
              key={d}
              className={cn("flex min-h-16 min-w-0 flex-col gap-1 rounded-md border px-1 py-1 lg:min-h-24 lg:px-2", d === today ? "border-primary bg-primary-soft/40" : "border-line bg-surface", outside ? "opacity-50" : undefined)}
              data-testid={`schedule-cell-${d}`}
            >
              <Link href={`/production?view=day&date=${d}`} aria-label={`${dayLabel(d)} 일 보기`} className={cn("self-start rounded-sm text-xs tabular-nums hover:underline", d === today ? "font-semibold text-primary" : "text-muted")}>
                {Number(d.slice(8, 10))}
              </Link>
              {list.length > 0 ? <span className="text-xs font-medium tabular-nums text-ink lg:hidden">{list.length}건</span> : null}
              <span className="hidden min-w-0 flex-col gap-0.5 lg:flex">
                {list.slice(0, 3).map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    onClick={() => onOpen(w.id)}
                    className={cn("truncate rounded-sm px-1 py-0.5 text-left text-xs hover:bg-subtle", w.hasShortage || w.overdue ? "text-danger" : "text-ink")}
                    title={`${w.itemName} ${formatQty(w.plannedQty)} ${w.unit}`}
                  >
                    {w.itemName} {formatQty(w.plannedQty)}
                  </button>
                ))}
                {list.length > 3 ? <span className="px-1 text-xs text-muted">외 {list.length - 3}건</span> : null}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** /production 의 "계획" 탭: 필요수량 표(지시 만들기) + 자재 과부족 + 일·주·월 일정. 지시를 누르면 옆 패널에서 상세를 본다. */
export function PlanBoard({
  view,
  anchor,
  days,
  today,
  planRows,
  outlook,
  workOrders,
  producible,
  linkable,
  canPlan,
  initialWorkOrderId,
  controls,
}: {
  view: PlanView;
  anchor: string;
  days: string[];
  today: string;
  planRows: PlanRow[];
  outlook: MaterialOutlookRow[];
  workOrders: WorkOrderView[];
  producible: ProducibleItem[];
  linkable: LinkableLine[];
  canPlan: boolean;
  initialWorkOrderId: number | null;
  /** 보기 전환·기간 이동 링크(서버가 그린다) */
  controls: React.ReactNode;
}) {
  const { panel, openCreate, openDetail, close } = useWorkOrderPanel(initialWorkOrderId !== null && workOrders.some((w) => w.id === initialWorkOrderId) ? initialWorkOrderId : null);
  const producibleIds = React.useMemo(() => new Set(producible.map((p) => p.id)), [producible]);
  // 일정에는 취소한 지시를 그리지 않는다(주소로 직접 연 상세만 예외로 패널에서 보인다).
  const scheduled = React.useMemo(() => workOrders.filter((w) => w.status !== "cancelled"), [workOrders]);

  return (
    <div className="flex flex-col gap-5">
      <PlanTable rows={planRows} producibleIds={producibleIds} linkable={linkable} canPlan={canPlan} onCreate={openCreate} />
      <MaterialOutlook rows={outlook} />
      <section aria-label="생산 일정" data-testid="schedule-section">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          {controls}
          {canPlan ? <Button onClick={() => openCreate()}>생산계획 등록</Button> : null}
        </div>
        <Schedule view={view} anchor={anchor} days={days} today={today} workOrders={scheduled} canPlan={canPlan} onOpen={openDetail} onCreate={() => openCreate()} />
      </section>
      <WorkOrderPanels panel={panel} onClose={close} workOrders={workOrders} producible={producible} linkable={linkable} today={today} canPlan={canPlan} />
    </div>
  );
}

/** /production 의 "지시 목록" 탭: 상태로 거른 생산지시 표. */
export function WorkOrderList({
  workOrders,
  producible,
  linkable,
  today,
  canPlan,
  initialWorkOrderId,
  limited,
}: {
  workOrders: WorkOrderView[];
  producible: ProducibleItem[];
  linkable: LinkableLine[];
  today: string;
  canPlan: boolean;
  initialWorkOrderId: number | null;
  limited: boolean;
}) {
  const { panel, openCreate, openDetail, close } = useWorkOrderPanel(initialWorkOrderId !== null && workOrders.some((w) => w.id === initialWorkOrderId) ? initialWorkOrderId : null);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-muted" data-testid="wo-count">생산지시 {workOrders.length}건</span>
        {canPlan ? <Button onClick={() => openCreate()}>생산계획 등록</Button> : null}
      </div>
      {workOrders.length === 0 ? (
        <EmptyState
          title="조건에 맞는 생산지시가 없습니다"
          description={canPlan ? "상태를 바꿔 보거나 새 계획을 등록해 주세요." : "상태를 바꿔 보세요. 생산계획은 생산 부서에서 등록합니다."}
          action={canPlan ? <Button onClick={() => openCreate()}>생산계획 등록</Button> : undefined}
        />
      ) : (
        <Table data-testid="wo-table">
          <THead>
            <tr>
              <TH>지시번호</TH><TH>예정일</TH><TH>품목</TH><TH numeric>계획 수량</TH><TH>상태</TH><TH>연결 발주</TH><TH>메모</TH>
            </tr>
          </THead>
          <TBody>
            {workOrders.map((w) => (
              <TR key={w.id} data-testid={`wo-row-${w.woNo}`} className={cn("cursor-pointer", w.status === "cancelled" ? "text-faint" : undefined)} onClick={() => openDetail(w.id)}>
                <TD><RowOpenButton onOpen={() => openDetail(w.id)}>{w.woNo}</RowOpenButton></TD>
                <TD className="tabular-nums">{w.plannedOn}</TD>
                <TD>{w.itemName}</TD>
                <TD numeric data-testid="wo-qty">{formatQty(w.plannedQty)} {w.unit}</TD>
                <TD>
                  <span className="inline-flex items-center gap-1.5">
                    <Badge tone={WORK_ORDER_STATUS_TONES[w.status]} data-testid="wo-status">{WORK_ORDER_STATUS_LABELS[w.status]}</Badge>
                    {w.hasShortage && w.status !== "cancelled" && w.status !== "completed" ? <Badge tone="danger">자재 부족</Badge> : null}
                    {w.overdue ? <Badge tone="danger">예정일 지남</Badge> : null}
                  </span>
                </TD>
                <TD>{w.linkedLine ? w.linkedLine.orderNo : ""}</TD>
                <TD className="max-w-48 truncate text-muted">{w.note ?? ""}</TD>
              </TR>
            ))}
            {limited ? (
              <tr>
                <td colSpan={7} className="px-3 py-2 text-sm text-muted">생산지시가 많아 일부만 보여 줍니다. 상태를 좁혀 조회해 주세요.</td>
              </tr>
            ) : null}
          </TBody>
        </Table>
      )}
      <WorkOrderPanels panel={panel} onClose={close} workOrders={workOrders} producible={producible} linkable={linkable} today={today} canPlan={canPlan} />
    </>
  );
}
