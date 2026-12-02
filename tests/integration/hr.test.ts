import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { attendanceRecord, auditLog, employee, leaveRequest, notification, padRequest, workTerm, type DepartmentFunction, type Role } from "@/db/schema";
import { ForbiddenError } from "@/lib/authz";
import { setTestClock } from "@/lib/clock";
import { parseCsv } from "@/lib/csv";
import { UserError } from "@/lib/errors";
import type { HrViewer } from "@/modules/hr/access";
import { attendanceScopeFor, canDecideLeave, canRegisterLeave, canSeeLeaveReason } from "@/modules/hr/access";
import { ALREADY_OUT_MESSAGE, clockIn, clockOut, correctAttendance, deleteAttendance, FROZEN_CLOCK_MESSAGE, NO_TERM_MESSAGE, OVERLAP_NEXT_MESSAGE, OVERLAP_PREV_MESSAGE } from "@/modules/hr/attendance-service";
import { summarize } from "@/modules/hr/calc";
import { runAttendanceExport, SUMMARY_CSV_HEADER } from "@/modules/hr/export";
import { cancelLeave, decideLeave, deleteLeaveGrant, grantLeave, LEAVE_OVERLAP_MESSAGE, NO_WORKDAY_MESSAGE, registerLeave, requestLeave } from "@/modules/hr/leave-service";
import { getAttendanceAttention, getDayBoard, getEmployeeMonth, getLeaveOverview, getMonthlySummary, getPunchState, listLeavesInScope, listMyLeaves, listPendingLeaves } from "@/modules/hr/queries";
import { getAttendanceSettings } from "@/modules/hr/settings";
import { deleteCompanyHoliday, deleteWorkTerm, saveAttendanceSettings, saveCompanyHoliday, saveWorkTerm, type AttendanceSettingsSaveInput } from "@/modules/hr/setup-service";
import { newPadRequestId, withPadRequest } from "@/modules/inventory/pad-request";
import { createFieldWorker, createTestUser, resetData, testDb } from "../helpers/db";

/**
 * M13 근태·휴가: 출퇴근·정정·휴가·연차·집계표·CSV 를 service 수준으로 확인한다.
 * 기준일 2026-12-01(화). **아래 설정값(480분·2400분·22~06시 등)은 테스트용이고 법정값으로 넣은 것이 아니다.**
 */
const TODAY = "2026-12-01";
const kst = (date: string, hm: string) => new Date(`${date}T${hm}:00+09:00`);
const NOW = kst(TODAY, "09:00");

const TEST_SETTINGS: AttendanceSettingsSaveInput = {
  startOn: "2026-11-01",
  dailyStatutory: { value: 480, source: "[테스트] 출처", baseYear: 2026 },
  weeklyStatutory: { value: 2400, source: "[테스트] 출처", baseYear: 2026 },
  nightWindow: { value: { startMin: 22 * 60, endMin: 6 * 60 }, source: "[테스트] 출처", baseYear: 2026 },
  overtimeRecognition: "as_punched",
  overtimeUnit: 1,
  lateGrace: 0,
  maxShiftHours: 16,
};

type Person = HrViewer & { actingEmployeeId: null };

async function person(role: Role, fn: DepartmentFunction | null, options: { isAdmin?: boolean; departmentId?: number } = {}): Promise<Person & { employeeId: number }> {
  const u = await createTestUser({ role, departmentFunction: role === "ceo" ? null : (fn ?? "other"), isAdmin: options.isAdmin });
  let departmentId = u.departmentId;
  if (options.departmentId !== undefined) {
    await testDb().update(employee).set({ departmentId: options.departmentId }).where(eq(employee.id, u.employeeId as number));
    departmentId = options.departmentId;
  }
  return { id: u.userId, role, isAdmin: options.isAdmin ?? false, departmentFunction: role === "ceo" ? null : (fn ?? "other"), employeeId: u.employeeId as number, departmentId, actingEmployeeId: null };
}

const tx = <T>(fn: Parameters<ReturnType<typeof testDb>["transaction"]>[0] extends (tx: infer X) => unknown ? (tx: X) => Promise<T> : never) => testDb().transaction(fn);

/** 월~금 09:00~18:00, 휴게 12:00~13:00, 주휴일 일요일 */
async function giveTerm(actor: Person, employeeId: number, effectiveFrom = "2026-11-01") {
  return tx((t) =>
    saveWorkTerm(t, {
      actor,
      now: NOW,
      input: { employeeId, effectiveFrom, workdays: [false, true, true, true, true, true, false], weeklyRestWeekday: 0, startMin: 540, endMin: 1080, breakStartMin: 720, breakEndMin: 780, note: null },
    }),
  );
}

