import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { auditLog, employee, session } from "@/db/schema";
import { createSession, getSessionUser, hashToken } from "@/lib/auth-core";
import { ForbiddenError } from "@/lib/authz";
import {
  getActiveFloorWorker,
  listFloorWorkers,
  lockFloorWorker,
  selectFloorWorker,
  touchFloorWorker,
} from "@/modules/org/floor-auth";
import {
  FLOOR_IDLE_MINUTES,
  FLOOR_PIN_LOCK_MINUTES,
  FLOOR_PIN_MAX_FAILURES,
} from "@/modules/org/floor-auth-validators";
import { createFieldWorker, createTestUser, resetData, testDb, TEST_PIN } from "../helpers/db";
import { RedirectSignal, setRequestToken } from "../helpers/next-context";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", async () => (await import("../helpers/next-context")).headersMock);
vi.mock("next/navigation", async () => (await import("../helpers/next-context")).navigationMock);
vi.mock("next/cache", async () => (await import("../helpers/next-context")).cacheMock);

const NOW = new Date("2026-12-01T00:00:00Z");
const MIN = 60_000;
const WRONG_PIN = "0000";

function at(minutes: number): Date {
  return new Date(NOW.getTime() + minutes * MIN);
}

async function terminalSession(now: Date = NOW) {
  const terminal = await createTestUser({ role: "floor" });
  const { token } = await createSession(testDb(), { userId: terminal.userId, role: "floor", now });
  const [row] = await testDb().select({ id: session.id }).from(session).where(eq(session.tokenHash, hashToken(token)));
  return { token, actor: { id: terminal.userId, role: "floor" as const, sessionId: row.id } };
}

function select(actor: { id: number; role: "floor" | "staff"; sessionId: number }, employeeId: number, pin: string, now: Date) {
  return testDb().transaction((tx) => selectFloorWorker(tx, { actor, employeeId, pin, now }));
}

async function sessionRow(sessionId: number) {
  const [row] = await testDb().select().from(session).where(eq(session.id, sessionId));
  return row;
}

async function employeeRow(employeeId: number) {
  const [row] = await testDb().select().from(employee).where(eq(employee.id, employeeId));
  return row;
}

beforeEach(async () => {
  await resetData();
  setRequestToken(null);
});

describe("작업자 타일 목록", () => {
  it("재직 중이고 PIN 이 있는 현장 작업자만 이름순으로, id 와 이름만 돌려준다", async () => {
    const b = await createFieldWorker({ name: "[테스트] 나" });
    const a = await createFieldWorker({ name: "[테스트] 가" });
    await createFieldWorker({ name: "[테스트] PIN 없음", pin: null });
    await createFieldWorker({ name: "[테스트] 퇴사", status: "resigned" });
    await createFieldWorker({ name: "[테스트] 휴직", status: "on_leave" });
    await createFieldWorker({ name: "[테스트] 사무직", isFieldWorker: false });
    await createTestUser({ role: "staff" });

    expect(await listFloorWorkers(testDb())).toEqual([
      { id: a.employeeId, name: "[테스트] 가" },
      { id: b.employeeId, name: "[테스트] 나" },
    ]);
  });
});

