import { and, asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  appUser,
  auditLog,
  department,
  employee,
  item,
  itemBarcode,
  partner,
  position,
  positionAssignment,
  session,
  warehouse,
} from "@/db/schema";
import { createSession, getSessionUser, verifySecret } from "@/lib/auth-core";
import type { Tx } from "@/lib/db";
import { ForbiddenError } from "@/lib/authz";
import { UserError } from "@/lib/errors";
import { login } from "@/modules/auth/service";
import { searchPartners } from "@/modules/company/queries";
import { savePartner, setPartnerActive } from "@/modules/company/service";
import { partnerSchema } from "@/modules/company/validators";
import { searchItems, searchWarehouses } from "@/modules/inventory/queries";
import { saveItem, saveWarehouse, setItemActive, setWarehouseActive } from "@/modules/inventory/service";
import { itemSchema, warehouseSchema } from "@/modules/inventory/validators";
import { searchDepartments, searchEmployees } from "@/modules/org/queries";
import {
  CEO_ACCOUNT_MESSAGE,
  generateInitialPassword,
  issueAccount,
  resetPassword,
  resignEmployee,
  saveDepartment,
  saveEmployee,
  setDepartmentActive,
  setEmployeePin,
  updateAccount,
} from "@/modules/org/service";
import { departmentSchema, employeeSchema } from "@/modules/org/validators";
import { createTestUser, resetData, testDb, TEST_PASSWORD } from "../helpers/db";

const NOW = new Date("2026-12-01T00:00:00Z");
const LATER = new Date("2026-12-02T00:00:00Z");

let actor: { id: number };

beforeEach(async () => {
  await resetData();
  const admin = await createTestUser({ role: "manager", departmentFunction: "admin" });
  actor = { id: admin.userId };
});

function tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return testDb().transaction(fn);
}

async function audits(entityTable: string, entityId: number) {
  return testDb()
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityTable, entityTable), eq(auditLog.entityId, String(entityId))))
    .orderBy(asc(auditLog.id));
}

async function expectUserError(promise: Promise<unknown>, message: string | RegExp): Promise<void> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, "UserError 가 나야 합니다").toBeInstanceOf(UserError);
  expect((error as UserError).message).toMatch(message);
}

function departmentInput(overrides: Record<string, string> = {}) {
  return departmentSchema.parse({ code: "D90", name: "[테스트] 품질팀", function: "production", sortOrder: "90", ...overrides });
}
function employeeInput(overrides: Record<string, string> = {}) {
  return employeeSchema.parse({ employeeNo: "E9001", name: "[테스트] 신입", ...overrides });
}
function partnerInput(overrides: Record<string, string> = {}) {
  return partnerSchema.parse({ code: "C900", name: "[테스트] 거래처", region: "domestic", currency: "KRW", isCustomer: "on", ...overrides });
}
function itemInput(overrides: Record<string, string> = {}) {
  return itemSchema.parse({
    code: "FG-900",
    name: "[테스트] 제품",
    itemType: "finished",
    unit: "박스",
    storageCondition: "frozen",
    safetyStock: "12.5",
    shelfLifeDays: "180",
    barcodes: "880001\n880002",
    ...overrides,
  });
}
function warehouseInput(overrides: Record<string, string> = {}) {
  return warehouseSchema.parse({ code: "WH-T", name: "[테스트] 창고", storageCondition: "chilled", ...overrides });
}

