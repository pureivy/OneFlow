import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { floorButtonClass } from "@/components/ui/floor-button";
import { requireFloorWorkerPage } from "@/lib/auth";
import { can } from "@/lib/authz";
import { today } from "@/lib/clock";
import { formatQty } from "@/lib/decimal";
import { newPadRequestId } from "@/modules/inventory/pad-request";
import { FloorShip } from "@/modules/shipping/components/floor-ship";
import { SHIPMENT_KIND_LABELS, SHIPMENT_STATUS_LABELS } from "@/modules/shipping/labels";
import { getShipment, listShipments } from "@/modules/shipping/ship-queries";

export const metadata: Metadata = { title: "출고" };

/** 패드 출고: 오늘까지의 출고계획 카드 → (`?id=`) LOT 스캔 + 키패드 수량 → 출고 확정. */
export default async function FloorShipPage({ searchParams }: PageProps<"/floor/ship">) {
  const { user } = await requireFloorWorkerPage();
  if (!can(user, "shipment.scan")) {
    return <p className="rounded-xl border border-line bg-surface p-6 text-xl text-muted">이 단말에서는 출고를 처리할 수 없습니다.</p>;
  }
  const { id } = await searchParams;
  const shipmentId = typeof id === "string" && /^\d{1,9}$/.test(id) ? Number(id) : null;
  const todayStr = await today();

  if (shipmentId !== null) {
    const detail = await getShipment(shipmentId, todayStr, { includeAmount: false });
    if (!detail || detail.status === "cancelled") {
      return (
        <div className="flex flex-col items-start gap-4" data-testid="ship-missing">
          <p className="rounded-xl border border-line bg-surface p-6 text-xl text-muted">출고를 찾을 수 없거나 취소된 출고입니다.</p>
          <Link href="/floor/ship" data-floor-button="" className={floorButtonClass("secondary")}>출고 목록</Link>
        </div>
      );
    }
    return <FloorShip key={detail.id} shipment={detail} requestId={newPadRequestId()} />;
  }

  const cards = await listShipments({ view: "open", plannedUntil: todayStr }, todayStr, { includeAmount: false });
  return (
    <>
      <h1 className="mb-4 text-2xl font-semibold text-ink">오늘 출고</h1>
      {cards.length === 0 ? (
        <p className="rounded-xl border border-line bg-surface p-6 text-xl text-muted" data-testid="ship-empty">오늘 내보낼 출고계획이 없습니다. 사무실에서 출고계획을 만들면 여기에 나옵니다.</p>
      ) : (
        <ul className="grid grid-cols-1 gap-4 lg:grid-cols-2" data-testid="ship-cards">
          {cards.map((s) => (
            <li key={s.id}>
              <Link href={`/floor/ship?id=${s.id}`} data-floor-button="" data-testid="ship-card" className={floorButtonClass("secondary", "h-auto w-full flex-col items-stretch gap-2 py-4 text-left")}>
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 break-words text-2xl">{s.partnerName}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    {s.overdue ? <Badge tone="danger" className="text-base">예정일 지남</Badge> : null}
                    {s.kind !== "normal" ? <Badge tone="warning" className="text-base">{SHIPMENT_KIND_LABELS[s.kind]}</Badge> : null}
                    <Badge tone={s.status === "picking" ? "primary" : "neutral"} className="text-base">{SHIPMENT_STATUS_LABELS[s.status]}</Badge>
                  </span>
                </span>
                <span className="text-lg font-normal text-muted tabular-nums">{s.shipmentNo} · 예정 {s.plannedOn}</span>
                {s.lines.map((l) => (
                  <span key={l.id} className="flex flex-wrap justify-between gap-x-4 text-lg font-normal">
                    <span className="min-w-0 break-words">{l.itemName}</span>
                    <span className="tabular-nums">{formatQty(l.picked)} / {formatQty(l.plannedQty)} {l.unit}</span>
                  </span>
                ))}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
