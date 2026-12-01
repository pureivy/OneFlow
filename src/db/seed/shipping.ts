import type { Tx } from "@/lib/db";

/**
 * 기본 시드 — 출고·물류(M9 구역). base.ts 의 seedInTx 가 같은 트랜잭션에서 부른다.
 *
 * 출고·명세서·반품은 발주와 재고에서 생기는 문서라 기본 시드에 넣을 기준 자료가 없다. 그래서 지금은 아무 행도 넣지 않는다.
 * M9 가 기준 자료(예: 운송사 기본값을 app_setting 에 두기로 하면 그 값)를 정하면 이 함수에 "찾아서 없을 때만 넣는다" 방식으로 더한다.
 * 시연용 출고는 demo.ts 의 단계가 shipping service 로 만든다.
 */
export async function seedShipping(tx: Tx): Promise<void> {
  void tx;
}
