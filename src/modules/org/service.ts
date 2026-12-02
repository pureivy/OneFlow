import { randomInt } from "node:crypto";
import { and, asc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { appUser, department, employee, position, positionAssignment } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { deleteUserSessions, hashSecret } from "@/lib/auth-core";
import { ForbiddenError } from "@/lib/authz";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { PASSWORD_MIN_LENGTH } from "@/modules/auth/validators";
import { afterPasswordResetByOther, holdSlipViewForForeignCredential } from "@/modules/hr/payroll-officers";
import type { AccountRole, DepartmentInput, EmployeeInput, UpdateAccountInput } from "./validators";

/**
 * 부서·직원·계정 마스터의 쓰기 로직.
 * - 삭제는 없다. 부서는 사용 중지, 직원은 퇴사 처리, 계정은 비활성으로 남긴다.
 * - 변경마다 같은 트랜잭션에서 감사 로그를 쓴다. 비밀번호·PIN 값과 해시는 감사 로그에 넣지 않는다.
 */
type Actor = { id: number; actingEmployeeId?: number | null };

// ───────────────────────── 부서 ─────────────────────────

export async function saveDepartment(tx: Tx, args: { actor: Actor; input: DepartmentInput; now: Date }): Promise<number> {
  const { actor, input, now } = args;
  const dup = await tx.select({ id: department.id }).from(department).where(eq(department.code, input.code)).limit(1);
  if (dup[0] && dup[0].id !== input.id) throw new UserError(`부서 코드 ${input.code}는 이미 쓰고 있습니다.`);

  const values = { code: input.code, name: input.name, function: input.function, sortOrder: input.sortOrder };
  if (input.id === undefined) {
    const [created] = await tx.insert(department).values({ ...values, createdAt: now, updatedAt: now }).returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "department", entityId: created.id, after: created });
    return created.id;
  }
  const [before] = await tx.select().from(department).where(eq(department.id, input.id)).for("update").limit(1);
  if (!before) throw new UserError("부서를 찾을 수 없습니다.");
  const [after] = await tx.update(department).set({ ...values, updatedAt: now }).where(eq(department.id, input.id)).returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "department", entityId: after.id, before, after });
  return after.id;
}

export async function setDepartmentActive(tx: Tx, args: { actor: Actor; id: number; isActive: boolean; now: Date }): Promise<void> {
  const { actor, id, isActive, now } = args;
  const [before] = await tx.select().from(department).where(eq(department.id, id)).for("update").limit(1);
  if (!before) throw new UserError("부서를 찾을 수 없습니다.");
  if (before.isActive === isActive) return;
  if (!isActive) {
    const members = await tx
      .select({ id: employee.id })
      .from(employee)
      .where(and(eq(employee.departmentId, id), ne(employee.status, "resigned")))
      .limit(1);
    if (members.length > 0) {
      throw new UserError("소속 직원이 있는 부서는 사용 중지할 수 없습니다. 직원의 부서를 먼저 옮겨 주세요.");
    }
  }
  const [after] = await tx.update(department).set({ isActive, updatedAt: now }).where(eq(department.id, id)).returning();
  await writeAudit(tx, { actor, action: "status", entityTable: "department", entityId: id, before, after });
}

// ───────────────────────── 직원 ─────────────────────────

/** 감사 로그와 반환에 쓰는 직원 컬럼(PIN 해시·잠금 상태 제외) */
const EMPLOYEE_COLUMNS = {
  id: employee.id,
  employeeNo: employee.employeeNo,
  name: employee.name,
  departmentId: employee.departmentId,
  jobTitle: employee.jobTitle,
  status: employee.status,
  hiredOn: employee.hiredOn,
  resignedOn: employee.resignedOn,
  phone: employee.phone,
  email: employee.email,
  isFieldWorker: employee.isFieldWorker,
  note: employee.note,
};

