import { z } from "zod";
import { LEAVE_GRANT_KINDS, LEAVE_TYPES, LEAVE_UNITS } from "@/db/schema";
import { checkbox, optionalDate, optionalText, requiredDate, requiredId, requiredText } from "@/modules/master/validators";
import { parseClock } from "./calc";

/**
 * 근태·휴가(M13) 폼 검증. 폼 값은 문자열로 온다. 시각은 "HH:MM" 을 자정 기준 분으로 바꾼다.
 * 서버 전용 import 가 없다(클라이언트 컴포넌트도 타입을 가져다 쓴다).
 */
const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

const requiredClock = (message: string) =>
  z.string({ error: message }).transform((value, ctx) => {
    const minutes = parseClock(value);
    if (minutes === null) {
      ctx.addIssue({ code: "custom", message });
      return z.NEVER;
    }
    return minutes;
  });

const optionalClock = z.preprocess(
  blank,
  z
    .string()
    .transform((value, ctx) => {
      const minutes = parseClock(value);
      if (minutes === null) {
        ctx.addIssue({ code: "custom", message: "시각은 HH:MM 형식으로 입력해 주세요." });
        return z.NEVER;
      }
      return minutes;
    })
    .optional(),
).transform((v) => v ?? null);

const optionalInt = (min: number, max: number, message: string) =>
  z.preprocess(blank, z.coerce.number({ error: message }).int(message).min(min, message).max(max, message).optional()).transform((v) => v ?? null);

export const emptySchema = z.object({});

/** 패드 출근·퇴근: 서버가 발급한 요청 번호만 받는다(작업자는 서버 세션에서 읽는다) */
export const floorPunchSchema = z.object({ requestId: z.string({ error: "요청 번호가 없습니다. 화면을 새로 고쳐 주세요." }).min(1, "요청 번호가 없습니다. 화면을 새로 고쳐 주세요.") });

// ── 정정 ────────────────────────────────────────────────────────────────────
export const correctAttendanceSchema = z
  .object({
    employeeId: requiredId("직원을 선택해 주세요."),
    workDate: requiredDate("근무일을 입력해 주세요."),
    inTime: requiredClock("출근 시각을 HH:MM 형식으로 입력해 주세요."),
    outTime: optionalClock,
    outNextDay: checkbox,
    breakMinutes: optionalInt(0, 1440, "휴게 분은 0 ~ 1440 사이의 정수로 입력해 주세요."),
    note: optionalText(200),
    reason: requiredText(200, "정정 사유를 입력해 주세요."),
  })
  .transform(({ outTime, outNextDay, ...rest }) => ({ ...rest, inMin: rest.inTime, outMin: outTime === null ? null : outTime + (outNextDay ? 1440 : 0) }))
  .superRefine((value, ctx) => {
    if (value.outMin !== null && value.outMin <= value.inMin) ctx.addIssue({ code: "custom", path: ["outTime"], message: "퇴근 시각은 출근 시각보다 늦어야 합니다(다음 날 퇴근이면 표시해 주세요)." });
  });
export type CorrectAttendanceInput = z.infer<typeof correctAttendanceSchema>;

export const deleteAttendanceSchema = z.object({ id: requiredId("기록을 찾을 수 없습니다."), reason: requiredText(200, "삭제 사유를 입력해 주세요.") });

// ── 휴가 ────────────────────────────────────────────────────────────────────
const leaveFields = {
  leaveType: z.enum(LEAVE_TYPES, { error: "휴가 유형을 선택해 주세요." }),
  unit: z.enum(LEAVE_UNITS, { error: "종일·반차를 선택해 주세요." }),
  startOn: requiredDate("시작일을 입력해 주세요."),
  endOn: optionalDate,
  reason: optionalText(200),
};

function leavePeriod<T extends { unit: "full" | "am" | "pm"; startOn: string; endOn: string | null }>(value: T): Omit<T, "endOn"> & { endOn: string } {
  return { ...value, endOn: value.unit === "full" ? (value.endOn ?? value.startOn) : value.startOn };
}

const periodCheck = (value: { startOn: string; endOn: string }, ctx: z.RefinementCtx) => {
  if (value.endOn < value.startOn) ctx.addIssue({ code: "custom", path: ["endOn"], message: "종료일은 시작일보다 빠를 수 없습니다." });
  if (value.endOn > value.startOn && Date.parse(value.endOn) - Date.parse(value.startOn) > 366 * 86_400_000) ctx.addIssue({ code: "custom", path: ["endOn"], message: "휴가 기간이 너무 깁니다." });
};