describe("PIN 으로 작업자 서브세션 열기", () => {
  it("맞는 PIN 이면 그 단말 세션에만 작업자와 시각을 적고 감사 로그를 남긴다", async () => {
    const worker = await createFieldWorker();
    const mine = await terminalSession();
    const other = await terminalSession();

    const result = await select(mine.actor, worker.employeeId, TEST_PIN, NOW);
    expect(result).toEqual({
      ok: true,
      worker: { employeeId: worker.employeeId, name: worker.name, expiresAt: at(FLOOR_IDLE_MINUTES) },
    });
    expect(await sessionRow(mine.actor.sessionId)).toMatchObject({ actingEmployeeId: worker.employeeId, actingStartedAt: NOW });
    expect(await sessionRow(other.actor.sessionId)).toMatchObject({ actingEmployeeId: null, actingStartedAt: null });

    expect((await getSessionUser(testDb(), mine.token, NOW))?.actingEmployeeId).toBe(worker.employeeId);
    const logs = await testDb().select().from(auditLog).where(eq(auditLog.action, "floor_worker_select"));
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ userId: mine.actor.id, actingEmployeeId: worker.employeeId, entityTable: "employee" });
    expect(JSON.stringify(logs)).not.toContain(TEST_PIN);
  });

  it("틀린 PIN 은 거부하고 실패 횟수를 남긴다(세션은 그대로)", async () => {
    const worker = await createFieldWorker();
    const { actor } = await terminalSession();

    expect(await select(actor, worker.employeeId, WRONG_PIN, NOW)).toEqual({
      ok: false,
      reason: "invalid",
      remainingAttempts: FLOOR_PIN_MAX_FAILURES - 1,
    });
    expect((await employeeRow(worker.employeeId)).pinFailedCount).toBe(1);
    expect((await sessionRow(actor.sessionId)).actingEmployeeId).toBeNull();

    // 성공하면 실패 횟수가 지워진다.
    expect((await select(actor, worker.employeeId, TEST_PIN, NOW)).ok).toBe(true);
    expect(await employeeRow(worker.employeeId)).toMatchObject({ pinFailedCount: 0, pinLockedUntil: null });
  });

  it(`${FLOOR_PIN_MAX_FAILURES}회 틀리면 그 작업자만 ${FLOOR_PIN_LOCK_MINUTES}분 잠기고, 잠긴 동안은 맞는 PIN 도 거부한다`, async () => {
    const worker = await createFieldWorker();
    const bystander = await createFieldWorker();
    const { actor } = await terminalSession();
    const another = await terminalSession();

    for (let i = 1; i < FLOOR_PIN_MAX_FAILURES; i++) {
      expect(await select(actor, worker.employeeId, WRONG_PIN, NOW)).toMatchObject({
        reason: "invalid",
        remainingAttempts: FLOOR_PIN_MAX_FAILURES - i,
      });
    }
    const lockedUntil = at(FLOOR_PIN_LOCK_MINUTES);
    expect(await select(actor, worker.employeeId, WRONG_PIN, NOW)).toEqual({ ok: false, reason: "locked", lockedUntil });
    expect(await employeeRow(worker.employeeId)).toMatchObject({ pinFailedCount: 0, pinLockedUntil: lockedUntil });

    // 잠금은 작업자에 걸린다: 다른 단말에서도, 맞는 PIN 으로도 열리지 않는다.
    expect(await select(another.actor, worker.employeeId, TEST_PIN, at(FLOOR_PIN_LOCK_MINUTES - 1))).toMatchObject({ reason: "locked" });
    expect((await sessionRow(another.actor.sessionId)).actingEmployeeId).toBeNull();
    // 다른 작업자는 영향이 없다.
    expect((await select(another.actor, bystander.employeeId, TEST_PIN, NOW)).ok).toBe(true);

    // 잠금 시간이 지나면 다시 된다.
    expect((await select(actor, worker.employeeId, TEST_PIN, at(FLOOR_PIN_LOCK_MINUTES))).ok).toBe(true);
    expect(await employeeRow(worker.employeeId)).toMatchObject({ pinFailedCount: 0, pinLockedUntil: null });
    const lockLogs = await testDb().select().from(auditLog).where(eq(auditLog.action, "pin_lock"));
    expect(lockLogs).toHaveLength(1);
  });

  it("현장 작업자가 아니거나 퇴사했거나 PIN 이 없는 직원은 맞는 PIN 으로도 선택할 수 없다", async () => {
    const { actor } = await terminalSession();
    const office = await createFieldWorker({ isFieldWorker: false });
    const resigned = await createFieldWorker({ status: "resigned" });
    const noPin = await createFieldWorker({ pin: null });
    for (const id of [office.employeeId, resigned.employeeId, noPin.employeeId, 999_999]) {
      expect(await select(actor, id, TEST_PIN, NOW)).toEqual({ ok: false, reason: "invalid", remainingAttempts: null });
    }
    expect((await sessionRow(actor.sessionId)).actingEmployeeId).toBeNull();
  });

  it("현장 단말 세션이 아니면 거부한다", async () => {
    const worker = await createFieldWorker();
    const staff = await createTestUser({ role: "staff", departmentFunction: "production" });
    const { token } = await createSession(testDb(), { userId: staff.userId, role: "staff", now: NOW });
    const [row] = await testDb().select({ id: session.id }).from(session).where(eq(session.tokenHash, hashToken(token)));
    await expect(select({ id: staff.userId, role: "staff", sessionId: row.id }, worker.employeeId, TEST_PIN, NOW)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect((await sessionRow(row.id)).actingEmployeeId).toBeNull();
  });

  it("남의 세션 id 를 넣어도 그 세션의 작업자를 바꾸지 못한다", async () => {
    const worker = await createFieldWorker();
    const mine = await terminalSession();
    const victim = await terminalSession();
    await expect(select({ ...mine.actor, sessionId: victim.actor.sessionId }, worker.employeeId, TEST_PIN, NOW)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect((await sessionRow(victim.actor.sessionId)).actingEmployeeId).toBeNull();
  });
});

