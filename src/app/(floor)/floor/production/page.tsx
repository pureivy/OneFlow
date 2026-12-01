import type { Metadata } from "next";
import Link from "next/link";
import { floorButtonClass } from "@/components/ui/floor-button";
import { requireFloorWorkerPage } from "@/lib/auth";
import { can } from "@/lib/authz";
import { now, today } from "@/lib/clock";
import { getDb } from "@/lib/db";
import { formatQty } from "@/lib/decimal";
import { newPadRequestId } from "@/modules/inventory/pad-request";
import { listWarehouseOptions } from "@/modules/inventory/queries";
import { listFloorWorkers } from "@/modules/org/floor-auth";
import { FloorWorkOrder } from "@/modules/production/components/floor-work-order";
import { getFloorWorkOrder, listFloorWorkOrders } from "@/modules/production/result-queries";

export const metadata: Metadata = { title: "생산" };

/** 패드 생산: 지시 카드 목록 → (`?wo=ID`) 시작 · 실적 입력 · 품질 점검 · 완료. */
export default async function FloorProductionPage({ searchParams }: PageProps<"/floor/production">) {
  const { user, worker } = await requireFloorWorkerPage();
  if (!can(user, "production.record")) {
    return <p className="rounded-xl border border-line bg-surface p-6 text-xl text-muted">이 단말에서는 생산 실적을 등록할 수 없습니다.</p>;
  }
  const { wo } = await searchParams;
  const workOrderId = typeof wo === "string" && /^\d{1,9}$/.test(wo) ? Number(wo) : null;
  const [todayStr, at] = [await today(), await now()];

  if (workOrderId !== null) {
    const [detail, warehouses, workers] = await Promise.all([getFloorWorkOrder(workOrderId, todayStr), listWarehouseOptions(), listFloorWorkers(getDb())]);
    if (!detail) {
      return (
        <div className="flex flex-col items-start gap-4" data-testid="floor-wo-missing">
          <p className="rounded-xl border border-line bg-surface p-6 text-xl text-muted">생산지시를 찾을 수 없습니다.</p>
          <Link href="/floor/production" data-floor-button="" className={floorButtonClass("secondary")}>
            지시 목록
          </Link>
        </div>
      );
    }
    return (
      <FloorWorkOrder
        key={detail.id}
        detail={detail}
        warehouses={warehouses}
        coworkers={workers.filter((w) => w.id !== worker.employeeId)}
        workerName={worker.name}
        nowIso={at.toISOString()}
        requestId={newPadRequestId()}
      />
    );
  }

  const cards = await listFloorWorkOrders(todayStr);
  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold text-ink">생산지시</h1>
      {cards.length === 0 ? (
        <p className="rounded-xl border border-line bg-surface p-6 text-xl text-muted" data-testid="floor-wo-empty">
          지금 작업할 생산지시가 없습니다. 사무실에서 지시를 확정하면 여기에 나옵니다.
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-4" data-testid="floor-wo-list">
          {cards.map((card) => (
            <li key={card.id}>
              <Link
                href={`/floor/production?wo=${card.id}`}
                data-floor-button=""
                data-testid="floor-wo-card"
                className={floorButtonClass("secondary", "h-auto w-full flex-wrap justify-between gap-x-6 gap-y-2 py-4 text-left")}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-2xl">{card.itemName}</span>
                  <span className="block text-base font-normal text-muted">
                    {card.woNo} · 예정일 {card.plannedOn}
                    {card.partnerName ? ` · ${card.partnerName}` : ""}
                    {card.dueOn ? ` · 납기 ${card.dueOn}` : ""}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-3">
                  {card.urgent ? <span className="rounded-lg bg-danger-soft px-3 py-1 text-base text-danger">납기 급함</span> : null}
                  {card.late ? <span className="rounded-lg bg-warning-soft px-3 py-1 text-base text-warning">예정일 지남</span> : null}
                  <span className={card.status === "in_progress" ? "rounded-lg bg-primary-soft px-3 py-1 text-base text-primary" : "rounded-lg bg-subtle px-3 py-1 text-base text-muted"}>
                    {card.status === "in_progress" ? "작업 중" : "시작 전"}
                  </span>
                  <span className="text-2xl tabular-nums">
                    {formatQty(card.goodQty)} / {formatQty(card.plannedQty)} {card.unit}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