/** 감사 로그와 반환에 쓰는 계정 컬럼(비밀번호 해시 제외) */
const ACCOUNT_COLUMNS = {
  id: appUser.id,
  loginId: appUser.loginId,
  employeeId: appUser.employeeId,
  role: appUser.role,
  isAdmin: appUser.isAdmin,
  isActive: appUser.isActive,
  mustChangePassword: appUser.mustChangePassword,
};

async function assertDepartmentUsable(tx: Tx, departmentId: number | null, previousId: number | null): Promise<void> {
  if (departmentId === null) return;
  const [d] = await tx
    .select({ id: department.id, isActive: department.isActive })
    .from(department)
    .where(eq(department.id, departmentId))
    .limit(1);
  if (!d) throw new UserError("부서를 찾을 수 없습니다.");
  // 이미 소속된 부서가 사용 중지된 경우는 그대로 둘 수 있다. 새로 배정하는 것만 막는다.
  if (!d.isActive && departmentId !== previousId) throw new UserError("사용 중지된 부서에는 직원을 배정할 수 없습니다.");
}

export async function saveEmployee(tx: Tx, args: { actor: Actor; input: EmployeeInput; now: Date }): Promise<number> {
  const { actor, input, now } = args;
  const dup = await tx.select({ id: employee.id }).from(employee).where(eq(employee.employeeNo, input.employeeNo)).limit(1);
  if (dup[0] && dup[0].id !== input.id) throw new UserError(`사번 ${input.employeeNo}는 이미 쓰고 있습니다.`);

  const values = {
    employeeNo: input.employeeNo,
    name: input.name,
    departmentId: input.departmentId,
    jobTitle: input.jobTitle,
    hiredOn: input.hiredOn,
    phone: input.phone,
    email: input.email,
    isFieldWorker: input.isFieldWorker,
    note: input.note,
  };

  if (input.id === undefined) {
    await assertDepartmentUsable(tx, input.departmentId, null);
    const [created] = await tx
      .insert(employee)
      .values({ ...values, status: input.status, createdAt: now, updatedAt: now })
      .returning(EMPLOYEE_COLUMNS);
    await writeAudit(tx, { actor, action: "create", entityTable: "employee", entityId: created.id, after: created });
    return created.id;
  }

  const [before] = await tx.select(EMPLOYEE_COLUMNS).from(employee).where(eq(employee.id, input.id)).for("update").limit(1);
  if (!before) throw new UserError("직원을 찾을 수 없습니다.");
  await assertDepartmentUsable(tx, input.departmentId, before.departmentId);
  if (before.employeeNo !== input.employeeNo) {
    // 계정의 로그인 ID 가 사번이므로, 계정이 있으면 사번을 바꾸지 못한다.
    const account = await tx.select({ id: appUser.id }).from(appUser).where(eq(appUser.employeeId, input.id)).limit(1);
    if (account.length > 0) throw new UserError("계정이 발급된 직원의 사번은 바꿀 수 없습니다.");
  }
  const [after] = await tx
    .update(employee)
    .set({
      ...values,
      // 퇴사자는 여기서 재직 상태를 되돌리지 못한다(퇴사는 resignEmployee 로만 바뀐다).
      status: before.status === "resigned" ? "resigned" : input.status,
      updatedAt: now,
    })
    .where(eq(employee.id, input.id))
    .returning(EMPLOYEE_COLUMNS);
  await writeAudit(tx, { actor, action: "update", entityTable: "employee", entityId: after.id, before, after });
  return after.id;
}

/** user.manage 를 가진 계정(대표 또는 시스템 관리자)인가. 현장 단말 계정은 is_admin 이어도 해당하지 않는다. */
function holdsUserManage(account: { role: string; isAdmin: boolean; isActive: boolean }): boolean {
  return account.isActive && account.role !== "floor" && (account.role === "ceo" || account.isAdmin);
}

