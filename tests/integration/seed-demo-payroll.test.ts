import { eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { appUser, employee, notification, payrollRun, payrollSlip } from "@/db/schema";
import { seedBase } from "@/db/seed/base";
import { seedDemo } from "@/db/seed/demo";
import { seedDemoHr } from "@/db/seed/demo-hr";
import { PAYROLL_SAMPLE_BASIS, PAYROLL_SAMPLE_NOTE, PAYROLL_SAMPLE_SLIPS, seedDemoPayroll } from "@/db/seed/demo-payroll";
import { setTestClock } from "@/lib/clock";
import { setSetting } from "@/lib/settings";
import { correctAttendance } from "@/modules/hr/attendance-service";
import { readFrozenAttendance } from "@/modules/hr/payroll-labels";
import { PAYROLL_OFFICER_KEY } from "@/modules/hr/payroll-access";
import { getPayrollOfficerIds, getSlipHoldUserIds } from "@/modules/hr/payroll-officers";
import { getPayrollLedger, listMySlips } from "@/modules/hr/payroll-queries";
import { attendanceLockedMessage } from "@/modules/hr/period-lock";
import { resetData, TEST_SEED, testDb } from "../helpers/db";

/**
 * 시연 시드의 급여 단계(src/db/seed/demo-payroll.ts). 기준일 D = 2026-12-01 → 급여 월 2026-11.
 * 금액은 [샘플] 둥근 숫자이고 계산한 값이 아니다.
 */
const D = TEST_SEED.startedOn;

describe("시연 시드: 급여(M14)", () => {
  beforeAll(async () => {
    setTestClock(`${D}T09:00:00+09:00`);
    await resetData();
    await seedDemo(testDb(), TEST_SEED);
  });

  it("급여 담당자를 아무도 지정하지 않는다(공용 시드 비밀번호를 쓰는 [샘플] 계정에 급여 권한을 얹지 않는다)", async () => {
    expect(await getPayrollOfficerIds(testDb())).toEqual([]);
    expect(await getSlipHoldUserIds(testDb())).toEqual([]);
    const titles = (await testDb().select({ title: notification.title }).from(notification)).map((n) => n.title);
    expect(titles.some((t) => t.includes("급여 담당자로 지정"))).toBe(false);
    // 급여 월·명세는 모두 대표가 만들었다. 시스템 관리자(S4001)·관리 직원(S4002)은 급여대장을 보지 못한다
    const accounts = await testDb().select({ id: appUser.id, loginId: appUser.loginId, role: appUser.role, isAdmin: appUser.isAdmin }).from(appUser).where(inArray(appUser.loginId, ["S0001", "S4001", "S4002"]));
    const byLogin = new Map(accounts.map((a) => [a.loginId, a]));
    const [run] = await testDb().select({ createdBy: payrollRun.createdBy, confirmedBy: payrollRun.confirmedBy }).from(payrollRun);
    expect(run).toEqual({ createdBy: byLogin.get("S0001")?.id, confirmedBy: byLogin.get("S0001")?.id });
    const slips = await testDb().select({ createdBy: payrollSlip.createdBy }).from(payrollSlip);
    expect(slips.every((s) => s.createdBy === byLogin.get("S0001")?.id)).toBe(true);
    for (const login of ["S4001", "S4002"]) expect(await getPayrollLedger(byLogin.get(login), "2026-11", testDb())).toBeNull();
  });

  it("지난달 급여가 네 사람 확정돼 있고 금액·항목이 [샘플]이다", async () => {
    const [run] = await testDb().select().from(payrollRun);
    expect(run).toMatchObject({ payMonth: "2026-11-01", status: "confirmed", revision: 1, payOn: "2026-12-10", note: PAYROLL_SAMPLE_NOTE });
    const [ceo] = await testDb().select({ id: appUser.id, role: appUser.role }).from(appUser).where(eq(appUser.loginId, "S0001"));
    const ledger = await getPayrollLedger(ceo, "2026-11", testDb());
    expect(ledger?.rows.map((r) => r.employee.employeeNo).sort()).toEqual(PAYROLL_SAMPLE_SLIPS.map((s) => s[0]).sort());
    // 2,500,000 + 100,000 + 2,500,000 + 3,000,000 + 200,000 + 3,000,000 + 100,000 = 11,400,000 / 공제 1,120,000
    expect(ledger?.totals).toEqual({ slipCount: 4, gross: "11400000.00", deduction: "1120000.00", net: "10280000.00" });
    for (const row of ledger?.rows ?? []) {
      for (const item of row.slip.items) {
        expect(item.label.startsWith("[샘플]")).toBe(true);
        expect(item.basis).toBe(PAYROLL_SAMPLE_BASIS);
        expect(Number(item.amount) % 10000).toBe(0);
      }
      // 확정 때 근태 요약이 얼어 있다(근태 시연의 네 사람은 근무 형태가 있다)
      expect(row.attendance?.month).toBe("2026-11");
    }
  });

  it("본인은 자기 명세만 보고, 계정이 있는 직원에게 금액 없는 알림이 갔다", async () => {
    const [staff] = await testDb().select({ id: appUser.id, employeeId: appUser.employeeId }).from(appUser).where(eq(appUser.loginId, "S4002"));
    const mine = await listMySlips(staff, testDb());
    expect(mine.map((s) => [s.month, s.net])).toEqual([["2026-11", "2790000.00"]]);
    const notes = await testDb().select().from(notification).where(eq(notification.recipientUserId, staff.id));
    const payroll = notes.filter((n) => n.kind === "payroll");
    expect(payroll.map((n) => n.title)).toEqual(["11월 급여명세서가 등록되었습니다"]);
    expect(JSON.stringify(payroll)).not.toMatch(/\d{3},?\d{3}/);
  });

  it("확정됐으므로 지난달 근태는 잠겨 있다", async () => {
    const [head] = await testDb().select({ id: appUser.id, employeeId: appUser.employeeId, role: appUser.role }).from(appUser).where(eq(appUser.loginId, "S4001"));
    const [worker] = await testDb().select({ id: employee.id }).from(employee).where(eq(employee.employeeNo, "S2011"));
    await expect(
      testDb().transaction((tx) => correctAttendance(tx, { actor: { ...head, actingEmployeeId: null }, input: { employeeId: worker.id, workDate: "2026-11-20", inMin: 540, outMin: 1080, breakMinutes: null, note: null, reason: "[테스트]" }, today: D, now: new Date(`${D}T10:00:00+09:00`) })),
    ).rejects.toThrow(attendanceLockedMessage("2026-11-01"));
  });

  it("다시 돌려도 그대로이고, 급여 월이 이미 있는 DB 에는 아무것도 얹지 않는다", async () => {
    const before = JSON.stringify([await testDb().select().from(payrollRun), await testDb().select().from(payrollSlip).orderBy(payrollSlip.id)]);
    await seedDemoPayroll(testDb(), TEST_SEED);
    await seedDemoPayroll(testDb(), { ...TEST_SEED, startedOn: "2027-03-15" });
    expect(JSON.stringify([await testDb().select().from(payrollRun), await testDb().select().from(payrollSlip).orderBy(payrollSlip.id)])).toBe(before);
  });

  it("[샘플]이 아닌 직원에게는 급여를 붙이지 않고, 대표가 [샘플]이 아니거나 담당자가 이미 지정돼 있으면 아무것도 하지 않는다", async () => {
    await resetData();
    await seedBase(testDb(), TEST_SEED);
    await seedDemoHr(testDb(), TEST_SEED);
    await testDb().update(employee).set({ name: "실제 직원" }).where(eq(employee.employeeNo, "S2002"));
    await seedDemoPayroll(testDb(), TEST_SEED);
    const slips = await testDb().select({ no: employee.employeeNo }).from(payrollSlip).innerJoin(employee, eq(employee.id, payrollSlip.employeeId));
    expect(slips.map((s) => s.no).sort()).toEqual(["S2011", "S2012", "S4002"]);

    await resetData();
    await seedBase(testDb(), TEST_SEED);
    await seedDemoHr(testDb(), TEST_SEED);
    await testDb().update(employee).set({ name: "실제 대표" }).where(eq(employee.employeeNo, "S0001"));
    await seedDemoPayroll(testDb(), TEST_SEED);
    expect(await testDb().select().from(payrollRun)).toEqual([]);
    expect(await getPayrollOfficerIds(testDb())).toEqual([]);

    // 급여 담당자가 이미 지정돼 있는 DB(실제로 쓰는 중) 에는 얹지 않는다
    await resetData();
    await seedBase(testDb(), TEST_SEED);
    await seedDemoHr(testDb(), TEST_SEED);
    const [staff] = await testDb().select({ id: appUser.id }).from(appUser).where(eq(appUser.loginId, "S4002"));
    await setSetting(testDb(), PAYROLL_OFFICER_KEY, [staff.id]);
    await seedDemoPayroll(testDb(), TEST_SEED);
    expect(await testDb().select().from(payrollRun)).toEqual([]);
    expect(await getPayrollOfficerIds(testDb())).toEqual([staff.id]);
  });

  it("기준일이 월말이어도(근태 시연의 입사일이 이번 달) 지난달 급여가 만들어진다", async () => {
    const options = { ...TEST_SEED, startedOn: "2026-12-31" };
    setTestClock("2026-12-31T09:00:00+09:00");
    await resetData();
    await seedBase(testDb(), options);
    await seedDemoHr(testDb(), options);
    await seedDemoPayroll(testDb(), options);
    const [run] = await testDb().select().from(payrollRun);
    expect(run).toMatchObject({ payMonth: "2026-11-01", status: "confirmed" });
    const slips = await testDb().select().from(payrollSlip);
    expect(slips).toHaveLength(4);
    // 지난달에는 근태 기록 시작 전이라 요약이 0 이거나 없다 — 얼린 값이 있으면 그 달의 것이다
    for (const slip of slips) expect(readFrozenAttendance(slip.attendance)?.month ?? "2026-11").toBe("2026-11");
    setTestClock(`${D}T09:00:00+09:00`);
  });
});
