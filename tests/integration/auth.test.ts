import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { appUser, auditLog, employee, session } from "@/db/schema";
import {
  createSession,
  deleteExpiredSessions,
  deleteSessionByToken,
  deleteUserSessions,
  FLOOR_SESSION_DAYS,
  getSessionUser,
  hashSecret,
  hashToken,
  OFFICE_SESSION_DAYS,
  verifySecret,
} from "@/lib/auth-core";
import { can } from "@/lib/authz";
import { changePassword, login, MAX_LOGIN_FAILURES } from "@/modules/auth/service";
import { createTestUser, resetData, testDb, TEST_PASSWORD } from "../helpers/db";

const NOW = new Date("2026-12-01T00:00:00Z");
const DAY = 86_400_000;

beforeEach(async () => {
  await resetData();
});

describe("비밀번호 해시", () => {
  it("scrypt 로 해시하고 검증한다", async () => {
    const hash = await hashSecret("correct horse");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(hash).not.toContain("correct horse");
    expect(await verifySecret("correct horse", hash)).toBe(true);
    expect(await verifySecret("wrong horse", hash)).toBe(false);
    expect(await hashSecret("correct horse")).not.toBe(hash);
  });

  it("형식이 깨진 해시와 빈 값은 불일치로 처리한다", async () => {
    expect(await verifySecret("x", null)).toBe(false);
    expect(await verifySecret("x", "")).toBe(false);
    expect(await verifySecret("x", "plain-text")).toBe(false);
    expect(await verifySecret("x", "scrypt$1$1$1$AAAA$AAAA")).toBe(false);
  });
});

describe("세션", () => {
  it("만들고 조회하면 사용자·부서·권한 정보를 돌려준다", async () => {
    const db = testDb();
    const { userId, loginId, employeeId, departmentId } = await createTestUser({ role: "manager", departmentFunction: "sales" });
    const { token, expiresAt } = await createSession(db, { userId, role: "manager", now: NOW });

    expect(expiresAt.getTime()).toBe(NOW.getTime() + OFFICE_SESSION_DAYS * DAY);
    const user = await getSessionUser(db, token, NOW);
    expect(user).toMatchObject({
      id: userId,
      loginId,
      role: "manager",
      isAdmin: false,
      employeeId,
      departmentId,
      departmentFunction: "sales",
      mustChangePassword: false,
      actingEmployeeId: null,
    });
    expect(can(user, "view_amount")).toBe(true);
  });

  it("DB 에는 토큰 원문이 아니라 해시만 저장한다", async () => {
    const db = testDb();
    const { userId } = await createTestUser();
    const { token } = await createSession(db, { userId, role: "staff", now: NOW });
    const rows = await db.select().from(session);
    expect(rows).toHaveLength(1);
    expect(rows[0].tokenHash).toBe(hashToken(token));
    expect(rows[0].tokenHash).not.toBe(token);
  });

  it("없는 토큰, 빈 토큰, 변조된 토큰은 null", async () => {
    const db = testDb();
    const { userId } = await createTestUser();
    const { token } = await createSession(db, { userId, role: "staff", now: NOW });
    expect(await getSessionUser(db, undefined, NOW)).toBeNull();
    expect(await getSessionUser(db, "", NOW)).toBeNull();
    expect(await getSessionUser(db, `${token}x`, NOW)).toBeNull();
    expect(await getSessionUser(db, hashToken(token), NOW)).toBeNull();
  });

  it("만료 시각이 지나면 null", async () => {
    const db = testDb();
    const { userId } = await createTestUser();
    const { token, expiresAt } = await createSession(db, { userId, role: "staff", now: NOW });
    expect(await getSessionUser(db, token, new Date(expiresAt.getTime() - 1))).not.toBeNull();
    expect(await getSessionUser(db, token, expiresAt)).toBeNull();
  });

  it("현장 단말 세션은 장기이고 직원·부서가 없다", async () => {
    const db = testDb();
    const { userId } = await createTestUser({ role: "floor" });
    const { token, expiresAt } = await createSession(db, { userId, role: "floor", now: NOW });
    expect(expiresAt.getTime()).toBe(NOW.getTime() + FLOOR_SESSION_DAYS * DAY);
    const user = await getSessionUser(db, token, NOW);
    expect(user).toMatchObject({ role: "floor", employeeId: null, departmentFunction: null });
    expect(user!.name).toContain("단말");
  });

  it("계정을 비활성으로 바꾸면 기존 세션이 즉시 막힌다", async () => {
    const db = testDb();
    const { userId } = await createTestUser();
    const { token } = await createSession(db, { userId, role: "staff", now: NOW });
    expect(await getSessionUser(db, token, NOW)).not.toBeNull();

    await db.update(appUser).set({ isActive: false }).where(eq(appUser.id, userId));
    expect(await getSessionUser(db, token, NOW)).toBeNull();

    await db.update(appUser).set({ isActive: true }).where(eq(appUser.id, userId));
    expect(await getSessionUser(db, token, NOW)).not.toBeNull();
  });

  it("직원이 퇴사 상태가 되면 세션이 막힌다", async () => {
    const db = testDb();
    const { userId, employeeId } = await createTestUser();
    const { token } = await createSession(db, { userId, role: "staff", now: NOW });
    await db.update(employee).set({ status: "resigned", resignedOn: "2026-12-01" }).where(eq(employee.id, employeeId!));
    expect(await getSessionUser(db, token, NOW)).toBeNull();
  });

  it("세션 삭제: 토큰 하나, 사용자 전체, 만료분", async () => {
    const db = testDb();
    const a = await createTestUser();
    const b = await createTestUser();
    const a1 = await createSession(db, { userId: a.userId, role: "staff", now: NOW });
    const a2 = await createSession(db, { userId: a.userId, role: "staff", now: NOW });
    const b1 = await createSession(db, { userId: b.userId, role: "staff", now: NOW });

    await deleteSessionByToken(db, a1.token);
    expect(await getSessionUser(db, a1.token, NOW)).toBeNull();
    expect(await getSessionUser(db, a2.token, NOW)).not.toBeNull();

    await deleteUserSessions(db, a.userId);
    expect(await getSessionUser(db, a2.token, NOW)).toBeNull();
    expect(await getSessionUser(db, b1.token, NOW)).not.toBeNull();

    await deleteExpiredSessions(db, new Date(NOW.getTime() + 30 * DAY));
    expect(await db.select().from(session)).toHaveLength(0);
  });

  it("계정을 지우면 세션도 지워진다", async () => {
    const db = testDb();
    const { userId } = await createTestUser({ role: "floor" });
    await createSession(db, { userId, role: "floor", now: NOW });
    await db.delete(appUser).where(eq(appUser.id, userId));
    expect(await db.select().from(session)).toHaveLength(0);
  });
});

