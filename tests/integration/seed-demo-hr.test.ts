import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { appSetting, attendanceRecord, companyHoliday, employee, leaveGrant, leaveRequest, notification, workTerm } from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { HR_HOLIDAY_NAME, HR_SAMPLE_SOURCE, nextWeekday, previousWeekday, seedDemoHr } from "@/db/seed/demo-hr";
import { setTestClock } from "@/lib/clock";
import { getAttendanceAttention, getDayBoard, getLeaveOverview, getMonthlySummary } from "@/modules/hr/queries";
import { getAttendanceSettings } from "@/modules/hr/settings";
import { resetData, TEST_SEED, testDb } from "../helpers/db";

/**
 * 시연 시드의 근태·휴가 단계(src/db/seed/demo-hr.ts). 기준일 D = 2026-12-01(화).
 * 설정값은 [샘플]이고 출처 칸에 "법정값 아님"이 적혀 있어야 한다.
 */
const D = TEST_SEED.startedOn;
const wd = (n: number) => previousWeekday(D, n);
const CLOCK = { today: D, now: new Date(`${D}T10:00:00+09:00`) };

describe("시연 시드: 근태·휴가(M13)", () => {
  let ids: Record<string, number>;

  beforeAll(async () => {
    setTestClock(`${D}T09:00:00+09:00`);
    await resetData();
    await seedDemo(testDb(), TEST_SEED);
    const rows = await testDb().select({ id: employee.id, no: employee.employeeNo }).from(employee);
    ids = Object.fromEntries(rows.map((r) => [r.no, r.id]));
  });

  it("평일 계산 도우미", () => {
    expect(previousWeekday("2026-12-01", 1)).toBe("2026-11-30");
    expect(previousWeekday("2026-12-01", 2)).toBe("2026-11-27");
    expect(previousWeekday("2026-12-01", 12)).toBe("2026-11-13");
    expect(nextWeekday("2026-12-05")).toBe("2026-12-07");
  });

  it("[샘플] 설정이 모두 채워지고 법정 근거 값의 출처에 법정값이 아님이 적혀 있다", async () => {
    const view = await getAttendanceSettings(testDb());
    expect(view.missing).toEqual([]);
    expect(view.settings?.startOn).toBe(wd(12));
    for (const meta of Object.values(view.legal)) expect(meta).toEqual({ source: HR_SAMPLE_SOURCE, baseYear: 2026 });
    expect(HR_SAMPLE_SOURCE).toContain("법정값 아님");
  });

  it("근무 형태 4명, 회사 휴일 1, 연차 부여 2, 휴가 승인 1·대기 1", async () => {
    expect(await testDb().select().from(workTerm)).toHaveLength(4);
    const holidays = await testDb().select().from(companyHoliday);
    expect(holidays.map((h) => [h.holidayOn, h.name, h.isPaid])).toEqual([[wd(6), HR_HOLIDAY_NAME, true]]);
    expect(await testDb().select().from(leaveGrant)).toHaveLength(2);
    const leaves = await testDb().select().from(leaveRequest);
    expect(leaves.map((l) => l.status).sort()).toEqual(["approved", "requested"]);
    expect(leaves.every((l) => l.reason === null)).toBe(true);
    expect((await getLeaveOverview(ids.S4002, D, testDb()))?.balance).toMatchObject({ granted: 10, used: 1, remaining: 9 });
    expect(await getLeaveOverview(ids.S2002, D, testDb())).toMatchObject({ balance: { remaining: 10 }, pendingDays: 1 });
    const [head] = await testDb().select({ id: employee.id }).from(employee).where(eq(employee.employeeNo, "S2001"));
    expect(head).toBeTruthy();
    const kinds = (await testDb().select({ kind: notification.kind }).from(notification)).map((n) => n.kind);
    expect(kinds.filter((k) => k === "leave_request")).toHaveLength(1);
    expect(kinds.filter((k) => k === "leave_decision")).toHaveLength(1);
  });

  it("지각·연장·퇴근 누락·결근이 하나씩 있고 현황판 숫자와 맞는다", async () => {
    const dayOf = async (date: string, no: string) => (await getDayBoard({ kind: "all" }, date, CLOCK, {}, testDb())).rows.find((r) => r.employee.employeeNo === no)?.day;
    expect((await dayOf(wd(3), "S2011"))?.status).toBe("late");
    const overtime = await dayOf(wd(8), "S2011");
    expect(overtime?.status).toBe("normal");
    expect(overtime?.minutes.overtimeDaily).toBe(120); // 18:00 뒤 20:10 까지, 30분 단위 내림
    expect((await dayOf(wd(2), "S2012"))?.status).toBe("missing_out");
    expect((await dayOf(wd(4), "S2002"))?.status).toBe("absent");
    expect((await dayOf(wd(5), "S4002"))?.status).toBe("leave");
    expect((await dayOf(wd(6), "S2011"))?.status).toBe("holiday");

    const attention = await getAttendanceAttention({ kind: "all" }, CLOCK, testDb());
    expect(attention).toMatchObject({ hasTargets: true, missingSettings: [], absent: 1, missingOut: 1 });
    // D(화) 10시: 작업자 1 만 출근, 나머지 셋은 미출근
    expect(attention.today).toEqual({ targets: 4, present: 1, notIn: 3, onLeave: 0, missingOut: 1 });

    const november = await getMonthlySummary("2026-11", CLOCK, { kind: "all" }, testDb());
    expect(november.rows).toHaveLength(4);
    expect(november.total).toMatchObject({ absentDays: 1, missingOutCount: 1, lateCount: 1, paidLeaveDays: 1 });
    expect(november.total?.overtime).toBe(120);
  });

  it("다시 돌려도 아무것도 바뀌지 않는다(표식이 있으면 설정도 다시 쓰지 않는다)", async () => {
    const snapshot = async () => ({
      records: (await testDb().select().from(attendanceRecord)).length,
      settings: JSON.stringify(await testDb().select().from(appSetting).orderBy(appSetting.key)),
      terms: JSON.stringify(await testDb().select().from(workTerm).orderBy(workTerm.id)),
    });
    const before = await snapshot();
    await seedDemoHr(testDb(), TEST_SEED);
    expect(await snapshot()).toEqual(before);
    // 4명 × 11일(회사 휴일 제외) − 결근 1 − 휴가 1 + 오늘 출근 1
    expect(before.records).toBe(4 * 11 - 2 + 1);
  });
});
