import { eq } from "drizzle-orm";
import { appUser, employee, type Role } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { createSession, deleteUserSessions, hashSecret, verifySecret } from "@/lib/auth-core";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { PASSWORD_MIN_LENGTH } from "./validators";

export const MAX_LOGIN_FAILURES = 5;
export const LOGIN_LOCK_MINUTES = 5;

/** 없는 ID 로 시도해도 응답 시간이 비슷하도록 대조하는 가짜 해시(어떤 비밀번호와도 일치하지 않는다) */
const DUMMY_HASH = `scrypt$16384$8$1$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(64).toString("base64")}`;

export type LoginResult =
  | { ok: true; userId: number; role: Role; mustChangePassword: boolean; token: string; expiresAt: Date }
  | { ok: false; reason: "invalid" | "locked" };

/**
 * 사번(로그인 ID) + 비밀번호 로그인.
 * 실패 횟수를 기록해야 하므로 실패해도 던지지 않고 결과를 돌려준다(트랜잭션 커밋).
 * 비활성 계정·퇴사자는 "invalid" 로 응답해 계정 존재 여부를 드러내지 않는다.
 * "locked" 는 내부 구분(테스트·기록용)이다. 화면에는 "invalid" 와 같은 문구를 보여 준다(loginAction):
 * 없는 사번은 잠기지 않으므로, 잠금 문구를 따로 보여 주면 그 사번이 있다는 것을 알려 주게 된다.
 */
export async function login(tx: Tx, input: { loginId: string; password: string; now: Date }): Promise<LoginResult> {
  const rows = await tx
    .select({
      id: appUser.id,
      passwordHash: appUser.passwordHash,
      role: appUser.role,
      isActive: appUser.isActive,
      mustChangePassword: appUser.mustChangePassword,
      failedLoginCount: appUser.failedLoginCount,
      lockedUntil: appUser.lockedUntil,
      employeeStatus: employee.status,
    })
    .from(appUser)
    .leftJoin(employee, eq(appUser.employeeId, employee.id))
    .where(eq(appUser.loginId, input.loginId))
    .for("update", { of: appUser })
    .limit(1);
  const user = rows[0];

  if (!user) {
    await verifySecret(input.password, DUMMY_HASH);
    return { ok: false, reason: "invalid" };
  }
  if (user.lockedUntil && user.lockedUntil.getTime() > input.now.getTime()) {
    // 잠긴 동안에도 같은 해시 계산을 해서, 응답 시간으로 계정이 있는지(잠겼는지) 가려낼 수 없게 한다.
    await verifySecret(input.password, DUMMY_HASH);
    return { ok: false, reason: "locked" };
  }

  const passwordOk = await verifySecret(input.password, user.passwordHash);
  if (!passwordOk) {
    const failures = user.failedLoginCount + 1;
    const lock = failures >= MAX_LOGIN_FAILURES;
    await tx
      .update(appUser)
      .set({
        failedLoginCount: lock ? 0 : failures,
        lockedUntil: lock ? new Date(input.now.getTime() + LOGIN_LOCK_MINUTES * 60_000) : null,
      })
      .where(eq(appUser.id, user.id));
    return { ok: false, reason: lock ? "locked" : "invalid" };
  }
  if (!user.isActive || user.employeeStatus === "resigned") {
    return { ok: false, reason: "invalid" };
  }

  await tx
    .update(appUser)
    .set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: input.now })
    .where(eq(appUser.id, user.id));
  const { token, expiresAt } = await createSession(tx, { userId: user.id, role: user.role, now: input.now });
  await writeAudit(tx, { actor: { id: user.id }, action: "login", entityTable: "app_user", entityId: user.id });
  return { ok: true, userId: user.id, role: user.role, mustChangePassword: user.mustChangePassword, token, expiresAt };
}

/**
 * 본인 비밀번호 변경. 성공하면 must_change_password 를 끄고 이 세션을 뺀 나머지 세션을 지운다.
 */
export async function changePassword(
  tx: Tx,
  input: { userId: number; sessionId: number; currentPassword: string; newPassword: string; now: Date },
): Promise<void> {
  if (input.newPassword.length < PASSWORD_MIN_LENGTH) {
    throw new UserError(`새 비밀번호는 ${PASSWORD_MIN_LENGTH}자 이상이어야 합니다.`);
  }
  const rows = await tx
    .select({ id: appUser.id, passwordHash: appUser.passwordHash })
    .from(appUser)
    .where(eq(appUser.id, input.userId))
    .for("update")
    .limit(1);
  const user = rows[0];
  if (!user) throw new UserError("계정을 찾을 수 없습니다.");
  if (!(await verifySecret(input.currentPassword, user.passwordHash))) {
    throw new UserError("현재 비밀번호가 맞지 않습니다.");
  }
  if (input.newPassword === input.currentPassword) {
    throw new UserError("현재 비밀번호와 다른 비밀번호를 입력해 주세요.");
  }
  await tx
    .update(appUser)
    .set({ passwordHash: await hashSecret(input.newPassword), mustChangePassword: false, updatedAt: input.now })
    .where(eq(appUser.id, user.id));
  await deleteUserSessions(tx, user.id, input.sessionId);
  await writeAudit(tx, { actor: { id: user.id }, action: "password", entityTable: "app_user", entityId: user.id });
}
