"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { clearSessionCookie, readSessionToken, requireUser, setSessionCookie } from "@/lib/auth";
import { deleteSessionByToken } from "@/lib/auth-core";
import { can, ForbiddenError, homePathFor } from "@/lib/authz";
import { systemNow } from "@/lib/clock";
import { getDb, withTx } from "@/lib/db";
import { changePassword, login, LOGIN_LOCK_MINUTES, MAX_LOGIN_FAILURES } from "./service";
import { changePasswordSchema, loginSchema } from "./validators";

const LOGIN_FAILED_MESSAGE = `사번 또는 비밀번호가 맞지 않습니다. ${MAX_LOGIN_FAILURES}번 틀리면 ${LOGIN_LOCK_MINUTES}분 동안 로그인할 수 없습니다.`;

/*
 * 이 파일의 세 액션은 "첫 줄 requireActionUser(권한)" 규약의 예외다.
 * - loginAction: 로그인 전이라 사용자가 없다.
 * - logoutAction: 누구나(만료된 쿠키로도) 부를 수 있고 자기 세션만 지운다.
 * - changePasswordAction: 비밀번호 변경 대상(must_change_password)도 통과해야 해서
 *   requireUser({ allowPasswordChange: true }) 뒤에 settings.password 를 직접 검사한다.
 */

export async function loginAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const parsed = loginSchema.safeParse(formToObject(formData));
    if (!parsed.success) return { ok: false, error: "사번과 비밀번호를 입력해 주세요." };

    // 세션 만료·쿠키 만료·잠금은 실제 시각으로 계산한다(업무 시계와 분리).
    const at = systemNow();
    const result = await withTx((tx) => login(tx, { ...parsed.data, now: at }));
    // 잠금과 불일치를 같은 문구로 알린다(잠금 문구가 따로 있으면 그 사번의 계정이 있다는 것이 드러난다).
    if (!result.ok) return { ok: false, error: LOGIN_FAILED_MESSAGE };
    await setSessionCookie(result.token, result.expiresAt);
    redirect(result.mustChangePassword ? "/change-password" : homePathFor(result.role));
  });
}

export async function logoutAction(): Promise<void> {
  await deleteSessionByToken(getDb(), await readSessionToken());
  await clearSessionCookie();
  redirect("/login");
}

/** 본인 비밀번호 변경. /change-password(강제 변경)와 /settings 가 함께 쓴다. */
export async function changePasswordAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireUser({ allowPasswordChange: true });
    if (!can(user, "settings.password")) throw new ForbiddenError();
    const forced = user.mustChangePassword;
    const parsed = changePasswordSchema.parse(formToObject(formData));
    const at = systemNow();
    await withTx((tx) =>
      changePassword(tx, {
        userId: user.id,
        sessionId: user.sessionId,
        currentPassword: parsed.currentPassword,
        newPassword: parsed.newPassword,
        now: at,
      }),
    );
    // 계정 상태가 바뀌었으므로 클라이언트 라우터가 가진 이전 화면을 모두 버리게 한다.
    revalidatePath("/", "layout");
    if (forced) redirect(homePathFor(user.role));
    return { ok: true, message: "비밀번호를 바꿨습니다." };
  });
}
