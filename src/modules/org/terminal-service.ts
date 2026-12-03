import { and, asc, eq, sql } from "drizzle-orm";
import { appUser, employee, session } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { deleteUserSessions, hashSecret } from "@/lib/auth-core";
import { getDb, type DbOrTx, type Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";

/**
 * 현장 단말 계정(role = floor, 직원 없음) 관리 — user.manage(대표·시스템 관리자) 전용.
 * 태블릿을 잃어버렸을 때 화면에서 할 수 있는 세 가지: 사용 중지(로그인 차단 + 세션 삭제), 세션 모두 끊기, 비밀번호 재설정.
 * 사무 계정을 다루는 `org/service.ts` 의 updateAccount·resetPassword 는 단말 계정을 거부하고, 여기 함수들은 단말 계정만 받는다.
 * 새 단말 계정은 `createTerminal`로 만든다(로그인 ID 는 직원 사번과 겹치지 않게 사람이 정한다).
 */
type Actor = { id: number };

const TERMINAL_COLUMNS = { id: appUser.id, loginId: appUser.loginId, displayName: appUser.displayName, isActive: appUser.isActive, mustChangePassword: appUser.mustChangePassword };

export type TerminalRow = { id: number; loginId: string; displayName: string | null; isActive: boolean; mustChangePassword: boolean; sessions: number; lastLoginAt: Date | null };

/** 단말 계정 목록과 살아 있는 세션 수(만료 판정은 실제 시각 `at` — 세션 만료는 업무 시계를 따르지 않는다). */
export async function listTerminals(at: Date, db: DbOrTx = getDb()): Promise<TerminalRow[]> {
  return db
    .select({
      ...TERMINAL_COLUMNS,
      sessions: sql<number>`(select count(*)::int from "session" s where s.user_id = "app_user"."id" and s.expires_at > ${at.toISOString()}::timestamptz)`,
      lastLoginAt: appUser.lastLoginAt,
    })
    .from(appUser)
    .where(eq(appUser.role, "floor"))
    .orderBy(asc(appUser.loginId));
}

/**
 * 새 현장 단말 계정. role = floor, 직원 없음, 첫 로그인 때 비밀번호 변경. 비밀번호는 호출하는 쪽이 만든 임시 비밀번호다.
 * 로그인 ID 는 다른 계정의 로그인 ID 뿐 아니라 직원 사번과도 겹치면 안 된다(사무 계정의 로그인 ID = 사번이라, 그 직원에게 계정을 발급할 수 없게 된다).
 */
export async function createTerminal(
  tx: Tx,
  args: { actor: Actor; input: { loginId: string; displayName: string }; password: string; now: Date },
): Promise<{ userId: number; loginId: string }> {
  const { actor, input, password, now } = args;
  if (password.length < 8) throw new UserError("비밀번호는 8자 이상이어야 합니다.");
  const taken = await tx.select({ id: appUser.id }).from(appUser).where(eq(appUser.loginId, input.loginId)).limit(1);
  if (taken.length > 0) throw new UserError(`로그인 ID ${input.loginId}는 다른 계정이 이미 쓰고 있습니다.`);
  const sameNo = await tx.select({ id: employee.id }).from(employee).where(eq(employee.employeeNo, input.loginId)).limit(1);
  if (sameNo.length > 0) throw new UserError(`${input.loginId}는 직원 사번이라 단말 로그인 ID 로 쓸 수 없습니다.`);
  const [created] = await tx
    .insert(appUser)
    .values({
      loginId: input.loginId,
      displayName: input.displayName,
      employeeId: null,
      passwordHash: await hashSecret(password),
      role: "floor",
      isAdmin: false,
      isActive: true,
      mustChangePassword: true,
      createdAt: now,
      updatedAt: now,
    })
    .returning(TERMINAL_COLUMNS);
  await writeAudit(tx, { actor, action: "create", entityTable: "app_user", entityId: created.id, after: { ...created, role: "floor" }, reason: "현장 단말 계정 만들기" });
  return { userId: created.id, loginId: created.loginId };
}

async function lockTerminal(tx: Tx, userId: number) {
  const [target] = await tx.select(TERMINAL_COLUMNS).from(appUser).where(and(eq(appUser.id, userId), eq(appUser.role, "floor"))).for("update").limit(1);
  if (!target) throw new UserError("현장 단말 계정을 찾을 수 없습니다.");
  return target;
}

/** 사용 중지·재사용. 중지하면 그 계정의 세션을 모두 지워 로그인돼 있던 태블릿이 바로 끊긴다. */
export async function setTerminalActive(tx: Tx, args: { actor: Actor; userId: number; isActive: boolean; now: Date }): Promise<{ loginId: string; changed: boolean }> {
  const { actor, userId, isActive, now } = args;
  const before = await lockTerminal(tx, userId);
  if (before.isActive === isActive) return { loginId: before.loginId, changed: false };
  await tx.update(appUser).set({ isActive, failedLoginCount: 0, lockedUntil: null, updatedAt: now }).where(eq(appUser.id, userId));
  if (!isActive) await deleteUserSessions(tx, userId);
  await writeAudit(tx, { actor, action: "update", entityTable: "app_user", entityId: userId, before, after: { ...before, isActive }, reason: isActive ? "현장 단말 다시 사용" : "현장 단말 사용 중지" });
  return { loginId: before.loginId, changed: true };
}

/** 세션 모두 끊기: 이 계정으로 로그인돼 있는 모든 태블릿이 다음 요청에서 로그인 화면으로 간다. */
export async function revokeTerminalSessions(tx: Tx, args: { actor: Actor; userId: number }): Promise<{ loginId: string; revoked: number }> {
  const before = await lockTerminal(tx, args.userId);
  const rows = await tx.select({ id: session.id }).from(session).where(eq(session.userId, args.userId));
  await deleteUserSessions(tx, args.userId);
  await writeAudit(tx, { actor: args.actor, action: "session_revoke", entityTable: "app_user", entityId: args.userId, before: { sessions: rows.length }, after: { sessions: 0 }, reason: "현장 단말 세션 모두 끊기" });
  return { loginId: before.loginId, revoked: rows.length };
}

/** 비밀번호 재설정: 임시 비밀번호로 바꾸고 세션을 모두 지운다. 다음 로그인 때 비밀번호 변경을 거친다. */
export async function resetTerminalPassword(tx: Tx, args: { actor: Actor; userId: number; password: string; now: Date }): Promise<{ loginId: string }> {
  const { actor, userId, password, now } = args;
  if (password.length < 8) throw new UserError("비밀번호는 8자 이상이어야 합니다.");
  const before = await lockTerminal(tx, userId);
  await tx
    .update(appUser)
    .set({ passwordHash: await hashSecret(password), mustChangePassword: true, failedLoginCount: 0, lockedUntil: null, updatedAt: now })
    .where(eq(appUser.id, userId));
  await deleteUserSessions(tx, userId);
  await writeAudit(tx, { actor, action: "password_reset", entityTable: "app_user", entityId: userId, before, after: { ...before, mustChangePassword: true } });
  return { loginId: before.loginId };
}
