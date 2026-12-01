import { and, eq, isNull } from "drizzle-orm";
import { appUser, department, employee, position, positionAssignment, type DepartmentFunction, type Role } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { assertCanForDepartment, ForbiddenError } from "@/lib/authz";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { notify } from "@/modules/notification/service";
import type { PositionInput } from "./position-validators";
import { updateAccount } from "./service";
import type { AccountRole } from "./validators";

/**
 * 직무·담당자 배정·인수인계의 쓰기 로직(M2).
 *
 * 담당 기간은 반열림 구간 [started_on, ended_on) 으로 본다. 인계는 확정한 날 즉시 적용되므로
 * 전임자의 ended_on 과 후임자의 started_on 이 같은 날이고, 그 날의 담당자는 후임자다.
 * 같은 날 A → B → A 로 바뀌면 B 의 행은 길이 0 인 기간으로 이력에 남는다.
 *
 * 인계 2상태
 * - 작성: 현재 담당자 본인이 자기 배정 행에 handover_note(비워도 됨)와 handover_to_employee_id(후임, 미정이면 비움)를 적고
 *   handover_drafted_at 을 채운다. 현재 담당자 행에 handover_drafted_at 이 있으면 "인계 작성 중"이다(메모·후임이 비어 있어도).
 * - 확정: 부서장(duty.edit, 자기 부서)이 후임 또는 공석을 정해 확정한다. 전임자 행을 닫고(ended_on, 메모, 실제 후임)
 *   후임이 있으면 새 primary 행을 만든다. 작성 단계를 거치지 않고 바로 확정할 수도 있다(담당자가 자리에 없을 때).
 *   받은 인계 메모는 새 행에 옮겨 적지 않고 전임자 행에서 읽는다(새 행의 handover_note 는 그 사람이 다음에 쓸 인계 메모 자리다).
 * - 인수 확인: 새 담당자가 자기 행의 handover_confirmed_at 을 채운다.
 *
 * 부서장 직무(is_head)의 담당자를 바꾸면 권한(app_user.role)도 함께 바뀌어야 하므로, 계정이 있는 사람마다
 * 새 역할을 필수로 받고 같은 트랜잭션에서 updateAccount 로 적용한다. 그래서 계정 관리 권한(user.manage)이 있어야 한다.
 */
export type DutyActor = {
  id: number;
  role: Role;
  isAdmin: boolean;
  departmentFunction: DepartmentFunction | null;
  departmentId: number | null;
  employeeId: number | null;
  actingEmployeeId?: number | null;
};

const FAR_FUTURE = "9999-12-31";

/** 반열림 구간 [start, end) 두 개가 겹치는가. end 가 null 이면 진행 중. */
export function periodsOverlap(a: { start: string; end: string | null }, b: { start: string; end: string | null }): boolean {
  return a.start < (b.end ?? FAR_FUTURE) && b.start < (a.end ?? FAR_FUTURE);
}

const HEAD_NEEDS_USER_MANAGE = "부서장 직무의 담당자는 대표 또는 시스템 관리자만 바꿀 수 있습니다(두 사람의 역할이 함께 바뀝니다).";

// ───────────────────────── 직무 ─────────────────────────

/**
 * 직무 행을 잠근다. 같은 직무의 배정 변경은 이 잠금으로 직렬화된다.
 * 잠금 순서는 직무 → 배정 행 → 직원 → 계정이다. 퇴사 처리(service.ts 의 resignEmployee)도 건드릴 직무를 먼저 잠근다.
 */
async function lockPosition(tx: Tx, positionId: number) {
  const [row] = await tx.select().from(position).where(eq(position.id, positionId)).for("update").limit(1);
  if (!row) throw new UserError("직무를 찾을 수 없습니다.");
  return row;
}

async function currentPrimary(tx: Tx, positionId: number) {
  const [row] = await tx
    .select()
    .from(positionAssignment)
    .where(
      and(
        eq(positionAssignment.positionId, positionId),
        eq(positionAssignment.assignmentRole, "primary"),
        isNull(positionAssignment.endedOn),
      ),
    )
    .for("update")
    .limit(1);
  return row ?? null;
}

async function assertNoOtherHead(tx: Tx, departmentId: number, exceptPositionId: number | null): Promise<void> {
  const heads = await tx
    .select({ id: position.id, name: position.name })
    .from(position)
    .where(and(eq(position.departmentId, departmentId), eq(position.isHead, true)));
  const other = heads.find((h) => h.id !== exceptPositionId);
  if (other) throw new UserError(`이 부서에는 이미 부서장 직무(${other.name})가 있습니다.`);
}

