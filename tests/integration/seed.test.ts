import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { appUser, department, employee, item, partner, position, warehouse } from "@/db/schema";
import { seedBase, SEED_EMPLOYEES } from "@/db/seed/base";
import { seedDemo } from "@/db/seed/demo";
import { verifySecret } from "@/lib/auth-core";
import { getCompanyName } from "@/lib/settings";
import { resetData, testDb, TEST_PASSWORD, TEST_PIN, TEST_SEED } from "../helpers/db";

/** 모든 테이블의 행 수 + 내용 지문(시각 컬럼 제외 없이 전체) */
async function snapshot(): Promise<Record<string, string>> {
  const db = testDb();
  const tables = await db.execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public' order by tablename`,
  );
  const out: Record<string, string> = {};
  for (const { tablename } of tables.rows) {
    const result = await db.execute<{ n: string; h: string | null }>(
      sql.raw(
        `select count(*)::text as n, md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as h from "${tablename}" t`,
      ),
    );
    out[tablename] = `${result.rows[0].n}:${result.rows[0].h}`;
  }
  return out;
}

// 모듈별 시드(회사정보·업무·재고)의 내용 검사는 seed-company / seed-work / seed-inventory.test.ts 에 있다(갈래별 파일).
// 여기의 멱등 검사는 전 테이블을 지문으로 비교하므로 모듈 시드도 함께 걸린다.
describe("기본 시드", () => {
  beforeAll(async () => {
    await resetData();
    await seedBase(testDb(), TEST_SEED);
  });

  it("회사명만 실제 값이고 나머지 이름은 모두 [샘플] 이다", async () => {
    const db = testDb();
    expect(await getCompanyName(db)).toBe("(주)알앤알코리아");
    const names = [
      ...(await db.select({ name: department.name }).from(department)),
      ...(await db.select({ name: employee.name }).from(employee)),
      ...(await db.select({ name: partner.name }).from(partner)),
      ...(await db.select({ name: item.name }).from(item)),
      ...(await db.select({ name: warehouse.name }).from(warehouse)),
      ...(await db.select({ name: position.name }).from(position)),
    ].map((r) => r.name);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(name.startsWith("[샘플]"), name).toBe(true);
  });

  it("부서 4, 계정 10(대표 1·부서장 4·직원 4·현장 단말 1), PIN 가진 현장 작업자 2", async () => {
    const db = testDb();
    const departments = await db.select().from(department);
    expect(departments.map((d) => d.function).sort()).toEqual(["admin", "logistics", "production", "sales"]);

    const users = await db.select().from(appUser);
    const count = (role: string) => users.filter((u) => u.role === role).length;
    expect(users).toHaveLength(10);
    expect([count("ceo"), count("manager"), count("staff"), count("floor")]).toEqual([1, 4, 4, 1]);
    const terminal = users.find((u) => u.role === "floor")!;
    expect(terminal.employeeId).toBeNull();
    for (const u of users) {
      expect(await verifySecret(TEST_PASSWORD, u.passwordHash)).toBe(true);
      expect(u.isActive).toBe(true);
    }

    const employees = await db.select().from(employee);
    expect(employees).toHaveLength(SEED_EMPLOYEES.length);
    const workers = employees.filter((e) => e.isFieldWorker);
    expect(workers).toHaveLength(2);
    for (const w of workers) {
      expect(await verifySecret(TEST_PIN, w.pinHash)).toBe(true);
      expect(users.some((u) => u.employeeId === w.id)).toBe(false);
    }
    expect(employees.filter((e) => !e.isFieldWorker).every((e) => e.pinHash === null)).toBe(true);
  });

  it("거래처·품목·창고가 종단 시나리오 시작 상태와 맞는다", async () => {
    const db = testDb();
    const partners = await db.select().from(partner);
    const byName = (n: string) => partners.find((p) => p.name === n)!;
    expect(byName("[샘플] 거래처 A")).toMatchObject({ region: "domestic", isCustomer: true, currency: "KRW" });
    expect(byName("[샘플] 해외 거래처 B")).toMatchObject({ region: "overseas", isCustomer: true, currency: "USD" });
    expect(byName("[샘플] 공급처 C")).toMatchObject({ isSupplier: true, isCustomer: false });

    const items = await db.select().from(item);
    const safety = Object.fromEntries(items.map((i) => [i.name, `${i.itemType}:${i.safetyStock}`]));
    expect(safety).toEqual({
      "[샘플] 제품 1": "finished:50.000",
      "[샘플] 제품 2": "finished:0.000",
      "[샘플] 반제품 1": "semi:0.000",
      "[샘플] 원재료 A": "raw:100.000",
      "[샘플] 부재료 B": "sub:50.000",
      "[샘플] 포장재 박스": "packaging:300.000",
    });

    const warehouses = await db.select().from(warehouse);
    expect(warehouses.map((w) => w.storageCondition).sort()).toEqual(["ambient", "chilled", "frozen"]);
  });

  it("두 번 실행해도 행 수와 내용이 같다(멱등)", async () => {
    const before = await snapshot();
    await seedBase(testDb(), TEST_SEED);
    expect(await snapshot()).toEqual(before);
  });

  it("다시 실행해도 바뀐 비밀번호를 덮어쓰지 않는다", async () => {
    const before = await snapshot();
    await seedBase(testDb(), { ...TEST_SEED, password: "another-password-9999", pin: "0000" });
    expect(await snapshot()).toEqual(before);
  });

  it("시연 시드도 두 번 실행하면 결과가 같다(멱등)", async () => {
    await seedDemo(testDb(), TEST_SEED);
    const before = await snapshot();
    await seedDemo(testDb(), TEST_SEED);
    expect(await snapshot()).toEqual(before);
  });

  it("화면에서 공석으로 만든 시드 직무는 다시 실행해도 원래 담당자가 되살아나지 않는다", async () => {
    const db = testDb();
    const open = async () =>
      (
        await db.execute<{ n: string }>(
          sql`select count(*)::text as n from position_assignment pa join position p on p.id = pa.position_id
              where p.code = 'P40-01' and pa.ended_on is null`,
        )
      ).rows[0].n;
    expect(await open()).toBe("1");
    await db.execute(
      sql`update position_assignment set ended_on = started_on, end_reason = '인수인계'
          where position_id = (select id from position where code = 'P40-01') and ended_on is null`,
    );
    const before = await snapshot();
    await seedBase(db, TEST_SEED);
    expect(await open()).toBe("0");
    expect(await snapshot()).toEqual(before);
  });

  it("비밀번호·PIN 이 없거나 형식이 틀리면 거부한다", async () => {
    await expect(seedBase(testDb(), { ...TEST_SEED, password: "" })).rejects.toThrow(/SEED_PASSWORD/);
    await expect(seedBase(testDb(), { ...TEST_SEED, pin: "12ab" })).rejects.toThrow(/SEED_PIN/);
  });
});
