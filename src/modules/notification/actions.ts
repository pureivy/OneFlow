"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { now } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { markAllNotificationsRead, markNotificationRead } from "./service";
import { noInputSchema, notificationIdSchema } from "./validators";

/**
 * 알림 읽음 처리(셸의 알림 종). 사무 전원(dashboard.view)이 자기 알림만 바꾼다 —
 * 대상은 요청 본문이 아니라 세션의 계정으로 좁힌다(service 의 where recipient_user_id = user.id).
 */
export async function markNotificationReadAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("dashboard.view");
    const { id } = notificationIdSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => markNotificationRead(tx, { userId: user.id, id, now: at }));
    revalidatePath("/", "layout");
    return { ok: true };
  });
}

/** 받을 값은 없지만 시그니처는 다른 액션과 같은 (prev, formData) 다. */
export async function markAllNotificationsReadAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("dashboard.view");
    noInputSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => markAllNotificationsRead(tx, { userId: user.id, now: at }));
    revalidatePath("/", "layout");
    return { ok: true, message: "모두 읽음으로 표시했습니다." };
  });
}
