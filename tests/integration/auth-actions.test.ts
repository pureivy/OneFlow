import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appUser, employee } from "@/db/schema";
import { createSession } from "@/lib/auth-core";
import { ForbiddenError, PERMISSIONS } from "@/lib/authz";
import { MAX_LOGIN_FAILURES } from "@/modules/auth/service";
import { createFieldWorker, createTestUser, resetData, testDb, TEST_PASSWORD } from "../helpers/db";
import { RedirectSignal, setRequestToken } from "../helpers/next-context";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", async () => (await import("../helpers/next-context")).headersMock);
vi.mock("next/navigation", async () => (await import("../helpers/next-context")).navigationMock);
vi.mock("next/cache", async () => (await import("../helpers/next-context")).cacheMock);

/** 로그인·비밀번호 Server Action 과 개발용 Route Handler 를 세션 쿠키만 바꿔 가며 직접 부른다. */
function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

async function signInAs(options: Parameters<typeof createTestUser>[0]): Promise<{ userId: number; loginId: string }> {
  const user = await createTestUser(options);
  const { token } = await createSession(testDb(), { userId: user.userId, role: options?.role ?? "staff", now: new Date() });
  setRequestToken(token);
  return user;
}

beforeEach(async () => {
  await resetData();
  setRequestToken(null);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("loginAction", () => {
  it("없는 사번, 틀린 비밀번호, 잠긴 계정이 모두 같은 문구로 끝난다(계정이 있는지 드러내지 않는다)", async () => {
    const { loginAction } = await import("@/modules/auth/actions");
    const { loginId, userId } = await createTestUser();
    const attempt = (id: string, password: string) => loginAction(null, form({ loginId: id, password }));

    const unknown = await attempt("NOBODY", "wrong-password");
    expect(unknown).toMatchObject({ ok: false, error: expect.stringContaining("사번 또는 비밀번호가 맞지 않습니다.") });

    // 잠기기 전, 잠기는 순간, 잠긴 뒤(맞는 비밀번호 포함) 모두 같은 응답이다.
    for (let i = 1; i <= MAX_LOGIN_FAILURES; i++) expect(await attempt(loginId, "wrong-password")).toEqual(unknown);
    const [locked] = await testDb().select().from(appUser).where(eq(appUser.id, userId));
    expect(locked.lockedUntil).not.toBeNull();
    expect(await attempt(loginId, "wrong-password")).toEqual(unknown);
    expect(await attempt(loginId, TEST_PASSWORD)).toEqual(unknown);

    // 없는 사번은 몇 번을 틀려도 응답이 달라지지 않는다.
    for (let i = 0; i <= MAX_LOGIN_FAILURES; i++) expect(await attempt("NOBODY", "wrong-password")).toEqual(unknown);
  });

  it("맞는 비밀번호면 세션 쿠키를 심고 첫 화면으로 보낸다", async () => {
    const { loginAction } = await import("@/modules/auth/actions");
    const { loginId } = await createTestUser();
    await expect(loginAction(null, form({ loginId, password: TEST_PASSWORD }))).rejects.toMatchObject({ path: "/dashboard" });
  });
});

describe("changePasswordAction", () => {
  it("settings.password 권한을 액션에서도 검사한다", async () => {
    const { changePasswordAction } = await import("@/modules/auth/actions");
    await signInAs({ role: "staff" });
    const input = form({ currentPassword: TEST_PASSWORD, newPassword: "brand-new-password", confirmPassword: "brand-new-password" });

    // 권한표에서 직원을 빼면 액션이 거부한다(화면만 막는 것이 아니다).
    const rule = PERMISSIONS["settings.password"];
    PERMISSIONS["settings.password"] = { roles: ["ceo"], exact: true };
    try {
      expect(await changePasswordAction(null, input)).toEqual({ ok: false, error: new ForbiddenError().message });
    } finally {
      PERMISSIONS["settings.password"] = rule;
    }
    expect(await changePasswordAction(null, input)).toMatchObject({ ok: true });
  });

  it("비로그인은 /login 으로 보낸다", async () => {
    const { changePasswordAction } = await import("@/modules/auth/actions");
    await expect(changePasswordAction(null, new FormData())).rejects.toBeInstanceOf(RedirectSignal);
  });
});

describe("resignEmployeeAction", () => {
  it("시스템 관리자가 아닌 관리 부서장은 대표를 퇴사 처리하지 못하고, 계정이 없는 직원은 처리한다", async () => {
    const { resignEmployeeAction } = await import("@/modules/org/actions");
    const db = testDb();
    const ceo = await createTestUser({ role: "ceo", departmentFunction: null });
    const worker = await createFieldWorker();
    await signInAs({ role: "manager", departmentFunction: "admin", isAdmin: false });

    expect(await resignEmployeeAction(null, form({ employeeId: String(ceo.employeeId), resignedOn: "2026-12-01" }))).toEqual({
      ok: false,
      error: "로그인 계정이 있는 직원의 퇴사 처리는 대표 또는 시스템 관리자만 할 수 있습니다.",
    });
    expect((await db.select().from(appUser).where(eq(appUser.id, ceo.userId)))[0].isActive).toBe(true);
    expect((await db.select().from(employee).where(eq(employee.id, ceo.employeeId!)))[0].status).toBe("active");

    expect(await resignEmployeeAction(null, form({ employeeId: String(worker.employeeId), resignedOn: "2026-12-01" }))).toMatchObject({ ok: true });
    expect((await db.select().from(employee).where(eq(employee.id, worker.employeeId)))[0].status).toBe("resigned");
  });

  it("시스템 관리자는 계정이 있는 직원도 퇴사 처리한다", async () => {
    const { resignEmployeeAction } = await import("@/modules/org/actions");
    const staff = await createTestUser({ role: "staff", departmentFunction: "sales" });
    await signInAs({ role: "manager", departmentFunction: "admin", isAdmin: true });
    expect(await resignEmployeeAction(null, form({ employeeId: String(staff.employeeId), resignedOn: "2026-12-01" }))).toMatchObject({ ok: true });
    expect((await testDb().select().from(appUser).where(eq(appUser.id, staff.userId)))[0].isActive).toBe(false);
  });
});

describe("GET /api/dev/pdf-spike", () => {
  it("운영 빌드에서는 시스템 관리자에게도 404, E2E 서버와 개발 서버에서만 응답한다", async () => {
    const { GET } = await import("@/app/api/dev/pdf-spike/route");
    await signInAs({ role: "manager", isAdmin: true, departmentFunction: "admin" });

    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("E2E", "");
    expect((await GET()).status).toBe(404);

    vi.stubEnv("E2E", "1");
    const e2e = await GET();
    expect(e2e.status).toBe(200);
    expect(e2e.headers.get("Content-Type")).toBe("application/pdf");

    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("E2E", "");
    expect((await GET()).status).toBe(200);
  });

  it("대표라도 시스템 관리자가 아니면 403, 비로그인은 401", async () => {
    const { GET } = await import("@/app/api/dev/pdf-spike/route");
    expect((await GET()).status).toBe(401);
    await signInAs({ role: "ceo", departmentFunction: null });
    expect((await GET()).status).toBe(403);
  });
});
