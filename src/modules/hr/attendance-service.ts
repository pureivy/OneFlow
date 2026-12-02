import { and, desc, eq } from "drizzle-orm";
import { attendanceRecord, employee, type AttendanceSource, type Role } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { ForbiddenError } from "@/lib/authz";
import { seoulDate } from "@/lib/clock";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { shiftDate, termOn } from "./calc";
import { CORRECTION_REQUEST_MESSAGE } from "./labels";
import { assertAttendanceOpen } from "./period-lock";
import { getAttendanceSettings } from "./settings";
import { loadTerms } from "./store";

/**
 * 출퇴근 기록의 쓰기(M13). Next API 를 쓰지 않는다(통합 테스트·시연 시드가 직접 부른다).
 *
 * - 시각은 인자로 받은 서버 `now`만 쓴다(요청 본문의 시각을 받지 않는다). **찍힌 그대로 저장한다** — 자르기·내림은 조회 규칙(calc)이다.
 * - 출근·퇴근은 두 의도다(토글이 아니다). 근무 형태가 없는 직원은 근태 대상이 아니라 거부한다.
 * - 출근하지 않아도 생산·입고·출고는 막지 않는다(이 파일은 다른 모듈에서 불리지 않는다).
 * - 날짜가 걸린 쓰기는 모두 `assertAttendanceOpen`을 부른다(M14 의 급여 마감 훅).
 * - `attendance_record.note`는 감사 로그에 남지 않는다(`lib/audit.ts`가 강제). 정정 사유(`reason`)는 남는다.
 */
export type AttendanceActor = { id: number; employeeId: number | null; role: Role; actingEmployeeId?: number | null };

export type PunchResult = { recordId: number; employeeId: number; employeeName: string; workDate: string; kind: "in" | "out"; at: string };

const ALREADY_IN_MESSAGE = "오늘은 이미 출근을 기록했습니다. 잘못 기록됐다면 관리 담당에게 정정을 요청해 주세요.";
export const NO_TERM_MESSAGE = "근무 형태가 등록되지 않아 근태를 기록할 수 없습니다. 관리 담당에게 문의해 주세요.";
export const FROZEN_CLOCK_MESSAGE = "퇴근 시각은 출근 시각보다 늦어야 합니다. 잠시 뒤 다시 눌러 주세요.";
export const ALREADY_OUT_MESSAGE = "오늘은 이미 퇴근을 기록했습니다. 잘못 기록됐다면 관리 담당에게 정정을 요청해 주세요.";
export const NO_OPEN_RECORD_MESSAGE = "닫을 출근 기록이 없습니다. 출근을 먼저 눌러 주세요. 출근을 빠뜨렸다면 관리 담당에게 정정을 요청해 주세요.";
export const OVERLAP_PREV_MESSAGE = "전날 기록의 퇴근 시각이 이 출근 시각보다 늦습니다. 두 날의 근무 시간이 겹치지 않게 전날 기록을 먼저 고쳐 주세요.";
export const OVERLAP_NEXT_MESSAGE = "퇴근 시각이 다음 날 기록의 출근 시각보다 늦습니다. 두 날의 근무 시간이 겹치지 않게 입력해 주세요.";
export const SELF_CORRECTION_MESSAGE = "본인의 근태 기록은 스스로 정정할 수 없습니다. 다른 관리 담당에게 요청해 주세요.";

async function lockEmployee(tx: Tx, employeeId: number) {
  const [row] = await tx
    .select({ id: employee.id, name: employee.name, status: employee.status, hiredOn: employee.hiredOn, resignedOn: employee.resignedOn })
    .from(employee)
    .where(eq(employee.id, employeeId))
    .for("update")
    .limit(1);
  if (!row) throw new UserError("직원을 찾을 수 없습니다.");
  return row;
}

function assertEmployedOn(row: { status: string; hiredOn: string | null; resignedOn: string | null }, date: string): void {
  if (row.hiredOn !== null && date < row.hiredOn) throw new UserError("입사일 전의 날짜입니다.");
  if (row.resignedOn !== null && date > row.resignedOn) throw new UserError("퇴사일 뒤의 날짜입니다.");
}

/** 출근. 근무 형태가 있는 재직 직원만, 하루 1번. */
export async function clockIn(tx: Tx, args: { actor: AttendanceActor; employeeId: number; source: Exclude<AttendanceSource, "manual">; now: Date }): Promise<PunchResult> {
  const { actor, employeeId, source, now } = args;
  const workDate = seoulDate(now);
  await assertAttendanceOpen(tx, [workDate]);
  const target = await lockEmployee(tx, employeeId);
  if (target.status === "resigned") throw new UserError("퇴사 처리된 직원은 출근을 기록할 수 없습니다.");
  assertEmployedOn(target, workDate);
  if (!termOn(await loadTerms(tx, employeeId), workDate)) throw new UserError(NO_TERM_MESSAGE);
  const { raw } = await getAttendanceSettings(tx);
  if (raw.startOn && workDate < raw.startOn) throw new UserError(`근태 기록은 ${raw.startOn}부터 시작합니다.`);

  const inserted = await tx
    .insert(attendanceRecord)
    .values({ employeeId, workDate, clockInAt: now, inSource: source, createdBy: actor.id, updatedBy: actor.id, createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: [attendanceRecord.employeeId, attendanceRecord.workDate] })
    .returning();
  if (inserted.length === 0) throw new UserError(ALREADY_IN_MESSAGE);
  await writeAudit(tx, { actor, action: "create", entityTable: "attendance_record", entityId: inserted[0].id, after: inserted[0] });
  return { recordId: inserted[0].id, employeeId, employeeName: target.name, workDate, kind: "in", at: now.toISOString() };
}

