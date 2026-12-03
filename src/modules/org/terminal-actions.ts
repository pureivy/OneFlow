"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { now } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { checkbox, codeText, requiredId, requiredText } from "@/modules/master/validators";
import type { IssuedPassword } from "./actions";
import { generateInitialPassword } from "./service";
import { createTerminal, resetTerminalPassword, revokeTerminalSessions, setTerminalActive } from "./terminal-service";

/** 현장 단말 계정 관리(user.manage = 대표·시스템 관리자). 화면은 /settings 의 "현장 단말 계정" 카드. */
const terminalSchema = z.object({ userId: requiredId("현장 단말 계정을 찾을 수 없습니다.") });
const terminalActiveSchema = terminalSchema.extend({ isActive: checkbox });

const createTerminalSchema = z.object({
  loginId: codeText("로그인 ID 를 입력해 주세요."),
  displayName: requiredText(50, "단말 이름을 입력해 주세요."),
});

export async function createTerminalAction(_prev: ActionResult<IssuedPassword> | null, formData: FormData): Promise<ActionResult<IssuedPassword>> {
  return runAction<IssuedPassword>(async () => {
    const user = await requireActionUser("user.manage");
    const input = createTerminalSchema.parse(formToObject(formData));
    const at = await now();
    const initialPassword = generateInitialPassword();
    const { loginId } = await withTx((tx) => createTerminal(tx, { actor: user, input, password: initialPassword, now: at }));
    revalidatePath("/settings");
    return { ok: true, message: "현장 단말 계정을 만들었습니다.", data: { loginId, initialPassword } };
  });
}

export async function setTerminalActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("user.manage");
    const input = terminalActiveSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => setTerminalActive(tx, { actor: user, ...input, now: at }));
    revalidatePath("/settings");
    return { ok: true, message: input.isActive ? `${result.loginId} 을(를) 다시 사용합니다.` : `${result.loginId} 을(를) 사용 중지하고 로그인된 단말을 끊었습니다.` };
  });
}

export async function revokeTerminalSessionsAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("user.manage");
    const input = terminalSchema.parse(formToObject(formData));
    const result = await withTx((tx) => revokeTerminalSessions(tx, { actor: user, userId: input.userId }));
    revalidatePath("/settings");
    return { ok: true, message: `${result.loginId} 의 로그인 ${result.revoked}건을 끊었습니다.` };
  });
}

export async function resetTerminalPasswordAction(_prev: ActionResult<IssuedPassword> | null, formData: FormData): Promise<ActionResult<IssuedPassword>> {
  return runAction<IssuedPassword>(async () => {
    const user = await requireActionUser("user.manage");
    const input = terminalSchema.parse(formToObject(formData));
    const at = await now();
    const initialPassword = generateInitialPassword();
    const { loginId } = await withTx((tx) => resetTerminalPassword(tx, { actor: user, userId: input.userId, password: initialPassword, now: at }));
    revalidatePath("/settings");
    return { ok: true, message: "비밀번호를 재설정했습니다.", data: { loginId, initialPassword } };
  });
}
