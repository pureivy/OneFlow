import { truncateAllTables } from "@/db/migrate";
import { appUser, department, employee, type DepartmentFunction, type Role } from "@/db/schema";
import { seedBase, type SeedOptions } from "@/db/seed/base";
import { hashSecret } from "@/lib/auth-core";
import { getDb, type Db } from "@/lib/db";
import { testDatabaseUrl } from "./env";

/**
 * 통합 테스트 DB 헬퍼.
 *
 * 쓰는 법(tests/integration/*.test.ts)
 *   beforeEach(async () => { await resetData(); });        // 빈 테이블에서 시작
 *   beforeEach(async () => { await resetAndSeed(); });      // 기본 시드가 필요하면
 *   const db = testDb();                                    // oneflow_test 에 붙은 drizzle
 *   await db.transaction((tx) => someService(tx, …));       // service 는 tx 를 받는다
 * 날짜는 setTestClock("2026-12-01T09:00:00+09:00") 로 고정한다(lib/clock).
 */
export const TEST_PASSWORD = "test-password-1234";
export const TEST_PIN = "4321";
export const TEST_SEED: SeedOptions = { password: TEST_PASSWORD, pin: TEST_PIN, startedOn: "2026-12-01" };

export function testDb(): Db {
  testDatabaseUrl();
  return getDb();
}

/** 모든 테이블을 비운다(identity 도 1부터 다시). */
export async function resetData(): Promise<void> {
  await truncateAllTables(testDatabaseUrl());
}

export async function resetAndSeed(): Promise<void> {
  await resetData();
  await seedBase(testDb(), TEST_SEED);
}

let passwordHashCache: string | null = null;

/** scrypt 는 느리므로 테스트 계정은 같은 해시를 재사용한다. */
export async function testPasswordHash(): Promise<string> {
  passwordHashCache ??= await hashSecret(TEST_PASSWORD);
  return passwordHashCache;
}

let counter = 0;

/** 부서 + 직원 + 계정을 한 번에 만든다. 권한 테스트용. */
export async function createTestUser(
  options: {
    role?: Role;
    isAdmin?: boolean;
    isActive?: boolean;
    mustChangePassword?: boolean;
    departmentFunction?: DepartmentFunction | null;
    /** false 면 직원 없는 계정(현장 단말) */
    withEmployee?: boolean;
  } = {},
): Promise<{ userId: number; loginId: string; employeeId: number | null; departmentId: number | null }> {
  const db = testDb();
  const n = ++counter;
  const loginId = `T${String(n).padStart(4, "0")}`;
  const role = options.role ?? "staff";
  const withEmployee = options.withEmployee ?? role !== "floor";

  let departmentId: number | null = null;
  if (withEmployee && options.departmentFunction !== null) {
    const [d] = await db
      .insert(department)
      .values({ code: `TD${n}`, name: `[테스트] 부서 ${n}`, function: options.departmentFunction ?? "other" })
      .returning({ id: department.id });
    departmentId = d.id;
  }
  let employeeId: number | null = null;
  if (withEmployee) {
    const [e] = await db
      .insert(employee)
      .values({ employeeNo: loginId, name: `[테스트] 직원 ${n}`, departmentId })
      .returning({ id: employee.id });
    employeeId = e.id;
  }
  const [u] = await db
    .insert(appUser)
    .values({
      loginId,
      employeeId,
      displayName: withEmployee ? null : `[테스트] 단말 ${n}`,
      passwordHash: await testPasswordHash(),
      role,
      isAdmin: options.isAdmin ?? false,
      isActive: options.isActive ?? true,
      mustChangePassword: options.mustChangePassword ?? false,
    })
    .returning({ id: appUser.id });
  return { userId: u.id, loginId, employeeId, departmentId };
}

const pinHashCache = new Map<string, string>();

/** 현장 작업자(직원, 계정 없음)를 만든다. pin 이 null 이면 PIN 미등록. */
export async function createFieldWorker(
  options: { name?: string; pin?: string | null; status?: "active" | "on_leave" | "resigned"; isFieldWorker?: boolean } = {},
): Promise<{ employeeId: number; name: string }> {
  const n = ++counter;
  const name = options.name ?? `[테스트] 작업자 ${n}`;
  const pin = options.pin === undefined ? TEST_PIN : options.pin;
  let pinHash: string | null = null;
  if (pin !== null) {
    pinHash = pinHashCache.get(pin) ?? (await hashSecret(pin));
    pinHashCache.set(pin, pinHash);
  }
  const status = options.status ?? "active";
  const [row] = await testDb()
    .insert(employee)
    .values({
      employeeNo: `W${String(n).padStart(4, "0")}`,
      name,
      status,
      resignedOn: status === "resigned" ? "2026-11-30" : null,
      isFieldWorker: options.isFieldWorker ?? true,
      pinHash,
    })
    .returning({ id: employee.id });
  return { employeeId: row.id, name };
}