/**
 * 계정 관리(user.manage)를 할 수 있는 활성 계정이 이 계정 말고도 남아 있는지 확인한다.
 * 하나도 남지 않으면 계정을 다시 켜 줄 사람이 없어 DB 를 직접 고쳐야 하므로 막는다.
 */
async function assertAnotherUserManagerRemains(tx: Tx, excludingUserId: number): Promise<void> {
  const others = await tx
    .select({ id: appUser.id })
    .from(appUser)
    .leftJoin(employee, eq(appUser.employeeId, employee.id))
    .where(
      and(
        ne(appUser.id, excludingUserId),
        eq(appUser.isActive, true),
        ne(appUser.role, "floor"),
        or(eq(appUser.role, "ceo"), eq(appUser.isAdmin, true)),
        or(isNull(employee.id), ne(employee.status, "resigned")),
      ),
    )
    .limit(1);
  if (others.length === 0) {
    throw new UserError("대표 또는 시스템 관리자 계정이 하나는 남아 있어야 합니다. 다른 계정에 먼저 권한을 주세요.");
  }
}

/** 이 직원의 퇴사 처리가 건드리는 직무: 맡고 있는 직무(열린 배정) + 이 직원이 후임으로 적힌 "작성 중" 인계의 직무. */
async function positionsTouchedByResignation(tx: Tx, employeeId: number): Promise<number[]> {
  const rows = await tx
    .selectDistinct({ positionId: positionAssignment.positionId })
    .from(positionAssignment)
    .where(
      and(
        isNull(positionAssignment.endedOn),
        or(eq(positionAssignment.employeeId, employeeId), eq(positionAssignment.handoverToEmployeeId, employeeId)),
      ),
    );
  return rows.map((r) => r.positionId).sort((a, b) => a - b);
}

/**
 * 퇴사 처리. 한 트랜잭션에서 재직 상태 변경 + 맡은 직무 배정 종료 + 계정 비활성 + 세션 삭제.
 *
 * 로그인 계정이 있는 직원의 퇴사는 그 계정을 끄는 일이므로 계정 관리 권한(user.manage)이 있어야 한다.
 * `canManageUsers` 에는 호출자가 `can(actor, "user.manage")` 결과를 넘긴다. 계정이 없는 직원(현장 작업자 등)은
 * master.edit 만으로 퇴사 처리할 수 있다.
 *
 * 퇴사일은 오늘(`today`) 이전만 받는다. 배정을 미래 날짜로 닫으면 "현재 담당자 없음(공석)"인데 그 날까지의 기간이
 * 이력에 잡혀 있어 새 담당자 지정·인계 확정이 겹침 검사에 걸린다.
 *
 * 잠금 순서: **직무(id 오름차순) → 직원 → 계정 → 배정 행.** 인계 작성·확정(position-service.ts)이 직무 행을 먼저 잠그고
 * 배정 행·직원·계정을 잠그므로, 여기서도 건드릴 직무를 먼저 잠가야 두 흐름이 서로를 기다리지 않는다(교착 방지).
 */
