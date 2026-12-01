import type { MoveType } from "@/db/schema";
import type { DbOrTx } from "@/lib/db";

/**
 * "다른 미확정 출고에 잡힌 수량"을 읽는 훅.
 *
 * 출고 할당(shipment_pick)은 M9 에서 생긴다. 그때까지 기본 구현은 0 을 돌려준다.
 * M9 는 `setReservationReader(…)` 로 실제 구현(미확정 출고의 할당 − 스캔 실적)을 한 번 등록한다.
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

let registered: ReservationReader = noReservations;

/** 앱 전역 훅을 등록한다(M9 의 shipping 모듈이 부른다). null 이면 기본값(0)으로 되돌린다. */
export function setReservationReader(reader: ReservationReader | null): void {
  registered = reader ?? noReservations;
}

export function currentReservationReader(): ReservationReader {
  return registered;
}
