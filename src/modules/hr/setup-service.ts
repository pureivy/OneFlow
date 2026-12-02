import { and, asc, eq, gt, gte, like, lt } from "drizzle-orm";
import { appSetting, attendanceRecord, companyHoliday, employee, workTerm, WORK_WEEKDAY_COLUMNS } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { setSetting } from "@/lib/settings";
import { ATTENDANCE_KEYS } from "./labels";
import { getAttendanceSettings } from "./settings";
import { assertAttendanceOpen } from "./period-lock";

/**
 * 근태의 기준 자료 쓰기(M13): 근무 형태 이력, 회사 휴일, 근태 설정. Next API 를 쓰지 않는다.
 * 모두 `assertAttendanceOpen`을 부른다 — 이 값들을 바꾸면 지난 날의 판정·시간 집계가 달라지기 때문이다(M14 의 급여 마감 훅).
 */
type Actor = { id: number; actingEmployeeId?: number | null };

export type WorkTermSaveInput = {
  employeeId: number;
  effectiveFrom: string;
  /** 7칸, 순서 = 요일 번호(0 = 일 … 6 = 토) */
  workdays: readonly boolean[];
  weeklyRestWeekday: number;
  startMin: number;
  endMin: number;
  breakStartMin: number | null;
  breakEndMin: number | null;
  note: string | null;
};

function assertTermShape(input: WorkTermSaveInput): void {
  if (input.workdays.length !== 7 || !input.workdays.some(Boolean)) throw new UserError("근무 요일을 하루 이상 선택해 주세요.");
  if (!Number.isInteger(input.weeklyRestWeekday) || input.weeklyRestWeekday < 0 || input.weeklyRestWeekday > 6) throw new UserError("주휴일을 선택해 주세요.");
  if (input.workdays[input.weeklyRestWeekday]) throw new UserError("주휴일은 근무 요일이 아닌 날로 정해 주세요.");
  const inDay = (m: number) => Number.isInteger(m) && m >= 0 && m <= 1439;
  if (!inDay(input.startMin) || !inDay(input.endMin) || input.endMin <= input.startMin) throw new UserError("종료 시각은 시작 시각보다 늦어야 합니다(자정을 넘는 근무 형태는 등록할 수 없습니다).");
  if ((input.breakStartMin === null) !== (input.breakEndMin === null)) throw new UserError("휴게 시작과 끝을 함께 입력하거나 둘 다 비워 주세요.");
  if (input.breakStartMin !== null && input.breakEndMin !== null && !(input.startMin <= input.breakStartMin && input.breakStartMin < input.breakEndMin && input.breakEndMin <= input.endMin)) {
    throw new UserError("휴게 시간대는 근무 시간 안에 있어야 합니다.");
  }
}

