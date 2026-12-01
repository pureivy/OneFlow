"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser, requireFloorWorker } from "@/lib/auth";
import { systemNow } from "@/lib/clock";
import { getDb, withTx } from "@/lib/db";
import { lockFloorWorker, selectFloorWorker } from "./floor-auth";
import {
  FLOOR_PIN_LENGTH,
  FLOOR_PIN_LOCK_MINUTES,
  FLOOR_PIN_MAX_FAILURES,
  floorWorkerPinSchema,
} from "./floor-auth-validators";

/** 작업자 타일 + PIN 확인. 성공하면 이 단말 세션의 작업자가 정해지고 /floor 가 홈으로 바뀐다. */
export async function selectFloorWorkerAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("floor.use");
    const parsed = floorWorkerPinSchema.safeParse(formToObject(formData));
    if (!parsed.success) return { ok: false, error: `작업자를 고르고 PIN ${FLOOR_PIN_LENGTH}자리를 입력해 주세요.` };

    const at = systemNow();
    const result = await withTx((tx) => selectFloorWorker(tx, { actor: user, ...parsed.data, now: at }));
    if (!result.ok) {
      if (result.reason === "locked") {
        return {
          ok: false,
          error: `PIN 을 ${FLOOR_PIN_MAX_FAILURES}번 틀려 잠겼습니다. ${FLOOR_PIN_LOCK_MINUTES}분 뒤에 다시 시도해 주세요.`,
        };
      }
      return {
        ok: false,
        error:
          result.remainingAttempts === null
            ? "PIN 이 맞지 않습니다."
            : `PIN 이 맞지 않습니다. ${result.remainingAttempts}번 더 틀리면 ${FLOOR_PIN_LOCK_MINUTES}분 동안 잠깁니다.`,
      };
    }
    revalidatePath("/floor", "layout");
    return { ok: true };
  });
}

/** 작업자만 잠근다(단말 로그인은 유지). 다른 작업자로 바꿀 때도 이것을 누른다. */
export async function lockFloorWorkerAction(): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("floor.use");
    await lockFloorWorker(getDb(), { sessionId: user.sessionId });
    revalidatePath("/floor", "layout");
    return { ok: true };
  });
}

/**
 * 화면을 실제로 만졌을 때 클라이언트가 부른다. 무조작 만료를 뒤로 밀고 남은 시간을 돌려준다.
 * 이미 잠겼으면 실패를 돌려주고, 클라이언트는 화면을 새로 받아 작업자 선택으로 돌아간다.
 */
export async function touchFloorWorkerAction(): Promise<ActionResult<{ remainingMs: number }>> {
  return runAction(async () => {
    const { worker } = await requireFloorWorker();
    return { ok: true, data: { remainingMs: Math.max(0, worker.expiresAt.getTime() - systemNow().getTime()) } };
  });
}
