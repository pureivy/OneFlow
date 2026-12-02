import { and, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { appUser, department, employee, leaveGrant, leaveRequest, type LeaveGrantKind, type LeaveType, type LeaveUnit } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { ForbiddenError } from "@/lib/authz";
import type { DbOrTx, Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { notify } from "@/modules/notification/service";
import { blockedAsSelf, canDecideLeave, canRegisterLeave, type HrViewer } from "./access";
import { computeLeaveBalance, leaveDayCount, leaveWorkDates, type GrantSpec, type LeaveBalance, type LeaveUse, type WorkTermSpec } from "./calc";
import { formatDays, LEAVE_TYPE_LABELS, LEAVE_UNIT_LABELS } from "./labels";
import { assertAttendanceOpen } from "./period-lock";
import { loadHolidays, loadTerms } from "./store";

/**
 * 휴가와 연차 부여의 쓰기(M13). Next API 를 쓰지 않는다.
 *
 * - 길은 둘이다: ① 대리 등록(`registerLeave` — 부서장·관리 담당이 바로 승인 상태로. 계정이 없는 현장직의 주 경로)
 *   ② 본인 신청(`requestLeave`) → 승인·반려(`decideLeave`). 본인 것은 스스로 승인·등록할 수 없다(대표도 예외가 아니다 — access.ts).
 * - 휴가 일수 = 기간 안의 그 직원 소정근로일 수(회사 휴일 제외), 반차 0.5. 신청·등록 때 계산하고 **승인 때 다시 계산해 얼린다**.
 * - 승인(등록) 때 기간 겹침과 연차 잔여를 다시 본다. 직원 행을 FOR UPDATE 로 잠가 같은 직원의 두 요청을 직렬화한다.
 * - **사유(reason)·반려 사유(decide_note)는 개인정보다**: 감사 로그에 남지 않고(`lib/audit.ts`), 알림 본문에도 넣지 않는다.
 *   그래서 취소는 사유를 받지 않는다(받아도 남길 곳이 없다).
 * - 잠금 순서: 직원(employee) → 휴가(leave_request)·부여(leave_grant).
 */
export type LeaveActor = HrViewer & { actingEmployeeId?: number | null };

type LeaveRow = typeof leaveRequest.$inferSelect;
type TargetEmployee = { id: number; name: string; departmentId: number | null; hiredOn: string | null; resignedOn: string | null; status: string };

export const SELF_LEAVE_MESSAGE = "본인의 휴가는 스스로 승인·등록할 수 없습니다. 휴가 신청으로 올려 주세요.";
export const NO_WORKDAY_MESSAGE = "그 기간에는 소정근로일이 없습니다(휴무·회사 휴일이거나 근무 형태가 없습니다).";
export const LEAVE_OVERLAP_MESSAGE = "같은 기간에 이미 신청했거나 승인된 휴가가 있습니다.";

async function lockTarget(tx: Tx, employeeId: number): Promise<TargetEmployee> {
  const [row] = await tx
    .select({ id: employee.id, name: employee.name, departmentId: employee.departmentId, hiredOn: employee.hiredOn, resignedOn: employee.resignedOn, status: employee.status })
    .from(employee)
    .where(eq(employee.id, employeeId))
    .for("update")
    .limit(1);
  if (!row) throw new UserError("직원을 찾을 수 없습니다.");
  return row;
}

type Period = { startOn: string; endOn: string; unit: LeaveUnit };

/** 그 기간의 소정근로일(회사 휴일·휴무·재직 기간 밖 제외)과 휴가 일수. 0 일이면 거부한다 */
async function resolveWorkDates(tx: Tx, target: TargetEmployee, period: Period, terms: readonly WorkTermSpec[]): Promise<{ dates: string[]; days: number }> {
  const holidays = new Set((await loadHolidays(tx, period.startOn, period.endOn)).map((h) => h.date));
  const dates = leaveWorkDates(period, terms, holidays, { hiredOn: target.hiredOn, resignedOn: target.resignedOn });
  const days = leaveDayCount(period.unit, dates);
  if (days <= 0) throw new UserError(NO_WORKDAY_MESSAGE);
  return { dates, days };
}

async function assertNoOverlap(tx: Tx, employeeId: number, period: Period, statuses: ("requested" | "approved")[], excludeId: number | null): Promise<void> {
  const rows = await tx
    .select({ id: leaveRequest.id })
    .from(leaveRequest)
    .where(
      and(
        eq(leaveRequest.employeeId, employeeId),
        inArray(leaveRequest.status, statuses),
        lte(leaveRequest.startOn, period.endOn),
        gte(leaveRequest.endOn, period.startOn),
        excludeId === null ? undefined : ne(leaveRequest.id, excludeId),
      ),
    )
    .limit(1);
  if (rows.length > 0) throw new UserError(LEAVE_OVERLAP_MESSAGE);
}

/**
 * 연차 잔여 계산의 입력을 읽는다(부여 + 승인된 연차의 일자별 사용). 사용 일자는 지금의 근무 형태·회사 휴일로 다시 센다.
 * 퇴사일 뒤의 일자는 뺀다(`leaveWorkDates` 의 bounds).
 */
export async function loadLeaveLedger(
  db: DbOrTx,
  target: { id: number; hiredOn: string | null; resignedOn: string | null },
  terms: readonly WorkTermSpec[],
  excludeLeaveId: number | null = null,
): Promise<{ grants: GrantSpec[]; uses: LeaveUse[] }> {
  const grantRows = await db.select({ id: leaveGrant.id, days: leaveGrant.days, grantedOn: leaveGrant.grantedOn, expiresOn: leaveGrant.expiresOn }).from(leaveGrant).where(eq(leaveGrant.employeeId, target.id));
  const leaves = await db
    .select({ id: leaveRequest.id, startOn: leaveRequest.startOn, endOn: leaveRequest.endOn, unit: leaveRequest.unit })
    .from(leaveRequest)
    .where(and(eq(leaveRequest.employeeId, target.id), eq(leaveRequest.status, "approved"), eq(leaveRequest.leaveType, "annual")));
  const uses: LeaveUse[] = [];
  const kept = leaves.filter((l) => l.id !== excludeLeaveId);
  if (kept.length > 0) {
    const from = kept.reduce((min, l) => (l.startOn < min ? l.startOn : min), kept[0].startOn);
    const to = kept.reduce((max, l) => (l.endOn > max ? l.endOn : max), kept[0].endOn);
    const holidays = new Set((await loadHolidays(db, from, to)).map((h) => h.date));
    for (const leave of kept) {
      for (const date of leaveWorkDates(leave, terms, holidays, target)) uses.push({ date, days: leave.unit === "full" ? 1 : 0.5 });
    }
  }
  return { grants: grantRows.map((g) => ({ ...g, days: Number(g.days) })), uses };
}

/** 이 휴가를 더했을 때 부여에 귀속되지 못하는 사용이 늘면 잔여 부족이다 */
async function assertAnnualBalance(tx: Tx, target: TargetEmployee, terms: readonly WorkTermSpec[], period: Period, dates: readonly string[], today: string, excludeId: number | null): Promise<LeaveBalance> {
  const ledger = await loadLeaveLedger(tx, target, terms, excludeId);
  const before = computeLeaveBalance(ledger.grants, ledger.uses, today);
  const added = dates.map((date) => ({ date, days: period.unit === "full" ? 1 : 0.5 }));
  const after = computeLeaveBalance(ledger.grants, [...ledger.uses, ...added], today);
  if (after.overuse > before.overuse) {
    const short = Math.round((after.overuse - before.overuse) * 10) / 10;
    throw new UserError(`연차 잔여가 부족합니다(${formatDays(short)}일 모자랍니다). 그 날짜에 쓸 수 있는 연차 부여를 확인해 주세요.`);
  }
  return after;
}

/** 그 직원의 로그인 계정(사용 중인 것) */
async function accountsOf(tx: Tx, employeeId: number): Promise<number[]> {
  const rows = await tx.select({ id: appUser.id }).from(appUser).where(and(eq(appUser.employeeId, employeeId), eq(appUser.isActive, true)));
  return rows.map((r) => r.id);
}

/**
 * 휴가 신청을 알릴 승인자 계정: 그 부서의 부서장(본인 제외). 없으면(부서장 본인의 신청 등) 관리 부서장과 대표.
 */
async function approverAccounts(tx: Tx, target: TargetEmployee): Promise<number[]> {
  const rows = await tx
    .select({ id: appUser.id, role: appUser.role, isAdmin: appUser.isAdmin, employeeId: appUser.employeeId, departmentId: employee.departmentId, fn: department.function })
    .from(appUser)
    .leftJoin(employee, eq(employee.id, appUser.employeeId))
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(and(eq(appUser.isActive, true), inArray(appUser.role, ["ceo", "manager"])));
  const others = rows.filter((r) => r.employeeId !== target.id);
  const heads = others.filter((r) => r.role === "manager" && target.departmentId !== null && r.departmentId === target.departmentId);
  if (heads.length > 0) return heads.map((r) => r.id);
  return others.filter((r) => r.role === "ceo" || r.isAdmin || r.fn === "admin").map((r) => r.id);
}

function leaveTitle(target: TargetEmployee, row: Pick<LeaveRow, "leaveType" | "unit" | "startOn" | "endOn">): string {
  const period = row.startOn === row.endOn ? row.startOn : `${row.startOn} ~ ${row.endOn}`;
  return `${target.name} · ${LEAVE_TYPE_LABELS[row.leaveType]}(${LEAVE_UNIT_LABELS[row.unit]}) ${period}`;
}

export type LeaveInput = { leaveType: LeaveType; unit: LeaveUnit; startOn: string; endOn: string; reason: string | null };

function assertPeriod(input: LeaveInput): void {
  if (input.endOn < input.startOn) throw new UserError("종료일은 시작일보다 빠를 수 없습니다.");
  if (input.unit !== "full" && input.startOn !== input.endOn) throw new UserError("반차는 하루만 쓸 수 있습니다.");
}

/** 본인 휴가 신청(승인 대기). 승인자에게 알린다(본문에 사유를 넣지 않는다). */
export async function requestLeave(tx: Tx, args: { actor: LeaveActor; input: LeaveInput; today: string; now: Date }): Promise<{ id: number; days: number }> {
  const { actor, input, today, now } = args;
  if (actor.employeeId === null) throw new UserError("직원 정보가 없는 계정은 휴가를 신청할 수 없습니다.");
  assertPeriod(input);
  await assertAttendanceOpen(tx, [input.startOn, input.endOn], "range");
  const target = await lockTarget(tx, actor.employeeId);
  const terms = await loadTerms(tx, target.id);
  const { dates, days } = await resolveWorkDates(tx, target, input, terms);
  await assertNoOverlap(tx, target.id, input, ["requested", "approved"], null);
  if (input.leaveType === "annual") await assertAnnualBalance(tx, target, terms, input, dates, today, null);

  const [created] = await tx
    .insert(leaveRequest)
    .values({ employeeId: target.id, leaveType: input.leaveType, startOn: input.startOn, endOn: input.endOn, unit: input.unit, days: days.toFixed(1), reason: input.reason, status: "requested", requestedBy: actor.id, createdAt: now, updatedAt: now })
    .returning();
  await writeAudit(tx, { actor, action: "create", entityTable: "leave_request", entityId: created.id, after: created });
  for (const recipientUserId of await approverAccounts(tx, target)) {
    await notify(tx, { recipientUserId, kind: "leave_request", title: `휴가 신청: ${leaveTitle(target, created)}`, body: `${formatDays(days)}일 · 승인 대기`, link: "/hr?tab=leave", now });
  }
  return { id: created.id, days };
}

/** 대리 등록: 부서장(자기 부서)·관리 담당이 직원의 휴가를 바로 승인 상태로 넣는다. 본인 것은 안 된다(대표 포함). */
export async function registerLeave(tx: Tx, args: { actor: LeaveActor; input: LeaveInput & { employeeId: number }; today: string; now: Date }): Promise<{ id: number; days: number }> {
  const { actor, input, today, now } = args;
  assertPeriod(input);
  await assertAttendanceOpen(tx, [input.startOn, input.endOn], "range");
  const target = await lockTarget(tx, input.employeeId);
  const hrTarget = { employeeId: target.id, departmentId: target.departmentId };
  if (blockedAsSelf(actor, hrTarget)) throw new ForbiddenError(SELF_LEAVE_MESSAGE);
  if (!canRegisterLeave(actor, hrTarget)) throw new ForbiddenError("이 직원의 휴가를 등록할 권한이 없습니다(부서장은 자기 부서만).");
  const terms = await loadTerms(tx, target.id);
  const { dates, days } = await resolveWorkDates(tx, target, input, terms);
  await assertNoOverlap(tx, target.id, input, ["requested", "approved"], null);
  if (input.leaveType === "annual") await assertAnnualBalance(tx, target, terms, input, dates, today, null);

  const [created] = await tx
    .insert(leaveRequest)
    .values({
      employeeId: target.id,
      leaveType: input.leaveType,
      startOn: input.startOn,
      endOn: input.endOn,
      unit: input.unit,
      days: days.toFixed(1),
      reason: input.reason,
      status: "approved",
      requestedBy: actor.id,
      decidedBy: actor.id,
      decidedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  await writeAudit(tx, { actor, action: "create", entityTable: "leave_request", entityId: created.id, after: created });
  for (const recipientUserId of await accountsOf(tx, target.id)) {
    await notify(tx, { recipientUserId, kind: "leave_decision", title: `휴가가 등록되었습니다: ${leaveTitle(target, created)}`, body: `${formatDays(days)}일`, link: "/hr?tab=leave", now });
  }
  return { id: created.id, days };
}

/** 휴가 행을 직원 → 휴가 순서로 잠근다 */
async function lockLeave(tx: Tx, id: number): Promise<{ row: LeaveRow; target: TargetEmployee }> {
  const [peek] = await tx.select({ employeeId: leaveRequest.employeeId }).from(leaveRequest).where(eq(leaveRequest.id, id)).limit(1);
  if (!peek) throw new UserError("휴가를 찾을 수 없습니다. 화면을 새로 고쳐 주세요.");
  const target = await lockTarget(tx, peek.employeeId);
  const [row] = await tx.select().from(leaveRequest).where(eq(leaveRequest.id, id)).for("update").limit(1);
  if (!row) throw new UserError("휴가를 찾을 수 없습니다. 화면을 새로 고쳐 주세요.");
  return { row, target };
}

/** 승인·반려. 승인 때 일수를 다시 계산해 얼리고, 기간 겹침과 연차 잔여를 다시 본다. 반려는 사유 필수. */
export async function decideLeave(tx: Tx, args: { actor: LeaveActor; id: number; decision: "approve" | "reject"; note: string | null; today: string; now: Date }): Promise<{ status: "approved" | "rejected"; days: number }> {
  const { actor, id, decision, note, today, now } = args;
  await assertAttendanceOpen(tx, []); // 급여 마감 잠금(shared)을 다른 잠금보다 먼저 잡는다
  const { row, target } = await lockLeave(tx, id);
  const hrTarget = { employeeId: target.id, departmentId: target.departmentId };
  if (blockedAsSelf(actor, hrTarget)) throw new ForbiddenError(SELF_LEAVE_MESSAGE);
  if (!canDecideLeave(actor, hrTarget)) throw new ForbiddenError("이 휴가를 승인·반려할 권한이 없습니다(부서장은 자기 부서만).");
  if (row.status !== "requested") throw new UserError("이미 처리된 휴가입니다. 화면을 새로 고쳐 주세요.");
  await assertAttendanceOpen(tx, [row.startOn, row.endOn], "range");

  let days = Number(row.days);
  if (decision === "reject") {
    if (note === null || note.trim() === "") throw new UserError("반려 사유를 입력해 주세요.");
  } else {
    const terms = await loadTerms(tx, target.id);
    const resolved = await resolveWorkDates(tx, target, row, terms);
    days = resolved.days;
    await assertNoOverlap(tx, target.id, row, ["approved"], row.id);
    if (row.leaveType === "annual") await assertAnnualBalance(tx, target, terms, row, resolved.dates, today, row.id);
  }
  const status = decision === "approve" ? "approved" : "rejected";
  const [after] = await tx.update(leaveRequest).set({ status, days: days.toFixed(1), decidedBy: actor.id, decidedAt: now, decideNote: note, updatedAt: now }).where(eq(leaveRequest.id, id)).returning();
  await writeAudit(tx, { actor, action: "status", entityTable: "leave_request", entityId: id, before: row, after });
  for (const recipientUserId of await accountsOf(tx, target.id)) {
    await notify(tx, { recipientUserId, kind: "leave_decision", title: `휴가 ${status === "approved" ? "승인" : "반려"}: ${leaveTitle(target, row)}`, body: status === "approved" ? `${formatDays(days)}일` : "휴가 화면에서 확인해 주세요.", link: "/hr?tab=leave", now });
  }
  return { status, days };
}

/**
 * 취소. 승인 대기는 본인이, 승인된 것은 승인 권한자·관리 담당이 한다(본인 것은 안 된다 — 대표 포함).
 * 승인 기록(decided_by·decided_at)은 남긴다. 사유는 받지 않는다(휴가의 사유는 감사 로그에 남지 않는다).
 */
export async function cancelLeave(tx: Tx, args: { actor: LeaveActor; id: number; now: Date }): Promise<void> {
  const { actor, id, now } = args;
  await assertAttendanceOpen(tx, []); // 급여 마감 잠금(shared)을 다른 잠금보다 먼저 잡는다
  const { row, target } = await lockLeave(tx, id);
  const hrTarget = { employeeId: target.id, departmentId: target.departmentId };
  if (row.status === "requested") {
    if (actor.employeeId !== target.id) throw new ForbiddenError("승인 대기 중인 휴가는 신청한 본인만 취소할 수 있습니다.");
  } else if (row.status === "approved") {
    if (!canRegisterLeave(actor, hrTarget)) throw new ForbiddenError("승인된 휴가는 승인 권한자나 관리 담당이 취소합니다.");
  } else {
    throw new UserError("이미 처리된 휴가입니다. 화면을 새로 고쳐 주세요.");
  }
  await assertAttendanceOpen(tx, [row.startOn, row.endOn], "range");
  const [after] = await tx.update(leaveRequest).set({ status: "cancelled", updatedAt: now }).where(eq(leaveRequest.id, id)).returning();
  await writeAudit(tx, { actor, action: "status", entityTable: "leave_request", entityId: id, before: row, after });
  if (row.status === "approved" && actor.employeeId !== target.id) {
    for (const recipientUserId of await accountsOf(tx, target.id)) {
      await notify(tx, { recipientUserId, kind: "leave_decision", title: `휴가 취소: ${leaveTitle(target, row)}`, body: "승인된 휴가가 취소되었습니다.", link: "/hr?tab=leave", now });
    }
  }
}

// ── 연차 부여(수기) ─────────────────────────────────────────────────────────
export type GrantInput = { employeeId: number; kind: LeaveGrantKind; days: number; grantedOn: string; expiresOn: string | null; note: string | null };

export const SELF_GRANT_MESSAGE = "본인의 연차는 스스로 부여·조정할 수 없습니다. 다른 관리 담당에게 요청해 주세요.";

/** 연차 부여·조정(hr.manage). 본인에게는 부여할 수 없다(대표 포함). 수정은 없다 — 잘못 넣은 행은 지우고 다시 넣는다. */
export async function grantLeave(tx: Tx, args: { actor: LeaveActor; input: GrantInput; now: Date }): Promise<{ id: number }> {
  const { actor, input, now } = args;
  if (blockedAsSelf(actor, { employeeId: input.employeeId })) throw new ForbiddenError(SELF_GRANT_MESSAGE);
  if (input.days === 0) throw new UserError("일수는 0 일 수 없습니다.");
  if (input.days < 0 && input.kind !== "adjust") throw new UserError("음수 일수는 조정에서만 쓸 수 있습니다.");
  if (input.kind === "adjust" && (input.note === null || input.note.trim() === "")) throw new UserError("조정은 사유를 입력해 주세요.");
  if (input.expiresOn !== null && input.expiresOn <= input.grantedOn) throw new UserError("만료일은 부여일보다 뒤여야 합니다.");
  await assertAttendanceOpen(tx, [input.grantedOn, input.expiresOn]);
  const target = await lockTarget(tx, input.employeeId);
  const [created] = await tx
    .insert(leaveGrant)
    .values({ employeeId: target.id, kind: input.kind, days: input.days.toFixed(1), grantedOn: input.grantedOn, expiresOn: input.expiresOn, note: input.note, createdBy: actor.id, createdAt: now, updatedAt: now })
    .returning();
  await writeAudit(tx, { actor, action: "create", entityTable: "leave_grant", entityId: created.id, after: created });
  return { id: created.id };
}

/** 잘못 넣은 부여를 지운다. 사유 필수, 지운 행은 감사 로그에 남는다. */
export async function deleteLeaveGrant(tx: Tx, args: { actor: LeaveActor; id: number; reason: string }): Promise<void> {
  const { actor, id, reason } = args;
  if (reason.trim() === "") throw new UserError("삭제 사유를 입력해 주세요.");
  const [peek] = await tx.select({ employeeId: leaveGrant.employeeId }).from(leaveGrant).where(eq(leaveGrant.id, id)).limit(1);
  if (!peek) throw new UserError("부여 기록을 찾을 수 없습니다. 화면을 새로 고쳐 주세요.");
  if (blockedAsSelf(actor, { employeeId: peek.employeeId })) throw new ForbiddenError(SELF_GRANT_MESSAGE);
  await assertAttendanceOpen(tx, []); // 급여 마감 잠금(shared)을 다른 잠금보다 먼저 잡는다
  await lockTarget(tx, peek.employeeId);
  const [before] = await tx.select().from(leaveGrant).where(eq(leaveGrant.id, id)).for("update").limit(1);
  if (!before) throw new UserError("부여 기록을 찾을 수 없습니다. 화면을 새로 고쳐 주세요.");
  await assertAttendanceOpen(tx, [before.grantedOn, before.expiresOn]);
  await tx.delete(leaveGrant).where(eq(leaveGrant.id, id));
  await writeAudit(tx, { actor, action: "delete", entityTable: "leave_grant", entityId: id, before, reason });
}
