import { and, eq, inArray, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { appSetting, appUser, auditLog, department, employee, notification, payrollRun, payrollSlip, type DepartmentFunction, type Role } from "@/db/schema";
import { ForbiddenError } from "@/lib/authz";
import { setTestClock } from "@/lib/clock";
import { parseCsv, toCsv } from "@/lib/csv";
import { UserError } from "@/lib/errors";
import { buildReportSnapshot } from "@/modules/ai/snapshot";
import { reportPeriod } from "@/modules/ai/period";
import { clockIn, correctAttendance } from "@/modules/hr/attendance-service";
import { runAttendanceExport, WEEKLY_CSV_HEADER } from "@/modules/hr/export";
import { decideLeave, grantLeave, registerLeave, requestLeave } from "@/modules/hr/leave-service";
import { PAYROLL_OFFICER_KEY } from "@/modules/hr/payroll-access";
import { LEDGER_CSV_HEADER, runLedgerExport, runPayslipRequest } from "@/modules/hr/payroll-export";
import { importPayrollCsv, PAYROLL_IMPORT_SAMPLE_NO, PAYROLL_IMPORT_SAMPLE_ROWS } from "@/modules/hr/payroll-import";
import { NET_MISMATCH_MESSAGE, NET_NEGATIVE_MESSAGE, OWN_SLIP_MESSAGE, PAYROLL_FORBIDDEN_MESSAGE, PAYROLL_IMPORT_HEADER, readFrozenAttendance, RUN_CONFIRMED_MESSAGE } from "@/modules/hr/payroll-labels";
import { getPayrollOfficerIds, getSlipHoldUserIds, releaseSlipHold, setPayrollOfficer, SLIP_HOLD_KEY } from "@/modules/hr/payroll-officers";
import { getPayrollLedger, getPayrollRunDetail, getSlipDocument, isMonthLocked, isSlipViewHeld, listLedgerMonths, listMySlips, listOfficerCandidates, listPayrollRuns, listSlipHolds } from "@/modules/hr/payroll-queries";
import { confirmPayrollRun, CONFIRM_TOO_EARLY, createPayrollRun, deletePayrollRun, deletePayrollSlip, savePayrollRunInfo, savePayrollSlip, TOTAL_TOO_LARGE_MESSAGE, UNLOCK_OWNER_MESSAGE, unlockPayrollRun, type PayrollActor } from "@/modules/hr/payroll-service";
import { attendanceLockedMessage } from "@/modules/hr/period-lock";
import { getMonthlySummary } from "@/modules/hr/queries";
import { saveAttendanceSettings, saveCompanyHoliday, saveWorkTerm, type AttendanceSettingsSaveInput } from "@/modules/hr/setup-service";
import { CEO_ACCOUNT_MESSAGE, CEO_GRANT_MESSAGE, CEO_INACTIVE_RESET_MESSAGE, issueAccount, resetPassword, resignEmployee, updateAccount } from "@/modules/org/service";
import { EXPORT_DATASETS, runExport } from "@/modules/reports/export";
import { createFieldWorker, createTestUser, resetData, testDb, TEST_PASSWORD } from "../helpers/db";
import { holdLock, waitForLockWaiters } from "../helpers/locks";

/**
 * M14 급여: 기록(계산 없음)·권한(대표 + 지정 담당자)·확정과 근태 잠금·차수 보존·새는 길 막기를 service 수준으로 확인한다.
 * 기준일 2026-12-02(수), 급여 월 2026-11. **금액은 테스트용 둥근 숫자이고 실제 요율로 계산한 것이 아니다.**
 * 근태 설정값(480분 등)도 테스트용이다.
 */
const TODAY = "2026-12-02";
const MONTH = "2026-11";
const kst = (date: string, hm: string) => new Date(`${date}T${hm}:00+09:00`);
const NOW = kst(TODAY, "09:00");
const CLOCK = { today: TODAY, now: NOW };

const TEST_SETTINGS: AttendanceSettingsSaveInput = {
  startOn: "2026-10-01",
  dailyStatutory: { value: 480, source: "[테스트] 출처", baseYear: 2026 },
  weeklyStatutory: { value: 2400, source: "[테스트] 출처", baseYear: 2026 },
  nightWindow: { value: { startMin: 22 * 60, endMin: 6 * 60 }, source: "[테스트] 출처", baseYear: 2026 },
  overtimeRecognition: "as_punched",
  overtimeUnit: 1,
  lateGrace: 0,
  maxShiftHours: 16,
};

type Person = PayrollActor & { isAdmin: boolean; departmentFunction: DepartmentFunction | null; departmentId: number | null; employeeId: number; actingEmployeeId: null; loginId: string };

async function person(role: Role, fn: DepartmentFunction | null, options: { isAdmin?: boolean } = {}): Promise<Person> {
  const u = await createTestUser({ role, departmentFunction: role === "ceo" ? null : (fn ?? "other"), isAdmin: options.isAdmin });
  await testDb().update(employee).set({ hiredOn: "2026-01-01" }).where(eq(employee.id, u.employeeId as number));
  return { id: u.userId, role, isAdmin: options.isAdmin ?? false, departmentFunction: role === "ceo" ? null : (fn ?? "other"), employeeId: u.employeeId as number, departmentId: u.departmentId, actingEmployeeId: null, loginId: u.loginId };
}

const tx = <T>(fn: Parameters<ReturnType<typeof testDb>["transaction"]>[0] extends (tx: infer X) => unknown ? (tx: X) => Promise<T> : never) => testDb().transaction(fn);

/** [테스트] 표식이 든 항목 — 금액과 이름이 새는지 볼 때 찾는 글자 */
const PAY_LABEL = "[테스트]지급표식";
const DED_LABEL = "[테스트]공제표식";
const items = (pay = "7777000", deduction = "333000") => [
  { kind: "pay", label: PAY_LABEL, amount: pay, basis: "[테스트] 계산방법 글" },
  { kind: "deduction", label: DED_LABEL, amount: deduction, basis: "" },
];

async function giveTerm(actor: Person, employeeId: number, effectiveFrom = "2026-10-01") {
  return tx((t) => saveWorkTerm(t, { actor, now: NOW, input: { employeeId, effectiveFrom, workdays: [false, true, true, true, true, true, false], weeklyRestWeekday: 0, startMin: 540, endMin: 1080, breakStartMin: 720, breakEndMin: 780, note: null } }));
}
const punch = (actor: Person, employeeId: number, workDate: string, inMin = 540, outMin: number | null = 1080) =>
  tx((t) => correctAttendance(t, { actor, input: { employeeId, workDate, inMin, outMin, breakMinutes: null, note: null, reason: "[테스트] 준비" }, today: TODAY, now: NOW }));

describe("급여(M14)", () => {
  let ceo: Person;
  let officer: Person; // 관리 직원 — 대표가 지정한 급여 담당자
  let hrHead: Person; // 관리 부서장(비담당)
  let sysAdmin: Person; // 시스템 관리자(비담당)
  let sales: Person;
  let worker: Person; // 일반 직원(생산)
  let runId: number;

  const designate = (userId: number, on = true) => tx((t) => setPayrollOfficer(t, { actor: ceo, userId, designate: on, now: NOW }));
  const createRun = (actor: PayrollActor = officer, month = MONTH) => tx((t) => createPayrollRun(t, { actor, month, payOn: "2026-12-10", note: null, today: TODAY, now: NOW }));
  const saveSlip = (actor: PayrollActor, employeeId: number, list: ReturnType<typeof items> = items(), expectedNet: string | null = null) =>
    tx((t) => savePayrollSlip(t, { actor, input: { runId, employeeId, items: list, expectedNet, note: "[테스트] 메모글" }, now: NOW }));
  const confirm = (actor: PayrollActor = officer, ack = false, today = TODAY) => tx((t) => confirmPayrollRun(t, { actor, runId, ackMissingOut: ack, today, now: NOW }));
  const unlock = (actor: PayrollActor = ceo, reason = "[테스트] 해제사유글") => tx((t) => unlockPayrollRun(t, { actor, runId, reason, today: TODAY, now: NOW }));

  beforeEach(async () => {
    setTestClock("2026-12-02T09:00:00+09:00");
    await resetData();
    ceo = await person("ceo", null);
    hrHead = await person("manager", "admin");
    officer = await person("staff", "admin");
    sysAdmin = await person("manager", "other", { isAdmin: true });
    sales = await person("manager", "sales");
    worker = await person("staff", "production");
    await designate(officer.id);
    runId = (await createRun()).id;
  });

  describe("권한: 대표와 대표가 지정한 담당자만", () => {
    it("급여 조회는 시스템 관리자·관리 부서장·영업에게 통째로 null 이고, 쓰기는 거부된다", async () => {
      await saveSlip(officer, worker.employeeId);
      for (const viewer of [sysAdmin, hrHead, sales, worker]) {
        expect(await listPayrollRuns(viewer, testDb()), viewer.loginId).toBeNull();
        expect(await getPayrollRunDetail(viewer, runId, CLOCK, testDb())).toBeNull();
        expect(await getPayrollLedger(viewer, MONTH, testDb())).toBeNull();
        expect(await listLedgerMonths(viewer, testDb())).toBeNull();
        expect(await listOfficerCandidates(viewer, testDb())).toBeNull();
        await expect(createRun(viewer, "2026-10")).rejects.toThrow(new ForbiddenError(PAYROLL_FORBIDDEN_MESSAGE));
        await expect(saveSlip(viewer, worker.employeeId)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(confirm(viewer)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(tx((t) => deletePayrollRun(t, { actor: viewer, runId }))).rejects.toBeInstanceOf(ForbiddenError);
        expect((await importPayrollCsv(testDb(), { actor: viewer, runId, text: "x", commit: true, now: NOW }).catch((e: unknown) => e)) instanceof ForbiddenError).toBe(true);
      }
      for (const viewer of [ceo, officer]) {
        const runs = await listPayrollRuns(viewer, testDb());
        expect(runs).toHaveLength(1);
        expect(runs?.[0]).toMatchObject({ month: MONTH, status: "draft", slipCount: 1, gross: "7777000.00", deduction: "333000.00", net: "7444000.00" });
      }
      // 비밀번호 변경 대상·현장 단말은 대표·담당자여도 거부
      expect(await listPayrollRuns({ ...ceo, mustChangePassword: true }, testDb())).toBeNull();
      expect(await listPayrollRuns({ ...officer, role: "floor" }, testDb())).toBeNull();
    });

    it("담당자 지정·해제는 대표만 하고(시스템 관리자 불가) 당사자에게 알림과 감사 기록이 남는다", async () => {
      await expect(tx((t) => setPayrollOfficer(t, { actor: sysAdmin, userId: sysAdmin.id, designate: true, now: NOW }))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(tx((t) => setPayrollOfficer(t, { actor: officer, userId: hrHead.id, designate: true, now: NOW }))).rejects.toBeInstanceOf(ForbiddenError);
      expect(await getPayrollOfficerIds(testDb())).toEqual([officer.id]);
      const terminal = await createTestUser({ role: "floor" });
      await expect(designate(terminal.userId)).rejects.toBeInstanceOf(UserError);
      await expect(designate(ceo.id)).rejects.toBeInstanceOf(UserError);

      expect((await designate(officer.id)).changed).toBe(false);
      expect((await designate(officer.id, false)).changed).toBe(true);
      expect(await getPayrollOfficerIds(testDb())).toEqual([]);
      expect(await listPayrollRuns(officer, testDb())).toBeNull();
      const notes = await testDb().select().from(notification).where(eq(notification.recipientUserId, officer.id));
      expect(notes.map((n) => n.title)).toEqual(["급여 담당자로 지정되었습니다", "급여 담당자 지정이 해제되었습니다"]);
      const audits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "app_setting"), eq(auditLog.entityId, PAYROLL_OFFICER_KEY)));
      expect(audits).toHaveLength(2);
      const candidates = await listOfficerCandidates(ceo, testDb());
      expect(candidates?.some((c) => c.userId === ceo.id)).toBe(false);
      expect(candidates?.find((c) => c.userId === officer.id)?.isOfficer).toBe(false);
    });

    it("부서 이동·부서 기능 변경·승격·시스템 관리자 지정으로는 급여 권한이 생기지 않는다", async () => {
      await saveSlip(officer, worker.employeeId);
      // 시스템 관리자가 영업 부서장을 관리 부서로 옮기고, 그 부서의 기능을 admin 으로 바꾸고, 시스템 관리자로 올린다
      await testDb().update(employee).set({ departmentId: hrHead.departmentId }).where(eq(employee.id, sales.employeeId));
      await testDb().update(department).set({ function: "admin" }).where(eq(department.id, sales.departmentId as number));
      await tx((t) => updateAccount(t, { actor: sysAdmin, input: { userId: sales.id, role: "manager", isAdmin: true, isActive: true }, now: NOW }));
      const promoted = { ...sales, isAdmin: true, departmentFunction: "admin" as const, departmentId: hrHead.departmentId };
      expect(await listPayrollRuns(promoted, testDb())).toBeNull();
      expect(await getPayrollLedger(promoted, MONTH, testDb())).toBeNull();
      await expect(saveSlip(promoted, worker.employeeId)).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("대표 역할은 대표만 부여한다(계정 발급·역할 변경)", async () => {
      const newcomer = await createFieldWorker({ isFieldWorker: false });
      await expect(tx((t) => issueAccount(t, { actor: sysAdmin, employeeId: newcomer.employeeId, role: "ceo", isAdmin: false, password: TEST_PASSWORD, now: NOW }))).rejects.toThrow(new ForbiddenError(CEO_GRANT_MESSAGE));
      await expect(tx((t) => updateAccount(t, { actor: sysAdmin, input: { userId: sales.id, role: "ceo", isAdmin: false, isActive: true }, now: NOW }))).rejects.toThrow(new ForbiddenError(CEO_GRANT_MESSAGE));
      const [still] = await testDb().select({ role: appUser.role }).from(appUser).where(eq(appUser.id, sales.id));
      expect(still.role).toBe("manager");
      // 대표는 할 수 있다
      await tx((t) => updateAccount(t, { actor: ceo, input: { userId: sales.id, role: "ceo", isAdmin: false, isActive: true }, now: NOW }));
      await tx((t) => issueAccount(t, { actor: ceo, employeeId: newcomer.employeeId, role: "ceo", isAdmin: false, password: TEST_PASSWORD, now: NOW }));
    });

    it("대표 계정을 바꾸는 일(강등·사용 중지·다시 사용·퇴사 처리)은 대표만 한다", async () => {
      const denied = new ForbiddenError(CEO_ACCOUNT_MESSAGE);
      const account = (isActive: boolean, role: "ceo" | "manager" = "ceo", isAdmin = false) => ({ userId: ceo.id, role, isAdmin, isActive });
      await expect(tx((t) => updateAccount(t, { actor: sysAdmin, input: account(false), now: NOW }))).rejects.toThrow(denied);
      await expect(tx((t) => updateAccount(t, { actor: sysAdmin, input: account(true, "manager"), now: NOW }))).rejects.toThrow(denied);
      await expect(tx((t) => updateAccount(t, { actor: sysAdmin, input: account(true, "ceo", true), now: NOW }))).rejects.toThrow(denied);
      await expect(tx((t) => resignEmployee(t, { actor: sysAdmin, canManageUsers: true, employeeId: ceo.employeeId, resignedOn: TODAY, today: TODAY, now: NOW }))).rejects.toThrow(denied);
      const [still] = await testDb().select({ role: appUser.role, isActive: appUser.isActive, isAdmin: appUser.isAdmin }).from(appUser).where(eq(appUser.id, ceo.id));
      expect(still).toEqual({ role: "ceo", isActive: true, isAdmin: false });

      // 다른 대표는 한다(사용 중지 → 다시 사용, 퇴사 처리). 꺼진 대표 계정을 시스템 관리자가 되살리지 못한다
      const second = await person("ceo", null);
      await tx((t) => updateAccount(t, { actor: second, input: account(false), now: NOW }));
      await expect(tx((t) => updateAccount(t, { actor: sysAdmin, input: account(true), now: NOW }))).rejects.toThrow(denied);
      await tx((t) => updateAccount(t, { actor: second, input: account(true), now: NOW }));
      await tx((t) => resignEmployee(t, { actor: second, canManageUsers: true, employeeId: ceo.employeeId, resignedOn: TODAY, today: TODAY, now: NOW }));
    });

    it("사용 중지된 대표 계정은 시스템 관리자가 재설정하지 못한다(중지 → 재설정 → 재활성, 퇴사 → 재설정 길을 막는다)", async () => {
      const second = await person("ceo", null);
      const idle = await person("ceo", null); // 오래된(사용 중지된) 대표 계정
      await tx((t) => updateAccount(t, { actor: second, input: { userId: idle.id, role: "ceo", isAdmin: false, isActive: false }, now: NOW }));
      const reset = (actor: Person, userId: number) => tx((t) => resetPassword(t, { actor, userId, password: "stolen-temp-password", now: NOW }));
      await expect(reset(sysAdmin, idle.id)).rejects.toThrow(new ForbiddenError(CEO_INACTIVE_RESET_MESSAGE));
      // 퇴사 처리로 꺼진 대표 계정도 같다
      await tx((t) => resignEmployee(t, { actor: second, canManageUsers: true, employeeId: ceo.employeeId, resignedOn: TODAY, today: TODAY, now: NOW }));
      await expect(reset(sysAdmin, ceo.id)).rejects.toThrow(new ForbiddenError(CEO_INACTIVE_RESET_MESSAGE));
      const rows = await testDb().select({ id: appUser.id, mustChangePassword: appUser.mustChangePassword }).from(appUser).where(inArray(appUser.id, [idle.id, ceo.id]));
      expect(rows.every((r) => !r.mustChangePassword)).toBe(true);

      // 대표가 하면 되고, 재설정된 계정 자신에게도 알림이 남는다(사용 중인 대표 목록에 없어도)
      await reset(second, idle.id);
      const toIdle = await testDb().select().from(notification).where(eq(notification.recipientUserId, idle.id));
      expect(toIdle.some((n) => n.title.includes("대표 계정") && n.title.includes("재설정"))).toBe(true);
    });

    it("대표가 아닌 사람이 계정을 발급하거나 비밀번호를 재설정하면 그 계정의 내 명세가 대표가 허용할 때까지 보류된다", async () => {
      // 계정이 없는 현장직(급여명세는 있다)
      const field = await createFieldWorker({ isFieldWorker: true });
      await testDb().update(employee).set({ hiredOn: "2026-01-01" }).where(eq(employee.id, field.employeeId));
      await saveSlip(officer, worker.employeeId);
      await saveSlip(officer, field.employeeId, items("5555000", "0"));
      await confirm();
      const workerView = { ...worker, mustChangePassword: false };
      const [mine] = await listMySlips(workerView, testDb());
      expect(mine.net).toBe("7444000.00");

      // ① 시스템 관리자가 직원의 비밀번호를 재설정한다 → 그 계정으로 로그인해 비밀번호를 바꿔도 명세가 보이지 않는다
      const reset = await tx((t) => resetPassword(t, { actor: sysAdmin, userId: worker.id, password: "stolen-temp-password", now: NOW }));
      expect(reset).toMatchObject({ payrollOfficerRevoked: false, slipViewHeld: true });
      expect(await getSlipHoldUserIds(testDb())).toEqual([worker.id]);
      expect(await isSlipViewHeld(worker.id, testDb())).toBe(true);
      expect(await listMySlips(workerView, testDb())).toEqual([]);
      expect(await getSlipDocument(workerView, mine.id, testDb())).toBeNull();
      expect((await runPayslipRequest(testDb(), workerView, mine.id)).status).toBe(404);

      // ② 시스템 관리자가 계정 없는 현장직에게 계정을 발급한다 → 같은 보류
      const issued = await tx((t) => issueAccount(t, { actor: sysAdmin, employeeId: field.employeeId, role: "staff", isAdmin: false, password: "stolen-temp-password", now: NOW }));
      expect(issued.slipViewHeld).toBe(true);
      const fieldView = { id: issued.userId, role: "staff" as const, employeeId: field.employeeId, mustChangePassword: false };
      expect(await listMySlips(fieldView, testDb())).toEqual([]);
      const [fieldSlip] = await testDb().select({ id: payrollSlip.id }).from(payrollSlip).where(eq(payrollSlip.employeeId, field.employeeId));
      expect(await getSlipDocument(fieldView, fieldSlip.id, testDb())).toBeNull();
      expect(await getSlipHoldUserIds(testDb())).toEqual([worker.id, issued.userId].sort((a, b) => a - b));

      // 대표에게 알림이 가고(금액 없음), 감사 기록이 남는다
      const toCeo = (await testDb().select().from(notification).where(eq(notification.recipientUserId, ceo.id))).filter((n) => n.title.includes("열람이 보류"));
      expect(toCeo.map((n) => n.title).sort()).toEqual([`계정(${worker.loginId})의 급여명세 열람이 보류되었습니다`, `계정(${issued.loginId})의 급여명세 열람이 보류되었습니다`].sort());
      expect(JSON.stringify(toCeo)).not.toMatch(/7444000|5555000/);
      const audits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "app_setting"), eq(auditLog.entityId, SLIP_HOLD_KEY)));
      expect(audits).toHaveLength(2);

      // 풀기는 대표만(시스템 관리자·담당자 불가). 대표에게만 목록이 보인다
      expect(await listSlipHolds(sysAdmin, testDb())).toBeNull();
      expect(await listSlipHolds(officer, testDb())).toBeNull();
      expect((await listSlipHolds(ceo, testDb()))?.map((h) => h.userId).sort((a, b) => a - b)).toEqual([worker.id, issued.userId].sort((a, b) => a - b));
      for (const actor of [sysAdmin, officer]) await expect(tx((t) => releaseSlipHold(t, { actor, userId: worker.id, now: NOW }))).rejects.toBeInstanceOf(ForbiddenError);
      expect((await tx((t) => releaseSlipHold(t, { actor: ceo, userId: worker.id, now: NOW }))).changed).toBe(true);
      expect((await tx((t) => releaseSlipHold(t, { actor: ceo, userId: worker.id, now: NOW }))).changed).toBe(false);
      expect((await listMySlips(workerView, testDb())).map((s) => s.net)).toEqual(["7444000.00"]);
      expect((await getSlipDocument(workerView, mine.id, testDb()))?.self).toBe(true);
      expect(await listMySlips(fieldView, testDb())).toEqual([]);

      // 대표가 직접 재설정·발급한 계정은 보류하지 않는다(대표는 어차피 급여를 본다)
      const byCeo = await tx((t) => resetPassword(t, { actor: ceo, userId: sales.id, password: TEST_PASSWORD, now: NOW }));
      expect(byCeo.slipViewHeld).toBe(false);
      const another = await createFieldWorker({ isFieldWorker: true });
      expect((await tx((t) => issueAccount(t, { actor: ceo, employeeId: another.employeeId, role: "staff", isAdmin: false, password: TEST_PASSWORD, now: NOW }))).slipViewHeld).toBe(false);
      expect(await getSlipHoldUserIds(testDb())).toEqual([issued.userId]);
    });

    it("보류 중인 계정이 급여 담당자로 지정되면 권한자로서만 본다(본인 명세의 '본인' 길은 닫힌 채)", async () => {
      await saveSlip(officer, worker.employeeId);
      await saveSlip(ceo, hrHead.employeeId);
      await confirm();
      await tx((t) => resetPassword(t, { actor: sysAdmin, userId: hrHead.id, password: TEST_PASSWORD, now: NOW }));
      await designate(hrHead.id);
      const view = { ...hrHead, mustChangePassword: false };
      const [own] = await testDb().select({ id: payrollSlip.id }).from(payrollSlip).where(eq(payrollSlip.employeeId, hrHead.employeeId));
      expect(await listMySlips(view, testDb())).toEqual([]);
      expect((await getSlipDocument(view, own.id, testDb()))?.self).toBe(false);
    });

    it("담당자 계정의 비밀번호를 다른 사람이 재설정하면 지정이 풀리고 대표에게 알린다. 대표 계정이면 막지 않고 알린다", async () => {
      const result = await tx((t) => resetPassword(t, { actor: sysAdmin, userId: officer.id, password: TEST_PASSWORD, now: NOW }));
      expect(result.payrollOfficerRevoked).toBe(true);
      expect(await getPayrollOfficerIds(testDb())).toEqual([]);
      expect(await listPayrollRuns({ ...officer, mustChangePassword: false }, testDb())).toBeNull();
      const toCeo = await testDb().select().from(notification).where(eq(notification.recipientUserId, ceo.id));
      expect(toCeo.some((n) => n.title.includes("자동으로 해제"))).toBe(true);

      const other = await tx((t) => resetPassword(t, { actor: sysAdmin, userId: sales.id, password: TEST_PASSWORD, now: NOW }));
      expect(other.payrollOfficerRevoked).toBe(false);
      // 대표 계정은 명세 열람 보류 대상이 아니다(역할로 급여를 본다)
      expect((await tx((t) => resetPassword(t, { actor: sysAdmin, userId: ceo.id, password: TEST_PASSWORD, now: NOW }))).slipViewHeld).toBe(false);

      await tx((t) => resetPassword(t, { actor: sysAdmin, userId: ceo.id, password: TEST_PASSWORD, now: NOW }));
      const after = await testDb().select().from(notification).where(eq(notification.recipientUserId, ceo.id));
      expect(after.some((n) => n.title.includes("대표 계정") && n.title.includes("재설정"))).toBe(true);
    });
  });

  describe("입력", () => {
    it("합계는 항목에서 맞추고, 대조용 실지급액이 다르거나 공제가 지급보다 크면 거부한다(문구에 금액 없음)", async () => {
      const saved = await saveSlip(officer, worker.employeeId, items(), "7444000");
      expect(saved.created).toBe(true);
      const [row] = await testDb().select().from(payrollSlip).where(eq(payrollSlip.id, saved.id));
      expect(row).toMatchObject({ grossAmount: "7777000.00", deductionAmount: "333000.00", netAmount: "7444000.00", revision: 1, attendance: null });
      expect(row.items).toEqual([
        { kind: "pay", label: PAY_LABEL, amount: "7777000.00", basis: "[테스트] 계산방법 글" },
        { kind: "deduction", label: DED_LABEL, amount: "333000.00", basis: null },
      ]);
      const mismatch = await saveSlip(officer, worker.employeeId, items(), "7444001").catch((e: unknown) => e);
      expect(mismatch).toEqual(new UserError(NET_MISMATCH_MESSAGE));
      const negative = await saveSlip(officer, worker.employeeId, items("100", "200")).catch((e: unknown) => e);
      expect(negative).toEqual(new UserError(NET_NEGATIVE_MESSAGE));
      for (const error of [mismatch, negative]) expect((error as Error).message).not.toMatch(/\d{3,}/);
      await expect(saveSlip(officer, worker.employeeId, [{ kind: "pay", label: "x", amount: "-1", basis: "" }])).rejects.toBeInstanceOf(UserError);
      await expect(saveSlip(officer, worker.employeeId, [{ kind: "pay", label: "x", amount: "1.234", basis: "" }])).rejects.toBeInstanceOf(UserError);
      await expect(saveSlip(officer, worker.employeeId, [{ kind: "pay", label: "", amount: "1", basis: "" }])).rejects.toBeInstanceOf(UserError);
      await expect(saveSlip(officer, worker.employeeId, [])).rejects.toBeInstanceOf(UserError);
      // 항목 하나하나는 한도 안이어도 합계가 금액 칸(numeric(16,2))을 넘으면 DB 오류가 아니라 문구로 거부한다(금액 없음)
      const huge = Array.from({ length: 11 }, (_, i) => ({ kind: "pay", label: `[테스트] 큰 항목 ${i + 1}`, amount: "9999999999999", basis: "" }));
      const tooLarge = await saveSlip(officer, worker.employeeId, huge).catch((e: unknown) => e);
      expect(tooLarge).toEqual(new UserError(TOTAL_TOO_LARGE_MESSAGE));
      expect(TOTAL_TOO_LARGE_MESSAGE).not.toMatch(/\d{3,}/);
      // 같은 내용으로 다시 저장하면 바뀐 것이 없다
      expect((await saveSlip(officer, worker.employeeId, items(), null)).changed).toBe(false);
      // 그 달에 재직하지 않은 직원
      const late = await createFieldWorker();
      await testDb().update(employee).set({ hiredOn: "2026-12-01" }).where(eq(employee.id, late.employeeId));
      await expect(saveSlip(officer, late.employeeId)).rejects.toThrow("그 달에 재직한 직원이 아닙니다.");
    });

    it("담당자 본인의 명세는 담당자가 쓰지 못하고 대표만 쓴다", async () => {
      await expect(saveSlip(officer, officer.employeeId)).rejects.toThrow(new ForbiddenError(OWN_SLIP_MESSAGE));
      await saveSlip(ceo, officer.employeeId);
      await expect(tx((t) => deletePayrollSlip(t, { actor: officer, runId, employeeId: officer.employeeId }))).rejects.toThrow(new ForbiddenError(OWN_SLIP_MESSAGE));
      await expect(tx((t) => deletePayrollRun(t, { actor: officer, runId }))).rejects.toBeInstanceOf(ForbiddenError);
      const detail = await getPayrollRunDetail(officer, runId, CLOCK, testDb());
      expect(detail?.rows.find((r) => r.employee.id === officer.employeeId)?.ownBlocked).toBe(true);
      expect(detail?.checks.includesOfficer).toBe(true);
      expect((await getPayrollRunDetail(ceo, runId, CLOCK, testDb()))?.rows.find((r) => r.employee.id === officer.employeeId)?.ownBlocked).toBe(false);
      // 대표는 자기 명세도 쓴다
      await saveSlip(ceo, ceo.employeeId);
    });

    it("급여 월: 달마다 1건, 앞날의 달은 만들 수 없고, 한 번도 확정되지 않은 초안만 지운다", async () => {
      await expect(createRun(officer, MONTH)).rejects.toThrow("그 달의 급여 월은 이미 있습니다.");
      await expect(createRun(officer, "2027-01")).rejects.toBeInstanceOf(UserError);
      await expect(tx((t) => createPayrollRun(t, { actor: officer, month: "2026-10", payOn: "2026-09-30", note: null, today: TODAY, now: NOW }))).rejects.toThrow("지급일은 급여 월의 1일보다 앞일 수 없습니다.");
      await tx((t) => savePayrollRunInfo(t, { actor: officer, runId, payOn: "2026-12-15", note: "[테스트] 급여월메모", now: NOW }));
      await saveSlip(officer, worker.employeeId);
      await tx((t) => deletePayrollRun(t, { actor: officer, runId }));
      expect(await testDb().select().from(payrollRun)).toHaveLength(0);
      expect(await testDb().select().from(payrollSlip)).toHaveLength(0);
    });

    it("이전 달 명세의 항목 이름을 금액 없이 제안한다", async () => {
      await saveSlip(officer, worker.employeeId);
      const next = await createRun(officer, "2026-12");
      const detail = await getPayrollRunDetail(officer, next.id, CLOCK, testDb());
      expect(detail?.suggestions).toEqual({ pay: [PAY_LABEL], deduction: [DED_LABEL] });
      expect(JSON.stringify(detail?.suggestions)).not.toContain("7777000");
    });
  });

  describe("CSV 가져오기", () => {
    const csv = (rows: string[][]) => toCsv(PAYROLL_IMPORT_HEADER, rows);
    const good = () =>
      csv([
        [worker.loginId, "지급", PAY_LABEL, "7777000", "[테스트] 계산방법 글"],
        [worker.loginId, "공제", DED_LABEL, "333000", ""],
        [worker.loginId, "실지급", "", "7444000", ""],
        [sales.loginId, "지급", PAY_LABEL, "5000000", ""],
      ]);

    it("미리보기는 확정과 같은 검사를 하고 아무것도 남기지 않는다. 확정하면 초안 줄을 통째로 바꾼다", async () => {
      await saveSlip(officer, hrHead.employeeId); // 파일에 없는 직원의 초안 줄 → 확정 때 지워진다
      const preview = await importPayrollCsv(testDb(), { actor: officer, runId, text: good(), commit: false, now: NOW });
      expect(preview).toMatchObject({ total: 4, okCount: 4, errorCount: 0, employeeCount: 2, committed: false });
      expect(JSON.stringify(preview)).not.toContain("7777000");
      expect((await testDb().select().from(payrollSlip)).map((s) => s.employeeId)).toEqual([hrHead.employeeId]);

      const done = await importPayrollCsv(testDb(), { actor: officer, runId, text: good(), commit: true, now: NOW });
      expect(done).toMatchObject({ committed: true, errorCount: 0 });
      const slips = await testDb().select().from(payrollSlip).orderBy(payrollSlip.employeeId);
      expect(slips.map((s) => [s.employeeId, s.netAmount])).toEqual([[sales.employeeId, "5000000.00"], [worker.employeeId, "7444000.00"]].sort((a, b) => (a[0] as number) - (b[0] as number)));
      // 같은 달에 다시 올리면 통째로 바뀐다
      await importPayrollCsv(testDb(), { actor: officer, runId, text: csv([[worker.loginId, "지급", PAY_LABEL, "100", ""]]), commit: true, now: NOW });
      const again = await testDb().select().from(payrollSlip);
      expect(again.map((s) => [s.employeeId, s.netAmount])).toEqual([[worker.employeeId, "100.00"]]);
    });

    it("오류가 한 줄이라도 있으면 확정해도 전체가 롤백된다", async () => {
      const bad = csv([
        [worker.loginId, "지급", PAY_LABEL, "7777000", ""],
        [worker.loginId, "실지급", "", "1", ""], // 합계 불일치
        ["NOPE", "지급", PAY_LABEL, "1", ""],
        [sales.loginId, "기타", PAY_LABEL, "1", ""],
        [hrHead.loginId, "지급", PAY_LABEL, "abc", ""],
        [officer.loginId, "지급", PAY_LABEL, "1", ""], // 담당자 본인
      ]);
      const preview = await importPayrollCsv(testDb(), { actor: officer, runId, text: bad, commit: false, now: NOW });
      const result = await importPayrollCsv(testDb(), { actor: officer, runId, text: bad, commit: true, now: NOW });
      expect(result).toEqual(preview);
      expect(result.committed).toBe(false);
      expect(result.rows.map((r) => r.errors.length > 0)).toEqual([true, false, true, true, true, true]);
      expect(result.rows[0].errors).toEqual([NET_MISMATCH_MESSAGE]);
      expect(result.rows[5].errors).toEqual([OWN_SLIP_MESSAGE]);
      // 없는 사번은 사번을 어디서 보는지 알려 주고, 양식 견본의 예시 줄(S0000)을 지우지 않고 올리면 예시 줄이라고 알려 준다
      expect(result.rows[2].errors).toEqual(["사번 NOPE 은(는) 그 달에 재직한 직원이 아닙니다. 사번은 위 직원 표의 이름 옆 괄호 안에 있습니다."]);
      const template = await importPayrollCsv(testDb(), { actor: officer, runId, text: csv(PAYROLL_IMPORT_SAMPLE_ROWS.map((r) => [...r])), commit: true, now: NOW });
      expect(template).toMatchObject({ committed: false, errorCount: PAYROLL_IMPORT_SAMPLE_ROWS.length });
      for (const row of template.rows) expect(row.errors[0]).toBe(`사번 ${PAYROLL_IMPORT_SAMPLE_NO} 은(는) 양식의 예시 줄입니다. 예시 줄을 지우고 실제 사번(위 직원 표의 이름 옆 괄호 안)으로 채워 주세요.`);
      expect(await testDb().select().from(payrollSlip)).toHaveLength(0);
      // 머리글이 다르면 파일 오류
      expect((await importPayrollCsv(testDb(), { actor: officer, runId, text: "사번,금액\nS1,1", commit: true, now: NOW })).fileErrors).toHaveLength(1);
      // 대표가 올리면 담당자의 줄도 들어간다. 담당자가 올릴 때 담당자 본인의 기존 줄은 그대로 남는다
      await importPayrollCsv(testDb(), { actor: ceo, runId, text: csv([[officer.loginId, "지급", PAY_LABEL, "900", ""]]), commit: true, now: NOW });
      await importPayrollCsv(testDb(), { actor: officer, runId, text: csv([[worker.loginId, "지급", PAY_LABEL, "100", ""]]), commit: true, now: NOW });
      expect((await testDb().select().from(payrollSlip).orderBy(payrollSlip.netAmount)).map((s) => s.employeeId)).toEqual([worker.employeeId, officer.employeeId]);
    });
  });

  describe("확정과 근태 잠금", () => {
    beforeEach(async () => {
      await tx((t) => saveAttendanceSettings(t, { actor: hrHead, input: TEST_SETTINGS }));
      await giveTerm(hrHead, worker.employeeId);
      for (const date of ["2026-11-02", "2026-11-03", "2026-11-04"]) await punch(hrHead, worker.employeeId, date);
      await saveSlip(officer, worker.employeeId);
    });

    it("그 달이 끝나기 전에는 확정할 수 없고, 줄이 없으면 확정할 수 없다", async () => {
      await expect(confirm(officer, true, "2026-11-30")).rejects.toThrow(CONFIRM_TOO_EARLY(MONTH));
      expect(CONFIRM_TOO_EARLY(MONTH)).toContain("2026-12-01");
      await tx((t) => deletePayrollSlip(t, { actor: officer, runId, employeeId: worker.employeeId }));
      await expect(confirm()).rejects.toBeInstanceOf(UserError);
    });

    it("퇴근 누락이 있으면 목록과 함께 거부하고, 확인했음으로 넘기면 감사 기록에 남는다. 승인 대기 휴가가 있으면 거부한다", async () => {
      await punch(hrHead, worker.employeeId, "2026-11-05", 540, null);
      const detail = await getPayrollRunDetail(officer, runId, CLOCK, testDb());
      expect(detail?.checks.missingOut.map((a) => a.date)).toEqual(["2026-11-05"]);
      await expect(confirm()).rejects.toThrow(/퇴근 누락이 1건.*11-05/);
      await tx((t) => requestLeave(t, { actor: { ...worker, departmentFunction: "production" }, input: { leaveType: "unpaid", startOn: "2026-11-30", endOn: "2026-12-01", unit: "full", reason: "[테스트]" }, today: TODAY, now: NOW }));
      await expect(confirm(officer, true)).rejects.toThrow(/승인 대기 중인 휴가가 1건/);
      const [leave] = await testDb().execute<{ id: number }>(sql`select id from leave_request`).then((r) => r.rows);
      await tx((t) => decideLeave(t, { actor: { ...ceo, departmentFunction: null }, id: leave.id, decision: "reject", note: "[테스트]", today: TODAY, now: NOW }));
      const result = await confirm(officer, true);
      expect(result).toMatchObject({ revision: 1, slipCount: 1, changedCount: null, includesOfficer: false, missingOutCount: 1 });
      const audits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "payroll_run"), eq(auditLog.action, "status")));
      expect(audits.map((a) => (a.after as { kind: string }).kind)).toEqual(["confirm_ack_missing_out"]);
    });

    it("확정하면 근태 요약이 줄에 얼고, 본인과 대표에게 금액 없는 알림이 간다", async () => {
      const live = await getMonthlySummary(MONTH, CLOCK, { kind: "all" }, testDb());
      await confirm();
      const [slip] = await testDb().select().from(payrollSlip);
      const frozen = readFrozenAttendance(slip.attendance);
      expect(frozen?.summary).toEqual(live.rows?.find((r) => r.employee.id === worker.employeeId)?.summary);
      expect(frozen).toMatchObject({ version: 1, month: MONTH, asOf: TODAY, settings: { dailyStatutoryMin: 480 } });
      expect(frozen?.summary.workDays).toBe(3);
      expect(frozen?.weeks.map((w) => w.restDate)).toEqual(["2026-11-01", "2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29"]);
      expect(JSON.stringify(slip.attendance)).not.toMatch(/7777000|7444000/);
      const [run] = await testDb().select().from(payrollRun);
      expect(run).toMatchObject({ status: "confirmed", revision: 1, confirmedBy: officer.id });
      const notes = await testDb().select().from(notification).where(eq(notification.kind, "payroll"));
      expect(notes.filter((n) => n.recipientUserId === worker.id).map((n) => n.title)).toEqual(["11월 급여명세서가 등록되었습니다"]);
      const toCeo = notes.find((n) => n.recipientUserId === ceo.id && n.title.includes("확정"));
      expect(toCeo?.body).toBe("직원 1명 · 첫 확정 · 급여 담당자 본인 명세 없음");
      expect(JSON.stringify(notes)).not.toMatch(/7777000|333000|7444000|표식/);
      expect(await isMonthLocked(MONTH, testDb())).toBe(true);
      // 확정된 달은 고칠 수 없다
      await expect(saveSlip(officer, worker.employeeId, items("1", "0"))).rejects.toThrow(RUN_CONFIRMED_MESSAGE);
      await expect(confirm()).rejects.toBeInstanceOf(UserError);
      await expect(importPayrollCsv(testDb(), { actor: officer, runId, text: "x", commit: true, now: NOW })).rejects.toThrow(RUN_CONFIRMED_MESSAGE);
    });

    it("근태 설정이 없거나 근무 형태가 없는 직원은 요약 없이 확정된다", async () => {
      await saveSlip(officer, sales.employeeId); // 근무 형태 없음
      await confirm();
      const slips = await testDb().select().from(payrollSlip).orderBy(payrollSlip.employeeId);
      expect(slips.find((s) => s.employeeId === sales.employeeId)?.attendance).toBeNull();
      expect(slips.find((s) => s.employeeId === worker.employeeId)?.attendance).not.toBeNull();
      await unlock();
      await testDb().delete(appSetting).where(sql`${appSetting.key} like 'attendance\\_%'`);
      await confirm();
      const again = await testDb().select().from(payrollSlip).where(eq(payrollSlip.revision, 2));
      expect(again.map((s) => s.attendance)).toEqual([null, null]);
    });

    it("확정 뒤에는 그 달의 출퇴근 정정·휴가·연차 부여·회사 휴일·근무 형태를 고칠 수 없고, 해제하면 다시 된다", async () => {
      await confirm();
      const locked = attendanceLockedMessage("2026-11-01");
      expect(locked).toBe("11월은 급여가 확정되어 근태를 고칠 수 없습니다. 대표에게 마감 해제를 요청하세요.");
      const leaveActor = { ...hrHead, departmentFunction: "admin" as const };
      const correction = () => punch(hrHead, worker.employeeId, "2026-11-06");
      const leave = (startOn: string, endOn: string) => tx((t) => registerLeave(t, { actor: leaveActor, input: { employeeId: worker.employeeId, leaveType: "unpaid", startOn, endOn, unit: "full", reason: null }, today: TODAY, now: NOW }));
      const grant = () => tx((t) => grantLeave(t, { actor: leaveActor, input: { employeeId: worker.employeeId, kind: "grant", days: 1, grantedOn: "2026-11-10", expiresOn: null, note: null }, now: NOW }));
      const holiday = () => tx((t) => saveCompanyHoliday(t, { actor: hrHead, input: { holidayOn: "2026-11-11", name: "[테스트] 휴일", isPaid: true }, now: NOW }));
      await expect(correction()).rejects.toThrow(new UserError(locked));
      await expect(leave("2026-11-09", "2026-11-09")).rejects.toThrow(locked);
      // 양 끝은 열린 달이어도 확정된 달을 가로지르는 기간은 거부한다
      await expect(leave("2026-10-30", "2026-12-01")).rejects.toThrow(locked);
      await expect(grant()).rejects.toThrow(locked);
      await expect(holiday()).rejects.toThrow(locked);
      // 근무 형태는 적용 시작일 뒤의 모든 날을 바꾼다 — 확정된 달보다 앞에서 시작하는 것도 거부한다
      await expect(giveTerm(hrHead, worker.employeeId, "2026-10-15")).rejects.toThrow(locked);
      // 다른 달은 그대로 된다
      await punch(hrHead, worker.employeeId, "2026-12-01");
      await giveTerm(hrHead, worker.employeeId, "2026-12-01");
      await tx((t) => clockIn(t, { actor: worker, employeeId: worker.employeeId, source: "web", now: NOW }));

      // 근태 기록 시작일을 옮겨 확정된 달을 지나치면 그 달의 판정이 통째로 바뀐다 — 옛 값과 새 값 사이를 본다
      const settings = (startOn: string | null) => tx((t) => saveAttendanceSettings(t, { actor: hrHead, input: { ...TEST_SETTINGS, startOn } }));
      await testDb().update(appSetting).set({ value: "2026-12-01" }).where(eq(appSetting.key, "attendance_start_on"));
      await expect(settings("2026-10-01")).rejects.toThrow(locked); // 12월 → 10월: 새 값의 달(10월)은 열려 있어도 11월을 지나친다
      await testDb().update(appSetting).set({ value: "2026-10-01" }).where(eq(appSetting.key, "attendance_start_on"));
      await expect(settings("2027-01-01")).rejects.toThrow(locked); // 10월 → 다음 해 1월: 11월이 범위 밖이 된다
      await expect(settings(null)).rejects.toThrow(locked); // 시작일을 지우면 그 뒤 전부가 바뀐다
      expect((await settings("2026-10-01")).changed).toEqual([]); // 시작일이 그대로면 통과한다
      await testDb().update(appSetting).set({ value: "2026-12-01" }).where(eq(appSetting.key, "attendance_start_on"));
      expect((await settings("2026-12-02")).changed).toEqual(["attendance_start_on"]); // 확정된 달에 닿지 않는 이동은 된다
      await testDb().update(appSetting).set({ value: "2026-10-01" }).where(eq(appSetting.key, "attendance_start_on"));

      await unlock();
      expect(await isMonthLocked(MONTH, testDb())).toBe(false);
      expect((await settings("2026-09-01")).changed).toEqual(["attendance_start_on"]);
      await correction();
      await leave("2026-11-09", "2026-11-09");
      await grant();
      await holiday();
    });

    it("확정과 근태 쓰기의 경합: 먼저 시작된 근태 쓰기는 확정이 기다리고, 확정 뒤에 닿은 쓰기는 거부된다", async () => {
      // 진행 중인 근태 쓰기를 흉내 낸다(shared 잠금을 쥔 트랜잭션)
      const inFlight = await holdLock(sql`select pg_advisory_xact_lock_shared(hashtext('payroll'))`);
      const confirming = confirm();
      await waitForLockWaiters(1);
      // 확정이 exclusive 를 기다리는 동안 새로 시작한 정정은 그 뒤에 줄을 선다
      const correcting = punch(hrHead, worker.employeeId, "2026-11-06").catch((e: unknown) => e);
      await waitForLockWaiters(2);
      await inFlight.release();
      expect((await confirming).slipCount).toBe(1);
      expect(await correcting).toEqual(new UserError(attendanceLockedMessage("2026-11-01")));
    });

    it("마감 해제가 잠금을 쥔 동안 기다리는 근태 쓰기는 직원 행을 쥐고 있지 않다(교착하지 않는 잠금 순서)", async () => {
      await tx((t) => requestLeave(t, { actor: { ...worker, departmentFunction: "production" }, input: { leaveType: "unpaid", startOn: "2026-12-03", endOn: "2026-12-03", unit: "full", reason: "[테스트]" }, today: TODAY, now: NOW }));
      const [leave] = await testDb().execute<{ id: number }>(sql`select id from leave_request`).then((r) => r.rows);
      const gate = await holdLock(sql`select pg_advisory_xact_lock(hashtext('payroll'))`);
      const deciding = tx((t) => decideLeave(t, { actor: { ...ceo, departmentFunction: null }, id: leave.id, decision: "approve", note: null, today: TODAY, now: NOW }));
      await waitForLockWaiters(1);
      // 직원 행은 잠겨 있지 않다 — 해제가 명세 줄을 복사할 때의 FK 확인(FOR KEY SHARE)과 같은 잠금을 바로 얻는다
      await tx((t) => t.execute(sql`select id from employee where id = ${worker.employeeId} for key share nowait`));
      await tx((t) => t.execute(sql`select id from employee where id = ${worker.employeeId} for update nowait`));
      await gate.release();
      expect((await deciding).status).toBe("approved");
    });
  });

  describe("차수 보존", () => {
    beforeEach(async () => {
      await saveSlip(officer, worker.employeeId);
      await saveSlip(officer, sales.employeeId, items("5000000", "0"));
      await confirm();
    });

    it("마감 해제는 대표만, 사유 필수. 직전 차수의 줄이 새 차수로 복사되고 옛 줄은 남는다", async () => {
      await expect(unlock(officer)).rejects.toThrow(new ForbiddenError(UNLOCK_OWNER_MESSAGE));
      await expect(unlock(sysAdmin)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(unlock(ceo, "  ")).rejects.toBeInstanceOf(UserError);
      expect(await unlock()).toEqual({ revision: 2, copied: 2 });
      const [run] = await testDb().select().from(payrollRun);
      expect(run).toMatchObject({ status: "draft", revision: 2, confirmedAt: null, confirmedBy: null });
      expect(run.note).toContain("[2026-12-02 1차 마감 해제] [테스트] 해제사유글");
      const slips = await testDb().select().from(payrollSlip).orderBy(payrollSlip.revision, payrollSlip.employeeId);
      expect(slips.map((s) => s.revision)).toEqual([1, 1, 2, 2]);
      expect(slips.filter((s) => s.revision === 2).map((s) => s.attendance)).toEqual([null, null]);
      // 옛 차수의 줄은 트리거가 지킨다
      const old = slips.find((s) => s.revision === 1 && s.employeeId === worker.employeeId) as (typeof slips)[number];
      await expect(testDb().update(payrollSlip).set({ note: "x" }).where(eq(payrollSlip.id, old.id))).rejects.toThrow();
      await expect(testDb().delete(payrollSlip).where(eq(payrollSlip.id, old.id))).rejects.toThrow();
      // 한 번 확정된 급여 월은 지울 수 없다
      await expect(tx((t) => deletePayrollRun(t, { actor: ceo, runId }))).rejects.toBeInstanceOf(UserError);
    });

    it("본인에게는 다시 확정될 때까지 직전 확정본이 보이고, 새 차수에서 빠진 직원에게 옛 명세가 되살아나지 않는다", async () => {
      const before = await listMySlips(worker, testDb());
      expect(before.map((s) => [s.month, s.revision, s.net])).toEqual([[MONTH, 1, "7444000.00"]]);
      await unlock();
      // 해제 뒤 입력 중: 본인은 1차 확정본을 계속 본다. 대장도 1차다
      await saveSlip(officer, worker.employeeId, items("8000000", "0"));
      await tx((t) => deletePayrollSlip(t, { actor: officer, runId, employeeId: sales.employeeId }));
      expect((await listMySlips(worker, testDb())).map((s) => [s.revision, s.net])).toEqual([[1, "7444000.00"]]);
      expect((await listMySlips(sales, testDb())).map((s) => s.revision)).toEqual([1]);
      const ledger = await getPayrollLedger(officer, MONTH, testDb());
      expect(ledger).toMatchObject({ revision: 1, reopened: true, totals: { slipCount: 2, gross: "12777000.00", net: "12444000.00" } });

      const result = await confirm();
      expect(result).toMatchObject({ revision: 2, slipCount: 1, changedCount: 2 });
      expect((await listMySlips(worker, testDb())).map((s) => [s.revision, s.net])).toEqual([[2, "8000000.00"]]);
      // 2차에서 빠진 직원: 1차 명세가 되살아나지 않는다
      expect(await listMySlips(sales, testDb())).toEqual([]);
      const notes = await testDb().select().from(notification).where(and(eq(notification.kind, "payroll"), eq(notification.recipientUserId, worker.id)));
      expect(notes.map((n) => n.title)).toEqual(["11월 급여명세서가 등록되었습니다", "11월 급여명세서가 다시 등록되었습니다"]);
      const toCeo = (await testDb().select().from(notification).where(eq(notification.recipientUserId, ceo.id))).filter((n) => n.title.includes("2차"));
      expect(toCeo[0].body).toBe("직원 1명 · 직전 확정 대비 바뀐 직원 2명 · 급여 담당자 본인 명세 없음");
      expect((await getPayrollLedger(ceo, MONTH, testDb()))?.revision).toBe(2);
      expect(await listLedgerMonths(ceo, testDb())).toEqual([MONTH]);
    });

    it("명세 한 건: 본인은 지금 보이는 차수의 자기 줄만, 권한자는 얼어 있는 줄을, 그 밖에는 없는 것으로 답한다", async () => {
      const [mine] = await listMySlips(worker, testDb());
      expect((await getSlipDocument(worker, mine.id, testDb()))?.self).toBe(true);
      expect(await getSlipDocument(sales, mine.id, testDb())).toBeNull();
      expect(await getSlipDocument(sysAdmin, mine.id, testDb())).toBeNull();
      expect(await getSlipDocument(hrHead, mine.id, testDb())).toBeNull();
      expect((await getSlipDocument(officer, mine.id, testDb()))?.self).toBe(false);
      await unlock();
      await saveSlip(officer, worker.employeeId, items("8000000", "0"));
      const draft = (await testDb().select().from(payrollSlip).where(and(eq(payrollSlip.revision, 2), eq(payrollSlip.employeeId, worker.employeeId))))[0];
      // 초안 줄은 누구에게도 명세로 나가지 않는다
      expect(await getSlipDocument(worker, draft.id, testDb())).toBeNull();
      expect(await getSlipDocument(ceo, draft.id, testDb())).toBeNull();
      await confirm();
      // 다시 확정한 뒤: 본인에게 옛 차수의 id 는 없는 것, 권한자에게는 옛 차수도 열린다
      expect(await getSlipDocument(worker, mine.id, testDb())).toBeNull();
      expect((await getSlipDocument(worker, draft.id, testDb()))?.net).toBe("8000000.00");
      expect((await getSlipDocument(ceo, mine.id, testDb()))?.revision).toBe(1);
    });
  });

  describe("반출과 새는 길", () => {
    beforeEach(async () => {
      await saveSlip(officer, worker.employeeId);
      await saveSlip(ceo, officer.employeeId, items("6100000", "100000"));
      await confirm();
    });

    it("급여대장 CSV: 401 → 403 → 404 → 400 → 비밀번호 403 → 200. 합계가 대장과 같고 반출 기록이 남는다", async () => {
      const at = new Date("2026-12-02T00:00:00Z");
      const good = { month: MONTH, password: TEST_PASSWORD };
      expect((await runLedgerExport(testDb(), null, good, at)).status).toBe(401);
      expect((await runLedgerExport(testDb(), { ...ceo, mustChangePassword: true }, good, at)).status).toBe(403);
      expect((await runLedgerExport(testDb(), { ...officer, role: "floor" }, good, at)).status).toBe(403);
      for (const viewer of [sysAdmin, hrHead, sales]) expect((await runLedgerExport(testDb(), viewer, good, at)).status).toBe(404);
      expect((await runLedgerExport(testDb(), officer, { month: MONTH, password: null }, at)).status).toBe(400);
      expect((await runLedgerExport(testDb(), officer, { month: "2026-13", password: TEST_PASSWORD }, at)).status).toBe(400);
      expect(await runLedgerExport(testDb(), officer, { month: MONTH, password: "wrong-password" }, at)).toEqual({ status: 403, reason: "password" });
      expect((await runLedgerExport(testDb(), officer, { month: "2026-10", password: TEST_PASSWORD }, at)).status).toBe(404);

      const res = await runLedgerExport(testDb(), officer, good, at);
      if (res.status !== 200) throw new Error("CSV 가 나와야 한다");
      expect(res.asciiName).toBe("oneflow-payroll-202611.csv");
      expect(res.fileName).not.toContain("직원");
      const table = parseCsv(res.csv) as string[][];
      expect(table[0]).toEqual([...LEDGER_CSV_HEADER]);
      const ledger = await getPayrollLedger(officer, MONTH, testDb());
      const sumOf = (label: string) => table.filter((r) => r[5] === "합계" && r[6] === label).reduce((n, r) => n + Number(r[7]), 0);
      expect(sumOf("지급 합계")).toBe(Number(ledger?.totals.gross));
      expect(sumOf("실지급")).toBe(Number(ledger?.totals.net));
      expect(table.filter((r) => r[5] === "지급").reduce((n, r) => n + Number(r[7]), 0)).toBe(Number(ledger?.totals.gross));
      const exports = await testDb().select().from(auditLog).where(eq(auditLog.action, "export"));
      expect(exports).toHaveLength(1);
      expect(exports[0]).toMatchObject({ entityTable: "payroll_run", userId: officer.id, after: { payMonth: "2026-11-01", revision: 1, slipCount: 2, kind: "ledger_csv" } });
    });

    it("CSV 의 비밀번호를 5번 틀리면 로그인과 같은 잠금이 걸린다", async () => {
      const at = new Date("2026-12-02T00:00:00Z");
      for (let i = 0; i < 4; i += 1) expect(await runLedgerExport(testDb(), officer, { month: MONTH, password: "wrong-password" }, at)).toEqual({ status: 403, reason: "password" });
      expect(await runLedgerExport(testDb(), officer, { month: MONTH, password: "wrong-password" }, at)).toEqual({ status: 403, reason: "locked" });
      expect(await runLedgerExport(testDb(), officer, { month: MONTH, password: TEST_PASSWORD }, at)).toEqual({ status: 403, reason: "locked" });
      expect((await runLedgerExport(testDb(), officer, { month: MONTH, password: TEST_PASSWORD }, new Date(at.getTime() + 6 * 60_000))).status).toBe(200);
    });

    it("명세 PDF 요청: 본인 200, 남의 것 404, 권한자가 남의 것을 열면 반출 기록", async () => {
      const [mine] = await listMySlips(worker, testDb());
      expect((await runPayslipRequest(testDb(), null, mine.id)).status).toBe(401);
      expect((await runPayslipRequest(testDb(), { ...worker, mustChangePassword: true }, mine.id)).status).toBe(403);
      expect((await runPayslipRequest(testDb(), { ...worker, role: "floor" }, mine.id)).status).toBe(403);
      expect((await runPayslipRequest(testDb(), sales, mine.id)).status).toBe(404);
      expect((await runPayslipRequest(testDb(), sysAdmin, mine.id)).status).toBe(404);
      expect((await runPayslipRequest(testDb(), worker, 999999)).status).toBe(404);
      const own = await runPayslipRequest(testDb(), worker, mine.id);
      if (own.status !== 200) throw new Error("본인 명세는 열려야 한다");
      expect(own.fileName).toBe(`급여명세서 2026-11 ${worker.loginId}.pdf`);
      expect(await testDb().select().from(auditLog).where(eq(auditLog.action, "export"))).toHaveLength(0);
      expect((await runPayslipRequest(testDb(), officer, mine.id)).status).toBe(200);
      const exports = await testDb().select().from(auditLog).where(eq(auditLog.action, "export"));
      expect(exports.map((e) => [e.entityTable, e.userId, (e.after as { kind: string }).kind])).toEqual([["payroll_slip", officer.id, "payslip_pdf"]]);
    });

    it("감사 기록·알림에 금액·항목 이름·메모·해제 사유가 없다", async () => {
      await unlock();
      await saveSlip(officer, worker.employeeId, items("8000000", "0"));
      await importPayrollCsv(testDb(), { actor: ceo, runId, text: toCsv(PAYROLL_IMPORT_HEADER, [[worker.loginId, "지급", PAY_LABEL, "8100000", ""]]), commit: true, now: NOW });
      await confirm();
      const audits = await testDb().select().from(auditLog).where(inArray(auditLog.entityTable, ["payroll_run", "payroll_slip"]));
      expect(audits.length).toBeGreaterThan(6);
      expect(audits.every((a) => a.reason === null)).toBe(true);
      const all = JSON.stringify(await testDb().select().from(auditLog)) + JSON.stringify(await testDb().select().from(notification));
      for (const leak of ["7777000", "333000", "7444000", "8000000", "8100000", "6100000", "표식", "메모글", "해제사유글", "계산방법 글"]) expect(all, leak).not.toContain(leak);
      expect(audits.map((a) => (a.after as { kind?: string } | null)?.kind ?? (a.before as { kind?: string } | null)?.kind)).toEqual(expect.arrayContaining(["create", "slip", "confirm", "confirm_includes_officer_slip", "unlock", "import_csv"]));
    });

    it("AI 스냅샷과 공용 내보내기에 급여가 없다", async () => {
      const snapshot = JSON.stringify(await buildReportSnapshot(reportPeriod("monthly", TODAY)!, TODAY, testDb())) + JSON.stringify(await buildReportSnapshot(reportPeriod("monthly", "2026-11-30")!, TODAY, testDb()));
      for (const leak of ["7777000", "7444000", "6100000", "표식", "payroll", "급여"]) expect(snapshot, leak).not.toContain(leak);
      for (const dataset of EXPORT_DATASETS) {
        const res = await runExport({ ...ceo, departmentFunction: null }, dataset, { from: "2026-11-01", to: "2026-12-31", month: MONTH }, TODAY);
        if (res.status !== 200) throw new Error(`${dataset} 내보내기가 열려야 한다`);
        for (const leak of ["7777000", "7444000", "6100000", "표식"]) expect(res.csv, `${dataset} ${leak}`).not.toContain(leak);
      }
    });
  });

  describe("주별 근로시간 표(시급제 직원의 주휴 판단 자료)", () => {
    it("월 집계표에 주별 표가 붙고, 달을 넘는 주는 주휴일이 속한 달에 실린다. CSV 로도 나온다", async () => {
      await tx((t) => saveAttendanceSettings(t, { actor: hrHead, input: TEST_SETTINGS }));
      await giveTerm(hrHead, worker.employeeId);
      // 10/26(월)~10/30(금) 개근(전월분) → 주휴일 11/1 이 든 주는 11월 표에 실린다. 11/2 주는 11/4 결근
      for (const date of ["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30", "2026-11-02", "2026-11-03", "2026-11-05", "2026-11-06"]) await punch(hrHead, worker.employeeId, date, 540, date === "2026-11-06" ? 1047 : 1080);
      const summary = await getMonthlySummary(MONTH, CLOCK, { kind: "all" }, testDb());
      const weeks = summary.weekly?.find((r) => r.employee.id === worker.employeeId)?.weeks ?? [];
      expect(weeks.map((w) => [w.weekStart, w.restDate, w.workDays, w.worked, w.perfect])).toEqual([
        ["2026-10-26", "2026-11-01", 5, 2400, true],
        ["2026-11-02", "2026-11-08", 4, 1887, false],
        ["2026-11-09", "2026-11-15", 0, 0, false],
        ["2026-11-16", "2026-11-22", 0, 0, false],
        ["2026-11-23", "2026-11-29", 0, 0, false],
      ]);
      // 11/30 주(주휴일 12/6)는 12월 표에 실린다
      const december = await getMonthlySummary("2026-12", CLOCK, { kind: "all" }, testDb());
      expect(december.weekly?.[0].weeks.map((w) => [w.weekStart, w.restDate, w.perfect])).toEqual([["2026-11-30", "2026-12-06", null], ["2026-12-07", "2026-12-13", null], ["2026-12-14", "2026-12-20", null], ["2026-12-21", "2026-12-27", null]]);
      // 월 합계는 그대로 그 달의 날만 센다
      expect(summary.rows?.find((r) => r.employee.id === worker.employeeId)?.summary).toMatchObject({ workDays: 4, worked: 1887 });

      const res = await runAttendanceExport({ ...ceo, departmentFunction: null }, MONTH, CLOCK, testDb(), "weekly");
      if (res.status !== 200) throw new Error("주별 표 CSV 가 나와야 한다");
      const table = parseCsv(res.csv) as string[][];
      expect(table[0]).toEqual([...WEEKLY_CSV_HEADER]);
      expect(table[1].slice(3)).toEqual(["2026-10-26", "2026-11-01", "2026-11-01", "5", "5", "2400", "40:00", "0", "0", "0", "0", "개근"]);
      expect(table[2][14]).toBe("개근 아님");
      expect(res.rowCount).toBe(5);
    });
  });
});