describe("무조작 잠금", () => {
  it(`${FLOOR_IDLE_MINUTES}분 동안 조작이 없으면 작업자만 잠기고 단말 세션은 유지된다`, async () => {
    const worker = await createFieldWorker();
    const { actor, token } = await terminalSession();
    await select(actor, worker.employeeId, TEST_PIN, NOW);

    expect(await getActiveFloorWorker(testDb(), actor.sessionId, at(FLOOR_IDLE_MINUTES - 1))).toMatchObject({
      employeeId: worker.employeeId,
      expiresAt: at(FLOOR_IDLE_MINUTES),
    });
    expect(await getActiveFloorWorker(testDb(), actor.sessionId, at(FLOOR_IDLE_MINUTES))).toBeNull();
    // 단말 계정의 로그인은 그대로다.
    expect((await getSessionUser(testDb(), token, at(FLOOR_IDLE_MINUTES + 60)))?.id).toBe(actor.id);
  });

  it("조작이 있으면 그때부터 다시 센다. 이미 잠긴 뒤에는 PIN 없이 되살릴 수 없다", async () => {
    const worker = await createFieldWorker();
    const { actor } = await terminalSession();
    await select(actor, worker.employeeId, TEST_PIN, NOW);

    expect(await touchFloorWorker(testDb(), { sessionId: actor.sessionId, now: at(8) })).toBe(true);
    expect(await getActiveFloorWorker(testDb(), actor.sessionId, at(15))).toMatchObject({ expiresAt: at(8 + FLOOR_IDLE_MINUTES) });

    expect(await touchFloorWorker(testDb(), { sessionId: actor.sessionId, now: at(8 + FLOOR_IDLE_MINUTES) })).toBe(false);
    expect(await getActiveFloorWorker(testDb(), actor.sessionId, at(8 + FLOOR_IDLE_MINUTES))).toBeNull();
    expect((await select(actor, worker.employeeId, TEST_PIN, at(30))).ok).toBe(true);
    expect(await getActiveFloorWorker(testDb(), actor.sessionId, at(31))).not.toBeNull();
  });

  it("작업자가 없는 세션은 조작 기록으로 작업자가 생기지 않는다", async () => {
    const { actor } = await terminalSession();
    expect(await touchFloorWorker(testDb(), { sessionId: actor.sessionId, now: NOW })).toBe(false);
    expect(await sessionRow(actor.sessionId)).toMatchObject({ actingEmployeeId: null, actingStartedAt: null });
  });

  it("잠금을 누르면 작업자만 지워진다", async () => {
    const worker = await createFieldWorker();
    const { actor, token } = await terminalSession();
    await select(actor, worker.employeeId, TEST_PIN, NOW);
    await lockFloorWorker(testDb(), { sessionId: actor.sessionId });
    expect(await sessionRow(actor.sessionId)).toMatchObject({ actingEmployeeId: null, actingStartedAt: null });
    expect(await getActiveFloorWorker(testDb(), actor.sessionId, NOW)).toBeNull();
    expect(await getSessionUser(testDb(), token, NOW)).not.toBeNull();
  });

  it("확인된 뒤 퇴사 처리된 작업자는 바로 무효가 된다", async () => {
    const worker = await createFieldWorker();
    const { actor } = await terminalSession();
    await select(actor, worker.employeeId, TEST_PIN, NOW);
    await testDb().update(employee).set({ status: "resigned", resignedOn: "2026-12-01" }).where(eq(employee.id, worker.employeeId));
    expect(await getActiveFloorWorker(testDb(), actor.sessionId, at(1))).toBeNull();
  });
});