describe("부서", () => {
  it("등록·수정·사용 중지가 각각 감사 로그를 남긴다", async () => {
    const id = await tx((t) => saveDepartment(t, { actor, input: departmentInput(), now: NOW }));
    await tx((t) => saveDepartment(t, { actor, input: departmentInput({ id: String(id), name: "[테스트] 품질관리팀", function: "admin" }), now: LATER }));
    await tx((t) => setDepartmentActive(t, { actor, id, isActive: false, now: LATER }));

    const [row] = await testDb().select().from(department).where(eq(department.id, id));
    expect(row).toMatchObject({ code: "D90", name: "[테스트] 품질관리팀", function: "admin", sortOrder: 90, isActive: false });
    expect(row.updatedAt.toISOString()).toBe(LATER.toISOString());

    const logs = await audits("department", id);
    expect(logs.map((l) => l.action)).toEqual(["create", "update", "status"]);
    expect(logs.every((l) => l.userId === actor.id)).toBe(true);
    expect(logs[0].before).toBeNull();
    expect(logs[0].after).toMatchObject({ code: "D90", name: "[테스트] 품질팀" });
    expect(logs[1].before).toMatchObject({ name: "[테스트] 품질팀", function: "production" });
    expect(logs[1].after).toMatchObject({ name: "[테스트] 품질관리팀", function: "admin" });
    expect(logs[2].before).toMatchObject({ isActive: true });
    expect(logs[2].after).toMatchObject({ isActive: false });
  });

  it("같은 코드로는 등록도 수정도 못 하고, 실패하면 아무것도 남지 않는다", async () => {
    const first = await tx((t) => saveDepartment(t, { actor, input: departmentInput(), now: NOW }));
    const second = await tx((t) => saveDepartment(t, { actor, input: departmentInput({ code: "D91" }), now: NOW }));
    const auditCount = (await testDb().select().from(auditLog)).length;

    await expectUserError(tx((t) => saveDepartment(t, { actor, input: departmentInput({ name: "다른 이름" }), now: NOW })), "부서 코드 D90는 이미 쓰고 있습니다.");
    await expectUserError(
      tx((t) => saveDepartment(t, { actor, input: departmentInput({ id: String(second), code: "d90" }), now: NOW })),
      "부서 코드 D90는 이미 쓰고 있습니다.",
    );
    // 자기 자신의 코드는 그대로 저장할 수 있다.
    await tx((t) => saveDepartment(t, { actor, input: departmentInput({ id: String(first), name: "이름만 변경" }), now: NOW }));

    expect((await testDb().select().from(auditLog)).length).toBe(auditCount + 1);
    await expectUserError(tx((t) => saveDepartment(t, { actor, input: departmentInput({ id: "99999", code: "D99" }), now: NOW })), "부서를 찾을 수 없습니다.");
  });

  it("소속 직원이 있으면 사용 중지할 수 없고, 같은 상태로의 전환은 기록하지 않는다", async () => {
    const id = await tx((t) => saveDepartment(t, { actor, input: departmentInput(), now: NOW }));
    const employeeId = await tx((t) => saveEmployee(t, { actor, input: employeeInput({ departmentId: String(id) }), now: NOW }));
    await expectUserError(tx((t) => setDepartmentActive(t, { actor, id, isActive: false, now: NOW })), /소속 직원이 있는 부서/);

    await tx((t) => resignEmployee(t, { actor, canManageUsers: true, employeeId, resignedOn: "2026-12-01", today: "2026-12-01", now: NOW }));
    await tx((t) => setDepartmentActive(t, { actor, id, isActive: false, now: NOW }));
    await tx((t) => setDepartmentActive(t, { actor, id, isActive: false, now: NOW }));
    expect((await audits("department", id)).map((l) => l.action)).toEqual(["create", "status"]);

    // 사용 중지된 부서에는 새로 배정할 수 없다.
    await expectUserError(
      tx((t) => saveEmployee(t, { actor, input: employeeInput({ employeeNo: "E9002", departmentId: String(id) }), now: NOW })),
      "사용 중지된 부서에는 직원을 배정할 수 없습니다.",
    );
  });

  it("검색어와 상태로 걸러 조회한다", async () => {
    const id = await tx((t) => saveDepartment(t, { actor, input: departmentInput(), now: NOW }));
    await tx((t) => saveDepartment(t, { actor, input: departmentInput({ code: "D91", name: "[테스트] 100% 팀" }), now: NOW }));
    await tx((t) => setDepartmentActive(t, { actor, id, isActive: false, now: NOW }));

    expect((await searchDepartments({ q: "품질" })).map((r) => r.code)).toEqual(["D90"]);
    expect((await searchDepartments({ q: "d9" })).map((r) => r.code)).toEqual(["D90", "D91"]);
    expect((await searchDepartments({ q: "D9", status: "inactive" })).map((r) => r.code)).toEqual(["D90"]);
    expect((await searchDepartments({ q: "D9", status: "active" })).map((r) => r.code)).toEqual(["D91"]);
    // % 와 _ 는 글자 그대로 찾는다.
    expect((await searchDepartments({ q: "100%" })).map((r) => r.code)).toEqual(["D91"]);
    expect(await searchDepartments({ q: "D_0" })).toEqual([]);
  });
});