describe("로그인", () => {
  it("맞는 비밀번호면 세션을 만들고 감사 로그를 남긴다", async () => {
    const db = testDb();
    const { userId, loginId } = await createTestUser({ role: "ceo", departmentFunction: null });
    const result = await db.transaction((tx) => login(tx, { loginId, password: TEST_PASSWORD, now: NOW }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result).toMatchObject({ userId, role: "ceo", mustChangePassword: false });
    expect(await getSessionUser(db, result.token, NOW)).toMatchObject({ id: userId });

    const logs = await db.select().from(auditLog);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ action: "login", entityTable: "app_user", entityId: String(userId), userId });
    const [row] = await db.select().from(appUser).where(eq(appUser.id, userId));
    expect(row.lastLoginAt?.toISOString()).toBe(NOW.toISOString());
  });

  it("틀린 비밀번호, 없는 사번은 같은 결과(invalid)이고 세션을 만들지 않는다", async () => {
    const db = testDb();
    const { loginId } = await createTestUser();
    const wrong = await db.transaction((tx) => login(tx, { loginId, password: "wrong", now: NOW }));
    const missing = await db.transaction((tx) => login(tx, { loginId: "NOPE", password: TEST_PASSWORD, now: NOW }));
    expect(wrong).toEqual({ ok: false, reason: "invalid" });
    expect(missing).toEqual({ ok: false, reason: "invalid" });
    expect(await db.select().from(session)).toHaveLength(0);
  });

  it("비활성 계정과 퇴사자는 맞는 비밀번호로도 로그인하지 못한다", async () => {
    const db = testDb();
    const inactive = await createTestUser({ isActive: false });
    const resigned = await createTestUser();
    await db.update(employee).set({ status: "resigned", resignedOn: "2026-11-30" }).where(eq(employee.id, resigned.employeeId!));

    for (const loginId of [inactive.loginId, resigned.loginId]) {
      const result = await db.transaction((tx) => login(tx, { loginId, password: TEST_PASSWORD, now: NOW }));
      expect(result).toEqual({ ok: false, reason: "invalid" });
    }
    expect(await db.select().from(session)).toHaveLength(0);
  });

  it(`${MAX_LOGIN_FAILURES}회 실패하면 5분 잠기고, 지나면 다시 로그인된다`, async () => {
    const db = testDb();
    const { loginId } = await createTestUser();
    const attempt = (password: string, at: Date) => db.transaction((tx) => login(tx, { loginId, password, now: at }));

    for (let i = 1; i < MAX_LOGIN_FAILURES; i++) {
      expect(await attempt("wrong", NOW)).toEqual({ ok: false, reason: "invalid" });
    }
    expect(await attempt("wrong", NOW)).toEqual({ ok: false, reason: "locked" });
    expect(await attempt(TEST_PASSWORD, new Date(NOW.getTime() + 4 * 60_000))).toEqual({ ok: false, reason: "locked" });
    const after = await attempt(TEST_PASSWORD, new Date(NOW.getTime() + 5 * 60_000 + 1));
    expect(after.ok).toBe(true);
  });

  it("첫 로그인 대상이면 mustChangePassword 를 알려 준다", async () => {
    const db = testDb();
    const { loginId } = await createTestUser({ mustChangePassword: true });
    const result = await db.transaction((tx) => login(tx, { loginId, password: TEST_PASSWORD, now: NOW }));
    expect(result).toMatchObject({ ok: true, mustChangePassword: true });
  });
});