describe("근태·휴가(M13)", () => {
  let ceo: Person & { employeeId: number };
  let hrHead: Person & { employeeId: number };
  let hrStaff: Person & { employeeId: number };
  let prodHead: Person & { employeeId: number };
  let prodStaff: Person & { employeeId: number };
  let salesHead: Person & { employeeId: number };

  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetData();
    ceo = await person("ceo", null);
    hrHead = await person("manager", "admin");
    hrStaff = await person("staff", "admin", { departmentId: hrHead.departmentId as number });
    prodHead = await person("manager", "production");
    prodStaff = await person("staff", "production", { departmentId: prodHead.departmentId as number });
    salesHead = await person("manager", "sales");
    await tx((t) => saveAttendanceSettings(t, { actor: hrHead, input: TEST_SETTINGS }));
  });

  describe("근태 설정", () => {
    it("법정 근거 값은 출처·기준연도와 함께 저장되고, 다시 저장하면 바뀐 것이 없다", async () => {
      const view = await getAttendanceSettings(testDb());
      expect(view.missing).toEqual([]);
      expect(view.settings).toMatchObject({ dailyStatutoryMin: 480, weeklyStatutoryMin: 2400, nightStartMin: 1320, nightEndMin: 360, maxShiftHours: 16 });
      expect(view.legal.dailyStatutory).toEqual({ source: "[테스트] 출처", baseYear: 2026 });
      const again = await tx((t) => saveAttendanceSettings(t, { actor: hrHead, input: TEST_SETTINGS }));
      expect(again.changed).toEqual([]);
      await expect(tx((t) => saveAttendanceSettings(t, { actor: hrHead, input: { ...TEST_SETTINGS, dailyStatutory: { value: 480, source: " ", baseYear: 2026 } } }))).rejects.toThrow(UserError);
    });

    it("설정이 하나라도 빠지면 판정·집계를 0 으로 채우지 않고 빠진 항목을 알려 준다(기록은 된다)", async () => {
      await giveTerm(hrHead, prodStaff.employeeId);
      await tx((t) => saveAttendanceSettings(t, { actor: hrHead, input: { ...TEST_SETTINGS, weeklyStatutory: null, lateGrace: null } }));
      await tx((t) => clockIn(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: NOW }));
      const clock = { today: TODAY, now: kst(TODAY, "10:00") };
      const month = await getEmployeeMonth(prodStaff.employeeId, "2026-12", clock, {}, testDb());
      expect(month?.days).toBeNull();
      expect(month?.summary).toBeNull();
      expect(month?.missingSettings).toEqual(["법정 주 근로시간", "지각 허용 분"]);
      expect(month?.records).toHaveLength(1);
      const summary = await getMonthlySummary("2026-12", clock, { kind: "all" }, testDb());
      expect(summary.rows).toBeNull();
      expect(summary.missingSettings).toEqual(["법정 주 근로시간", "지각 허용 분"]);
      // CSV 는 409 와 빠진 항목 이름을 돌려준다(핸들러가 그 이름을 본문에 적는다)
      const blocked = await runAttendanceExport(hrHead, "2026-12", clock, testDb());
      expect(blocked.status).toBe(409);
      expect(blocked.status === 409 ? blocked.missing : []).toEqual(summary.missingSettings);
      expect(summary.missingSettings.length).toBeGreaterThan(0);
      const attention = await getAttendanceAttention({ kind: "all" }, clock, testDb());
      expect(attention).toMatchObject({ hasTargets: true, today: null, absent: 0, missingOut: 0 });
    });

    it("근무 형태가 한 명도 없으면 현황판은 아무것도 계산하지 않는다", async () => {
      const attention = await getAttendanceAttention({ kind: "all" }, { today: TODAY, now: NOW }, testDb());
      expect(attention).toEqual({ missingSettings: [], hasTargets: false, today: null, missingOut: 0, absent: 0 });
      expect((await getPunchState(prodStaff.employeeId, { today: TODAY, now: NOW }, testDb())).eligible).toBe(false);
    });
  });

  describe("출근·퇴근", () => {
    it("근무 형태가 없는 직원은 출근을 기록할 수 없다", async () => {
      await expect(tx((t) => clockIn(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: NOW }))).rejects.toThrow(NO_TERM_MESSAGE);
    });

    it("출근 → 퇴근이 찍힌 그대로 저장되고, 오늘 두 번째 출근과 출근 없는 퇴근은 거부한다", async () => {
      await giveTerm(hrHead, prodStaff.employeeId);
      await expect(tx((t) => clockOut(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: NOW }))).rejects.toThrow(/닫을 출근 기록이 없습니다/);
      const inAt = kst(TODAY, "08:47");
      await tx((t) => clockIn(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: inAt }));
      await expect(tx((t) => clockIn(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: kst(TODAY, "08:50") }))).rejects.toThrow(/이미 출근/);
      let state = await getPunchState(prodStaff.employeeId, { today: TODAY, now: kst(TODAY, "09:00") }, testDb());
      expect(state).toMatchObject({ eligible: true, canClockIn: false, canClockOut: true, today: { inMin: 527, outMin: null } });

      const outAt = kst(TODAY, "18:13");
      const out = await tx((t) => clockOut(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: outAt }));
      expect(out).toMatchObject({ kind: "out", workDate: TODAY });
      const [row] = await testDb().select().from(attendanceRecord);
      expect(row.clockInAt.toISOString()).toBe(inAt.toISOString());
      expect(row.clockOutAt?.toISOString()).toBe(outAt.toISOString());
      expect(row).toMatchObject({ inSource: "web", outSource: "web", workDate: TODAY });
      state = await getPunchState(prodStaff.employeeId, { today: TODAY, now: kst(TODAY, "18:20") }, testDb());
      expect(state).toMatchObject({ canClockIn: false, canClockOut: false });
      await expect(tx((t) => clockOut(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: kst(TODAY, "18:30") }))).rejects.toThrow(UserError);

      const audits = await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "attendance_record"));
      expect(audits.map((a) => a.action)).toEqual(["create", "update"]);
    });

    it("멈춘 시계: 퇴근 시각이 출근 시각보다 늦지 않으면 UserError", async () => {
      await giveTerm(hrHead, prodStaff.employeeId);
      await tx((t) => clockIn(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: NOW }));
      await expect(tx((t) => clockOut(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: NOW }))).rejects.toThrow(FROZEN_CLOCK_MESSAGE);
    });

    it("자정을 넘긴 퇴근은 출근일의 기록을 닫고, 최대 근무 시간을 넘긴 열린 기록은 거부하고 정정을 안내한다", async () => {
      await giveTerm(hrHead, prodStaff.employeeId);
      await giveTerm(hrHead, prodHead.employeeId);
      await tx((t) => clockIn(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: kst(TODAY, "09:00") }));
      const out = await tx((t) => clockOut(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: kst("2026-12-02", "00:30") }));
      expect(out.workDate).toBe(TODAY);

      await tx((t) => clockIn(t, { actor: prodHead, employeeId: prodHead.employeeId, source: "web", now: kst(TODAY, "09:00") }));
      const next = kst("2026-12-02", "08:55");
      await expect(tx((t) => clockOut(t, { actor: prodHead, employeeId: prodHead.employeeId, source: "web", now: next }))).rejects.toThrow(/관리 담당에게 정정을 요청/);
      const state = await getPunchState(prodHead.employeeId, { today: "2026-12-02", now: next }, testDb());
      expect(state).toMatchObject({ canClockIn: true, canClockOut: false, open: null });
      // 다음 날 출근은 된다(어제의 누락은 정정으로 닫는다)
      await tx((t) => clockIn(t, { actor: prodHead, employeeId: prodHead.employeeId, source: "web", now: next }));
      const board = await getDayBoard({ kind: "all" }, TODAY, { today: "2026-12-02", now: next }, {}, testDb());
      expect(board.rows.find((r) => r.employee.id === prodHead.employeeId)?.day?.status).toBe("missing_out");
    });

    it("퇴근이 두 번 들어와도 전날의 열린 기록(퇴근 누락)을 닫지 않는다 — 가장 최근 기록만 닫는다", async () => {
      // 최대 근무 시간을 크게 잡아 전날의 열린 기록이 아직 그 안에 있는 상황
      await tx((t) => saveAttendanceSettings(t, { actor: hrHead, input: { ...TEST_SETTINGS, maxShiftHours: 40 } }));
      await giveTerm(hrHead, prodStaff.employeeId);
      const punchArgs = { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web" as const };
      await tx((t) => clockIn(t, { ...punchArgs, now: kst("2026-11-30", "09:00") }));
      await tx((t) => clockIn(t, { ...punchArgs, now: kst(TODAY, "09:00") }));
      await tx((t) => clockOut(t, { ...punchArgs, now: kst(TODAY, "18:00") }));
      // 재전송(두 번 누름): 오늘 기록은 이미 닫혔다 → 거부. 수정 전에는 11-30 의 열린 기록을 18:01 로 닫았다
      await expect(tx((t) => clockOut(t, { ...punchArgs, now: kst(TODAY, "18:01") }))).rejects.toThrow(ALREADY_OUT_MESSAGE);
      const rows = await testDb().select().from(attendanceRecord).where(eq(attendanceRecord.employeeId, prodStaff.employeeId));
      expect(rows.find((r) => r.workDate === "2026-11-30")?.clockOutAt).toBeNull();
      expect(rows.find((r) => r.workDate === TODAY)?.clockOutAt?.toISOString()).toBe(kst(TODAY, "18:00").toISOString());
      // 화면의 퇴근 버튼도 같은 조건으로 꺼진다(눌러도 실패하는 버튼을 켜 두지 않는다)
      expect(await getPunchState(prodStaff.employeeId, { today: TODAY, now: kst(TODAY, "18:01") }, testDb())).toMatchObject({ canClockOut: false, open: null });
    });

    it("패드 재전송: 같은 요청 번호가 다시 와도 기록은 한 건이다", async () => {
      const worker = await createFieldWorker();
      await giveTerm(hrHead, worker.employeeId);
      const pad = await createTestUser({ role: "floor" });
      const actor = { id: pad.userId, employeeId: null, role: "floor" as const, actingEmployeeId: worker.employeeId };
      const requestId = newPadRequestId();
      const run = () => tx((t) => withPadRequest(t, requestId, "floor.attendance.in", () => clockIn(t, { actor, employeeId: worker.employeeId, source: "pad", now: NOW }), { userId: pad.userId, actingEmployeeId: worker.employeeId }));
      const first = await run();
      const second = await run();
      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      expect(second.result).toEqual(first.result);
      expect(await testDb().select().from(attendanceRecord)).toHaveLength(1);
      expect(await testDb().select().from(padRequest)).toHaveLength(1);
      const [audit] = await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "attendance_record"));
      expect(audit.actingEmployeeId).toBe(worker.employeeId);
    });
  });

  describe("정정", () => {
    const input = (employeeId: number, extra: Partial<Parameters<typeof correctAttendance>[1]["input"]> = {}) => ({ employeeId, workDate: "2026-11-30", inMin: 540, outMin: 1080, breakMinutes: null, note: "[테스트] 메모", reason: "[테스트] 출근 누락", ...extra });

    it("관리 담당이 기록을 만들고 고친다 — 출처는 manual, 사유는 감사 로그에 남고 메모는 남지 않는다", async () => {
      await giveTerm(hrHead, prodStaff.employeeId);
      const created = await tx((t) => correctAttendance(t, { actor: hrStaff, input: input(prodStaff.employeeId), today: TODAY, now: NOW }));
      expect(created.created).toBe(true);
      const updated = await tx((t) => correctAttendance(t, { actor: hrStaff, input: input(prodStaff.employeeId, { outMin: 1140 }), today: TODAY, now: NOW }));
      expect(updated).toEqual({ id: created.id, created: false });
      const [row] = await testDb().select().from(attendanceRecord);
      expect(row).toMatchObject({ inSource: "manual", outSource: "manual", note: "[테스트] 메모" });
      expect(row.clockOutAt?.toISOString()).toBe(kst("2026-11-30", "19:00").toISOString());

      const audits = await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "attendance_record"));
      expect(audits).toHaveLength(2);
      for (const a of audits) {
        expect(a.reason).toBe("[테스트] 출근 누락");
        expect(JSON.stringify([a.before, a.after])).not.toContain("메모");
      }
      await tx((t) => deleteAttendance(t, { actor: hrStaff, id: created.id, reason: "[테스트] 잘못 등록" }));
      expect(await testDb().select().from(attendanceRecord)).toHaveLength(0);
    });

    it("앞뒤 날의 기록과 근무 시간이 겹치는 정정은 거부한다", async () => {
      await giveTerm(hrHead, prodStaff.employeeId);
      const at = kst(TODAY, "12:00");
      const fix = (extra: Partial<Parameters<typeof correctAttendance>[1]["input"]>) => tx((t) => correctAttendance(t, { actor: hrStaff, input: input(prodStaff.employeeId, extra), today: TODAY, now: at }));
      // 12-01 08:50 출근 기록이 있는데 11-30 의 퇴근을 12-01 10:00 으로 넣으면 70분이 두 날에 겹친다
      await tx((t) => clockIn(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: kst(TODAY, "08:50") }));
      await expect(fix({ workDate: "2026-11-30", outMin: 1440 + 600 })).rejects.toThrow(OVERLAP_NEXT_MESSAGE);
      // 다음 날 출근 시각까지는 된다(경계는 겹침이 아니다)
      await expect(fix({ workDate: "2026-11-30", outMin: 1440 + 530 })).resolves.toMatchObject({ created: true });
      // 반대 방향: 전날 기록이 12-01 08:50 에 끝났는데 12-01 의 출근을 08:00 으로 당기면 겹친다
      await expect(fix({ workDate: TODAY, inMin: 480, outMin: null })).rejects.toThrow(OVERLAP_PREV_MESSAGE);
      await expect(fix({ workDate: TODAY, inMin: 530, outMin: null })).resolves.toMatchObject({ created: false });
      expect(await testDb().select().from(attendanceRecord)).toHaveLength(2);
    });

    it("본인의 기록은 정정할 수 없다(대표만 예외). 사유 없는 정정, 앞날, 근무 형태 없는 날도 거부한다", async () => {
      await giveTerm(hrHead, hrStaff.employeeId);
      await giveTerm(hrHead, ceo.employeeId);
      await expect(tx((t) => correctAttendance(t, { actor: hrStaff, input: input(hrStaff.employeeId), today: TODAY, now: NOW }))).rejects.toThrow(ForbiddenError);
      await expect(tx((t) => correctAttendance(t, { actor: ceo, input: input(ceo.employeeId), today: TODAY, now: NOW }))).resolves.toMatchObject({ created: true });
      await expect(tx((t) => correctAttendance(t, { actor: hrHead, input: input(hrStaff.employeeId, { reason: "  " }), today: TODAY, now: NOW }))).rejects.toThrow(/정정 사유/);
      await expect(tx((t) => correctAttendance(t, { actor: hrHead, input: input(hrStaff.employeeId, { workDate: "2026-12-02" }), today: TODAY, now: NOW }))).rejects.toThrow(/앞날/);
      await expect(tx((t) => correctAttendance(t, { actor: hrHead, input: input(prodStaff.employeeId), today: TODAY, now: NOW }))).rejects.toThrow(/근무 형태가 없습니다/);
      const [mine] = await testDb().select().from(attendanceRecord).where(eq(attendanceRecord.employeeId, ceo.employeeId));
      await tx((t) => correctAttendance(t, { actor: hrHead, input: input(hrStaff.employeeId), today: TODAY, now: NOW }));
      const [theirs] = await testDb().select().from(attendanceRecord).where(eq(attendanceRecord.employeeId, hrStaff.employeeId));
      await expect(tx((t) => deleteAttendance(t, { actor: hrStaff, id: theirs.id, reason: "x" }))).rejects.toThrow(ForbiddenError);
      expect(mine.inSource).toBe("manual");
    });
  });

  describe("휴가", () => {
    const annual = (startOn: string, endOn = startOn, unit: "full" | "am" | "pm" = "full") => ({ leaveType: "annual" as const, unit, startOn, endOn, reason: "[테스트] 사유 병원" });

    beforeEach(async () => {
      await giveTerm(hrHead, prodStaff.employeeId);
      await giveTerm(hrHead, prodHead.employeeId);
      await tx((t) => grantLeave(t, { actor: hrStaff, now: NOW, input: { employeeId: prodStaff.employeeId, kind: "grant", days: 2, grantedOn: "2026-11-01", expiresOn: "2027-11-01", note: null } }));
    });

    it("신청 → 부서장 승인 → 잔여 차감. 알림은 승인자와 본인에게 가고 사유는 본문·감사 로그에 없다", async () => {
      const requested = await tx((t) => requestLeave(t, { actor: prodStaff, input: { ...annual("2026-12-03", "2026-12-07"), leaveType: "paid" }, today: TODAY, now: NOW }));
      expect(requested.days).toBe(3); // 목·금·월(토·일 제외)
      await tx((t) => cancelLeave(t, { actor: prodStaff, id: requested.id, now: NOW }));

      const { id, days } = await tx((t) => requestLeave(t, { actor: prodStaff, input: annual("2026-12-03", "2026-12-04"), today: TODAY, now: NOW }));
      expect(days).toBe(2);
      let overview = await getLeaveOverview(prodStaff.employeeId, TODAY, testDb());
      expect(overview).toMatchObject({ balance: { remaining: 2, granted: 2, used: 0 }, pendingDays: 2 });
      const toHead = await testDb().select().from(notification).where(eq(notification.recipientUserId, prodHead.id));
      expect(toHead.map((n) => n.kind)).toEqual(["leave_request", "leave_request"]); // 취소한 첫 신청 + 이번 신청

      expect((await listPendingLeaves(prodHead, testDb())).map((l) => l.id)).toEqual([id]);
      expect((await listPendingLeaves(hrHead, testDb())).map((l) => l.id)).toEqual([id]);
      expect(await listPendingLeaves(salesHead, testDb())).toEqual([]);
      expect(await listPendingLeaves(prodStaff, testDb())).toEqual([]);

      await expect(tx((t) => decideLeave(t, { actor: prodStaff, id, decision: "approve", note: null, today: TODAY, now: NOW }))).rejects.toThrow(ForbiddenError);
      await expect(tx((t) => decideLeave(t, { actor: salesHead, id, decision: "approve", note: null, today: TODAY, now: NOW }))).rejects.toThrow(ForbiddenError);
      await expect(tx((t) => decideLeave(t, { actor: hrStaff, id, decision: "approve", note: null, today: TODAY, now: NOW }))).rejects.toThrow(ForbiddenError);
      await expect(tx((t) => decideLeave(t, { actor: prodHead, id, decision: "reject", note: null, today: TODAY, now: NOW }))).rejects.toThrow(/반려 사유/);
      const decided = await tx((t) => decideLeave(t, { actor: prodHead, id, decision: "approve", note: null, today: TODAY, now: NOW }));
      expect(decided).toEqual({ status: "approved", days: 2 });
      await expect(tx((t) => decideLeave(t, { actor: prodHead, id, decision: "approve", note: null, today: TODAY, now: NOW }))).rejects.toThrow(/이미 처리된/);

      overview = await getLeaveOverview(prodStaff.employeeId, TODAY, testDb());
      expect(overview).toMatchObject({ balance: { remaining: 0, granted: 2, used: 2, overuse: 0 }, pendingDays: 0 });

      const all = await testDb().select().from(notification);
      expect(all.filter((n) => n.recipientUserId === prodStaff.id).map((n) => n.kind)).toEqual(["leave_decision"]);
      expect(JSON.stringify(all)).not.toContain("병원");
      const audits = await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "leave_request"));
      expect(audits.length).toBeGreaterThanOrEqual(4);
      expect(JSON.stringify(audits)).not.toContain("병원");
      expect(audits.every((a) => a.reason === null)).toBe(true);

      // 승인된 휴가는 그 날의 판정이 "휴가"이고 유급휴가 일수로 센다
      const month = await getEmployeeMonth(prodStaff.employeeId, "2026-12", { today: "2026-12-31", now: kst("2026-12-31", "23:00") }, {}, testDb());
      expect(month?.days?.find((d) => d.date === "2026-12-03")?.status).toBe("leave");
      expect(month?.summary?.paidLeaveDays).toBe(2);
    });

    it("잔여 부족·기간 겹침·소정근로일 없음은 거부하고, 승인 때 다시 검사한다", async () => {
      await expect(tx((t) => requestLeave(t, { actor: prodStaff, input: annual("2026-12-07", "2026-12-09"), today: TODAY, now: NOW }))).rejects.toThrow(/연차 잔여가 부족합니다\(1일/);
      await expect(tx((t) => requestLeave(t, { actor: prodStaff, input: annual("2026-12-05", "2026-12-06"), today: TODAY, now: NOW }))).rejects.toThrow(NO_WORKDAY_MESSAGE);
      const first = await tx((t) => requestLeave(t, { actor: prodStaff, input: annual("2026-12-07", "2026-12-08"), today: TODAY, now: NOW }));
      await expect(tx((t) => requestLeave(t, { actor: prodStaff, input: annual("2026-12-08", "2026-12-08", "am"), today: TODAY, now: NOW }))).rejects.toThrow(LEAVE_OVERLAP_MESSAGE);
      // 무급휴가는 잔여를 보지 않는다
      const unpaid = await tx((t) => requestLeave(t, { actor: prodStaff, input: { ...annual("2026-12-10"), leaveType: "unpaid" }, today: TODAY, now: NOW }));
      expect(unpaid.days).toBe(1);

      // 신청 뒤 부여가 지워지면 승인 때 잔여 부족으로 막힌다
      const [grant] = (await getLeaveOverview(prodStaff.employeeId, TODAY, testDb()))!.balance.buckets;
      await tx((t) => deleteLeaveGrant(t, { actor: hrStaff, id: grant.id, reason: "[테스트] 잘못 부여" }));
      await expect(tx((t) => decideLeave(t, { actor: prodHead, id: first.id, decision: "approve", note: null, today: TODAY, now: NOW }))).rejects.toThrow(/연차 잔여가 부족/);
      const rejected = await tx((t) => decideLeave(t, { actor: prodHead, id: first.id, decision: "reject", note: "[테스트] 반려 사유 비밀", today: TODAY, now: NOW }));
      expect(rejected.status).toBe("rejected");
      expect(JSON.stringify(await testDb().select().from(auditLog))).not.toContain("비밀");
      expect(JSON.stringify(await testDb().select().from(notification))).not.toContain("비밀");
    });

    it("반차는 0.5일이고 하루만 쓴다", async () => {
      const half = await tx((t) => requestLeave(t, { actor: prodStaff, input: annual("2026-12-03", "2026-12-03", "pm"), today: TODAY, now: NOW }));
      expect(half.days).toBe(0.5);
      await expect(tx((t) => requestLeave(t, { actor: prodStaff, input: annual("2026-12-08", "2026-12-09", "am"), today: TODAY, now: NOW }))).rejects.toThrow(/반차는 하루만/);
      await tx((t) => decideLeave(t, { actor: hrHead, id: half.id, decision: "approve", note: null, today: TODAY, now: NOW }));
      expect((await getLeaveOverview(prodStaff.employeeId, TODAY, testDb()))?.balance.remaining).toBe(1.5);
    });

    it("대리 등록: 부서장은 자기 부서만, 관리 담당은 전 직원. 본인 것은 등록할 수 없다(대표도 예외가 아니다)", async () => {
      const worker = await createFieldWorker();
      await testDb().update(employee).set({ departmentId: prodHead.departmentId }).where(eq(employee.id, worker.employeeId));
      await giveTerm(hrHead, worker.employeeId);
      const paid = (employeeId: number, startOn: string) => ({ employeeId, leaveType: "paid" as const, unit: "full" as const, startOn, endOn: startOn, reason: null });

      const byHead = await tx((t) => registerLeave(t, { actor: prodHead, input: paid(worker.employeeId, "2026-12-02"), today: TODAY, now: NOW }));
      const [row] = await testDb().select().from(leaveRequest).where(eq(leaveRequest.id, byHead.id));
      expect(row).toMatchObject({ status: "approved", requestedBy: prodHead.id, decidedBy: prodHead.id });
      await tx((t) => registerLeave(t, { actor: hrStaff, input: paid(worker.employeeId, "2026-12-03"), today: TODAY, now: NOW }));
      await expect(tx((t) => registerLeave(t, { actor: salesHead, input: paid(worker.employeeId, "2026-12-04"), today: TODAY, now: NOW }))).rejects.toThrow(ForbiddenError);
      await expect(tx((t) => registerLeave(t, { actor: prodStaff, input: paid(worker.employeeId, "2026-12-04"), today: TODAY, now: NOW }))).rejects.toThrow(ForbiddenError);
      await expect(tx((t) => registerLeave(t, { actor: prodHead, input: paid(prodHead.employeeId, "2026-12-04"), today: TODAY, now: NOW }))).rejects.toThrow(ForbiddenError);
      await giveTerm(hrHead, ceo.employeeId);
      await expect(tx((t) => registerLeave(t, { actor: ceo, input: paid(ceo.employeeId, "2026-12-04"), today: TODAY, now: NOW }))).rejects.toThrow(ForbiddenError);
      // 대표의 휴가는 관리 담당이 대신 등록할 수 있다
      await expect(tx((t) => registerLeave(t, { actor: hrStaff, input: paid(ceo.employeeId, "2026-12-04"), today: TODAY, now: NOW }))).resolves.toMatchObject({ days: 1 });

      // 승인된 휴가의 취소: 본인은 못 하고 승인 권한자·관리 담당이 한다. 승인 기록은 남는다
      const mine = await tx((t) => registerLeave(t, { actor: prodHead, input: paid(prodStaff.employeeId, "2026-12-09"), today: TODAY, now: NOW }));
      await expect(tx((t) => cancelLeave(t, { actor: prodStaff, id: mine.id, now: NOW }))).rejects.toThrow(ForbiddenError);
      await tx((t) => cancelLeave(t, { actor: hrStaff, id: mine.id, now: NOW }));
      const [cancelled] = await testDb().select().from(leaveRequest).where(eq(leaveRequest.id, mine.id));
      expect(cancelled).toMatchObject({ status: "cancelled", decidedBy: prodHead.id });
      // 승인 대기는 본인만 취소한다
      const pending = await tx((t) => requestLeave(t, { actor: prodStaff, input: annual("2026-12-10"), today: TODAY, now: NOW }));
      await expect(tx((t) => cancelLeave(t, { actor: prodHead, id: pending.id, now: NOW }))).rejects.toThrow(ForbiddenError);
    });

    it("부서장의 휴가는 대표·관리 부서장에게 알리고 그들이 승인한다", async () => {
      await tx((t) => grantLeave(t, { actor: hrStaff, now: NOW, input: { employeeId: prodHead.employeeId, kind: "opening", days: 5, grantedOn: "2026-11-01", expiresOn: null, note: null } }));
      const { id } = await tx((t) => requestLeave(t, { actor: prodHead, input: annual("2026-12-03"), today: TODAY, now: NOW }));
      const recipients = (await testDb().select().from(notification).where(eq(notification.kind, "leave_request"))).map((n) => n.recipientUserId).sort((a, b) => a - b);
      expect(recipients).toEqual([ceo.id, hrHead.id].sort((a, b) => a - b));
      await expect(tx((t) => decideLeave(t, { actor: prodHead, id, decision: "approve", note: null, today: TODAY, now: NOW }))).rejects.toThrow(ForbiddenError);
      await expect(tx((t) => decideLeave(t, { actor: ceo, id, decision: "approve", note: null, today: TODAY, now: NOW }))).resolves.toMatchObject({ status: "approved" });
    });

    it("대표도 자기 휴가를 스스로 승인하지 못한다 — 관리 부서장이 승인한다", async () => {
      await giveTerm(hrHead, ceo.employeeId);
      const paidLeave = { leaveType: "paid" as const, unit: "full" as const, startOn: "2026-12-03", endOn: "2026-12-03", reason: null };
      const { id } = await tx((t) => requestLeave(t, { actor: ceo, input: paidLeave, today: TODAY, now: NOW }));
      const recipients = (await testDb().select().from(notification).where(eq(notification.kind, "leave_request"))).map((n) => n.recipientUserId);
      expect(recipients).toEqual([hrHead.id]);
      const target = { employeeId: ceo.employeeId, departmentId: ceo.departmentId };
      expect(canDecideLeave(ceo, target)).toBe(false);
      expect(canRegisterLeave(ceo, target)).toBe(false);
      expect((await listMyLeaves(ceo, testDb()))[0]).toMatchObject({ id, canDecide: false, canCancel: true });
      await expect(tx((t) => decideLeave(t, { actor: ceo, id, decision: "approve", note: null, today: TODAY, now: NOW }))).rejects.toThrow(ForbiddenError);
      // 관리 직원(hr.manage 만)은 승인 권한자가 아니다
      await expect(tx((t) => decideLeave(t, { actor: hrStaff, id, decision: "approve", note: null, today: TODAY, now: NOW }))).rejects.toThrow(ForbiddenError);
      await expect(tx((t) => decideLeave(t, { actor: hrHead, id, decision: "approve", note: null, today: TODAY, now: NOW }))).resolves.toMatchObject({ status: "approved" });
      // 승인된 본인 휴가의 취소도 스스로는 못 한다
      await expect(tx((t) => cancelLeave(t, { actor: ceo, id, now: NOW }))).rejects.toThrow(ForbiddenError);
    });

    it("사유는 본인·승인 권한자에게만 보인다 — 관리 직원과 다른 부서장에게는 유형·기간만 나간다", async () => {
      const { id } = await tx((t) => requestLeave(t, { actor: prodStaff, input: annual("2026-12-03"), today: TODAY, now: NOW }));
      const range = { from: "2026-12-01", to: "2026-12-31" };
      const seenBy = async (viewer: Person) => (await listLeavesInScope({ kind: "all" }, viewer, range, testDb())).find((l) => l.id === id);
      for (const viewer of [prodHead, hrHead, ceo]) expect(await seenBy(viewer)).toMatchObject({ reason: "[테스트] 사유 병원", reasonVisible: true });
      for (const viewer of [hrStaff, salesHead]) expect(await seenBy(viewer)).toMatchObject({ reason: null, decideNote: null, reasonVisible: false, leaveType: "annual", startOn: "2026-12-03" });
      expect((await listMyLeaves(prodStaff, testDb()))[0]).toMatchObject({ reason: "[테스트] 사유 병원", reasonVisible: true });
      const target = { employeeId: prodStaff.employeeId, departmentId: prodStaff.departmentId };
      expect(canSeeLeaveReason({ ...hrStaff }, target)).toBe(false);
      expect(attendanceScopeFor(hrStaff)).toEqual({ kind: "all" });
      expect(attendanceScopeFor(prodHead)).toEqual({ kind: "department", departmentId: prodHead.departmentId });
      expect(attendanceScopeFor(prodStaff)).toEqual({ kind: "self", employeeId: prodStaff.employeeId });
    });

    it("연차 부여: 본인에게는 부여할 수 없고(대표 포함), 음수는 조정에서만, 조정은 사유 필수", async () => {
      const grant = (employeeId: number, extra: object = {}) => ({ employeeId, kind: "grant" as const, days: 1, grantedOn: "2026-11-01", expiresOn: null, note: null, ...extra });
      await expect(tx((t) => grantLeave(t, { actor: hrStaff, now: NOW, input: grant(hrStaff.employeeId) }))).rejects.toThrow(ForbiddenError);
      await expect(tx((t) => grantLeave(t, { actor: hrHead, now: NOW, input: grant(prodStaff.employeeId, { days: -1 }) }))).rejects.toThrow(/조정에서만/);
      await expect(tx((t) => grantLeave(t, { actor: hrHead, now: NOW, input: grant(prodStaff.employeeId, { kind: "adjust", days: -1 }) }))).rejects.toThrow(/사유/);
      await tx((t) => grantLeave(t, { actor: hrHead, now: NOW, input: grant(prodStaff.employeeId, { kind: "adjust", days: -1, note: "[테스트] 정산" }) }));
      expect((await getLeaveOverview(prodStaff.employeeId, TODAY, testDb()))?.balance.remaining).toBe(1);
      await expect(tx((t) => grantLeave(t, { actor: ceo, now: NOW, input: grant(ceo.employeeId) }))).rejects.toThrow(ForbiddenError);
      await expect(tx((t) => grantLeave(t, { actor: hrStaff, now: NOW, input: grant(ceo.employeeId) }))).resolves.toBeTruthy();
    });
  });

  describe("근무 형태·회사 휴일", () => {
    it("하루 소정근로가 근태 설정의 1일 법정 근로시간을 넘는 근무 형태는 등록되지 않는다", async () => {
      const term = (extra: object) => ({ employeeId: prodStaff.employeeId, effectiveFrom: "2026-11-01", workdays: [false, true, true, true, true, true, false], weeklyRestWeekday: 0, startMin: 540, endMin: 1080, breakStartMin: 720, breakEndMin: 780, note: null, ...extra });
      // 09:00~18:00 휴게 없음 = 540분 > 설정 480분
      await expect(tx((t) => saveWorkTerm(t, { actor: hrHead, now: NOW, input: term({ breakStartMin: null, breakEndMin: null }) }))).rejects.toThrow(/1일 법정 근로시간\(480분\)을 넘습니다/);
      await expect(tx((t) => saveWorkTerm(t, { actor: hrHead, now: NOW, input: term({}) }))).resolves.toMatchObject({ created: true });
      expect(await testDb().select().from(workTerm)).toHaveLength(1);
    });

    it("같은 적용 시작일로 다시 저장하면 그 행을 고치고, 기록이 걸린 유일한 근무 형태는 지울 수 없다", async () => {
      const first = await giveTerm(hrHead, prodStaff.employeeId);
      const again = await giveTerm(hrHead, prodStaff.employeeId);
      expect(again).toEqual({ id: first.id, created: false });
      await tx((t) => clockIn(t, { actor: prodStaff, employeeId: prodStaff.employeeId, source: "web", now: NOW }));
      await expect(tx((t) => deleteWorkTerm(t, { actor: hrHead, id: first.id }))).rejects.toThrow(/출퇴근 기록이 있어/);
      const later = await giveTerm(hrHead, prodStaff.employeeId, "2027-01-01");
      await tx((t) => deleteWorkTerm(t, { actor: hrHead, id: later.id }));
      await expect(
        tx((t) => saveWorkTerm(t, { actor: hrHead, now: NOW, input: { employeeId: prodStaff.employeeId, effectiveFrom: "2027-02-01", workdays: [true, true, true, true, true, true, true], weeklyRestWeekday: 0, startMin: 540, endMin: 1080, breakStartMin: null, breakEndMin: null, note: null } })),
      ).rejects.toThrow(/주휴일은 근무 요일이 아닌/);
    });

    it("회사 휴일은 날짜당 한 건이고, 그 날은 결근이 아니라 회사 휴일이다", async () => {
      await giveTerm(hrHead, prodStaff.employeeId);
      const created = await tx((t) => saveCompanyHoliday(t, { actor: hrStaff, now: NOW, input: { holidayOn: "2026-11-27", name: "[테스트] 창립기념일", isPaid: true } }));
      const same = await tx((t) => saveCompanyHoliday(t, { actor: hrStaff, now: NOW, input: { holidayOn: "2026-11-27", name: "[테스트] 창립기념일", isPaid: false } }));
      expect(same).toEqual({ id: created.id, created: false });
      const clock = { today: TODAY, now: NOW };
      let month = await getEmployeeMonth(prodStaff.employeeId, "2026-11", clock, {}, testDb());
      expect(month?.days?.find((d) => d.date === "2026-11-27")?.status).toBe("holiday");
      expect(month?.days?.find((d) => d.date === "2026-11-26")?.status).toBe("absent");
      await tx((t) => deleteCompanyHoliday(t, { actor: hrStaff, id: created.id }));
      month = await getEmployeeMonth(prodStaff.employeeId, "2026-11", clock, {}, testDb());
      expect(month?.days?.find((d) => d.date === "2026-11-27")?.status).toBe("absent");
    });
  });

  describe("월 근태 집계표·CSV", () => {
    const CLOCK = { today: "2026-12-05", now: kst("2026-12-05", "10:00") };

    beforeEach(async () => {
      await tx((t) => saveAttendanceSettings(t, { actor: hrHead, input: { ...TEST_SETTINGS, startOn: "2026-12-01" } }));
      for (const p of [prodStaff, prodHead]) await giveTerm(hrHead, p.employeeId);
      const punch = async (p: Person & { employeeId: number }, date: string, inHm: string, outHm: string | null, outDate = date) => {
        await tx((t) => clockIn(t, { actor: p, employeeId: p.employeeId, source: "web", now: kst(date, inHm) }));
        if (outHm) await tx((t) => clockOut(t, { actor: p, employeeId: p.employeeId, source: "web", now: kst(outDate, outHm) }));
      };
      await punch(prodStaff, "2026-12-01", "09:00", "18:00"); // 정상 480
      await punch(prodStaff, "2026-12-02", "09:20", "20:00"); // 지각 20, 연장
      await punch(prodStaff, "2026-12-03", "09:00", "16:00"); // 조퇴 120
      await punch(prodStaff, "2026-12-04", "09:00", null); // 퇴근 누락
      await punch(prodHead, "2026-12-01", "09:00", "18:00");
      await punch(prodHead, "2026-12-02", "09:00", "18:00");
      // 12-03, 12-04 결근
    });

    it("직원별 줄 = calc 의 합계이고, 지각·조퇴·연장·누락·결근이 집계된다", async () => {
      const summary = await getMonthlySummary("2026-12", CLOCK, { kind: "all" }, testDb());
      const staff = summary.rows?.find((r) => r.employee.id === prodStaff.employeeId)?.summary;
      const head = summary.rows?.find((r) => r.employee.id === prodHead.employeeId)?.summary;
      expect(summary.rows).toHaveLength(2);
      expect(staff).toMatchObject({ workDays: 3, lateCount: 1, lateMinutes: 20, earlyCount: 1, earlyMinutes: 120, missingOutCount: 1, absentDays: 0 });
      // 12-01 480 + 12-02 (09:20~20:00 − 휴게 60 = 580) + 12-03 (09:00~16:00 − 60 = 360)
      expect(staff?.worked).toBe(480 + 580 + 360);
      expect(staff?.overtime).toBe(100);
      // 정규 = 소정(480분) 안의 실근로. 늦게 와도 그만큼 더 일했으면 부족 시간은 없다
      expect(staff?.regular).toBe(480 + 480 + 360);
      expect(staff?.shortfall).toBe(120);
      expect(head).toMatchObject({ workDays: 2, worked: 960, absentDays: 2 });

      const month = await getEmployeeMonth(prodStaff.employeeId, "2026-12", CLOCK, {}, testDb());
      expect(month?.summary).toEqual(staff);
      expect(summarize(month?.days ?? [])).toEqual(staff);
      expect(summary.total?.worked).toBe((staff?.worked ?? 0) + 960);
      expect(summary.anomalies.map((a) => `${a.kind}:${a.date}`)).toEqual(["absent:2026-12-03", "absent:2026-12-04", "missing_out:2026-12-04"]);

      const attention = await getAttendanceAttention({ kind: "all" }, CLOCK, testDb());
      expect(attention).toMatchObject({ absent: 2, missingOut: 1 });
      const mine = await getAttendanceAttention({ kind: "self", employeeId: prodStaff.employeeId }, CLOCK, testDb());
      expect(mine).toMatchObject({ absent: 0, missingOut: 1 });
    });

    it("휴가일 근무는 확인할 기록에 나오고, 부족 시간에는 무급휴가분이 들어 있다(유급휴가분만 뺀다)", async () => {
      const leave = (leaveType: "paid" | "unpaid", unit: "full" | "pm", on: string) => ({ employeeId: prodHead.employeeId, leaveType, unit, startOn: on, endOn: on, reason: null });
      // 12-02 는 09:00~18:00 근무한 날 — 오후 유급 반차를 넣으면 휴가 0.5일과 근로가 함께 잡힌다
      await tx((t) => registerLeave(t, { actor: hrStaff, input: leave("paid", "pm", "2026-12-02"), today: TODAY, now: NOW }));
      // 12-03 은 기록이 없는 날 — 종일 무급휴가
      await tx((t) => registerLeave(t, { actor: hrStaff, input: leave("unpaid", "full", "2026-12-03"), today: TODAY, now: NOW }));
      const summary = await getMonthlySummary("2026-12", CLOCK, { kind: "all" }, testDb());
      const head = summary.rows?.find((r) => r.employee.id === prodHead.employeeId)?.summary;
      // 부족 = 12-03 무급휴가 480(유급이 아니라 빼지 않는다) + 12-04 결근 480. 12-02 는 다 일했으므로 0
      expect(head).toMatchObject({ paidLeaveDays: 0.5, unpaidLeaveDays: 1, absentDays: 1, shortfall: 960, workedOnLeaveCount: 1, worked: 960 });
      expect(summary.anomalies.filter((a) => a.employeeId === prodHead.employeeId).map((a) => `${a.kind}:${a.date}`)).toEqual(["worked_on_leave:2026-12-02", "absent:2026-12-04"]);
    });

    it("CSV 의 합계가 화면(집계표)의 합계와 같고 금액 열이 없다", async () => {
      const summary = await getMonthlySummary("2026-12", CLOCK, { kind: "all" }, testDb());
      const res = await runAttendanceExport(hrStaff, "2026-12", CLOCK, testDb());
      expect(res.status).toBe(200);
      if (res.status !== 200) return;
      expect(res.csv.charCodeAt(0)).toBe(0xfeff);
      const [header, ...rows] = parseCsv(res.csv)!;
      expect(header).toEqual([...SUMMARY_CSV_HEADER]);
      expect(header.join(",")).not.toMatch(/금액|급여|원\)/);
      expect(rows).toHaveLength(2);
      const sum = (name: string) => rows.reduce((s, r) => s + Number(r[header.indexOf(name)]), 0);
      expect(sum("실근로(분)")).toBe(summary.total?.worked);
      expect(sum("정규(분)")).toBe(summary.total?.regular);
      expect(sum("연장(분)")).toBe(summary.total?.overtime);
      expect(sum("결근(일)")).toBe(summary.total?.absentDays);
      expect(sum("지각(분)")).toBe(summary.total?.lateMinutes);
      expect(sum("부족(분)")).toBe(summary.total?.shortfall);
      expect(res.asciiName).toBe("oneflow-attendance-202612.csv");
    });

    it("CSV 권한: 비로그인 401, 관리 담당이 아니면·현장 단말·비밀번호 변경 대상은 403", async () => {
      expect((await runAttendanceExport(null, "2026-12", CLOCK, testDb())).status).toBe(401);
      for (const u of [prodHead, prodStaff, salesHead]) expect((await runAttendanceExport(u, "2026-12", CLOCK, testDb())).status).toBe(403);
      expect((await runAttendanceExport({ id: 99, role: "floor", isAdmin: false, departmentFunction: null }, "2026-12", CLOCK, testDb())).status).toBe(403);
      expect((await runAttendanceExport({ ...hrHead, mustChangePassword: true }, "2026-12", CLOCK, testDb())).status).toBe(403);
      for (const u of [ceo, hrHead, hrStaff]) expect((await runAttendanceExport(u, "2026-12", CLOCK, testDb())).status).toBe(200);
      expect((await runAttendanceExport(hrHead, "2026-13", CLOCK, testDb())).status).toBe(400);
    });

    it("부서장의 범위는 자기 부서뿐이다", async () => {
      await giveTerm(hrHead, salesHead.employeeId);
      const board = await getDayBoard(attendanceScopeFor(prodHead), "2026-12-01", CLOCK, {}, testDb());
      expect(board.rows.map((r) => r.employee.id).sort()).toEqual([prodHead.employeeId, prodStaff.employeeId].sort());
      const all = await getDayBoard(attendanceScopeFor(hrStaff), "2026-12-01", CLOCK, {}, testDb());
      expect(all.rows).toHaveLength(3);
      expect(all.rows.every((r) => r.record?.note == null)).toBe(true);
      const leaves = await testDb().select().from(leaveRequest).where(and(eq(leaveRequest.status, "approved")));
      expect(leaves).toEqual([]);
    });
  });
});