export async function resignEmployee(
  tx: Tx,
  args: { actor: Actor; canManageUsers: boolean; employeeId: number; resignedOn: string; today: string; now: Date },
): Promise<void> {
  const { actor, canManageUsers, employeeId, resignedOn, today, now } = args;
  if (resignedOn > today) throw new UserError("퇴사일은 오늘보다 뒤로 지정할 수 없습니다. 퇴사하는 날 처리해 주세요.");

  const lockedPositionIds = await positionsTouchedByResignation(tx, employeeId);
  if (lockedPositionIds.length > 0) {
    await tx.select({ id: position.id }).from(position).where(inArray(position.id, lockedPositionIds)).orderBy(asc(position.id)).for("update");
  }

  const [before] = await tx.select(EMPLOYEE_COLUMNS).from(employee).where(eq(employee.id, employeeId)).for("update").limit(1);
  if (!before) throw new UserError("직원을 찾을 수 없습니다.");
  if (before.status === "resigned") throw new UserError("이미 퇴사 처리된 직원입니다.");
  if (before.hiredOn && resignedOn < before.hiredOn) throw new UserError("퇴사일이 입사일보다 빠릅니다.");

  const [account] = await tx.select(ACCOUNT_COLUMNS).from(appUser).where(eq(appUser.employeeId, employeeId)).for("update").limit(1);
  if (account && account.id === actor.id) throw new UserError("본인은 퇴사 처리할 수 없습니다.");
  if (account && !canManageUsers) {
    throw new ForbiddenError("로그인 계정이 있는 직원의 퇴사 처리는 대표 또는 시스템 관리자만 할 수 있습니다.");
  }
  if (account?.role === "ceo") await assertCanGrantCeo(tx, actor, CEO_ACCOUNT_MESSAGE);
  if (account && holdsUserManage(account)) await assertAnotherUserManagerRemains(tx, account.id);

  // 직무를 잠그기 전에 읽은 목록이라, 그 사이 다른 직무에 배정되거나 후임으로 적혔을 수 있다.
  // 뒤늦게 직무를 더 잠그면 순서(id 오름차순)가 깨지므로 잠그지 않고 다시 하게 한다.
  const touched = await positionsTouchedByResignation(tx, employeeId);
  if (touched.some((id) => !lockedPositionIds.includes(id))) {
    throw new UserError("처리하는 사이 이 직원의 직무 배정이 바뀌었습니다. 다시 시도해 주세요.");
  }

  const open = await tx
    .select({ id: positionAssignment.id, startedOn: positionAssignment.startedOn })
    .from(positionAssignment)
    .where(and(eq(positionAssignment.employeeId, employeeId), isNull(positionAssignment.endedOn)))
    .for("update");
  if (open.some((a) => a.startedOn > resignedOn)) {
    throw new UserError("퇴사일이 맡고 있는 직무의 시작일보다 빠릅니다.");
  }
  if (open.length > 0) {
    await tx
      .update(positionAssignment)
      .set({ endedOn: resignedOn, endReason: "퇴사", updatedAt: now })
      .where(and(eq(positionAssignment.employeeId, employeeId), isNull(positionAssignment.endedOn)));
  }

  // 이 직원이 후임으로 적혀 있는 "작성 중" 인계에서는 후임을 지운다(끝난 이력 행은 실제 인계 기록이라 그대로 둔다).
  const clearedDrafts = await tx
    .update(positionAssignment)
    .set({ handoverToEmployeeId: null, updatedAt: now })
    .where(and(eq(positionAssignment.handoverToEmployeeId, employeeId), isNull(positionAssignment.endedOn)))
    .returning({ id: positionAssignment.id });

  const [after] = await tx
    .update(employee)
    .set({ status: "resigned", resignedOn, updatedAt: now })
    .where(eq(employee.id, employeeId))
    .returning(EMPLOYEE_COLUMNS);

  if (account) {
    await tx.update(appUser).set({ isActive: false, updatedAt: now }).where(eq(appUser.id, account.id));
    await deleteUserSessions(tx, account.id);
  }
  await writeAudit(tx, {
    actor,
    action: "resign",
    entityTable: "employee",
    entityId: employeeId,
    before,
    after: {
      ...after,
      endedAssignmentIds: open.map((a) => a.id),
      clearedHandoverDraftIds: clearedDrafts.map((a) => a.id),
      accountDeactivated: Boolean(account?.isActive),
    },
  });
}

/**
 * 퇴사 처리를 되돌린다(잘못 누른 퇴사의 복구·재입사). 재직 상태만 "재직"으로 돌리고 퇴사일을 지운다.
 * - 퇴사 때 끝난 직무 배정은 되살리지 않는다(그 사이 다른 사람이 맡았을 수 있다). /duties 에서 다시 지정한다.
 * - 로그인 계정은 비활성인 채로 둔다. 다시 켜는 것은 계정 관리(user.manage)의 updateAccount 로 한다
 *   (재직으로 돌아온 뒤에는 "퇴사한 직원의 계정" 검사에 걸리지 않는다).
 */