/** 본인 휴가 신청. 반차는 하루만(종료일을 시작일로 맞춘다) */
export const leaveRequestSchema = z.object(leaveFields).transform(leavePeriod).superRefine(periodCheck);
export type LeaveRequestInput = z.infer<typeof leaveRequestSchema>;

/** 대리 등록(바로 승인 상태) */
export const leaveRegisterSchema = z
  .object({ employeeId: requiredId("직원을 선택해 주세요."), ...leaveFields })
  .transform(leavePeriod)
  .superRefine(periodCheck);
export type LeaveRegisterInput = z.infer<typeof leaveRegisterSchema>;

export const leaveDecideSchema = z
  .object({
    id: requiredId("휴가를 찾을 수 없습니다."),
    decision: z.enum(["approve", "reject"], { error: "승인 또는 반려를 선택해 주세요." }),
    note: optionalText(200),
  })
  .superRefine((value, ctx) => {
    if (value.decision === "reject" && value.note === null) ctx.addIssue({ code: "custom", path: ["note"], message: "반려 사유를 입력해 주세요." });
  });

export const leaveCancelSchema = z.object({ id: requiredId("휴가를 찾을 수 없습니다.") });

// ── 연차 부여 ───────────────────────────────────────────────────────────────
const daysText = z.string({ error: "일수를 입력해 주세요." }).transform((value, ctx) => {
  const text = value.trim();
  if (!/^-?\d{1,2}(\.\d)?$/.test(text) || Number(text) === 0) {
    ctx.addIssue({ code: "custom", message: "일수는 0 이 아닌 숫자(소수 첫째 자리까지, 99.9 이하)로 입력해 주세요." });
    return z.NEVER;
  }
  return Number(text);
});

export const leaveGrantSchema = z
  .object({
    employeeId: requiredId("직원을 선택해 주세요."),
    kind: z.enum(LEAVE_GRANT_KINDS, { error: "구분을 선택해 주세요." }),
    days: daysText,
    grantedOn: requiredDate("부여일을 입력해 주세요."),
    expiresOn: optionalDate,
    note: optionalText(200),
  })
  .superRefine((value, ctx) => {
    if (value.days < 0 && value.kind !== "adjust") ctx.addIssue({ code: "custom", path: ["days"], message: "음수 일수는 조정에서만 쓸 수 있습니다." });
    if (value.kind === "adjust" && value.note === null) ctx.addIssue({ code: "custom", path: ["note"], message: "조정은 사유를 입력해 주세요." });
    if (value.expiresOn !== null && value.expiresOn <= value.grantedOn) ctx.addIssue({ code: "custom", path: ["expiresOn"], message: "만료일은 부여일보다 뒤여야 합니다." });
  });
export type LeaveGrantInput = z.infer<typeof leaveGrantSchema>;

export const deleteGrantSchema = z.object({ id: requiredId("부여 기록을 찾을 수 없습니다."), reason: requiredText(200, "삭제 사유를 입력해 주세요.") });

// ── 근무 형태·회사 휴일 ─────────────────────────────────────────────────────
export const workTermSchema = z
  .object({
    employeeId: requiredId("직원을 선택해 주세요."),
    effectiveFrom: requiredDate("적용 시작일을 입력해 주세요."),
    w0: checkbox,
    w1: checkbox,
    w2: checkbox,
    w3: checkbox,
    w4: checkbox,
    w5: checkbox,
    w6: checkbox,
    weeklyRestWeekday: z.coerce.number({ error: "주휴일을 선택해 주세요." }).int("주휴일을 선택해 주세요.").min(0, "주휴일을 선택해 주세요.").max(6, "주휴일을 선택해 주세요."),
    startTime: requiredClock("시작 시각을 HH:MM 형식으로 입력해 주세요."),
    endTime: requiredClock("종료 시각을 HH:MM 형식으로 입력해 주세요."),
    breakStart: optionalClock,
    breakEnd: optionalClock,
    note: optionalText(200),
  })
  .transform(({ w0, w1, w2, w3, w4, w5, w6, startTime, endTime, breakStart, breakEnd, ...rest }) => ({
    ...rest,
    workdays: [w0, w1, w2, w3, w4, w5, w6],
    startMin: startTime,
    endMin: endTime,
    breakStartMin: breakStart,
    breakEndMin: breakEnd,
  }))
  .superRefine((value, ctx) => {
    if (!value.workdays.some(Boolean)) ctx.addIssue({ code: "custom", path: ["w1"], message: "근무 요일을 하루 이상 선택해 주세요." });
    if (value.workdays[value.weeklyRestWeekday]) ctx.addIssue({ code: "custom", path: ["weeklyRestWeekday"], message: "주휴일은 근무 요일이 아닌 날로 정해 주세요." });
    if (value.endMin <= value.startMin) ctx.addIssue({ code: "custom", path: ["endTime"], message: "종료 시각은 시작 시각보다 늦어야 합니다(자정을 넘는 근무 형태는 등록할 수 없습니다)." });
    if ((value.breakStartMin === null) !== (value.breakEndMin === null)) ctx.addIssue({ code: "custom", path: ["breakStart"], message: "휴게 시작과 끝을 함께 입력하거나 둘 다 비워 주세요." });
    if (value.breakStartMin !== null && value.breakEndMin !== null && !(value.startMin <= value.breakStartMin && value.breakStartMin < value.breakEndMin && value.breakEndMin <= value.endMin)) {
      ctx.addIssue({ code: "custom", path: ["breakStart"], message: "휴게 시간대는 근무 시간 안에 있어야 합니다." });
    }
  });
