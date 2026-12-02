"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { ForbiddenError } from "@/lib/authz";
import { now, today } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { clockIn, clockOut, correctAttendance, deleteAttendance } from "./attendance-service";
import { formatClock, minutesFromSeoulMidnight } from "./calc";
import { formatDays } from "./labels";
import { cancelLeave, decideLeave, deleteLeaveGrant, grantLeave, registerLeave, requestLeave } from "./leave-service";
import { deleteCompanyHoliday, deleteWorkTerm, saveAttendanceSettings, saveCompanyHoliday, saveWorkTerm } from "./setup-service";
import {
  attendanceSettingsSchema,
  correctAttendanceSchema,
  deleteAttendanceSchema,
  deleteGrantSchema,
  emptySchema,
  holidaySchema,
  idSchema,
  leaveCancelSchema,
  leaveDecideSchema,
  leaveGrantSchema,
  leaveRegisterSchema,
  leaveRequestSchema,
  workTermSchema,
} from "./validators";

/**
 * 근태·휴가의 사무 화면 액션(M13). 순서는 권한 → zod → service → revalidatePath.
 * - 출퇴근: `attendance.punch` 뒤 현장 단말 계정을 거부한다(단말은 PIN 작업자 확인을 거치는 `floor-actions.ts`).
 * - 휴가 신청·등록·승인·취소: `hr.self`로 들어오고 "누가 누구 것을"은 service 가 가른다(`access.ts`).
 * - 정정·근무 형태·회사 휴일·연차 부여: `hr.manage`. 근태 설정: `hr.settings`.
 */
function revalidateHr(): void {
  for (const path of ["/hr", "/today", "/dashboard", "/floor"]) revalidatePath(path);
}

async function requireOfficePunchUser() {
  const user = await requireActionUser("attendance.punch");
  if (user.role === "floor") throw new ForbiddenError();
  return user;
}

export async function clockInAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireOfficePunchUser();
    emptySchema.parse(formToObject(formData));
    if (user.employeeId === null) throw new UserError("직원 정보가 없는 계정은 출퇴근을 기록할 수 없습니다.");
    const employeeId = user.employeeId;
    const at = await now();
    const result = await withTx((tx) => clockIn(tx, { actor: user, employeeId, source: "web", now: at }));
    revalidateHr();
    return { ok: true, message: `${result.employeeName} · ${formatClock(minutesFromSeoulMidnight(result.workDate, at))} · 출근` };
  });
}

export async function clockOutAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireOfficePunchUser();
    emptySchema.parse(formToObject(formData));
    if (user.employeeId === null) throw new UserError("직원 정보가 없는 계정은 출퇴근을 기록할 수 없습니다.");
    const employeeId = user.employeeId;
    const at = await now();
    const result = await withTx((tx) => clockOut(tx, { actor: user, employeeId, source: "web", now: at }));
    revalidateHr();
    return { ok: true, message: `${result.employeeName} · ${formatClock(minutesFromSeoulMidnight(result.workDate, at))} · 퇴근` };
  });
}

export async function correctAttendanceAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.manage");
    const input = correctAttendanceSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const result = await withTx((tx) => correctAttendance(tx, { actor: user, input, today: todayStr, now: at }));
    revalidateHr();
    return { ok: true, message: result.created ? "근태 기록을 등록했습니다." : "근태 기록을 정정했습니다." };
  });
}

export async function deleteAttendanceAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.manage");
    const { id, reason } = deleteAttendanceSchema.parse(formToObject(formData));
    await withTx((tx) => deleteAttendance(tx, { actor: user, id, reason }));
    revalidateHr();
    return { ok: true, message: "근태 기록을 지웠습니다." };
  });
}

export async function requestLeaveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.self");
    const input = leaveRequestSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const result = await withTx((tx) => requestLeave(tx, { actor: user, input, today: todayStr, now: at }));
    revalidateHr();
    return { ok: true, message: `휴가 ${formatDays(result.days)}일을 신청했습니다. 승인을 기다립니다.` };
  });
}

