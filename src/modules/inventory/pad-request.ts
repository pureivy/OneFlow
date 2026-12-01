import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { padRequest } from "@/db/schema";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";

/**
 * 패드 요청 멱등(pad_request).
 *
 * 흐름
 *  1. 서버가 폼을 그릴 때 `newPadRequestId()` 로 번호를 발급해 hidden 필드에 넣는다.
 *  2. 패드 Server Action 은 업무 처리와 **같은 트랜잭션**에서 `withPadRequest(tx, requestId, kind, fn)` 을 부른다.
 *  3. 처음 온 요청이면 행을 선점(INSERT)하고 fn 을 실행해 결과를 저장한다.
 *     같은 번호가 다시 오면(와이파이 재전송, 두 번 누름) fn 을 실행하지 않고 저장된 결과를 돌려준다.
 *
 * 동시에 같은 번호 두 건이 오면 나중 것은 먼저 것의 커밋을 기다렸다가 저장된 결과를 받는다(먼저 것이 롤백하면 자기가 실행한다).
 * fn 이 던지면 트랜잭션 전체가 롤백되어 선점 행도 사라진다. fn 안의 오류를 tx 안에서 삼키지 않는다.
 * 결과는 JSON 으로 저장되므로 Date·Big 같은 값은 문자열로 바꿔 돌려준다.
 */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function newPadRequestId(): string {
  return randomUUID();
}

export type PadRequestOutcome<T> = { result: T; replayed: boolean };

export async function withPadRequest<T>(
  tx: Tx,
  requestId: string,
  kind: string,
  fn: () => Promise<T>,
  meta: { userId?: number | null; actingEmployeeId?: number | null } = {},
): Promise<PadRequestOutcome<T>> {
  if (typeof requestId !== "string" || !UUID_PATTERN.test(requestId)) {
    throw new UserError("요청 번호가 올바르지 않습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.");
  }
  const claimed = await tx
    .insert(padRequest)
    .values({ requestId, kind, userId: meta.userId ?? null, actingEmployeeId: meta.actingEmployeeId ?? null })
    .onConflictDoNothing({ target: padRequest.requestId })
    .returning({ requestId: padRequest.requestId });

  if (claimed.length === 0) {
    const [row] = await tx.select({ kind: padRequest.kind, result: padRequest.result }).from(padRequest).where(eq(padRequest.requestId, requestId)).limit(1);
    if (!row) throw new UserError("요청을 처리하지 못했습니다. 다시 시도해 주세요.");
    if (row.kind !== kind) throw new UserError("이미 다른 작업에 쓰인 요청 번호입니다. 화면을 새로 고친 뒤 다시 시도해 주세요.");
    // 결과는 { value } 로 감싸 저장한다. 감싼 것이 없으면 처리가 끝나지 않은 행이다(같은 트랜잭션에서 채우므로 정상 흐름에서는 없다).
    const stored = row.result as { value: T } | null;
    if (stored === null || typeof stored !== "object" || !("value" in stored)) throw new Error(`pad_request ${requestId} 에 결과가 없습니다.`);
    return { result: stored.value, replayed: true };
  }

  const result = await fn();
  await tx.update(padRequest).set({ result: { value: result ?? null } }).where(eq(padRequest.requestId, requestId));
  return { result, replayed: false };
}
