import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, getSessionUser, type SessionUser } from "./auth-core";
import { can, ForbiddenError, homePathFor, type Action } from "./authz";
import { systemNow } from "./clock";
import { getDb } from "./db";
import { getActiveFloorWorker, touchFloorWorker, type FloorWorker } from "@/modules/org/floor-auth";
import { FLOOR_WORKER_REQUIRED_MESSAGE } from "@/modules/org/floor-auth-validators";

/**
 * Next 결합 인증 래퍼(쿠키·redirect). 순수 로직은 lib/auth-core.ts.
 *
 * 규약
 * - (office) 페이지·레이아웃의 첫 줄은 requireOfficeUser(), (floor) 레이아웃과 /floor 의 첫 줄은 requireFloorUser().
 * - 모든 Server Action 의 첫 줄은 requireActionUser(action). 패드 업무 액션은 requireFloorWorker().
 *   예외는 modules/auth/actions.ts 의 로그인·로그아웃·본인 비밀번호 변경뿐이다(그 파일 주석 참고).
 * - (floor) 하위 업무 화면의 첫 줄은 requireFloorWorkerPage().
 * - Route Handler 는 getCurrentUser() 로 직접 확인하고 401/403 을 돌려준다.
 * - 사용자 조회는 매 요청 DB 를 읽어 is_active 와 세션 만료를 확인한다(요청 안에서는 React cache 로 1회).
 * - 세션·쿠키 만료는 업무 시계(now)가 아니라 실제 시각(systemNow)으로 판단한다.
 */
export type { SessionUser } from "./auth-core";

/** 현재 로그인 사용자(없으면 null). 같은 렌더 안에서는 DB 를 한 번만 읽는다. */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  return (await loadSession())?.user ?? null;
});

/**
 * 세션 + 패드 작업자 서브세션을 한 번에 읽는다.
 * 만료된(10분 무조작) 작업자는 여기서 걸러 SessionUser.actingEmployeeId 도 null 로 돌려준다.
 */
const loadSession = cache(async (): Promise<{ user: SessionUser; worker: FloorWorker | null } | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const at = systemNow();
  const user = await getSessionUser(getDb(), token, at);
  if (!user) return null;
  const worker =
    user.role === "floor" && user.actingEmployeeId !== null ? await getActiveFloorWorker(getDb(), user.sessionId, at) : null;
  return { user: { ...user, actingEmployeeId: worker?.employeeId ?? null }, worker };
});

export const CHANGE_PASSWORD_PATH = "/change-password";

/** 로그인 필수. 미로그인 → /login, 비밀번호 변경 대상 → /change-password */
export async function requireUser(options: { allowPasswordChange?: boolean } = {}): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.mustChangePassword && !options.allowPasswordChange) redirect(CHANGE_PASSWORD_PATH);
  return user;
}

/** 사무 화면용. 현장 단말 계정은 /floor 로 돌려보낸다. */
export async function requireOfficeUser(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role === "floor") redirect("/floor");
  return user;
}

/** 현장 패드용. 사무 계정은 /dashboard 로 돌려보낸다. */
export async function requireFloorUser(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== "floor") redirect(homePathFor(user.role));
  return user;
}

/**
 * Server Action 용. 로그인·비밀번호 변경 여부·권한을 다시 확인한다.
 * 권한이 없으면 ForbiddenError 를 던진다(runAction 이 사용자 메시지로 바꾼다).
 */
export async function requireActionUser(action: Action): Promise<SessionUser> {
  const user = await requireUser();
  if (!can(user, action)) throw new ForbiddenError();
  return user;
}

// ── 현장 패드 작업자 서브세션 ───────────────────────────────────────────────
export type { FloorWorker } from "@/modules/org/floor-auth";

/** 작업자 확인(PIN)이 없거나 10분 무조작으로 잠겼을 때. runAction 이 사용자 메시지로 바꾼다. */
export class FloorWorkerRequiredError extends ForbiddenError {
  constructor() {
    super(FLOOR_WORKER_REQUIRED_MESSAGE);
    this.name = "FloorWorkerRequiredError";
  }
}

/**
 * 화면용: 이 단말 세션에서 PIN 으로 확인된 작업자(없거나 잠겼으면 null). 만료를 늘리지 않는다
 * (15초 자동 갱신이 작업자를 계속 살려 두면 안 되므로 렌더에서는 읽기만 한다).
 */
export async function getFloorWorker(): Promise<FloorWorker | null> {
  return (await loadSession())?.worker ?? null;
}

/**
 * (floor) 하위 화면용. 작업자가 확인되지 않았으면 작업자 선택 화면(/floor)으로 보낸다.
 * 첫 줄: `const { user, worker } = await requireFloorWorkerPage();`
 */
export async function requireFloorWorkerPage(): Promise<{ user: SessionUser; worker: FloorWorker }> {
  const user = await requireFloorUser();
  const worker = await getFloorWorker();
  if (!worker) redirect("/floor");
  return { user, worker };
}

/**
 * 패드 Server Action 용. 작업자는 요청 본문이 아니라 서버 세션에서만 읽는다.
 * 첫 줄: `const { user, worker } = await requireFloorWorker();` — 기록에는 worker.employeeId 를 쓴다.
 * 단말 계정이 아니면 ForbiddenError, 작업자가 없거나 잠겼으면 FloorWorkerRequiredError.
 * 실제 조작이므로 무조작 만료를 지금부터 다시 센다.
 */
export async function requireFloorWorker(): Promise<{ user: SessionUser; worker: FloorWorker }> {
  const user = await requireActionUser("floor.use");
  const at = systemNow();
  if (!(await touchFloorWorker(getDb(), { sessionId: user.sessionId, now: at }))) throw new FloorWorkerRequiredError();
  const worker = await getActiveFloorWorker(getDb(), user.sessionId, at);
  if (!worker) throw new FloorWorkerRequiredError();
  return { user: { ...user, actingEmployeeId: worker.employeeId }, worker };
}

export function cookieSecure(): boolean {
  return process.env.COOKIE_SECURE === "true";
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure(),
    path: "/",
    expires: expiresAt,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function readSessionToken(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}
