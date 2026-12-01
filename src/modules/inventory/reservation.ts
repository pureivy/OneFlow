import { and, eq, inArray, sql } from "drizzle-orm";
import { shipment, shipmentLine, shipmentPick, type MoveType } from "@/db/schema";
import type { DbOrTx } from "@/lib/db";

/**
 * "다른 미확정 출고에 잡힌 수량"을 읽는 훅.
 *
 * 기본 구현(`shipmentReservations`)은 미확정(planned·picking) 출고의 `shipment_pick` 을 읽는다(M9).
 * 등록 호출에 기대지 않도록 기본값 자체가 실제 조회다(재고 화면·생산 투입처럼 출고 모듈을 import 하지 않는 경로도 같은 값을 본다).
 * 이 파일은 스키마만 import 한다(재고·출고 모듈을 끌어오지 않는다).
 *
 * 잡힌 수량 = Σ greatest(allocated_qty, picked_qty). 정본 문구는 "할당 − 스캔 실적"이지만, 스캔한 수량도 출고 확정 전에는
 * 원장에 그대로 남아 있으므로 함께 잡아야 한다(빼면 스캔까지 끝난 재고를 다른 출고·이동이 가져갈 수 있다).
 * 할당보다 많이 스캔한 행(할당하지 않은 LOT 을 스캔)은 스캔 수량만큼 잡힌다.
 *
 * 계약
 * - 단위는 (LOT, 창고)다. `allocateFefo` 가 내놓는 할당 줄과 같은 단위다.
 * - `excludeRefs` 는 지금 기록하려는 이동의 원천 문서 줄들이다. 그 문서 자신의 할당은 빼고 답해야 한다
 *   (자기 피킹의 출고는 자기 할당을 쓰는 것이므로 막히면 안 된다).
 * - 음수가 아닌 수량 문자열을 돌려준다.
 * - postMovement 는 품목 행을 잠근 뒤에 이 함수를 부른다. 할당을 만드는 쪽(M9)도 같은 품목 잠금(`lockItems`) 아래에서
 *   할당을 써야 경쟁이 없다.
 */
export type ReservationKey = {
  itemId: number;
  lotId: number;
  warehouseId: number;
  excludeRefs: { moveType: MoveType; table: string; id: number }[];
};
export type ReservationReader = (db: DbOrTx, key: ReservationKey) => Promise<string>;

export const noReservations: ReservationReader = async () => "0";

/**
 * 미확정 출고가 이 (LOT, 창고)에 잡아 둔 수량. `excludeRefs` 의 shipment_pick 이 속한 출고는 통째로 뺀다
 * (자기 출고의 다른 줄·다른 pick 행이 자기 이동을 막지 않게).
 */
export const shipmentReservations: ReservationReader = async (db, key) => {
  const ownPickIds = key.excludeRefs.filter((r) => r.table === "shipment_pick").map((r) => r.id);
  let ownShipmentIds: number[] = [];
  if (ownPickIds.length > 0) {
    const own = await db
      .selectDistinct({ shipmentId: shipmentLine.shipmentId })
      .from(shipmentPick)
      .innerJoin(shipmentLine, eq(shipmentLine.id, shipmentPick.shipmentLineId))
      .where(inArray(shipmentPick.id, ownPickIds));
    ownShipmentIds = own.map((r) => r.shipmentId);
  }
  const [row] = await db
    .select({ qty: sql<string>`coalesce(sum(greatest(${shipmentPick.allocatedQty}, ${shipmentPick.pickedQty})), 0)::numeric(14,3)::text` })
    .from(shipmentPick)
    .innerJoin(shipmentLine, eq(shipmentLine.id, shipmentPick.shipmentLineId))
    .innerJoin(shipment, eq(shipment.id, shipmentLine.shipmentId))
    .where(
      and(
        eq(shipmentPick.lotId, key.lotId),
        eq(shipmentPick.warehouseId, key.warehouseId),
        inArray(shipment.status, ["planned", "picking"]),
        ownShipmentIds.length > 0 ? sql`${shipment.id} not in (${sql.join(ownShipmentIds.map((id) => sql`${id}`), sql`, `)})` : undefined,
      ),
    );
  return row?.qty ?? "0";
};

/** 자기 출고(shipmentId)를 빼고 읽는 reader. 출고 service 가 pick 행이 아직 없는 LOT 을 검사할 때 쓴다. */
export function shipmentReservationsExcluding(shipmentId: number): ReservationReader {
  return async (db, key) => {
    const [row] = await db
      .select({ qty: sql<string>`coalesce(sum(greatest(${shipmentPick.allocatedQty}, ${shipmentPick.pickedQty})), 0)::numeric(14,3)::text` })
      .from(shipmentPick)
      .innerJoin(shipmentLine, eq(shipmentLine.id, shipmentPick.shipmentLineId))
      .innerJoin(shipment, eq(shipment.id, shipmentLine.shipmentId))
      .where(and(eq(shipmentPick.lotId, key.lotId), eq(shipmentPick.warehouseId, key.warehouseId), inArray(shipment.status, ["planned", "picking"]), sql`${shipment.id} <> ${shipmentId}`));
    return row?.qty ?? "0";
  };
}

/**
 * 이 (LOT, 창고)를 잡고 있는 미확정 출고의 번호(오류 문구용). `excludeRefs` 의 자기 출고는 뺀다.
 * 보류·만료된 LOT 의 할당도 그대로 잡힌 수량이다(스캔·확정이 거부하므로 나가지는 않는다). 폐기·조정이 막혔을 때
 * 어느 출고를 "다시 할당"하거나 취소해야 하는지 알려 주려고 번호를 읽는다.
 */
export async function listReservingShipmentNos(db: DbOrTx, key: ReservationKey): Promise<string[]> {
  const ownPickIds = key.excludeRefs.filter((r) => r.table === "shipment_pick").map((r) => r.id);
  const rows = await db
    .selectDistinct({ shipmentNo: shipment.shipmentNo })
    .from(shipmentPick)
    .innerJoin(shipmentLine, eq(shipmentLine.id, shipmentPick.shipmentLineId))
    .innerJoin(shipment, eq(shipment.id, shipmentLine.shipmentId))
    .where(
      and(
        eq(shipmentPick.lotId, key.lotId),
        eq(shipmentPick.warehouseId, key.warehouseId),
        inArray(shipment.status, ["planned", "picking"]),
        sql`greatest(${shipmentPick.allocatedQty}, ${shipmentPick.pickedQty}) > 0`,
        ownPickIds.length > 0
          ? sql`${shipment.id} not in (select sl.shipment_id from shipment_pick sp join shipment_line sl on sl.id = sp.shipment_line_id where sp.id in (${sql.join(ownPickIds.map((id) => sql`${id}`), sql`, `)}))`
          : undefined,
      ),
    )
    .orderBy(shipment.shipmentNo);
  return rows.map((r) => r.shipmentNo);
}

let registered: ReservationReader = shipmentReservations;

/** 테스트용: 전역 reader 를 바꾼다. null 이면 기본값(출고 할당 조회)으로 되돌린다. */
export function setReservationReader(reader: ReservationReader | null): void {
  registered = reader ?? shipmentReservations;
}

export function currentReservationReader(): ReservationReader {
  return registered;
}