describe("직원", () => {
  it("등록·수정하고 감사 로그에 PIN 해시를 남기지 않는다", async () => {
    const departmentId = await tx((t) => saveDepartment(t, { actor, input: departmentInput(), now: NOW }));
    const id = await tx((t) =>
      saveEmployee(t, { actor, input: employeeInput({ departmentId: String(departmentId), isFieldWorker: "on", hiredOn: "2026-11-01" }), now: NOW }),
    );
    await tx((t) => setEmployeePin(t, { actor, employeeId: id, pin: "2468", now: NOW }));
    await tx((t) =>
      saveEmployee(t, {
        actor,
        input: employeeInput({ id: String(id), departmentId: String(departmentId), isFieldWorker: "on", status: "on_leave", jobTitle: "주임" }),
        now: LATER,
      }),
    );

    const [row] = await testDb().select().from(employee).where(eq(employee.id, id));
    expect(row).toMatchObject({ employeeNo: "E9001", status: "on_leave", jobTitle: "주임", isFieldWorker: true, departmentId });
    expect(await verifySecret("2468", row.pinHash)).toBe(true);

    const logs = await audits("employee", id);
    expect(logs.map((l) => l.action)).toEqual(["create", "pin", "update"]);
    expect(logs[2].before).toMatchObject({ status: "active", jobTitle: null });
    expect(logs[2].after).toMatchObject({ status: "on_leave", jobTitle: "주임" });
    expect(JSON.stringify(logs)).not.toContain("2468");
    expect(JSON.stringify(logs)).not.toContain("scrypt$");
    expect(JSON.stringify(logs)).not.toMatch(/pinHash|pin_hash/);

    const [listed] = await searchEmployees({ q: "E9001" });
    expect(listed).toMatchObject({ hasPin: true, accountId: null, departmentName: "[테스트] 품질팀" });
    expect(Object.keys(listed)).not.toContain("pinHash");
  });

  it("같은 사번은 거부한다", async () => {
    await tx((t) => saveEmployee(t, { actor, input: employeeInput(), now: NOW }));
    await expectUserError(tx((t) => saveEmployee(t, { actor, input: employeeInput({ name: "다른 사람" }), now: NOW })), "사번 E9001는 이미 쓰고 있습니다.");
    expect((await testDb().select().from(employee).where(eq(employee.employeeNo, "E9001"))).length).toBe(1);
  });

  it("PIN 은 현장 작업자에게만 설정한다", async () => {
    const id = await tx((t) => saveEmployee(t, { actor, input: employeeInput(), now: NOW }));
    await expectUserError(tx((t) => setEmployeePin(t, { actor, employeeId: id, pin: "1234", now: NOW })), /현장 작업자로 지정된 직원만/);
    await expectUserError(tx((t) => setEmployeePin(t, { actor, employeeId: id, pin: "12", now: NOW })), "PIN은 숫자 4자리여야 합니다.");
  });

  it("퇴사 처리: 직무 배정 종료 + 계정 비활성 + 세션 삭제를 한 번에 하고 되돌릴 수 없다", async () => {
    const db = testDb();
    const departmentId = await tx((t) => saveDepartment(t, { actor, input: departmentInput(), now: NOW }));
    const id = await tx((t) => saveEmployee(t, { actor, input: employeeInput({ departmentId: String(departmentId), hiredOn: "2026-11-01" }), now: NOW }));
    const { userId } = await tx((t) => issueAccount(t, { actor, employeeId: id, role: "staff", isAdmin: false, password: TEST_PASSWORD, now: NOW }));
    const { token } = await createSession(db, { userId, role: "staff", now: NOW });
    const [pos] = await db.insert(position).values({ code: "P90-01", departmentId, name: "[테스트] 품질 담당" }).returning({ id: position.id });
    await db.insert(positionAssignment).values({ positionId: pos.id, employeeId: id, startedOn: "2026-11-10" });

    await expectUserError(tx((t) => resignEmployee(t, { actor, canManageUsers: true, employeeId: id, resignedOn: "2026-10-31", today: "2026-12-01", now: NOW })), "퇴사일이 입사일보다 빠릅니다.");
    await expectUserError(
      tx((t) => resignEmployee(t, { actor, canManageUsers: true, employeeId: id, resignedOn: "2026-11-05", today: "2026-12-01", now: NOW })),
      "퇴사일이 맡고 있는 직무의 시작일보다 빠릅니다.",
    );
    // 실패한 시도는 아무것도 바꾸지 않는다.
    expect((await db.select().from(employee).where(eq(employee.id, id)))[0].status).toBe("active");
    expect(await getSessionUser(db, token, NOW)).not.toBeNull();

    await tx((t) => resignEmployee(t, { actor, canManageUsers: true, employeeId: id, resignedOn: "2026-12-15", today: "2026-12-15", now: LATER }));

    const [row] = await db.select().from(employee).where(eq(employee.id, id));
    expect(row).toMatchObject({ status: "resigned", resignedOn: "2026-12-15" });
    const [assignment] = await db.select().from(positionAssignment).where(eq(positionAssignment.employeeId, id));
    expect(assignment).toMatchObject({ endedOn: "2026-12-15", endReason: "퇴사" });
    const [account] = await db.select().from(appUser).where(eq(appUser.id, userId));
    expect(account.isActive).toBe(false);
    expect(await db.select().from(session).where(eq(session.userId, userId))).toEqual([]);
    expect(await getSessionUser(db, token, LATER)).toBeNull();
    expect(await tx((t) => login(t, { loginId: "E9001", password: TEST_PASSWORD, now: LATER }))).toEqual({ ok: false, reason: "invalid" });

    const logs = await audits("employee", id);
    expect(logs.at(-1)).toMatchObject({ action: "resign", userId: actor.id });
    expect(logs.at(-1)?.after).toMatchObject({ status: "resigned", accountDeactivated: true });

    await expectUserError(tx((t) => resignEmployee(t, { actor, canManageUsers: true, employeeId: id, resignedOn: "2026-12-16", today: "2026-12-16", now: LATER })), "이미 퇴사 처리된 직원입니다.");
    // 일반 수정으로는 재직 상태가 돌아오지 않고, 계정도 다시 켤 수 없다.
    await tx((t) => saveEmployee(t, { actor, input: employeeInput({ id: String(id), departmentId: String(departmentId), status: "active" }), now: LATER }));
    expect((await db.select().from(employee).where(eq(employee.id, id)))[0].status).toBe("resigned");
    await expectUserError(
      tx((t) => updateAccount(t, { actor, input: { userId, role: "staff", isAdmin: false, isActive: true }, now: LATER })),
      "퇴사한 직원의 계정은 다시 사용할 수 없습니다.",
    );
    await expectUserError(
      tx((t) => issueAccount(t, { actor, employeeId: id, role: "staff", isAdmin: false, password: TEST_PASSWORD, now: LATER })),
      "퇴사한 직원에게는 계정을 발급할 수 없습니다.",
    );

    expect((await searchEmployees({ status: "current" })).map((r) => r.employeeNo)).not.toContain("E9001");
    expect((await searchEmployees({ status: "resigned" })).map((r) => r.employeeNo)).toEqual(["E9001"]);
  });

  it("본인은 퇴사 처리할 수 없다", async () => {
    const [self] = await testDb().select({ employeeId: appUser.employeeId }).from(appUser).where(eq(appUser.id, actor.id));
    await expectUserError(
      tx((t) => resignEmployee(t, { actor, canManageUsers: true, employeeId: self.employeeId!, resignedOn: "2026-12-01", today: "2026-12-01", now: NOW })),
      "본인은 퇴사 처리할 수 없습니다.",
    );
  });
});