export type WorkTermInput = z.infer<typeof workTermSchema>;

export const idSchema = z.object({ id: requiredId("대상을 찾을 수 없습니다.") });

export const holidaySchema = z.object({
  holidayOn: requiredDate("날짜를 입력해 주세요."),
  name: requiredText(50, "휴일 이름을 입력해 주세요."),
  isPaid: z.enum(["paid", "unpaid"], { error: "유급·무급을 선택해 주세요." }).transform((v) => v === "paid"),
});
export type HolidayInput = z.infer<typeof holidaySchema>;

// ── 근태 설정 ───────────────────────────────────────────────────────────────
const optionalYear = optionalInt(1900, 9999, "기준연도는 네 자리 연도로 입력해 주세요.");

/**
 * 근태 설정. 칸을 비우면 그 설정을 지운다("설정 필요"로 돌아간다). 법정 근거가 있는 값은 출처·기준연도가 함께 있어야 저장된다.
 * 화면·코드에 법정 수치의 기본값이 없다 — 노무사 확인 뒤 사람이 넣는다(docs/hr-setup.md).
 */
export const attendanceSettingsSchema = z
  .object({
    startOn: optionalDate,
    dailyMinutes: optionalInt(1, 1440, "법정 일 근로시간은 1 ~ 1440 분으로 입력해 주세요."),
    dailySource: optionalText(200),
    dailyBaseYear: optionalYear,
    weeklyMinutes: optionalInt(1, 10080, "법정 주 근로시간은 1 ~ 10080 분으로 입력해 주세요."),
    weeklySource: optionalText(200),
    weeklyBaseYear: optionalYear,
    nightStart: optionalClock,
    nightEnd: optionalClock,
    nightSource: optionalText(200),
    nightBaseYear: optionalYear,
    overtimeRecognition: z.preprocess(blank, z.enum(["as_punched", "after_scheduled_end"], { error: "연장 인정 방식을 선택해 주세요." }).optional()).transform((v) => v ?? null),
    overtimeUnit: optionalInt(1, 240, "연장 내림 단위는 1 ~ 240 분으로 입력해 주세요."),
    lateGrace: optionalInt(0, 240, "지각 허용 분은 0 ~ 240 으로 입력해 주세요."),
    maxShiftHours: optionalInt(1, 48, "최대 근무 시간은 1 ~ 48 시간으로 입력해 주세요."),
  })
  .superRefine((value, ctx) => {
    const legal = [
      ["dailyMinutes", value.dailyMinutes !== null, "dailySource", value.dailySource, "dailyBaseYear", value.dailyBaseYear],
      ["weeklyMinutes", value.weeklyMinutes !== null, "weeklySource", value.weeklySource, "weeklyBaseYear", value.weeklyBaseYear],
      ["nightStart", value.nightStart !== null || value.nightEnd !== null, "nightSource", value.nightSource, "nightBaseYear", value.nightBaseYear],
    ] as const;
    for (const [, has, sourceKey, source, yearKey, year] of legal) {
      if (!has) continue;
      if (source === null) ctx.addIssue({ code: "custom", path: [sourceKey], message: "출처를 입력해 주세요(법 조문·노무사 확인 등)." });
      if (year === null) ctx.addIssue({ code: "custom", path: [yearKey], message: "기준연도를 입력해 주세요." });
    }
    if ((value.nightStart === null) !== (value.nightEnd === null)) ctx.addIssue({ code: "custom", path: ["nightStart"], message: "야간 시작과 끝을 함께 입력해 주세요." });
    if (value.nightStart !== null && value.nightStart === value.nightEnd) ctx.addIssue({ code: "custom", path: ["nightEnd"], message: "야간 시작과 끝이 같을 수 없습니다." });
  });
export type AttendanceSettingsInput = z.infer<typeof attendanceSettingsSchema>;

export const monthParam = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
