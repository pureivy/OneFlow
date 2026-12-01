import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { shipment, shipmentLine, shipmentPick } from "@/db/schema";
import { toQty } from "@/lib/decimal";
import { getDb, type DbOrTx } from "@/lib/db";

/**
 * 출고 조회. 출고 화면·service 는 M9 가 만든다. 여기에는 발주(M5)가 먼저 필요로 하는 "발주 줄별 출고 수량"만 있다.
 * 수량은 저장하지 않고 shipment·shipment_line·shipment_pick 에서 매번 센다.
 */

/**
 * 발주 줄 하나의 출고 진행.
 * - shipped: 확정(confirmed)된 출고에서 스캔으로 나간 수량(Σ picked_qty). 부분출고는 계획이 아니라 실제 나간 수량만 센다.
 * - openPlanned: 미확정(planned·picking) 출고의 계획 수량(Σ planned_qty). 취소된 출고는 세지 않는다.
 * - 감량 하한·과출고 검사는 둘의 합(shipped + openPlanned)을 쓴다.
 * - hasPlanned / hasPicking / hasConfirmed: 그 상태의 출고가 이 줄에 걸려 있는가(발주 취소 차단 판정용).
 */
export type LineShipment = {
  shipped: string;
  openPlanned: string;
  hasPlanned: boolean;
  hasPicking: boolean;
  hasConfirmed: boolean;
};

export const NO_SHIPMENT: LineShipment = { shipped: toQty(0), openPlanned: toQty(0), hasPlanned: false, hasPicking: false, hasConfirmed: false };

/** 발주 줄 id → 출고 진행. 출고가 하나도 없는 줄도 0 으로 채워 돌려준다. */
export async function getShippedAndPlanned(lineIds: readonly number[], db: DbOrTx = getDb()): Promise<Map<number, LineShipment>> {
  const out = new Map<number, LineShipment>(lineIds.map((id) => [id, { ...NO_SHIPMENT }]));
  if (lineIds.length === 0) return out;

  // 출고 줄 1행 = (출고, 발주 줄). 스캔 실적은 줄마다 먼저 합쳐서 붙인다(줄의 계획 수량이 pick 행 수만큼 불어나지 않게).
  const picked = db
    .select({
      shipmentLineId: shipmentPick.shipmentLineId,
      pickedQty: sql<string>`sum(${shipmentPick.pickedQty})`.as("picked_qty"),
    })
    .from(shipmentPick)
    .groupBy(shipmentPick.shipmentLineId)
    .as("picked");

  const rows = await db
    .select({
      lineId: shipmentLine.salesOrderLineId,
      shipped: sql<string>`coalesce(sum(case when ${shipment.status} = 'confirmed' then coalesce(${picked.pickedQty}, 0) else 0 end), 0)::numeric(14,3)::text`,
      openPlanned: sql<string>`coalesce(sum(case when ${shipment.status} in ('planned','picking') then ${shipmentLine.plannedQty} else 0 end), 0)::numeric(14,3)::text`,
      hasPlanned: sql<boolean>`bool_or(${shipment.status} = 'planned')`,
      hasPicking: sql<boolean>`bool_or(${shipment.status} = 'picking')`,
      hasConfirmed: sql<boolean>`bool_or(${shipment.status} = 'confirmed')`,
    })
    .from(shipmentLine)
    .innerJoin(shipment, eq(shipment.id, shipmentLine.shipmentId))
    .leftJoin(picked, eq(picked.shipmentLineId, shipmentLine.id))
    .where(and(inArray(shipmentLine.salesOrderLineId, [...lineIds]), ne(shipment.status, "cancelled")))
    .groupBy(shipmentLine.salesOrderLineId);

  for (const r of rows) {
    if (r.lineId === null) continue;
    out.set(r.lineId, { shipped: r.shipped, openPlanned: r.openPlanned, hasPlanned: r.hasPlanned, hasPicking: r.hasPicking, hasConfirmed: r.hasConfirmed });
  }
  return out;
}

/**
 * 품목별 "발주 없는 미확정 출고"(교환·샘플, planned·picking)의 계획 수량 합계.
 * 발주 출고는 발주 잔량에 이미 들어 있지만 교환·샘플 출고는 발주 줄이 없어, 필요수량 계산(`getOrderDemand`)이 이 수량만큼
 * 가용재고를 덜어 내야 화면 숫자와 실제로 잡을 수 있는 재고가 맞는다(리뷰 D1).
 * 스캔한 수량도 확정 전에는 원장(= 가용재고)에 그대로 남아 있으므로 (계획 − 스캔)이 아니라 계획 수량 전체를 센다.
 * 해당 출고가 없는 품목은 Map 에 넣지 않는다.
 */
export async function getOpenNonOrderPlannedQty(itemIds: readonly number[], db: DbOrTx = getDb()): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (itemIds.length === 0) return out;
  const rows = await db
    .select({ itemId: shipmentLine.itemId, qty: sql<string>`sum(${shipmentLine.plannedQty})::numeric(14,3)::text` })
    .from(shipmentLine)
    .innerJoin(shipment, eq(shipment.id, shipmentLine.shipmentId))
    .where(and(inArray(shipmentLine.itemId, [...itemIds]), isNull(shipmentLine.salesOrderLineId), inArray(shipment.status, ["planned", "picking"])))
    .groupBy(shipmentLine.itemId);
  for (const r of rows) out.set(r.itemId, r.qty);
  return out;
}