export async function reinstateEmployee(tx: Tx, args: { actor: Actor; employeeId: number; now: Date }): Promise<{ hasInactiveAccount: boolean }> {
  const { actor, employeeId, now } = args;
  const [before] = await tx.select(EMPLOYEE_COLUMNS).from(employee).where(eq(employee.id, employeeId)).for("update").limit(1);
  if (!before) throw new UserError("직원을 찾을 수 없습니다.");
  if (before.status !== "resigned") throw new UserError("퇴사 처리된 직원이 아닙니다.");
  const [after] = await tx
    .update(employee)
    .set({ status: "active", resignedOn: null, updatedAt: now })
    .where(eq(employee.id, employeeId))
    .returning(EMPLOYEE_COLUMNS);
  const [account] = await tx.select({ isActive: appUser.isActive }).from(appUser).where(eq(appUser.employeeId, employeeId)).limit(1);
  await writeAudit(tx, { actor, action: "reinstate", entityTable: "employee", entityId: employeeId, before, after });
  return { hasInactiveAccount: account !== undefined && !account.isActive };
}

/** 현장 작업자의 패드 PIN(숫자 4자리) 설정. 잠금도 함께 푼다. */
export async function setEmployeePin(tx: Tx, args: { actor: Actor; employeeId: number; pin: string; now: Date }): Promise<void> {
  const { actor, employeeId, pin, now } = args;
  if (!/^\d{4}$/.test(pin)) throw new UserError("PIN은 숫자 4자리여야 합니다.");
  const [target] = await tx
    .select({ id: employee.id, status: employee.status, isFieldWorker: employee.isFieldWorker })
    .from(employee)
    .where(eq(employee.id, employeeId))
    .for("update")
    .limit(1);
  if (!target) throw new UserError("직원을 찾을 수 없습니다.");
  if (target.status === "resigned") throw new UserError("퇴사한 직원의 PIN은 설정할 수 없습니다.");
  if (!target.isFieldWorker) throw new UserError("현장 작업자로 지정된 직원만 PIN을 쓸 수 있습니다.");
  await tx
    .update(employee)
    .set({ pinHash: await hashSecret(pin), pinFailedCount: 0, pinLockedUntil: null, updatedAt: now })
    .where(eq(employee.id, employeeId));
  await writeAudit(tx, { actor, action: "pin", entityTable: "employee", entityId: employeeId });
}

// ───────────────────────── 계정 ─────────────────────────

/** 헷갈리는 글자(0·O, 1·l·I)를 뺀 문자표 */
const PASSWORD_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";

/** 초기 비밀번호(임시). 발급·재설정 직후 화면에 한 번만 보여 주고, 첫 로그인 때 바꾸게 한다. */
export function generateInitialPassword(length = 12): string {
  let out = "";
  for (let i = 0; i < length; i++) out += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  return out;
}

export const CEO_GRANT_MESSAGE = "대표 역할은 대표만 부여할 수 있습니다.";
export const CEO_ACCOUNT_MESSAGE = "대표 계정의 역할·사용 여부 변경과 퇴사 처리는 대표만 할 수 있습니다.";
export const CEO_INACTIVE_RESET_MESSAGE = "사용 중지된 대표 계정의 비밀번호는 대표만 재설정할 수 있습니다.";