export async function savePosition(tx: Tx, args: { actor: DutyActor; input: PositionInput; now: Date }): Promise<number> {
  const { actor, input, now } = args;
  const dup = await tx.select({ id: position.id }).from(position).where(eq(position.code, input.code)).limit(1);
  if (dup[0] && dup[0].id !== input.id) throw new UserError(`직무 코드 ${input.code}는 이미 쓰고 있습니다.`);

  if (input.id === undefined) {
    assertCanForDepartment(actor, "duty.edit", input.departmentId);
    const [dept] = await tx
      .select({ id: department.id, isActive: department.isActive })
      .from(department)
      .where(eq(department.id, input.departmentId))
      .for("update")
      .limit(1);
    if (!dept) throw new UserError("부서를 찾을 수 없습니다.");
    if (!dept.isActive) throw new UserError("사용 중지된 부서에는 직무를 만들 수 없습니다.");
    if (input.isHead) await assertNoOtherHead(tx, input.departmentId, null);
    const [created] = await tx
      .insert(position)
      .values({
        code: input.code,
        departmentId: input.departmentId,
        name: input.name,
        summary: input.summary,
        isHead: input.isHead,
        sortOrder: input.sortOrder,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "position", entityId: created.id, after: created });
    return created.id;
  }

  const before = await lockPosition(tx, input.id);
  assertCanForDepartment(actor, "duty.edit", before.departmentId);
  if (input.departmentId !== before.departmentId) throw new UserError("직무의 부서는 바꿀 수 없습니다. 새 직무를 만들어 주세요.");
  if (input.isHead !== before.isHead) {
    // 부서장 여부는 담당자의 권한과 묶여 있어, 담당자가 있는 동안에는 바꾸지 못한다.
    if (await currentPrimary(tx, before.id)) throw new UserError("담당자가 있는 직무는 부서장 직무 여부를 바꿀 수 없습니다.");
    if (input.isHead) {
      await tx.select({ id: department.id }).from(department).where(eq(department.id, before.departmentId)).for("update");
      await assertNoOtherHead(tx, before.departmentId, before.id);
    }
  }
  const [after] = await tx
    .update(position)
    .set({ code: input.code, name: input.name, summary: input.summary, isHead: input.isHead, sortOrder: input.sortOrder, updatedAt: now })
    .where(eq(position.id, before.id))
    .returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "position", entityId: after.id, before, after });
  return after.id;
}

/** 직무 사용 중지 / 다시 사용. 담당자가 있는 직무는 중지할 수 없다. 업무분장·매뉴얼·이력은 그대로 남는다. */
export async function setPositionActive(tx: Tx, args: { actor: DutyActor; id: number; isActive: boolean; now: Date }): Promise<void> {
  const { actor, id, isActive, now } = args;
  const before = await lockPosition(tx, id);
  assertCanForDepartment(actor, "duty.edit", before.departmentId);
  if (before.isActive === isActive) return;
  if (!isActive && (await currentPrimary(tx, id))) {
    throw new UserError("담당자가 있는 직무는 사용 중지할 수 없습니다. 담당자를 먼저 변경해 주세요.");
  }
  const [after] = await tx.update(position).set({ isActive, updatedAt: now }).where(eq(position.id, id)).returning();
  await writeAudit(tx, { actor, action: "status", entityTable: "position", entityId: id, before, after });
}

// ───────────────────────── 담당자 배정·인계 ─────────────────────────

async function loadAssignee(tx: Tx, employeeId: number, label: string) {
  const [row] = await tx
    .select({ id: employee.id, name: employee.name, status: employee.status, departmentId: employee.departmentId })
    .from(employee)
    .where(eq(employee.id, employeeId))
    .for("update")
    .limit(1);
  if (!row) throw new UserError(`${label}를 찾을 수 없습니다.`);
  if (row.status === "resigned") throw new UserError(`퇴사한 직원은 ${label}로 지정할 수 없습니다.`);
  return row;
}

/** 직무 행을 잠근 뒤 부르는 검사: 새 기간이 이 직무의 기존 primary 이력과 겹치면 거부한다. */
async function assertNoOverlap(tx: Tx, positionId: number, period: { start: string; end: string | null }): Promise<void> {
  const rows = await tx
    .select({ id: positionAssignment.id, start: positionAssignment.startedOn, end: positionAssignment.endedOn })
    .from(positionAssignment)
    .where(and(eq(positionAssignment.positionId, positionId), eq(positionAssignment.assignmentRole, "primary")));
  const hit = rows.find((row) => periodsOverlap(period, row));
  if (hit) {
    throw new UserError(`담당 기간이 기존 담당 이력(${hit.start} ~ ${hit.end ?? "현재"})과 겹칩니다.`);
  }
}