describe("lib/auth 의 서브세션 함수(쿠키 → 세션 → 작업자)", () => {
  // 세션·서브세션 만료는 실제 시각(systemNow)으로 판단하므로 여기서는 실제 시각을 쓴다.
  async function liveTerminal() {
    const worker = await createFieldWorker();
    const terminal = await terminalSession(new Date());
    return { worker, ...terminal };
  }

  it("requireFloorWorker 는 세션의 작업자를 돌려주고 무조작 만료를 뒤로 민다", async () => {
    const { requireFloorWorker, getCurrentUser } = await import("@/lib/auth");
    const { worker, actor, token } = await liveTerminal();
    const selectedAt = new Date(Date.now() - 6 * MIN);
    await select(actor, worker.employeeId, TEST_PIN, selectedAt);
    setRequestToken(token);

    const before = Date.now();
    const result = await requireFloorWorker();
    expect(result.worker).toMatchObject({ employeeId: worker.employeeId, name: worker.name });
    expect(result.user).toMatchObject({ id: actor.id, role: "floor", actingEmployeeId: worker.employeeId });
    expect(result.worker.expiresAt.getTime()).toBeGreaterThanOrEqual(before + FLOOR_IDLE_MINUTES * MIN);
    expect((await sessionRow(actor.sessionId)).actingStartedAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect((await getCurrentUser())?.actingEmployeeId).toBe(worker.employeeId);
  });

  it("작업자가 없거나 무조작으로 잠겼으면 requireFloorWorker 가 거부하고, SessionUser 에도 작업자가 남지 않는다", async () => {
    const { requireFloorWorker, getCurrentUser, getFloorWorker, FloorWorkerRequiredError } = await import("@/lib/auth");
    const { worker, actor, token } = await liveTerminal();
    setRequestToken(token);
    await expect(requireFloorWorker()).rejects.toBeInstanceOf(FloorWorkerRequiredError);

    await select(actor, worker.employeeId, TEST_PIN, new Date(Date.now() - (FLOOR_IDLE_MINUTES + 1) * MIN));
    expect((await sessionRow(actor.sessionId)).actingEmployeeId).toBe(worker.employeeId);
    await expect(requireFloorWorker()).rejects.toBeInstanceOf(FloorWorkerRequiredError);
    expect(await getFloorWorker()).toBeNull();
    // 단말 계정은 로그인 상태지만 작업자는 비어 있다.
    expect(await getCurrentUser()).toMatchObject({ id: actor.id, actingEmployeeId: null });
  });

  it("화면용 getFloorWorker 는 만료를 늘리지 않는다", async () => {
    const { getFloorWorker } = await import("@/lib/auth");
    const { worker, actor, token } = await liveTerminal();
    const selectedAt = new Date(Date.now() - 3 * MIN);
    await select(actor, worker.employeeId, TEST_PIN, selectedAt);
    setRequestToken(token);

    expect(await getFloorWorker()).toMatchObject({ employeeId: worker.employeeId });
    expect(await getFloorWorker()).toMatchObject({ expiresAt: new Date(selectedAt.getTime() + FLOOR_IDLE_MINUTES * MIN) });
    expect((await sessionRow(actor.sessionId)).actingStartedAt).toEqual(selectedAt);
  });

  it("사무 계정과 비로그인은 requireFloorWorker 를 통과하지 못한다", async () => {
    const { requireFloorWorker, FloorWorkerRequiredError } = await import("@/lib/auth");
    await expect(requireFloorWorker()).rejects.toBeInstanceOf(RedirectSignal);

    const ceo = await createTestUser({ role: "ceo", departmentFunction: null });
    const { token } = await createSession(testDb(), { userId: ceo.userId, role: "ceo", now: new Date() });
    setRequestToken(token);
    const error = await requireFloorWorker().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error).not.toBeInstanceOf(FloorWorkerRequiredError);
  });
});