/**
 * 대표 역할의 부여(계정 발급·역할 변경)는 대표만 한다(M14). 대표는 급여를 보므로, 시스템 관리자가 다른 계정을 대표로 올려
 * 급여를 보는 길을 막는다. 행위자의 역할은 인자를 믿지 않고 DB 에서 읽는다(`position-service`의 부서장 역할 변경도 이 길을 탄다).
 *
 * 같은 이유로 **대표 계정을 바꾸는 일**(역할 강등·사용 중지·다시 사용·퇴사 처리)과 **사용 중지된 대표 계정의 비밀번호 재설정**도
 * 대표만 한다. 시스템 관리자가 대표 계정을 잠깐 끄고(알림을 받을 사용 중인 대표가 없어진다) 재설정한 뒤 다시 켜서 대표로 로그인하는
 * 길, 대표를 강등해 대표가 한 명도 없게 만드는 길을 막는다. 사용 중인 대표 계정의 재설정은 막지 않는다(대표가 잠겼을 때의
 * 유일한 복구 길 — 대신 대표 계정들과 그 계정에 알림이 간다).
 */
async function assertCanGrantCeo(tx: Tx, actor: Actor, message: string = CEO_GRANT_MESSAGE): Promise<void> {
  const [row] = await tx.select({ role: appUser.role, isActive: appUser.isActive }).from(appUser).where(eq(appUser.id, actor.id)).limit(1);
  if (!row || row.role !== "ceo" || !row.isActive) throw new ForbiddenError(message);
}

function assertPasswordLength(password: string): void {
  if (password.length < PASSWORD_MIN_LENGTH) throw new UserError(`비밀번호는 ${PASSWORD_MIN_LENGTH}자 이상이어야 합니다.`);
}

/** 직원에게 로그인 계정을 발급한다. 로그인 ID 는 사번이다. */
export async function issueAccount(
  tx: Tx,
  args: { actor: Actor; employeeId: number; role: AccountRole; isAdmin: boolean; password: string; now: Date },
): Promise<{ userId: number; loginId: string; slipViewHeld: boolean }> {
  const { actor, employeeId, role, isAdmin, password, now } = args;
  assertPasswordLength(password);
  if (role === "ceo") await assertCanGrantCeo(tx, actor);
  const [target] = await tx
    .select({ id: employee.id, employeeNo: employee.employeeNo, status: employee.status })
    .from(employee)
    .where(eq(employee.id, employeeId))
    .for("update")
    .limit(1);
  if (!target) throw new UserError("직원을 찾을 수 없습니다.");
  if (target.status === "resigned") throw new UserError("퇴사한 직원에게는 계정을 발급할 수 없습니다.");

  const existing = await tx.select({ id: appUser.id }).from(appUser).where(eq(appUser.employeeId, employeeId)).limit(1);
  if (existing.length > 0) throw new UserError("이미 계정이 있는 직원입니다.");
  const taken = await tx.select({ id: appUser.id }).from(appUser).where(eq(appUser.loginId, target.employeeNo)).limit(1);
  if (taken.length > 0) throw new UserError(`로그인 ID ${target.employeeNo}는 다른 계정이 쓰고 있습니다.`);

  const [created] = await tx
    .insert(appUser)
    .values({
      loginId: target.employeeNo,
      employeeId,
      passwordHash: await hashSecret(password),
      role,
      isAdmin,
      isActive: true,
      mustChangePassword: true,
      createdAt: now,
      updatedAt: now,
    })
    .returning(ACCOUNT_COLUMNS);
  await writeAudit(tx, { actor, action: "create", entityTable: "app_user", entityId: created.id, after: created });
  // 급여(M14): 첫 비밀번호를 발급한 사람이 안다. 대표가 발급한 것이 아니면 이 계정의 "내 명세" 열람을 대표가 허용할 때까지 보류한다
  const { held } = await holdSlipViewForForeignCredential(tx, { actor, target: created, cause: "issue", now });
  return { userId: created.id, loginId: created.loginId, slipViewHeld: held };
}