describe("퇴사 처리와 계정 관리 권한", () => {
  it("계정 관리 권한이 없는 관리 부서장은 대표·시스템 관리자·일반 계정 보유 직원을 퇴사 처리할 수 없다", async () => {
    const db = testDb();
    const ceo = await createTestUser({ role: "ceo", departmentFunction: null });
    const sysAdmin = await createTestUser({ role: "staff", isAdmin: true });
    const staff = await createTestUser({ role: "staff", departmentFunction: "sales" });
    const ceoSession = await createSession(db, { userId: ceo.userId, role: "ceo", now: NOW });
    const auditCount = (await db.select().from(auditLog)).length;

    for (const target of [ceo, sysAdmin, staff]) {
      const error = await tx((t) =>
        resignEmployee(t, { actor, canManageUsers: false, employeeId: target.employeeId!, resignedOn: "2026-12-01", today: "2026-12-01", now: NOW }),
      ).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(ForbiddenError);
      expect((error as Error).message).toBe("로그인 계정이 있는 직원의 퇴사 처리는 대표 또는 시스템 관리자만 할 수 있습니다.");
      expect((await db.select().from(employee).where(eq(employee.id, target.employeeId!)))[0].status).toBe("active");
      expect((await db.select().from(appUser).where(eq(appUser.id, target.userId)))[0].isActive).toBe(true);
    }
    // 대표의 세션도 그대로이고 아무 기록도 남지 않았다.
    expect(await getSessionUser(db, ceoSession.token, NOW)).not.toBeNull();
    expect((await db.select().from(auditLog)).length).toBe(auditCount);
  });

  it("계정이 없는 직원은 계정 관리 권한 없이도 퇴사 처리할 수 있다", async () => {
    const id = await tx((t) => saveEmployee(t, { actor, input: employeeInput({ isFieldWorker: "on" }), now: NOW }));
    await tx((t) => resignEmployee(t, { actor, canManageUsers: false, employeeId: id, resignedOn: "2026-12-01", today: "2026-12-01", now: NOW }));
    expect((await testDb().select().from(employee).where(eq(employee.id, id)))[0]).toMatchObject({ status: "resigned", resignedOn: "2026-12-01" });
  });

  it("대표의 퇴사 처리는 대표만 하고, 마지막 대표·시스템 관리자 계정은 끌 수 없다", async () => {
    const db = testDb();
    const ceo = await createTestUser({ role: "ceo", departmentFunction: null });
    const sysAdmin = await createTestUser({ role: "manager", isAdmin: true, departmentFunction: "admin" });
    const sysActor = { id: sysAdmin.userId };

    // 대표 계정의 퇴사 처리는 대표만 한다(M14: 시스템 관리자가 대표 계정을 끄고 재설정해 대표로 로그인하는 길을 막는다).
    await expect(
      tx((t) => resignEmployee(t, { actor: sysActor, canManageUsers: true, employeeId: ceo.employeeId!, resignedOn: "2026-12-01", today: "2026-12-01", now: NOW })),
    ).rejects.toThrow(new ForbiddenError(CEO_ACCOUNT_MESSAGE));
    expect((await db.select().from(appUser).where(eq(appUser.id, ceo.userId)))[0].isActive).toBe(true);
    // 다른 대표는 할 수 있다(시스템 관리자가 남아 있으므로 마지막 계정 관리자 보호에도 걸리지 않는다).
    const otherCeo = await createTestUser({ role: "ceo", departmentFunction: null });
    await tx((t) => resignEmployee(t, { actor: { id: otherCeo.userId }, canManageUsers: true, employeeId: ceo.employeeId!, resignedOn: "2026-12-01", today: "2026-12-01", now: NOW }));
    expect((await db.select().from(appUser).where(eq(appUser.id, ceo.userId)))[0].isActive).toBe(false);
    await db.update(appUser).set({ isActive: false }).where(eq(appUser.id, otherCeo.userId));

    // 이제 시스템 관리자가 마지막이다. 다른 사람이 퇴사 처리하거나 계정을 끄거나 권한을 내리지 못한다.
    const LAST = /대표 또는 시스템 관리자 계정이 하나는 남아 있어야 합니다/;
    await expectUserError(
      tx((t) => resignEmployee(t, { actor, canManageUsers: true, employeeId: sysAdmin.employeeId!, resignedOn: "2026-12-02", today: "2026-12-02", now: LATER })),
      LAST,
    );
    await expectUserError(
      tx((t) => updateAccount(t, { actor, input: { userId: sysAdmin.userId, role: "manager", isAdmin: true, isActive: false }, now: LATER })),
      LAST,
    );
    await expectUserError(
      tx((t) => updateAccount(t, { actor, input: { userId: sysAdmin.userId, role: "manager", isAdmin: false, isActive: true }, now: LATER })),
      LAST,
    );
    expect((await db.select().from(appUser).where(eq(appUser.id, sysAdmin.userId)))[0]).toMatchObject({ isAdmin: true, isActive: true });
    expect((await db.select().from(employee).where(eq(employee.id, sysAdmin.employeeId!)))[0].status).toBe("active");

    // 퇴사한 대표의 계정은 남은 관리자로 세지 않는다(is_active 를 DB 에서 직접 켜 두어도).
    await db.update(appUser).set({ isActive: true }).where(eq(appUser.id, ceo.userId));
    await expectUserError(
      tx((t) => updateAccount(t, { actor, input: { userId: sysAdmin.userId, role: "manager", isAdmin: true, isActive: false }, now: LATER })),
      LAST,
    );

    // 다른 대표 계정이 생기면 내릴 수 있다.
    await createTestUser({ role: "ceo", departmentFunction: null });
    await tx((t) => updateAccount(t, { actor, input: { userId: sysAdmin.userId, role: "manager", isAdmin: false, isActive: true }, now: LATER }));
    expect((await db.select().from(appUser).where(eq(appUser.id, sysAdmin.userId)))[0]).toMatchObject({ isAdmin: false, isActive: true });
  });
});