/**
 * 부서장 직무의 담당자가 바뀔 때 그 사람 계정의 역할을 바꾼다. 계정이 없으면 아무것도 하지 않는다.
 * 실제 변경은 updateAccount 가 한다(본인 계정 변경 금지, 마지막 계정 관리자 보호, 세션 삭제, 감사 로그).
 */
async function applyHeadRoleChange(
  tx: Tx,
  args: { actor: DutyActor; employeeId: number; role: AccountRole | undefined; label: string; now: Date },
): Promise<{ userId: number; from: Role; to: Role } | null> {
  const { actor, employeeId, role, label, now } = args;
  const [account] = await tx
    .select({ id: appUser.id, role: appUser.role, isAdmin: appUser.isAdmin, isActive: appUser.isActive })
    .from(appUser)
    .where(eq(appUser.employeeId, employeeId))
    .for("update")
    .limit(1);
  if (!account) return null;
  if (role === undefined) throw new UserError(`${label}의 새 역할을 선택해 주세요.`);
  if (account.role !== role) {
    await updateAccount(tx, { actor, input: { userId: account.id, role, isAdmin: account.isAdmin, isActive: account.isActive }, now });
  }
  return { userId: account.id, from: account.role, to: role };
}

/** 공석 직무에 담당자를 지정한다(즉시 적용). 시작일은 오늘 이전도 넣을 수 있지만 기존 이력과 겹치면 거부한다. */
export async function assignPosition(
  tx: Tx,
  args: {
    actor: DutyActor;
    /** can(actor, "user.manage"). 부서장 직무는 이것이 있어야 한다. */
    canManageUsers: boolean;
    positionId: number;
    employeeId: number;
    startedOn: string;
    today: string;
    incomingRole?: AccountRole;
    now: Date;
  },
): Promise<number> {
  const { actor, canManageUsers, positionId, employeeId, startedOn, today, incomingRole, now } = args;
  const pos = await lockPosition(tx, positionId);
  assertCanForDepartment(actor, "duty.edit", pos.departmentId);
  if (!pos.isActive) throw new UserError("사용 중지된 직무에는 담당자를 지정할 수 없습니다.");
  if (pos.isHead && !canManageUsers) throw new ForbiddenError(HEAD_NEEDS_USER_MANAGE);
  if (await currentPrimary(tx, positionId)) throw new UserError("이미 담당자가 있습니다. 담당자 변경(인수인계)으로 바꿔 주세요.");
  if (startedOn > today) throw new UserError("시작일은 오늘보다 뒤로 지정할 수 없습니다.");

  const assignee = await loadAssignee(tx, employeeId, "담당자");
  if (pos.isHead && assignee.departmentId !== pos.departmentId) {
    throw new UserError("부서장 직무는 그 부서 소속 직원만 맡을 수 있습니다. 직원의 부서를 먼저 옮겨 주세요.");
  }
  await assertNoOverlap(tx, positionId, { start: startedOn, end: null });

  const [created] = await tx
    .insert(positionAssignment)
    .values({ positionId, employeeId, assignmentRole: "primary", startedOn, createdAt: now, updatedAt: now })
    .returning();
  const roleChange = pos.isHead ? await applyHeadRoleChange(tx, { actor, employeeId, role: incomingRole, label: "새 담당자", now }) : null;
  await writeAudit(tx, {
    actor,
    action: "assign",
    entityTable: "position_assignment",
    entityId: created.id,
    after: { ...created, roleChange },
  });
  return created.id;
}

/**
 * 배정 행의 새 updated_at. 인계 확정 폼이 이 값을 행 버전으로 쓰므로(confirmHandover 의 assignmentVersion),
 * 시계가 멈춰 있거나(E2E 의 test_now) 같은 ms 에 두 번 고쳐도 값이 반드시 커지게 한다.
 */
function nextRowVersion(previous: Date, now: Date): Date {
  return now.getTime() > previous.getTime() ? now : new Date(previous.getTime() + 1);
}

function assertHolder(actor: DutyActor, holderEmployeeId: number, message: string): void {
  if (actor.employeeId === null || actor.employeeId !== holderEmployeeId) throw new ForbiddenError(message);
}

