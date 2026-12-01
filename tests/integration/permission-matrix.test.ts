import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { session } from "@/db/schema";
import { createSession, hashToken } from "@/lib/auth-core";
import { ForbiddenError } from "@/lib/authz";
import { createFieldWorker, createTestUser, resetData, testDb } from "../helpers/db";
import { RedirectSignal, setRequestToken } from "../helpers/next-context";
import { ACTION_MATRIX, ACTOR_KEYS, ACTORS, type ActionOutcome, type Actor, type ActorDef } from "../permissions/matrix";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", async () => (await import("../helpers/next-context")).headersMock);
vi.mock("next/navigation", async () => (await import("../helpers/next-context")).navigationMock);
vi.mock("next/cache", async () => (await import("../helpers/next-context")).cacheMock);

/**
 * Server Action 권한 매트릭스: 기대표의 모든 액션을 배우(역할·부서 기능·비로그인)별 세션으로 직접 불러
 * "로그인으로 보냄 / 권한 없음 / 통과" 중 무엇이 나오는지 표와 대조한다.
 * 입력은 빈 FormData 다. 권한 검사는 입력 검증보다 먼저 하게 돼 있으므로(코드 규약),
 * 통과한 경우는 입력 오류로 끝나고 데이터는 바뀌지 않는다.
 */
const ROOT = path.resolve(__dirname, "../..");
const FORBIDDEN_MESSAGE = new ForbiddenError().message;

type ActionFn = (...args: unknown[]) => Promise<unknown>;

const users = new Map<Actor, { userId: number; role: ActorDef["role"] }>();
let workerId = 0;

beforeAll(async () => {
  await resetData();
  workerId = (await createFieldWorker()).employeeId;
  for (const actor of ACTOR_KEYS) {
    const def: ActorDef | null = ACTORS[actor];
    if (!def) continue;
    const created = await createTestUser({ role: def.role, isAdmin: def.isAdmin, departmentFunction: def.departmentFunction });
    users.set(actor, { userId: created.userId, role: def.role });
  }
});

/** 배우마다 매번 새 세션을 만든다(로그아웃·잠금 액션이 세션을 바꾸므로 칸끼리 공유하지 않는다). */
async function actAs(actor: Actor): Promise<void> {
  const def: ActorDef | null = ACTORS[actor];
  const user = users.get(actor);
  if (!def || !user) {
    setRequestToken(null);
    return;
  }
  const now = new Date();
  const { token } = await createSession(testDb(), { userId: user.userId, role: user.role, now });
  if (def.withWorker) {
    await testDb().update(session).set({ actingEmployeeId: workerId, actingStartedAt: now }).where(eq(session.tokenHash, hashToken(token)));
  }
  setRequestToken(token);
}

async function outcomeOf(fn: ActionFn): Promise<ActionOutcome> {
  let result: unknown;
  try {
    result = await fn(null, new FormData());
  } catch (error) {
    if (error instanceof RedirectSignal) return `→${error.path}` as ActionOutcome;
    if (error instanceof ForbiddenError) return "forbidden";
    throw error;
  }
  if (typeof result === "object" && result !== null && "ok" in result && result.ok === false && "error" in result) {
    const { FLOOR_WORKER_REQUIRED_MESSAGE } = await import("@/modules/org/floor-auth-validators");
    if (result.error === FORBIDDEN_MESSAGE || result.error === FLOOR_WORKER_REQUIRED_MESSAGE) return "forbidden";
  }
  return "pass";
}

describe("Server Action 권한 매트릭스", () => {
  for (const [key, rule] of Object.entries(ACTION_MATRIX)) {
    const [file, exportName] = key.split("#");
    describe(key, () => {
      for (const actor of ACTOR_KEYS) {
        it(`${actor} → ${rule.expect[actor]}`, async () => {
          const mod = (await import(/* @vite-ignore */ path.join(ROOT, file))) as Record<string, unknown>;
          const fn = mod[exportName];
          expect(typeof fn, `${key} 가 함수로 export 되어야 합니다`).toBe("function");
          await actAs(actor);
          expect(await outcomeOf(fn as ActionFn)).toBe(rule.expect[actor]);
        });
      }
    });
  }
});