describe("계정", () => {
  async function newEmployee(): Promise<number> {
    return tx((t) => saveEmployee(t, { actor, input: employeeInput(), now: NOW }));
  }

  it("발급하면 사번으로 로그인되고 첫 로그인 때 비밀번호 변경이 강제된다", async () => {
    const employeeId = await newEmployee();
    const password = generateInitialPassword();
    expect(password).toMatch(/^[A-Za-z2-9]{12}$/);
    const issued = await tx((t) => issueAccount(t, { actor, employeeId, role: "manager", isAdmin: false, password, now: NOW }));
    expect(issued.loginId).toBe("E9001");

    const [account] = await testDb().select().from(appUser).where(eq(appUser.id, issued.userId));
    expect(account).toMatchObject({ loginId: "E9001", employeeId, role: "manager", isAdmin: false, isActive: true, mustChangePassword: true });
    expect(account.passwordHash).not.toContain(password);
    expect(await tx((t) => login(t, { loginId: "E9001", password, now: NOW }))).toMatchObject({ ok: true, mustChangePassword: true, role: "manager" });

    const logs = await audits("app_user", issued.userId);
    expect(logs[0]).toMatchObject({ action: "create", userId: actor.id });
    expect(logs[0].after).toMatchObject({ loginId: "E9001", role: "manager" });
    expect(JSON.stringify(logs)).not.toContain(password);
    expect(JSON.stringify(logs)).not.toContain("scrypt$");

    await expectUserError(tx((t) => issueAccount(t, { actor, employeeId, role: "staff", isAdmin: false, password, now: NOW })), "이미 계정이 있는 직원입니다.");
    // 계정이 있으면 사번(로그인 ID)을 바꾸지 못한다.
    await expectUserError(
      tx((t) => saveEmployee(t, { actor, input: employeeInput({ id: String(employeeId), employeeNo: "E9009" }), now: NOW })),
      "계정이 발급된 직원의 사번은 바꿀 수 없습니다.",
    );
    expect((await searchEmployees({ q: "E9001" }))[0]).toMatchObject({ accountId: issued.userId, accountRole: "manager", accountIsActive: true });
  });

  it("사번과 같은 로그인 ID 를 다른 계정이 쓰고 있으면 발급하지 않는다", async () => {
    const employeeId = await newEmployee();
    await testDb().insert(appUser).values({ loginId: "E9001", displayName: "[테스트] 단말", passwordHash: "x", role: "floor" });
    await expectUserError(
      tx((t) => issueAccount(t, { actor, employeeId, role: "staff", isAdmin: false, password: TEST_PASSWORD, now: NOW })),
      "로그인 ID E9001는 다른 계정이 쓰고 있습니다.",
    );
    await expectUserError(
      tx((t) => issueAccount(t, { actor, employeeId, role: "staff", isAdmin: false, password: "short", now: NOW })),
      "비밀번호는 8자 이상이어야 합니다.",
    );
  });

  it("역할 변경·비활성은 세션을 지우고 감사 로그를 남긴다", async () => {
    const db = testDb();
    // 시스템 관리자로 올렸다가 끄는 시나리오라, 계정 관리자가 한 명 더 있어야 한다(마지막 관리자 보호).
    await createTestUser({ role: "ceo", departmentFunction: null });
    const employeeId = await newEmployee();
    const { userId } = await tx((t) => issueAccount(t, { actor, employeeId, role: "staff", isAdmin: false, password: TEST_PASSWORD, now: NOW }));
    const first = await createSession(db, { userId, role: "staff", now: NOW });

    await tx((t) => updateAccount(t, { actor, input: { userId, role: "manager", isAdmin: true, isActive: true }, now: LATER }));
    expect(await getSessionUser(db, first.token, LATER)).toBeNull();
    expect((await db.select().from(appUser).where(eq(appUser.id, userId)))[0]).toMatchObject({ role: "manager", isAdmin: true, isActive: true });

    const second = await createSession(db, { userId, role: "manager", now: LATER });
    await tx((t) => updateAccount(t, { actor, input: { userId, role: "manager", isAdmin: true, isActive: false }, now: LATER }));
    expect(await getSessionUser(db, second.token, LATER)).toBeNull();
    expect(await tx((t) => login(t, { loginId: "E9001", password: TEST_PASSWORD, now: LATER }))).toEqual({ ok: false, reason: "invalid" });

    // 바뀐 것이 없으면 기록하지 않는다.
    await tx((t) => updateAccount(t, { actor, input: { userId, role: "manager", isAdmin: true, isActive: false }, now: LATER }));
    const logs = await audits("app_user", userId);
    expect(logs.map((l) => l.action)).toEqual(["create", "update", "update"]);
    expect(logs[1].before).toMatchObject({ role: "staff", isAdmin: false });
    expect(logs[1].after).toMatchObject({ role: "manager", isAdmin: true });
    expect(logs[2].after).toMatchObject({ isActive: false });

    await tx((t) => updateAccount(t, { actor, input: { userId, role: "manager", isAdmin: true, isActive: true }, now: LATER }));
    expect(await tx((t) => login(t, { loginId: "E9001", password: TEST_PASSWORD, now: LATER }))).toMatchObject({ ok: true });
  });

  it("본인 계정과 현장 단말 계정은 바꿀 수 없다", async () => {
    await expectUserError(
      tx((t) => updateAccount(t, { actor, input: { userId: actor.id, role: "staff", isAdmin: false, isActive: true }, now: NOW })),
      "본인 계정의 역할과 사용 여부는 바꿀 수 없습니다.",
    );
    await expectUserError(tx((t) => resetPassword(t, { actor, userId: actor.id, password: TEST_PASSWORD, now: NOW })), "본인 비밀번호는 설정 화면에서 바꿔 주세요.");

    const terminal = await createTestUser({ role: "floor" });
    await expectUserError(
      tx((t) => updateAccount(t, { actor, input: { userId: terminal.userId, role: "ceo", isAdmin: true, isActive: true }, now: NOW })),
      "현장 단말 계정은 여기서 바꿀 수 없습니다.",
    );
    await expectUserError(tx((t) => resetPassword(t, { actor, userId: terminal.userId, password: TEST_PASSWORD, now: NOW })), "현장 단말 계정은 여기서 바꿀 수 없습니다.");
    expect((await testDb().select().from(appUser).where(eq(appUser.id, terminal.userId)))[0]).toMatchObject({ role: "floor", isAdmin: false });
  });

  it("초기 비밀번호 재설정: 새 비밀번호로만 로그인되고 변경 강제·세션 삭제·잠금 해제", async () => {
    const db = testDb();
    const target = await createTestUser({ role: "staff", departmentFunction: "sales" });
    await db.update(appUser).set({ failedLoginCount: 3, lockedUntil: new Date(NOW.getTime() + 60_000) }).where(eq(appUser.id, target.userId));
    const { token } = await createSession(db, { userId: target.userId, role: "staff", now: NOW });

    const password = generateInitialPassword();
    const result = await tx((t) => resetPassword(t, { actor, userId: target.userId, password, now: NOW }));
    expect(result.loginId).toBe(target.loginId);

    expect(await getSessionUser(db, token, NOW)).toBeNull();
    const [account] = await db.select().from(appUser).where(eq(appUser.id, target.userId));
    expect(account).toMatchObject({ mustChangePassword: true, failedLoginCount: 0, lockedUntil: null });
    expect(await tx((t) => login(t, { loginId: target.loginId, password: TEST_PASSWORD, now: NOW }))).toEqual({ ok: false, reason: "invalid" });
    expect(await tx((t) => login(t, { loginId: target.loginId, password, now: NOW }))).toMatchObject({ ok: true, mustChangePassword: true });

    const logs = await audits("app_user", target.userId);
    expect(logs.find((l) => l.action === "password_reset")).toMatchObject({ userId: actor.id });
    expect(JSON.stringify(logs)).not.toContain(password);
    expect(JSON.stringify(logs)).not.toContain("scrypt$");
  });
});