/**
 * 인계 작성: 현재 담당자 본인이 인계 메모(없으면 null)와 후임(미정이면 null)을 적는다. 확정 전까지 여러 번 고칠 수 있다.
 * 처음 저장한 시각이 handover_drafted_at 에 남고, 고쳐 저장해도 그 시각은 바뀌지 않는다.
 */
export async function saveHandoverDraft(
  tx: Tx,
  args: { actor: DutyActor; positionId: number; toEmployeeId: number | null; note: string | null; now: Date },
): Promise<number> {
  const { actor, positionId, toEmployeeId, note, now } = args;
  await lockPosition(tx, positionId);
  const before = await currentPrimary(tx, positionId);
  if (!before) throw new UserError("담당자가 없는 직무입니다.");
  assertHolder(actor, before.employeeId, "인계 메모는 현재 담당자 본인만 작성할 수 있습니다.");
  const trimmed = note === null || note.trim() === "" ? null : note;
  if (toEmployeeId !== null) {
    if (toEmployeeId === before.employeeId) throw new UserError("본인을 후임으로 지정할 수 없습니다.");
    await loadAssignee(tx, toEmployeeId, "후임");
  }
  const [after] = await tx
    .update(positionAssignment)
    .set({
      handoverNote: trimmed,
      handoverToEmployeeId: toEmployeeId,
      handoverDraftedAt: before.handoverDraftedAt ?? now,
      updatedAt: nextRowVersion(before.updatedAt, now),
    })
    .where(eq(positionAssignment.id, before.id))
    .returning();
  await writeAudit(tx, { actor, action: "handover_draft", entityTable: "position_assignment", entityId: before.id, before, after });
  return before.id;
}

/** 인계 작성 취소(메모·후임·작성 시각을 지운다). 현재 담당자 본인만. */
export async function cancelHandoverDraft(tx: Tx, args: { actor: DutyActor; positionId: number; now: Date }): Promise<void> {
  const { actor, positionId, now } = args;
  await lockPosition(tx, positionId);
  const before = await currentPrimary(tx, positionId);
  if (!before) throw new UserError("담당자가 없는 직무입니다.");
  assertHolder(actor, before.employeeId, "인계 메모는 현재 담당자 본인만 취소할 수 있습니다.");
  if (before.handoverDraftedAt === null) return;
  const [after] = await tx
    .update(positionAssignment)
    .set({ handoverNote: null, handoverToEmployeeId: null, handoverDraftedAt: null, updatedAt: nextRowVersion(before.updatedAt, now) })
    .where(eq(positionAssignment.id, before.id))
    .returning();
  await writeAudit(tx, { actor, action: "handover_cancel", entityTable: "position_assignment", entityId: before.id, before, after });
}

/**
 * 인계 확정(즉시 적용). 전임자 행을 오늘로 닫고, 후임이 있으면 오늘 시작하는 새 primary 행을 만든다.
 * toEmployeeId 가 null 이면 공석으로 둔다(그 직무의 책임은 부서장 → 대표 순으로 넘어간다: resolveResponsible).
 */