/** 근무 형태 저장. (직원, 적용 시작일)당 1행 — 같은 시작일로 다시 저장하면 그 행을 고친다. 근무 형태가 바뀌면 새 시작일로 쌓는다. */
export async function saveWorkTerm(tx: Tx, args: { actor: Actor; input: WorkTermSaveInput; now: Date }): Promise<{ id: number; created: boolean }> {
  const { actor, input, now } = args;
  assertTermShape(input);
  await assertAttendanceOpen(tx, [input.effectiveFrom], "from");
  const [target] = await tx.select({ id: employee.id }).from(employee).where(eq(employee.id, input.employeeId)).for("update").limit(1);
  if (!target) throw new UserError("직원을 찾을 수 없습니다.");
  // 일 소정근로가 1일 법정 근로시간(설정)을 넘으면 분류(소정 이내 = 정규)와 부족 시간의 기준이 서로 어긋난다 — 등록하지 않는다.
  // 설정이 아직 없으면 비교할 값이 없어 그대로 받는다(코드에 법정 수치를 두지 않는다).
  const { raw } = await getAttendanceSettings(tx);
  const scheduled = input.endMin - input.startMin - (input.breakStartMin !== null && input.breakEndMin !== null ? input.breakEndMin - input.breakStartMin : 0);
  if (raw.dailyStatutoryMin !== null && raw.dailyStatutoryMin !== undefined && scheduled > raw.dailyStatutoryMin) {
    throw new UserError(`하루 소정근로(${scheduled}분)가 근태 설정의 1일 법정 근로시간(${raw.dailyStatutoryMin}분)을 넘습니다. 근무 시간이나 휴게 시간대를 확인해 주세요.`);
  }
  const values = {
    ...Object.fromEntries(WORK_WEEKDAY_COLUMNS.map((column, weekday) => [column, input.workdays[weekday] === true])),
    weeklyRestWeekday: input.weeklyRestWeekday,
    startMin: input.startMin,
    endMin: input.endMin,
    breakStartMin: input.breakStartMin,
    breakEndMin: input.breakEndMin,
    note: input.note,
  };
  const [before] = await tx.select().from(workTerm).where(and(eq(workTerm.employeeId, input.employeeId), eq(workTerm.effectiveFrom, input.effectiveFrom))).for("update").limit(1);
  if (!before) {
    const [created] = await tx.insert(workTerm).values({ employeeId: input.employeeId, effectiveFrom: input.effectiveFrom, ...values, createdBy: actor.id, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "work_term", entityId: created.id, after: created });
    return { id: created.id, created: true };
  }
  const [after] = await tx.update(workTerm).set({ ...values, updatedAt: now }).where(eq(workTerm.id, before.id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "work_term", entityId: before.id, before, after });
  return { id: before.id, created: false };
}

/**
 * 근무 형태 삭제. 지우면 근무 형태가 없는 날에 출퇴근 기록이 남게 되는 경우(이 행이 그 직원의 가장 이른 근무 형태이고
 * 다음 근무 형태 전에 기록이 있다)는 거부한다.
 */
export async function deleteWorkTerm(tx: Tx, args: { actor: Actor; id: number }): Promise<void> {
  const [peek] = await tx.select({ employeeId: workTerm.employeeId }).from(workTerm).where(eq(workTerm.id, args.id)).limit(1);
  if (!peek) throw new UserError("근무 형태를 찾을 수 없습니다. 화면을 새로 고쳐 주세요.");
  await assertAttendanceOpen(tx, []); // 급여 마감 잠금(shared)을 다른 잠금보다 먼저 잡는다
  await tx.select({ id: employee.id }).from(employee).where(eq(employee.id, peek.employeeId)).for("update");
  const [before] = await tx.select().from(workTerm).where(eq(workTerm.id, args.id)).for("update").limit(1);
  if (!before) throw new UserError("근무 형태를 찾을 수 없습니다. 화면을 새로 고쳐 주세요.");
  await assertAttendanceOpen(tx, [before.effectiveFrom], "from");
  const earlier = await tx.select({ id: workTerm.id }).from(workTerm).where(and(eq(workTerm.employeeId, before.employeeId), lt(workTerm.effectiveFrom, before.effectiveFrom))).limit(1);
  if (earlier.length === 0) {
    const [next] = await tx.select({ from: workTerm.effectiveFrom }).from(workTerm).where(and(eq(workTerm.employeeId, before.employeeId), gt(workTerm.effectiveFrom, before.effectiveFrom))).orderBy(asc(workTerm.effectiveFrom)).limit(1);
    const used = await tx
      .select({ id: attendanceRecord.id })
      .from(attendanceRecord)
      .where(and(eq(attendanceRecord.employeeId, before.employeeId), gte(attendanceRecord.workDate, before.effectiveFrom), next ? lt(attendanceRecord.workDate, next.from) : undefined))
      .limit(1);
    if (used.length > 0) throw new UserError("이 근무 형태의 기간에 출퇴근 기록이 있어 지울 수 없습니다. 내용을 고치려면 같은 적용 시작일로 다시 저장해 주세요.");
  }
  await tx.delete(workTerm).where(eq(workTerm.id, args.id));
  await writeAudit(tx, { actor: args.actor, action: "delete", entityTable: "work_term", entityId: args.id, before });
}