describe("거래처", () => {
  it("등록·수정·사용 중지와 감사 로그", async () => {
    const id = await tx((t) => savePartner(t, { actor, input: partnerInput({ contactName: "담당자", showInBrochure: "on" }), now: NOW }));
    await tx((t) =>
      savePartner(t, { actor, input: partnerInput({ id: String(id), region: "overseas", currency: "usd", isSupplier: "on", country: "US" }), now: LATER }),
    );
    await tx((t) => setPartnerActive(t, { actor, id, isActive: false, now: LATER }));

    const [row] = await testDb().select().from(partner).where(eq(partner.id, id));
    expect(row).toMatchObject({
      code: "C900",
      region: "overseas",
      currency: "USD",
      isCustomer: true,
      isSupplier: true,
      country: "US",
      // 폼에서 비운 값은 지워진다.
      contactName: null,
      showInBrochure: false,
      isActive: false,
    });
    const logs = await audits("partner", id);
    expect(logs.map((l) => l.action)).toEqual(["create", "update", "status"]);
    expect(logs[1].before).toMatchObject({ currency: "KRW", contactName: "담당자" });
    expect(logs[1].after).toMatchObject({ currency: "USD", contactName: null });
    expect(logs.every((l) => l.userId === actor.id)).toBe(true);

    expect((await searchPartners({ status: "active" })).map((r) => r.code)).toEqual([]);
    expect((await searchPartners({ kind: "supplier", region: "overseas", status: "inactive" })).map((r) => r.code)).toEqual(["C900"]);
    expect((await searchPartners({ kind: "supplier", region: "domestic" })).map((r) => r.code)).toEqual([]);
  });

  it("같은 코드는 거부한다", async () => {
    await tx((t) => savePartner(t, { actor, input: partnerInput(), now: NOW }));
    await expectUserError(tx((t) => savePartner(t, { actor, input: partnerInput({ name: "다른 거래처" }), now: NOW })), "거래처 코드 C900는 이미 쓰고 있습니다.");
    expect((await testDb().select().from(partner)).length).toBe(1);
    expect((await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "partner"))).length).toBe(1);
  });
});