export async function confirmHandover(
  tx: Tx,
  args: {
    actor: DutyActor;
    /** can(actor, "user.manage"). 부서장 직무는 이것이 있어야 한다. */
    canManageUsers: boolean;
    positionId: number;
    /** 화면을 열었을 때의 현재 담당자 배정 행 */
    assignmentId: number;
    /**
     * 화면을 열었을 때 그 배정 행의 버전(updated_at 의 epoch ms. `getPositionDetail` 의 `current.version`).
     * 확정 폼은 그때의 인계 메모를 미리 채워 보내므로, 그 사이 담당자가 초안을 고쳤으면 옛 메모로 덮어쓰지 않게 거부한다.
     * 화면 없이 부르는 쪽(시드·테스트)은 생략할 수 있다.
     */
    assignmentVersion?: number;
    toEmployeeId: number | null;
    note: string | null;
    today: string;
    /** 부서장 직무일 때: 전임자의 새 역할(계정이 있으면 필수) */
    outgoingRole?: AccountRole;
    /** 부서장 직무일 때: 후임자의 새 역할(계정이 있으면 필수) */
    incomingRole?: AccountRole;
    now: Date;
  },
): Promise<{ endedAssignmentId: number; newAssignmentId: number | null }> {
  const { actor, canManageUsers, positionId, assignmentId, assignmentVersion, toEmployeeId, note, today, outgoingRole, incomingRole, now } = args;
  const pos = await lockPosition(tx, positionId);
  assertCanForDepartment(actor, "duty.edit", pos.departmentId);
  if (pos.isHead && !canManageUsers) throw new ForbiddenError(HEAD_NEEDS_USER_MANAGE);

  const before = await currentPrimary(tx, positionId);
  if (!before || before.id !== assignmentId) throw new UserError("담당자가 이미 바뀌었습니다. 화면을 새로 고친 뒤 다시 해 주세요.");
  if (assignmentVersion !== undefined && before.updatedAt.getTime() !== assignmentVersion) {
    throw new UserError("인계 내용이 그 사이 바뀌었습니다. 화면을 새로 고쳐 최신 인계 메모를 확인한 뒤 다시 해 주세요.");
  }
  if (today < before.startedOn) {
    throw new UserError(`현재 담당자의 시작일(${before.startedOn})보다 앞선 날짜로는 인계할 수 없습니다.`);
  }

  if (toEmployeeId !== null) {
    if (toEmployeeId === before.employeeId) throw new UserError("현재 담당자를 후임으로 지정할 수 없습니다.");
    const successor = await loadAssignee(tx, toEmployeeId, "후임");
    if (pos.isHead && successor.departmentId !== pos.departmentId) {
      throw new UserError("부서장 직무는 그 부서 소속 직원만 맡을 수 있습니다. 직원의 부서를 먼저 옮겨 주세요.");
    }
  }

  const [ended] = await tx
    .update(positionAssignment)
    .set({ endedOn: today, endReason: "인수인계", handoverNote: note, handoverToEmployeeId: toEmployeeId, updatedAt: now })
    .where(eq(positionAssignment.id, before.id))
    .returning();

  let newAssignmentId: number | null = null;
  if (toEmployeeId !== null) {
    await assertNoOverlap(tx, positionId, { start: today, end: null });
    const [created] = await tx
      .insert(positionAssignment)
      .values({ positionId, employeeId: toEmployeeId, assignmentRole: "primary", startedOn: today, createdAt: now, updatedAt: now })
      .returning({ id: positionAssignment.id });
    newAssignmentId = created.id;
    // 사건형 알림(M3): 새 담당자의 계정에 "인수 확인" 안내를 남긴다. 확정한 본인이 후임이면 보내지 않는다.
    const [account] = await tx
      .select({ id: appUser.id })
      .from(appUser)
      .where(and(eq(appUser.employeeId, toEmployeeId), eq(appUser.isActive, true)))
      .limit(1);
    if (account && account.id !== actor.id) {
      await notify(tx, {
        recipientUserId: account.id,
        kind: "handover",
        title: `인수인계: ${pos.name} 직무를 맡게 됐습니다`,
        body: "인계 내용을 확인하고 인수 확인을 눌러 주세요.",
        link: `/duties/${positionId}`,
        now,
      });
    }
  }

  let roleChanges: { outgoing: unknown; incoming: unknown } | null = null;
  if (pos.isHead) {
    const outgoing = await applyHeadRoleChange(tx, { actor, employeeId: before.employeeId, role: outgoingRole, label: "전임자", now });
    const incoming =
      toEmployeeId === null ? null : await applyHeadRoleChange(tx, { actor, employeeId: toEmployeeId, role: incomingRole, label: "후임자", now });
    roleChanges = { outgoing, incoming };
  }

  await writeAudit(tx, {
    actor,
    action: "handover_confirm",
    entityTable: "position_assignment",
    entityId: before.id,
    before,
    after: { ...ended, newAssignmentId, vacant: toEmployeeId === null, roleChanges },
  });
  return { endedAssignmentId: before.id, newAssignmentId };
}

/** 인수 확인: 새 담당자 본인이 인계 내용을 확인했다고 표시한다. */
export async function acknowledgeHandover(tx: Tx, args: { actor: DutyActor; assignmentId: number; now: Date }): Promise<void> {
  const { actor, assignmentId, now } = args;
  const [before] = await tx.select().from(positionAssignment).where(eq(positionAssignment.id, assignmentId)).for("update").limit(1);
  if (!before) throw new UserError("배정을 찾을 수 없습니다.");
  assertHolder(actor, before.employeeId, "인수 확인은 새 담당자 본인만 할 수 있습니다.");
  if (before.endedOn !== null || before.assignmentRole !== "primary") throw new UserError("현재 맡고 있는 직무가 아닙니다.");
  if (before.handoverConfirmedAt !== null) return;
  const [after] = await tx
    .update(positionAssignment)
    .set({ handoverConfirmedAt: now, updatedAt: now })
    .where(eq(positionAssignment.id, assignmentId))
    .returning();
  await writeAudit(tx, { actor, action: "handover_ack", entityTable: "position_assignment", entityId: assignmentId, before, after });
}
