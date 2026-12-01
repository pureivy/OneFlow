import { and, asc, eq, isNotNull } from "drizzle-orm";
import { appUser, department, employee } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { verifySecret } from "@/lib/auth-core";
import { can, type Action } from "@/lib/authz";
import type { DbOrTx, Tx } from "@/lib/db";
import { FLOOR_PIN_LOCK_MINUTES, FLOOR_PIN_MAX_FAILURES } from "./floor-auth-validators";

/**
 * 승인자 PIN 확인(M8 패드 폐기 승인에서 쓴다. Next 와 무관, 통합 테스트 대상).
 *
 * 패드에서 작업자가 한 일을 "권한 있는 다른 직원"이 그 자리에서 PIN 으로 승인할 때 쓴다.
 * - 작업자 선택(`selectFloorWorker`)과 달리 세션의 작업자를 바꾸지 않는다. 확인만 하고 결과를 돌려준다.
 * - 승인자 = 재직 중이고 PIN 이 등록된 직원이며, 그 직원의 **사용 중인 로그인 계정**이 `permission` 을 가진 사람.
 *   PIN 은 "현장 작업자"로 지정된 직원만 가질 수 있으므로(`setEmployeePin`), 승인할 부서장은 /master 에서
 *   현장 작업자로 지정하고 PIN 을 설정해 둔다.
 * - PIN 실패 횟수·잠금은 작업자 PIN 과 같은 칸·같은 규칙이다(5회 실패 시 5분 잠금).
 *   실패 횟수를 남겨야 하므로 PIN 이 틀려도 던지지 않고 결과를 돌려준다(호출한 트랜잭션이 커밋돼야 한다).
 * - 시각은 업무 시계가 아니라 실제 시각(systemNow)을 받는다(로그인 잠금과 같은 규칙).
 */

/** 어떤 PIN 과도 일치하지 않는 가짜 해시. 대상이 아닌 직원으로 시도해도 응답 시간이 비슷하게 한다. */
const DUMMY_HASH = `scrypt$16384$8$1$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(64).toString("base64")}`;

export type Approver = { employeeId: number; userId: number; name: string };

export type VerifyApproverResult =
  | { ok: true; approver: Approver }
  | { ok: false; reason: "invalid"; remainingAttempts: number | null }
  | { ok: false; reason: "locked"; lockedUntil: Date }
  /** PIN 은 맞지만 그 직원의 계정에 권한이 없다(계정 없음·사용 중지 포함) */
  | { ok: false; reason: "not_allowed" };

async function loadAccount(db: DbOrTx, employeeId: number) {
  const [row] = await db
    .select({ userId: appUser.id, role: appUser.role, isAdmin: appUser.isAdmin, departmentFunction: department.function })
    .from(appUser)
    .innerJoin(employee, eq(employee.id, appUser.employeeId))
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(and(eq(appUser.employeeId, employeeId), eq(appUser.isActive, true)))
    .orderBy(asc(appUser.id))
    .limit(1);
  return row ?? null;
}

/** 승인자 타일 목록: 재직 중이고 PIN 이 있으며 계정이 `permission` 을 가진 직원(`excludeEmployeeId` = 지금 등록하는 작업자는 뺀다). 해시·잠금 상태는 내보내지 않는다. */
export async function listApprovers(db: DbOrTx, permission: Action, options: { excludeEmployeeId?: number | null } = {}): Promise<{ id: number; name: string }[]> {
  const rows = await db
    .select({ id: employee.id, name: employee.name, userId: appUser.id, role: appUser.role, isAdmin: appUser.isAdmin, departmentFunction: department.function })
    .from(employee)
    .innerJoin(appUser, and(eq(appUser.employeeId, employee.id), eq(appUser.isActive, true)))
    .leftJoin(department, eq(department.id, employee.departmentId))
    .where(and(eq(employee.status, "active"), isNotNull(employee.pinHash)))
    .orderBy(asc(employee.name), asc(employee.id));
  const out: { id: number; name: string }[] = [];
  for (const r of rows) {
    if (out.some((o) => o.id === r.id)) continue;
    // 등록하는 작업자 본인은 자기 일을 승인할 수 없다(두 사람 확인).
    if (options.excludeEmployeeId != null && r.id === options.excludeEmployeeId) continue;
    if (can({ id: r.userId, role: r.role, isAdmin: r.isAdmin, departmentFunction: r.departmentFunction ?? null }, permission)) out.push({ id: r.id, name: r.name });
  }
  return out;
}

export async function verifyApproverPin(
  tx: Tx,
  input: { actor: { id: number; actingEmployeeId?: number | null }; employeeId: number; pin: string; permission: Action; now: Date },
): Promise<VerifyApproverResult> {
  const [target] = await tx
    .select({
      id: employee.id,
      name: employee.name,
      status: employee.status,
      pinHash: employee.pinHash,
      pinFailedCount: employee.pinFailedCount,
      pinLockedUntil: employee.pinLockedUntil,
    })
    .from(employee)
    .where(eq(employee.id, input.employeeId))
    .for("update")
    .limit(1);

  if (!target || target.status !== "active" || !target.pinHash) {
    await verifySecret(input.pin, DUMMY_HASH);
    return { ok: false, reason: "invalid", remainingAttempts: null };
  }
  if (target.pinLockedUntil && target.pinLockedUntil.getTime() > input.now.getTime()) {
    return { ok: false, reason: "locked", lockedUntil: target.pinLockedUntil };
  }

  if (!(await verifySecret(input.pin, target.pinHash))) {
    const failures = target.pinFailedCount + 1;
    if (failures >= FLOOR_PIN_MAX_FAILURES) {
      const lockedUntil = new Date(input.now.getTime() + FLOOR_PIN_LOCK_MINUTES * 60_000);
      await tx.update(employee).set({ pinFailedCount: 0, pinLockedUntil: lockedUntil }).where(eq(employee.id, target.id));
      await writeAudit(tx, { actor: input.actor, action: "pin_lock", entityTable: "employee", entityId: target.id, after: { pinLockedUntil: lockedUntil } });
      return { ok: false, reason: "locked", lockedUntil };
    }
    await tx.update(employee).set({ pinFailedCount: failures, pinLockedUntil: null }).where(eq(employee.id, target.id));
    return { ok: false, reason: "invalid", remainingAttempts: FLOOR_PIN_MAX_FAILURES - failures };
  }

  await tx.update(employee).set({ pinFailedCount: 0, pinLockedUntil: null }).where(eq(employee.id, target.id));
  const account = await loadAccount(tx, target.id);
  if (!account || !can({ id: account.userId, role: account.role, isAdmin: account.isAdmin, departmentFunction: account.departmentFunction ?? null }, input.permission)) {
    return { ok: false, reason: "not_allowed" };
  }
  return { ok: true, approver: { employeeId: target.id, userId: account.userId, name: target.name } };
}