describe("비밀번호 변경", () => {
  it("바꾸면 강제 변경이 풀리고, 이 세션만 남고, 감사 로그에 해시가 남지 않는다", async () => {
    const db = testDb();
    const { userId, loginId } = await createTestUser({ mustChangePassword: true });
    const mine = await createSession(db, { userId, role: "staff", now: NOW });
    const other = await createSession(db, { userId, role: "staff", now: NOW });
    const me = (await getSessionUser(db, mine.token, NOW))!;
    expect(me.mustChangePassword).toBe(true);

    await db.transaction((tx) =>
      changePassword(tx, { userId, sessionId: me.sessionId, currentPassword: TEST_PASSWORD, newPassword: "brand-new-password", now: NOW }),
    );

    expect((await getSessionUser(db, mine.token, NOW))?.mustChangePassword).toBe(false);
    expect(await getSessionUser(db, other.token, NOW)).toBeNull();
    const oldLogin = await db.transaction((tx) => login(tx, { loginId, password: TEST_PASSWORD, now: NOW }));
    const newLogin = await db.transaction((tx) => login(tx, { loginId, password: "brand-new-password", now: NOW }));
    expect(oldLogin.ok).toBe(false);
    expect(newLogin.ok).toBe(true);

    const logs = await db.select().from(auditLog).where(eq(auditLog.action, "password"));
    expect(logs).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toMatch(/scrypt/);
  });

  it("현재 비밀번호가 틀리거나 새 비밀번호가 짧거나 같으면 거부하고 아무것도 바꾸지 않는다", async () => {
    const db = testDb();
    const { userId } = await createTestUser();
    const { token } = await createSession(db, { userId, role: "staff", now: NOW });
    const me = (await getSessionUser(db, token, NOW))!;
    const [before] = await db.select().from(appUser).where(eq(appUser.id, userId));

    const attempt = (currentPassword: string, newPassword: string) =>
      db.transaction((tx) => changePassword(tx, { userId, sessionId: me.sessionId, currentPassword, newPassword, now: NOW }));
    await expect(attempt("wrong", "brand-new-password")).rejects.toThrow("현재 비밀번호가 맞지 않습니다.");
    await expect(attempt(TEST_PASSWORD, "short")).rejects.toThrow(/8자 이상/);
    await expect(attempt(TEST_PASSWORD, TEST_PASSWORD)).rejects.toThrow(/다른 비밀번호/);

    const [after] = await db.select().from(appUser).where(eq(appUser.id, userId));
    expect(after.passwordHash).toBe(before.passwordHash);
  });
});
