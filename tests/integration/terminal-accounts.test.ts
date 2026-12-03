import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { appUser, auditLog, employee, session } from "@/db/schema";
import { createSession, getSessionUser, verifySecret } from "@/lib/auth-core";
import { UserError } from "@/lib/errors";
import { createTerminal, listTerminals, resetTerminalPassword, revokeTerminalSessions, setTerminalActive } from "@/modules/org/terminal-service";
import { createTestUser, resetData, testDb } from "../helpers/db";

/** M7 현장 단말 계정 관리: 사용 중지·세션 모두 끊기·비밀번호 재설정. 단말 계정(role = floor)만 받는다. */
const NOW = new Date();

describe("현장 단말 계정 관리(M7)", () => {
  let actor: { id: number };
  let terminalId: number;
  let token: string;

  beforeEach(async () => {
    await resetData();
    actor = { id: (await createTestUser({ role: "ceo" })).userId };
    terminalId = (await createTestUser({ role: "floor" })).userId;
    token = (await createSession(testDb(), { userId: terminalId, role: "floor", now: NOW })).token;
    await createSession(testDb(), { userId: terminalId, role: "floor", now: NOW });
  });

  const sessions = async (userId: number) => (await testDb().select({ id: session.id }).from(session).where(eq(session.userId, userId))).length;

  it("목록은 단말 계정만, 살아 있는 세션 수와 함께 보여 준다", async () => {
    const rows = await listTerminals(NOW);
    expect(rows.map((r) => [r.id, r.isActive, r.sessions])).toEqual([[terminalId, true, 2]]);
    // 만료 시각이 지난 세션은 세지 않는다.
    const far = new Date(NOW.getTime() + 400 * 24 * 60 * 60 * 1000);
    expect((await listTerminals(far))[0].sessions).toBe(0);
  });

  it("사용 중지하면 세션이 모두 지워져 단말이 바로 끊기고, 다시 사용으로 되돌릴 수 있다", async () => {
    expect(await getSessionUser(testDb(), token, NOW)).not.toBeNull();
    expect(await testDb().transaction((tx) => setTerminalActive(tx, { actor, userId: terminalId, isActive: false, now: NOW }))).toMatchObject({ changed: true });
    expect(await sessions(terminalId)).toBe(0);
    expect(await getSessionUser(testDb(), token, NOW)).toBeNull();
    expect((await testDb().select().from(appUser).where(eq(appUser.id, terminalId)))[0].isActive).toBe(false);
    expect(await testDb().transaction((tx) => setTerminalActive(tx, { actor, userId: terminalId, isActive: false, now: NOW }))).toMatchObject({ changed: false });
    await testDb().transaction((tx) => setTerminalActive(tx, { actor, userId: terminalId, isActive: true, now: NOW }));
    expect((await testDb().select().from(appUser).where(eq(appUser.id, terminalId)))[0].isActive).toBe(true);
    const audits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "app_user"), eq(auditLog.entityId, String(terminalId))));
    expect(audits.map((a) => a.reason)).toEqual(["현장 단말 사용 중지", "현장 단말 다시 사용"]);
    expect(audits.every((a) => a.userId === actor.id)).toBe(true);
  });

  it("세션 모두 끊기: 계정은 그대로 두고 로그인만 끊는다", async () => {
    const result = await testDb().transaction((tx) => revokeTerminalSessions(tx, { actor, userId: terminalId }));
    expect(result.revoked).toBe(2);
    expect(await sessions(terminalId)).toBe(0);
    expect(await getSessionUser(testDb(), token, NOW)).toBeNull();
    expect((await testDb().select().from(appUser).where(eq(appUser.id, terminalId)))[0].isActive).toBe(true);
    expect(await sessions(actor.id)).toBe(0);
    const [audit] = await testDb().select().from(auditLog).where(eq(auditLog.action, "session_revoke"));
    expect(audit.before).toEqual({ sessions: 2 });
  });

  it("비밀번호 재설정: 새 비밀번호로 바뀌고 세션이 끊기며 다음 로그인 때 변경을 거친다", async () => {
    await testDb().transaction((tx) => resetTerminalPassword(tx, { actor, userId: terminalId, password: "new-terminal-pass", now: NOW }));
    const [row] = await testDb().select().from(appUser).where(eq(appUser.id, terminalId));
    expect(await verifySecret("new-terminal-pass", row.passwordHash)).toBe(true);
    expect(row.mustChangePassword).toBe(true);
    expect(await sessions(terminalId)).toBe(0);
    const [audit] = await testDb().select().from(auditLog).where(eq(auditLog.action, "password_reset"));
    expect(JSON.stringify(audit)).not.toContain(row.passwordHash);
    await expect(testDb().transaction((tx) => resetTerminalPassword(tx, { actor, userId: terminalId, password: "short", now: NOW }))).rejects.toThrow(/8자 이상/);
  });

  it("사무 계정은 여기서 다룰 수 없다", async () => {
    const office = (await createTestUser({ role: "staff", departmentFunction: "sales" })).userId;
    await expect(testDb().transaction((tx) => setTerminalActive(tx, { actor, userId: office, isActive: false, now: NOW }))).rejects.toThrow(UserError);
    await expect(testDb().transaction((tx) => revokeTerminalSessions(tx, { actor, userId: office }))).rejects.toThrow(/현장 단말 계정을 찾을 수 없습니다/);
    await expect(testDb().transaction((tx) => resetTerminalPassword(tx, { actor, userId: actor.id, password: "new-terminal-pass", now: NOW }))).rejects.toThrow(UserError);
    expect((await testDb().select().from(appUser).where(eq(appUser.id, office)))[0].isActive).toBe(true);
  });
  it("새 단말 계정: 단말 역할·직원 없음·첫 로그인 때 비밀번호 변경으로 만들고 감사에 남긴다", async () => {
    const created = await testDb().transaction((tx) => createTerminal(tx, { actor, input: { loginId: "PAD02", displayName: "포장실 태블릿" }, password: "first-terminal-pass", now: NOW }));
    const [row] = await testDb().select().from(appUser).where(eq(appUser.id, created.userId));
    expect(row).toMatchObject({ loginId: "PAD02", displayName: "포장실 태블릿", role: "floor", employeeId: null, isAdmin: false, isActive: true, mustChangePassword: true });
    expect(await verifySecret("first-terminal-pass", row.passwordHash)).toBe(true);
    expect((await listTerminals(NOW)).map((t) => t.loginId)).toContain("PAD02");
    const [audit] = await testDb().select().from(auditLog).where(and(eq(auditLog.action, "create"), eq(auditLog.entityId, String(created.userId))));
    expect(audit.userId).toBe(actor.id);
    expect(JSON.stringify(audit)).not.toContain(row.passwordHash);
  });

  it("새 단말 계정: 다른 계정의 로그인 ID 나 직원 사번과 겹치면 거부한다", async () => {
    const [existing] = await testDb().select({ loginId: appUser.loginId }).from(appUser).where(eq(appUser.id, terminalId));
    await expect(testDb().transaction((tx) => createTerminal(tx, { actor, input: { loginId: existing.loginId, displayName: "중복" }, password: "first-terminal-pass", now: NOW }))).rejects.toThrow(/이미 쓰고 있습니다/);
    // 계정이 아직 없는 직원의 사번도 막는다(나중에 그 직원에게 계정을 발급할 수 없게 되므로).
    const office = await createTestUser({ role: "staff", departmentFunction: "sales" });
    await testDb().insert(employee).values({ employeeNo: "E9001", name: "계정 없는 직원", departmentId: office.departmentId });
    await expect(testDb().transaction((tx) => createTerminal(tx, { actor, input: { loginId: "E9001", displayName: "중복" }, password: "first-terminal-pass", now: NOW }))).rejects.toThrow(/사번/);
    await expect(testDb().transaction((tx) => createTerminal(tx, { actor, input: { loginId: "PAD03", displayName: "짧은 비번" }, password: "short", now: NOW }))).rejects.toThrow(/8자 이상/);
  });
});
