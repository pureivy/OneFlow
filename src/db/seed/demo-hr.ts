import { eq } from "drizzle-orm";
import { appUser, department, employee, workTerm } from "@/db/schema";
import { addDays, dayOfWeek } from "@/lib/clock";
import type { Db, Tx } from "@/lib/db";
import { clockIn, clockOut } from "@/modules/hr/attendance-service";
import type { LeaveActor } from "@/modules/hr/leave-service";
import { grantLeave, registerLeave, requestLeave } from "@/modules/hr/leave-service";
import { saveAttendanceSettings, saveCompanyHoliday, saveWorkTerm } from "@/modules/hr/setup-service";
import { saveEmployee } from "@/modules/org/service";
import type { SeedOptions } from "./base";

/**
 * 시연 시드 — 근태·휴가(M13). 기본 시드에는 근태 자료가 없다(법정 근거 값을 코드·기본 시드에 넣지 않는다).
 * 여기서만 **[샘플] 설정**을 넣고, 전부 hr·org 의 service 로 만든다(원 테이블에 직접 쓰지 않는다). 기준일 D = `startedOn`.
 * 날짜는 "D 에서 거꾸로 센 N번째 평일(월~금)"로 잡는다 — D 의 요일이 달라도 같은 모양이 나온다. 아래 wd(n).
 *
 *   설정     근태 기록 시작일 wd(12) · 그 밖의 값은 모두 시연용 [샘플]이고 **법정값으로 넣은 것이 아니다**(출처 칸에 그렇게 적는다)
 *   근무 형태 현장 작업자 1·2, 생산 담당, 관리 담당 — 월~금 09:00~18:00(휴게 12:00~13:00), 주휴일 일요일, wd(12)부터
 *            (기본 시드의 입사일이 D 라 네 사람의 입사일을 D-30 으로 옮긴다 — `saveEmployee`)
 *   회사 휴일 wd(6) [샘플] 회사 휴일(유급)
 *   출퇴근    wd(12) ~ wd(1) 의 평일(회사 휴일 제외). 현장 작업자는 패드, 사무 직원은 사무 화면 기록
 *            · 작업자 1: wd(8) 연장(20:10 퇴근), wd(3) 지각(09:25 출근), D 출근(근무 중)
 *            · 작업자 2: wd(2) 퇴근 누락
 *            · 생산 담당: wd(4) 결근(기록 없음)
 *            · 관리 담당: wd(5) 연차(관리팀장이 등록 = 승인)
 *   연차 부여 생산 담당·관리 담당에게 [샘플] 10일(도입 시점 잔여)
 *   휴가     관리 담당 wd(5) 승인 1건, 생산 담당의 다음 주 평일 하루 승인 대기 1건(생산팀장에게 알림)
 *
 * 멱등: 표식(`HR_MARKER_NOTE` 메모의 근무 형태)이 있으면 **아무것도 하지 않는다**(설정도 다시 쓰지 않는다).
 * 재고·발주를 건드리지 않지만 현황판·/today·/floor 에 근태 카드가 생기므로 E2E DB 에는 넣지 않는다(`history: true`).
 */
export const HR_MARKER_NOTE = "[샘플] 시연 근무 형태";
export const HR_SAMPLE_SOURCE = "[샘플] 시연용 — 법정값 아님. 노무사 확인 뒤 바꾸세요";
export const HR_HOLIDAY_NAME = "[샘플] 회사 휴일";