describe("품목", () => {
  it("바코드 여러 개와 함께 등록하고, 수정하면 바코드가 입력한 목록과 같아진다", async () => {
    const id = await tx((t) => saveItem(t, { actor, input: itemInput({ showInBrochure: "on", brochureText: "[테스트] 소개 문구" }), now: NOW }));
    const [created] = await testDb().select().from(item).where(eq(item.id, id));
    expect(created).toMatchObject({
      code: "FG-900",
      itemType: "finished",
      unit: "박스",
      storageCondition: "frozen",
      safetyStock: "12.500",
      shelfLifeDays: 180,
      showInBrochure: true,
      brochureText: "[테스트] 소개 문구",
      isActive: true,
    });

    await tx((t) =>
      saveItem(t, { actor, input: itemInput({ id: String(id), safetyStock: "30", shelfLifeDays: "", storageCondition: "chilled", barcodes: "880002\n880003" }), now: LATER }),
    );
    const [updated] = await testDb().select().from(item).where(eq(item.id, id));
    expect(updated).toMatchObject({ safetyStock: "30.000", shelfLifeDays: null, storageCondition: "chilled", showInBrochure: false, brochureText: null });
    const codes = await testDb().select({ barcode: itemBarcode.barcode }).from(itemBarcode).where(eq(itemBarcode.itemId, id)).orderBy(asc(itemBarcode.barcode));
    expect(codes.map((c) => c.barcode)).toEqual(["880002", "880003"]);

    const logs = await audits("item", id);
    expect(logs.map((l) => l.action)).toEqual(["create", "update"]);
    expect(logs[0].after).toMatchObject({ code: "FG-900", barcodes: ["880001", "880002"] });
    expect(logs[1].before).toMatchObject({ safetyStock: "12.500", barcodes: ["880001", "880002"] });
    expect(logs[1].after).toMatchObject({ safetyStock: "30.000", barcodes: ["880002", "880003"] });

    const [listed] = await searchItems({ q: "880003" });
    expect(listed).toMatchObject({ code: "FG-900", barcodes: ["880002", "880003"] });
    expect(await searchItems({ q: "880001" })).toEqual([]);
  });

  it("같은 코드와 다른 품목이 쓰는 바코드는 거부하고, 실패하면 품목도 만들지 않는다", async () => {
    await tx((t) => saveItem(t, { actor, input: itemInput(), now: NOW }));
    await expectUserError(tx((t) => saveItem(t, { actor, input: itemInput({ name: "다른 품목", barcodes: "" }), now: NOW })), "품목 코드 FG-900는 이미 쓰고 있습니다.");
    await expectUserError(
      tx((t) => saveItem(t, { actor, input: itemInput({ code: "FG-901", barcodes: "880009\n880002" }), now: NOW })),
      "바코드 880002는 품목 FG-900에 이미 등록돼 있습니다.",
    );
    expect((await testDb().select().from(item)).map((r) => r.code)).toEqual(["FG-900"]);
    expect((await testDb().select().from(itemBarcode)).length).toBe(2);
    expect((await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "item"))).length).toBe(1);
  });

  it("사용 중지·다시 사용과 필터", async () => {
    const id = await tx((t) => saveItem(t, { actor, input: itemInput(), now: NOW }));
    await tx((t) => saveItem(t, { actor, input: itemInput({ code: "RM-900", name: "[테스트] 원재료", itemType: "raw", unit: "kg", barcodes: "" }), now: NOW }));
    await tx((t) => setItemActive(t, { actor, id, isActive: false, now: LATER }));

    expect((await testDb().select().from(item).where(eq(item.id, id)))[0].isActive).toBe(false);
    expect((await searchItems({ status: "active" })).map((r) => r.code)).toEqual(["RM-900"]);
    expect((await searchItems({ status: "inactive" })).map((r) => r.code)).toEqual(["FG-900"]);
    expect((await searchItems({ itemType: "raw" })).map((r) => r.code)).toEqual(["RM-900"]);
    expect((await searchItems({ q: "테스트" })).map((r) => r.code)).toEqual(["FG-900", "RM-900"]);
    // 사용 중지해도 행과 바코드는 그대로 남는다(삭제 아님).
    expect((await testDb().select().from(itemBarcode).where(eq(itemBarcode.itemId, id))).length).toBe(2);

    await tx((t) => setItemActive(t, { actor, id, isActive: true, now: LATER }));
    const logs = await audits("item", id);
    expect(logs.map((l) => l.action)).toEqual(["create", "status", "status"]);
    expect(logs[1].after).toMatchObject({ isActive: false });
    expect(logs[2].after).toMatchObject({ isActive: true });
    await expectUserError(tx((t) => setItemActive(t, { actor, id: 99999, isActive: false, now: LATER })), "품목을 찾을 수 없습니다.");
  });
});