export async function registerLeaveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.self");
    const input = leaveRegisterSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const result = await withTx((tx) => registerLeave(tx, { actor: user, input, today: todayStr, now: at }));
    revalidateHr();
    return { ok: true, message: `휴가 ${formatDays(result.days)}일을 등록했습니다.` };
  });
}

export async function decideLeaveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.self");
    const { id, decision, note } = leaveDecideSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const result = await withTx((tx) => decideLeave(tx, { actor: user, id, decision, note, today: todayStr, now: at }));
    revalidateHr();
    return { ok: true, message: result.status === "approved" ? `휴가 ${formatDays(result.days)}일을 승인했습니다.` : "휴가를 반려했습니다." };
  });
}

export async function cancelLeaveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.self");
    const { id } = leaveCancelSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => cancelLeave(tx, { actor: user, id, now: at }));
    revalidateHr();
    return { ok: true, message: "휴가를 취소했습니다." };
  });
}

export async function grantLeaveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.manage");
    const input = leaveGrantSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => grantLeave(tx, { actor: user, input, now: at }));
    revalidateHr();
    return { ok: true, message: "연차를 부여했습니다." };
  });
}

export async function deleteLeaveGrantAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.manage");
    const { id, reason } = deleteGrantSchema.parse(formToObject(formData));
    await withTx((tx) => deleteLeaveGrant(tx, { actor: user, id, reason }));
    revalidateHr();
    return { ok: true, message: "부여 기록을 지웠습니다." };
  });
}

export async function saveWorkTermAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.manage");
    const input = workTermSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => saveWorkTerm(tx, { actor: user, input, now: at }));
    revalidateHr();
    return { ok: true, message: result.created ? "근무 형태를 등록했습니다." : "근무 형태를 고쳤습니다." };
  });
}

export async function deleteWorkTermAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.manage");
    const { id } = idSchema.parse(formToObject(formData));
    await withTx((tx) => deleteWorkTerm(tx, { actor: user, id }));
    revalidateHr();
    return { ok: true, message: "근무 형태를 지웠습니다." };
  });
}

export async function saveCompanyHolidayAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.manage");
    const input = holidaySchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveCompanyHoliday(tx, { actor: user, input, now: at }));
    revalidateHr();
    return { ok: true, message: "회사 휴일을 저장했습니다." };
  });
}

export async function deleteCompanyHolidayAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.manage");
    const { id } = idSchema.parse(formToObject(formData));
    await withTx((tx) => deleteCompanyHoliday(tx, { actor: user, id }));
    revalidateHr();
    return { ok: true, message: "회사 휴일을 지웠습니다." };
  });
}

export async function saveAttendanceSettingsAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("hr.settings");
    const v = attendanceSettingsSchema.parse(formToObject(formData));
    const result = await withTx((tx) =>
      saveAttendanceSettings(tx, {
        actor: user,
        input: {
          startOn: v.startOn,
          dailyStatutory: v.dailyMinutes === null ? null : { value: v.dailyMinutes, source: v.dailySource ?? "", baseYear: v.dailyBaseYear ?? 0 },
          weeklyStatutory: v.weeklyMinutes === null ? null : { value: v.weeklyMinutes, source: v.weeklySource ?? "", baseYear: v.weeklyBaseYear ?? 0 },
          nightWindow: v.nightStart === null || v.nightEnd === null ? null : { value: { startMin: v.nightStart, endMin: v.nightEnd }, source: v.nightSource ?? "", baseYear: v.nightBaseYear ?? 0 },
          overtimeRecognition: v.overtimeRecognition,
          overtimeUnit: v.overtimeUnit,
          lateGrace: v.lateGrace,
          maxShiftHours: v.maxShiftHours,
        },
      }),
    );
    revalidateHr();
    return { ok: true, message: result.changed.length > 0 ? "근태 설정을 저장했습니다." : "바뀐 내용이 없습니다." };
  });
}