export type HolidaySaveInput = { holidayOn: string; name: string; isPaid: boolean };

/** 회사 휴일 저장. 날짜당 1행 — 같은 날짜로 다시 저장하면 이름·유급 여부를 고친다. */
export async function saveCompanyHoliday(tx: Tx, args: { actor: Actor; input: HolidaySaveInput; now: Date }): Promise<{ id: number; created: boolean }> {
  const { actor, input, now } = args;
  const name = input.name.trim();
  if (name === "") throw new UserError("휴일 이름을 입력해 주세요.");
  await assertAttendanceOpen(tx, [input.holidayOn]);
  const [before] = await tx.select().from(companyHoliday).where(eq(companyHoliday.holidayOn, input.holidayOn)).for("update").limit(1);
  if (!before) {
    const inserted = await tx.insert(companyHoliday).values({ holidayOn: input.holidayOn, name, isPaid: input.isPaid, createdBy: actor.id, createdAt: now, updatedAt: now }).onConflictDoNothing({ target: companyHoliday.holidayOn }).returning();
    if (inserted.length === 0) throw new UserError("같은 날짜의 회사 휴일이 방금 등록됐습니다. 화면을 새로 고쳐 주세요.");
    await writeAudit(tx, { actor, action: "create", entityTable: "company_holiday", entityId: inserted[0].id, after: inserted[0] });
    return { id: inserted[0].id, created: true };
  }
  if (before.name === name && before.isPaid === input.isPaid) return { id: before.id, created: false };
  const [after] = await tx.update(companyHoliday).set({ name, isPaid: input.isPaid, updatedAt: now }).where(eq(companyHoliday.id, before.id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "company_holiday", entityId: before.id, before, after });
  return { id: before.id, created: false };
}

export async function deleteCompanyHoliday(tx: Tx, args: { actor: Actor; id: number }): Promise<void> {
  await assertAttendanceOpen(tx, []); // 급여 마감 잠금(shared)을 다른 잠금보다 먼저 잡는다
  const [before] = await tx.select().from(companyHoliday).where(eq(companyHoliday.id, args.id)).for("update").limit(1);
  if (!before) throw new UserError("회사 휴일을 찾을 수 없습니다. 화면을 새로 고쳐 주세요.");
  await assertAttendanceOpen(tx, [before.holidayOn]);
  await tx.delete(companyHoliday).where(eq(companyHoliday.id, args.id));
  await writeAudit(tx, { actor: args.actor, action: "delete", entityTable: "company_holiday", entityId: args.id, before });
}

/** 법정 근거가 있는 값. 출처·기준연도가 함께 있어야 한다 */
export type LegalValue<T> = { value: T; source: string; baseYear: number };

/** 근태 설정 저장 입력. null 인 항목은 지운다("설정 필요"로 돌아간다) */
export type AttendanceSettingsSaveInput = {
  startOn: string | null;
  dailyStatutory: LegalValue<number> | null;
  weeklyStatutory: LegalValue<number> | null;
  nightWindow: LegalValue<{ startMin: number; endMin: number }> | null;
  overtimeRecognition: "as_punched" | "after_scheduled_end" | null;
  overtimeUnit: number | null;
  lateGrace: number | null;
  maxShiftHours: number | null;
};

/** 키 순서와 무관한 비교용 문자열(jsonb 는 키 순서를 바꿔 돌려준다) */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function assertLegal(label: string, value: LegalValue<unknown> | null): void {
  if (value === null) return;
  if (value.source.trim() === "") throw new UserError(`${label}의 출처를 입력해 주세요.`);
  if (!Number.isInteger(value.baseYear) || value.baseYear < 1900 || value.baseYear > 9999) throw new UserError(`${label}의 기준연도를 입력해 주세요.`);
}