/**
 * 퇴근. **그 직원의 가장 최근 기록**이 열려 있고 max_shift_hours 안이면 닫는다(자정을 넘겨도 출근일의 기록).
 * 넘었으면 거부하고 정정을 안내한다. max_shift_hours 설정이 없으면 오늘 출근한 기록만 닫는다.
 * 가장 최근 기록이 이미 닫혀 있으면 거부한다 — 그보다 앞선 날의 열린 기록(퇴근 누락)은 퇴근 버튼으로 닫지 않는다.
 * (사무 퇴근에는 요청 번호가 없어, 두 번 들어온 퇴근이 전날의 누락 기록을 지금 시각으로 닫지 않게 한다.)
 */
export async function clockOut(tx: Tx, args: { actor: AttendanceActor; employeeId: number; source: Exclude<AttendanceSource, "manual">; now: Date }): Promise<PunchResult> {
  const { actor, employeeId, source, now } = args;
  await assertAttendanceOpen(tx, []); // 급여 마감 잠금(shared)을 다른 잠금보다 먼저 잡는다
  const target = await lockEmployee(tx, employeeId);
  const [open] = await tx.select().from(attendanceRecord).where(eq(attendanceRecord.employeeId, employeeId)).orderBy(desc(attendanceRecord.workDate)).limit(1).for("update");
  if (!open) throw new UserError(NO_OPEN_RECORD_MESSAGE);
  if (open.clockOutAt !== null) throw new UserError(open.workDate === seoulDate(now) ? ALREADY_OUT_MESSAGE : NO_OPEN_RECORD_MESSAGE);
  await assertAttendanceOpen(tx, [open.workDate, seoulDate(now)]);
  const { raw } = await getAttendanceSettings(tx);
  const elapsedMs = now.getTime() - open.clockInAt.getTime();
  const tooOld = raw.maxShiftHours !== null && raw.maxShiftHours !== undefined ? elapsedMs > raw.maxShiftHours * 3_600_000 : open.workDate !== seoulDate(now);
  if (tooOld) throw new UserError(`${open.workDate} 출근 기록이 퇴근 없이 남아 있습니다. ${CORRECTION_REQUEST_MESSAGE}`);
  if (elapsedMs <= 0) throw new UserError(FROZEN_CLOCK_MESSAGE);

  const [after] = await tx.update(attendanceRecord).set({ clockOutAt: now, outSource: source, updatedBy: actor.id, updatedAt: now }).where(eq(attendanceRecord.id, open.id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "attendance_record", entityId: open.id, before: open, after });
  return { recordId: open.id, employeeId, employeeName: target.name, workDate: open.workDate, kind: "out", at: now.toISOString() };
}

const seoulAt = (workDate: string, minutes: number) => new Date(new Date(`${workDate}T00:00:00+09:00`).getTime() + minutes * 60_000);

export type CorrectionInput = {
  employeeId: number;
  workDate: string;
  /** 출근(근무일 자정 기준 분) */
  inMin: number;
  /** 퇴근. 다음 날이면 1440 이상. null 이면 열린 기록으로 둔다 */
  outMin: number | null;
  breakMinutes: number | null;
  note: string | null;
  reason: string;
};

/**
 * 정정(hr.manage): 그 직원·근무일의 기록을 만들거나 고친다. 사유 필수, 바뀐 쪽의 출처는 manual.
 * **본인의 기록은 정정할 수 없다**(대표만 예외). 앞뒤 날의 기록과 근무 시간이 겹치는 정정은 거부한다.
 */