describe("창고", () => {
  it("등록·수정·사용 중지·중복 코드 거부와 감사 로그", async () => {
    const id = await tx((t) => saveWarehouse(t, { actor, input: warehouseInput(), now: NOW }));
    await tx((t) => saveWarehouse(t, { actor, input: warehouseInput({ id: String(id), name: "[테스트] 냉동 창고", storageCondition: "frozen" }), now: LATER }));
    await expectUserError(tx((t) => saveWarehouse(t, { actor, input: warehouseInput({ name: "또 다른 창고" }), now: LATER })), "창고 코드 WH-T는 이미 쓰고 있습니다.");
    await tx((t) => setWarehouseActive(t, { actor, id, isActive: false, now: LATER }));

    const [row] = await testDb().select().from(warehouse).where(eq(warehouse.id, id));
    expect(row).toMatchObject({ code: "WH-T", name: "[테스트] 냉동 창고", storageCondition: "frozen", isActive: false });
    expect((await testDb().select().from(warehouse)).length).toBe(1);

    const logs = await audits("warehouse", id);
    expect(logs.map((l) => l.action)).toEqual(["create", "update", "status"]);
    expect(logs[1].before).toMatchObject({ storageCondition: "chilled" });
    expect(logs[1].after).toMatchObject({ storageCondition: "frozen" });
    expect(logs.every((l) => l.userId === actor.id)).toBe(true);

    expect((await searchWarehouses({ status: "active" })).length).toBe(0);
    expect((await searchWarehouses({ q: "냉동", status: "inactive" })).map((r) => r.code)).toEqual(["WH-T"]);
  });
});