/**
 * 근태 설정 저장(hr.settings). 바뀐 키만 쓰고(값이 같은 키는 건드리지 않는다) 감사 로그 1건에 전·후를 남긴다.
 * 법정 근거가 있는 값은 { value, source, baseYear } 로 저장한다 — 코드에 기본값이 없으므로 여기서 넣은 값이 전부다.
 */
export async function saveAttendanceSettings(tx: Tx, args: { actor: Actor; input: AttendanceSettingsSaveInput }): Promise<{ changed: string[] }> {
  const { actor, input } = args;
  assertLegal("법정 일 근로시간", input.dailyStatutory);
  assertLegal("법정 주 근로시간", input.weeklyStatutory);
  assertLegal("야간 시간대", input.nightWindow);
  // 급여 마감 잠금(shared)을 먼저 잡고, 기록 시작일이 바뀌면 **옛 값과 새 값 사이의 모든 달**을 본다
  // (시작일을 옮기면 그 사이 날들의 판정이 통째로 바뀐다 — 범위 밖이 되거나 결근이 된다).
  // 시작일이 처음 정해지거나 지워지면 그 날부터 뒤의 모든 날이 바뀌므로 "from"으로 본다.
  await assertAttendanceOpen(tx, []);
  const [startRow] = await tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.key, ATTENDANCE_KEYS.startOn)).limit(1);
  const oldStartOn = typeof startRow?.value === "string" ? startRow.value : null;
  if (oldStartOn !== input.startOn) {
    if (oldStartOn !== null && input.startOn !== null) await assertAttendanceOpen(tx, [oldStartOn, input.startOn], "range");
    else await assertAttendanceOpen(tx, [oldStartOn ?? input.startOn], "from");
  }
  const next: Record<string, unknown> = {
    [ATTENDANCE_KEYS.startOn]: input.startOn,
    [ATTENDANCE_KEYS.dailyStatutory]: input.dailyStatutory && { value: input.dailyStatutory.value, source: input.dailyStatutory.source.trim(), baseYear: input.dailyStatutory.baseYear },
    [ATTENDANCE_KEYS.weeklyStatutory]: input.weeklyStatutory && { value: input.weeklyStatutory.value, source: input.weeklyStatutory.source.trim(), baseYear: input.weeklyStatutory.baseYear },
    [ATTENDANCE_KEYS.nightWindow]: input.nightWindow && { value: { startMin: input.nightWindow.value.startMin, endMin: input.nightWindow.value.endMin }, source: input.nightWindow.source.trim(), baseYear: input.nightWindow.baseYear },
    [ATTENDANCE_KEYS.overtimeRecognition]: input.overtimeRecognition,
    [ATTENDANCE_KEYS.overtimeUnit]: input.overtimeUnit,
    [ATTENDANCE_KEYS.lateGrace]: input.lateGrace,
    [ATTENDANCE_KEYS.maxShiftHours]: input.maxShiftHours,
  };
  const rows = await tx.select({ key: appSetting.key, value: appSetting.value }).from(appSetting).where(like(appSetting.key, "attendance\\_%")).for("update");
  const current = new Map(rows.map((r) => [r.key, r.value]));
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(next)) {
    const had = current.has(key);
    const old = had ? current.get(key) : null;
    if (value === null || value === undefined) {
      if (!had) continue;
      await tx.delete(appSetting).where(eq(appSetting.key, key));
      before[key] = old;
      after[key] = null;
    } else if (!had || canonical(old) !== canonical(value)) {
      await setSetting(tx, key, value);
      before[key] = old;
      after[key] = value;
    }
  }
  const changed = Object.keys(after);
  if (changed.length > 0) await writeAudit(tx, { actor, action: "update", entityTable: "app_setting", entityId: "attendance", before, after });
  return { changed };
}