describe("패드 Server Action", () => {
  function pinForm(employeeId: number | string, pin: string): FormData {
    const formData = new FormData();
    formData.set("employeeId", String(employeeId));
    formData.set("pin", pin);
    return formData;
  }

  it("선택 → 조작 기록 → 잠금이 세션 쿠키만으로 동작한다", async () => {
    const { selectFloorWorkerAction, touchFloorWorkerAction, lockFloorWorkerAction } = await import("@/modules/org/floor-auth-actions");
    const worker = await createFieldWorker();
    const { actor, token } = await terminalSession(new Date());
    setRequestToken(token);

    expect(await touchFloorWorkerAction()).toMatchObject({ ok: false });
    expect(await selectFloorWorkerAction(null, pinForm(worker.employeeId, WRONG_PIN))).toMatchObject({
      ok: false,
      error: expect.stringContaining("PIN 이 맞지 않습니다."),
    });
    expect(await selectFloorWorkerAction(null, pinForm(worker.employeeId, "12"))).toMatchObject({ ok: false });
    expect((await sessionRow(actor.sessionId)).actingEmployeeId).toBeNull();

    expect(await selectFloorWorkerAction(null, pinForm(worker.employeeId, TEST_PIN))).toEqual({ ok: true });
    expect((await sessionRow(actor.sessionId)).actingEmployeeId).toBe(worker.employeeId);

    const touched = await touchFloorWorkerAction();
    expect(touched.ok).toBe(true);
    if (touched.ok) {
      expect(touched.data!.remainingMs).toBeGreaterThan((FLOOR_IDLE_MINUTES - 1) * MIN);
      expect(touched.data!.remainingMs).toBeLessThanOrEqual(FLOOR_IDLE_MINUTES * MIN);
    }

    expect(await lockFloorWorkerAction()).toEqual({ ok: true });
    expect((await sessionRow(actor.sessionId)).actingEmployeeId).toBeNull();
    expect(await touchFloorWorkerAction()).toMatchObject({ ok: false });
  });

  it(`${FLOOR_PIN_MAX_FAILURES}번 틀리면 잠겼다고 알리고 맞는 PIN 도 받지 않는다`, async () => {
    const { selectFloorWorkerAction } = await import("@/modules/org/floor-auth-actions");
    const worker = await createFieldWorker();
    const { actor, token } = await terminalSession(new Date());
    setRequestToken(token);

    let last = await selectFloorWorkerAction(null, pinForm(worker.employeeId, WRONG_PIN));
    for (let i = 1; i < FLOOR_PIN_MAX_FAILURES; i++) last = await selectFloorWorkerAction(null, pinForm(worker.employeeId, WRONG_PIN));
    expect(last).toMatchObject({ ok: false, error: expect.stringContaining("잠겼습니다") });
    expect(await selectFloorWorkerAction(null, pinForm(worker.employeeId, TEST_PIN))).toMatchObject({
      ok: false,
      error: expect.stringContaining("잠겼습니다"),
    });
    expect((await sessionRow(actor.sessionId)).actingEmployeeId).toBeNull();
  });
});