export async function correctAttendance(tx: Tx, args: { actor: AttendanceActor; input: CorrectionInput; today: string; now: Date }): Promise<{ id: number; created: boolean }> {
  const { actor, input, today, now } = args;
  if (input.reason.trim() === "") throw new UserError("정정 사유를 입력해 주세요.");
  if (actor.employeeId === input.employeeId && actor.role !== "ceo") throw new ForbiddenError(SELF_CORRECTION_MESSAGE);
  await assertAttendanceOpen(tx, [input.workDate]);
  if (input.workDate > today) throw new UserError("앞날의 근태는 기록할 수 없습니다.");
  if (input.outMin !== null && (input.outMin <= input.inMin || input.outMin >= 2880)) throw new UserError("퇴근 시각은 출근 시각보다 늦어야 하고, 다음 날 안이어야 합니다.");
  const clockInAt = seoulAt(input.workDate, input.inMin);
  const clockOutAt = input.outMin === null ? null : seoulAt(input.workDate, input.outMin);
  if (clockInAt.getTime() > now.getTime() || (clockOutAt !== null && clockOutAt.getTime() > now.getTime())) throw new UserError("지금보다 뒤의 시각은 기록할 수 없습니다.");

  const target = await lockEmployee(tx, input.employeeId);
  assertEmployedOn(target, input.workDate);
  if (!termOn(await loadTerms(tx, input.employeeId), input.workDate)) throw new UserError("그 날짜에 적용되는 근무 형태가 없습니다. 근무 형태를 먼저 등록해 주세요.");
  const { raw } = await getAttendanceSettings(tx);
  if (raw.startOn && input.workDate < raw.startOn) throw new UserError(`근태 기록 시작일(${raw.startOn}) 전의 날짜는 기록 대상이 아닙니다.`);

  // 앞뒤 날의 기록과 근무 시간이 겹치면 겹친 분이 두 날에 모두 근로로 잡힌다(연장·야간 과다) — 거부한다
  const [prev] = await tx
    .select({ clockOutAt: attendanceRecord.clockOutAt })
    .from(attendanceRecord)
    .where(and(eq(attendanceRecord.employeeId, input.employeeId), eq(attendanceRecord.workDate, shiftDate(input.workDate, -1))))
    .limit(1);
  if (prev?.clockOutAt && prev.clockOutAt.getTime() > clockInAt.getTime()) throw new UserError(OVERLAP_PREV_MESSAGE);
  if (clockOutAt !== null) {
    const [next] = await tx
      .select({ clockInAt: attendanceRecord.clockInAt })
      .from(attendanceRecord)
      .where(and(eq(attendanceRecord.employeeId, input.employeeId), eq(attendanceRecord.workDate, shiftDate(input.workDate, 1))))
      .limit(1);
    if (next && next.clockInAt.getTime() < clockOutAt.getTime()) throw new UserError(OVERLAP_NEXT_MESSAGE);
  }

  const [before] = await tx
    .select()
    .from(attendanceRecord)
    .where(and(eq(attendanceRecord.employeeId, input.employeeId), eq(attendanceRecord.workDate, input.workDate)))
    .for("update")
    .limit(1);
  if (!before) {
    const [created] = await tx
      .insert(attendanceRecord)
      .values({
        employeeId: input.employeeId,
        workDate: input.workDate,
        clockInAt,
        clockOutAt,
        breakMinutes: input.breakMinutes,
        inSource: "manual",
        outSource: clockOutAt ? "manual" : null,
        note: input.note,
        createdBy: actor.id,
        updatedBy: actor.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "attendance_record", entityId: created.id, after: created, reason: input.reason });
    return { id: created.id, created: true };
  }
  const inChanged = before.clockInAt.getTime() !== clockInAt.getTime();
  const outChanged = (before.clockOutAt?.getTime() ?? null) !== (clockOutAt?.getTime() ?? null);
  const [after] = await tx
    .update(attendanceRecord)
    .set({
      clockInAt,
      clockOutAt,
      breakMinutes: input.breakMinutes,
      inSource: inChanged ? "manual" : before.inSource,
      outSource: clockOutAt === null ? null : outChanged ? "manual" : before.outSource,
      note: input.note,
      updatedBy: actor.id,
      updatedAt: now,
    })
    .where(eq(attendanceRecord.id, before.id))
    .returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "attendance_record", entityId: before.id, before, after, reason: input.reason });
  return { id: before.id, created: false };
}

/** 정정(hr.manage): 잘못 만든 기록을 지운다. 사유 필수, 지운 행은 감사 로그의 before 에 남는다(note 제외). */
export async function deleteAttendance(tx: Tx, args: { actor: AttendanceActor; id: number; reason: string }): Promise<void> {
  const { actor, id, reason } = args;
  if (reason.trim() === "") throw new UserError("삭제 사유를 입력해 주세요.");
  await assertAttendanceOpen(tx, []); // 급여 마감 잠금(shared)을 다른 잠금보다 먼저 잡는다
  const [before] = await tx.select().from(attendanceRecord).where(eq(attendanceRecord.id, id)).for("update").limit(1);
  if (!before) throw new UserError("기록을 찾을 수 없습니다. 화면을 새로 고쳐 주세요.");
  if (actor.employeeId === before.employeeId && actor.role !== "ceo") throw new ForbiddenError(SELF_CORRECTION_MESSAGE);
  await assertAttendanceOpen(tx, [before.workDate]);
  await tx.delete(attendanceRecord).where(eq(attendanceRecord.id, id));
  await writeAudit(tx, { actor, action: "delete", entityTable: "attendance_record", entityId: id, before, reason });
}