/** 계정의 역할·관리자 여부·사용 여부 변경. 바뀌면 그 계정의 세션을 모두 지운다. */
export async function updateAccount(tx: Tx, args: { actor: Actor; input: UpdateAccountInput; now: Date }): Promise<void> {
  const { actor, input, now } = args;
  const [before] = await tx.select(ACCOUNT_COLUMNS).from(appUser).where(eq(appUser.id, input.userId)).for("update").limit(1);
  if (!before) throw new UserError("계정을 찾을 수 없습니다.");
  if (before.role === "floor" || before.employeeId === null) throw new UserError("현장 단말 계정은 여기서 바꿀 수 없습니다.");

  const changed = before.role !== input.role || before.isAdmin !== input.isAdmin || before.isActive !== input.isActive;
  if (!changed) return;
  if (before.id === actor.id) throw new UserError("본인 계정의 역할과 사용 여부는 바꿀 수 없습니다.");
  if (input.role === "ceo" && before.role !== "ceo") await assertCanGrantCeo(tx, actor);
  if (before.role === "ceo") await assertCanGrantCeo(tx, actor, CEO_ACCOUNT_MESSAGE);
  if (holdsUserManage(before) && !holdsUserManage(input)) await assertAnotherUserManagerRemains(tx, before.id);
  if (input.isActive && !before.isActive) {
    const [owner] = await tx.select({ status: employee.status }).from(employee).where(eq(employee.id, before.employeeId)).limit(1);
    if (owner?.status === "resigned") throw new UserError("퇴사한 직원의 계정은 다시 사용할 수 없습니다.");
  }
  const [after] = await tx
    .update(appUser)
    .set({
      role: input.role,
      isAdmin: input.isAdmin,
      isActive: input.isActive,
      // 다시 사용할 때는 이전 잠금을 풀어 준다.
      ...(input.isActive && !before.isActive ? { failedLoginCount: 0, lockedUntil: null } : {}),
      updatedAt: now,
    })
    .where(eq(appUser.id, before.id))
    .returning(ACCOUNT_COLUMNS);
  await deleteUserSessions(tx, before.id);
  await writeAudit(tx, { actor, action: "update", entityTable: "app_user", entityId: before.id, before, after });
}

/** 비밀번호를 임시 값으로 재설정한다. 다음 로그인 때 변경을 강제하고 기존 세션은 모두 지운다. */
export async function resetPassword(
  tx: Tx,
  args: { actor: Actor; userId: number; password: string; now: Date },
): Promise<{ loginId: string; payrollOfficerRevoked: boolean; slipViewHeld: boolean }> {
  const { actor, userId, password, now } = args;
  assertPasswordLength(password);
  const [target] = await tx.select(ACCOUNT_COLUMNS).from(appUser).where(eq(appUser.id, userId)).for("update").limit(1);
  if (!target) throw new UserError("계정을 찾을 수 없습니다.");
  if (target.role === "floor" || target.employeeId === null) throw new UserError("현장 단말 계정은 여기서 바꿀 수 없습니다.");
  if (target.id === actor.id) throw new UserError("본인 비밀번호는 설정 화면에서 바꿔 주세요.");
  if (target.role === "ceo" && !target.isActive) await assertCanGrantCeo(tx, actor, CEO_INACTIVE_RESET_MESSAGE);
  await tx
    .update(appUser)
    .set({
      passwordHash: await hashSecret(password),
      mustChangePassword: true,
      failedLoginCount: 0,
      lockedUntil: null,
      updatedAt: now,
    })
    .where(eq(appUser.id, userId));
  await deleteUserSessions(tx, userId);
  await writeAudit(tx, {
    actor,
    action: "password_reset",
    entityTable: "app_user",
    entityId: userId,
    before: target,
    after: { ...target, mustChangePassword: true },
  });
  // 급여(M14): 담당자 계정이면 지정을 풀고, 대표 계정이면 대표에게 알린다(임시 비밀번호를 아는 사람이 급여를 보는 길)
  const { revoked, held } = await afterPasswordResetByOther(tx, { actor, target, now });
  return { loginId: target.loginId, payrollOfficerRevoked: revoked, slipViewHeld: held };
}