/** D 에서 거꾸로 센 n번째 평일(n = 1 이 D 바로 앞의 평일) */
export function previousWeekday(D: string, n: number): string {
  let date = D;
  let left = n;
  while (left > 0) {
    date = addDays(date, -1);
    const weekday = dayOfWeek(date);
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return date;
}

/** from 이후(포함)의 첫 평일 */
export function nextWeekday(from: string): string {
  let date = from;
  while (dayOfWeek(date) === 0 || dayOfWeek(date) === 6) date = addDays(date, 1);
  return date;
}

async function accountActor(tx: Tx, loginId: string): Promise<LeaveActor & { employeeId: number }> {
  const [row] = await tx
    .select({ id: appUser.id, role: appUser.role, isAdmin: appUser.isAdmin, employeeId: appUser.employeeId, departmentId: employee.departmentId, fn: department.function })
    .from(appUser)
    .leftJoin(employee, eq(employee.id, appUser.employeeId))
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(eq(appUser.loginId, loginId))
    .limit(1);
  if (!row || row.employeeId === null) throw new Error(`근태 시연 시드에 필요한 기본 시드 계정이 없습니다: ${loginId}`);
  return { id: row.id, role: row.role, isAdmin: row.isAdmin, employeeId: row.employeeId, departmentId: row.departmentId, departmentFunction: row.fn ?? null, actingEmployeeId: null };
}

export async function seedDemoHr(db: Db, options: SeedOptions): Promise<void> {
  const D = options.startedOn;
  const wd = (n: number) => previousWeekday(D, n);
  const at = (date: string, time: string) => new Date(`${date}T${time}:00+09:00`);

  await db.transaction(async (tx) => {
    // 표식 확인이 가장 먼저다(다시 돌릴 때 설정·입사일을 건드리지 않게)
    const marker = await tx.select({ id: workTerm.id }).from(workTerm).where(eq(workTerm.note, HR_MARKER_NOTE)).limit(1);
    if (marker.length > 0) return;

    const hrHead = await accountActor(tx, "S4001");
    const hrStaff = await accountActor(tx, "S4002");
    const prodStaff = await accountActor(tx, "S2002");
    const [pad] = await tx.select({ id: appUser.id }).from(appUser).where(eq(appUser.loginId, "PAD01")).limit(1);
    if (!pad) throw new Error("근태 시연 시드에 필요한 현장 단말 계정(PAD01)이 없습니다.");
    const workerId = async (employeeNo: string) => {
      const [row] = await tx.select({ id: employee.id }).from(employee).where(eq(employee.employeeNo, employeeNo)).limit(1);
      if (!row) throw new Error(`근태 시연 시드에 필요한 직원이 없습니다: ${employeeNo}`);
      return row.id;
    };
    const worker1 = await workerId("S2011");
    const worker2 = await workerId("S2012");
    const startOn = wd(12);
    const setupAt = at(D, "08:00");

    // 1) [샘플] 근태 설정. 숫자는 시연용이고 법정값으로 넣은 것이 아니다(출처 칸).
    const baseYear = Number(D.slice(0, 4));
    await saveAttendanceSettings(tx, {
      actor: hrHead,
      input: {
        startOn,
        dailyStatutory: { value: 480, source: HR_SAMPLE_SOURCE, baseYear },
        weeklyStatutory: { value: 2400, source: HR_SAMPLE_SOURCE, baseYear },
        nightWindow: { value: { startMin: 22 * 60, endMin: 6 * 60 }, source: HR_SAMPLE_SOURCE, baseYear },
        overtimeRecognition: "after_scheduled_end",
        overtimeUnit: 30,
        lateGrace: 5,
        maxShiftHours: 16,
      },
    });

    // 2) 입사일을 앞당기고(기본 시드는 D) 근무 형태를 등록한다
    const people = [worker1, worker2, prodStaff.employeeId, hrStaff.employeeId];
    for (const employeeId of people) {
      const [row] = await tx.select().from(employee).where(eq(employee.id, employeeId)).limit(1);
      await saveEmployee(tx, {
        actor: hrHead,
        now: setupAt,
        input: { id: row.id, employeeNo: row.employeeNo, name: row.name, departmentId: row.departmentId, jobTitle: row.jobTitle, status: row.status === "on_leave" ? "on_leave" : "active", hiredOn: addDays(D, -30), phone: row.phone, email: row.email, isFieldWorker: row.isFieldWorker, note: row.note },
      });
      await saveWorkTerm(tx, {
        actor: hrHead,
        now: setupAt,
        input: { employeeId, effectiveFrom: startOn, workdays: [false, true, true, true, true, true, false], weeklyRestWeekday: 0, startMin: 9 * 60, endMin: 18 * 60, breakStartMin: 12 * 60, breakEndMin: 13 * 60, note: HR_MARKER_NOTE },
      });
    }

    // 3) 회사 휴일, 연차 부여
    await saveCompanyHoliday(tx, { actor: hrHead, now: setupAt, input: { holidayOn: wd(6), name: HR_HOLIDAY_NAME, isPaid: true } });
    for (const employeeId of [prodStaff.employeeId, hrStaff.employeeId]) {
      await grantLeave(tx, { actor: hrHead, now: setupAt, input: { employeeId, kind: "opening", days: 10, grantedOn: startOn, expiresOn: null, note: "[샘플] 시연 연차" } });
    }

    // 4) 출퇴근(날짜순). 예외만 적고 나머지는 08:52 출근 · 18:04 퇴근
    const padActor = (employeeId: number) => ({ id: pad.id, employeeId: null, role: "floor" as const, actingEmployeeId: employeeId });
    const punchers = [
      { employeeId: worker1, actor: padActor(worker1), source: "pad" as const },
      { employeeId: worker2, actor: padActor(worker2), source: "pad" as const },
      { employeeId: prodStaff.employeeId, actor: prodStaff, source: "web" as const },
      { employeeId: hrStaff.employeeId, actor: hrStaff, source: "web" as const },
    ];
    type Exception = { skip?: boolean; inAt?: string; outAt?: string | null };
    const exceptions = new Map<string, Exception>([
      [`${worker1}:${wd(8)}`, { outAt: "20:10" }],
      [`${worker1}:${wd(3)}`, { inAt: "09:25" }],
      [`${worker2}:${wd(2)}`, { outAt: null }],
      [`${prodStaff.employeeId}:${wd(4)}`, { skip: true }],
      [`${hrStaff.employeeId}:${wd(5)}`, { skip: true }],
    ]);
    for (let n = 12; n >= 1; n -= 1) {
      const date = wd(n);
      if (n === 6) continue; // 회사 휴일
      for (const p of punchers) {
        const ex = exceptions.get(`${p.employeeId}:${date}`) ?? {};
        if (ex.skip) continue;
        await clockIn(tx, { actor: p.actor, employeeId: p.employeeId, source: p.source, now: at(date, ex.inAt ?? "08:52") });
        if (ex.outAt !== null) await clockOut(tx, { actor: p.actor, employeeId: p.employeeId, source: p.source, now: at(date, ex.outAt ?? "18:04") });
      }
    }
    // 오늘(D)이 평일이면 작업자 1 은 출근한 상태다
    if (dayOfWeek(D) !== 0 && dayOfWeek(D) !== 6) await clockIn(tx, { actor: padActor(worker1), employeeId: worker1, source: "pad", now: at(D, "08:50") });

    // 5) 휴가: 승인 1(관리팀장이 등록), 승인 대기 1(생산 담당이 신청)
    await registerLeave(tx, { actor: hrHead, input: { employeeId: hrStaff.employeeId, leaveType: "annual", unit: "full", startOn: wd(5), endOn: wd(5), reason: null }, today: wd(7), now: at(wd(7), "10:00") });
    const pendingOn = nextWeekday(addDays(D, 7));
    await requestLeave(tx, { actor: prodStaff, input: { leaveType: "annual", unit: "full", startOn: pendingOn, endOn: pendingOn, reason: null }, today: D, now: at(D, "09:10") });
  });
}
