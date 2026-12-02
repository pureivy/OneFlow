import type { Tx } from "@/lib/db";

/**
 * 근태 마감 확인 훅(M13 에서는 **아무것도 막지 않는다**).
 *
 * 날짜가 걸린 모든 근태·휴가 쓰기(출퇴근·정정·휴가·연차 부여·회사 휴일·근무 형태·근태 설정)는 service 에서 이 함수를 먼저 부른다.
 * M14(급여)가 "그 날짜가 확정된 급여 월에 들어 있으면 UserError 로 거부"로 채운다 — 그때 hr service 를 다시 훑지 않아도 되게
 * 호출 자리를 지금 만들어 둔다. `tests/unit/hr-period-lock.test.ts`가 hr 의 모든 `*-service.ts` 쓰기 함수가 이 함수를 부르는지 고정한다.
 *
 * @param dates 이번 쓰기가 닿는 날짜들("YYYY-MM-DD"). 기간이면 처음과 끝을 넘긴다.
 */
export async function assertAttendanceOpen(tx: Tx, dates: readonly (string | null | undefined)[]): Promise<void> {
  // M14 가 채운다. 인자는 지금 읽지 않는다.
  void tx;
  void dates;
}
