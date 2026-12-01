import { and, asc, eq, gt, isNotNull } from "drizzle-orm";
import { employee, session, type Role } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { verifySecret } from "@/lib/auth-core";
import { ForbiddenError } from "@/lib/authz";
import type { DbOrTx, Tx } from "@/lib/db";
import {
  FLOOR_IDLE_MINUTES,
  FLOOR_PIN_LOCK_MINUTES,
  FLOOR_PIN_MAX_FAILURES,
} from "./floor-auth-validators";

/**
 * 현장 패드의 작업자 서브세션(Next 와 무관, 통합 테스트 대상).
 *
 * - 단말 계정(role=floor)의 세션 행에 `acting_employee_id` 를 적어 "지금 이 패드를 쓰는 작업자"를 서버가 기억한다.
 * - `acting_started_at` 은 "마지막으로 확인된 조작 시각"으로 쓴다(PIN 확인 때와 조작이 있을 때마다 갱신).
 *   만료 시각 = acting_started_at + FLOOR_IDLE_MINUTES. 지나면 작업자만 잠기고 단말 세션은 그대로다.
 * - 시각은 업무 시계가 아니라 실제 시각(systemNow)을 인자로 받는다(로그인 잠금과 같은 규칙).
 */

/** 어떤 PIN 과도 일치하지 않는 가짜 해시. 대상이 아닌 직원으로 시도해도 응답 시간이 비슷하게 한다. */
const DUMMY_HASH = `scrypt$16384$8$1$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(64).toString("base64")}`;

const IDLE_MS = FLOOR_IDLE_MINUTES * 60_000;

export type FloorWorker = {
  employeeId: number;
  name: string;
  /** 이 시각까지 조작이 없으면 작업자가 잠긴다 */
  expiresAt: Date;
};

export type FloorWorkerTile = { id: number; name: string };

/** 작업자 타일 목록: 재직 중이고 PIN 이 등록된 현장 작업자. 해시·잠금 상태는 내보내지 않는다. */
export async function listFloorWorkers(db: DbOrTx): Promise<FloorWorkerTile[]> {
  return db
    .select({ id: employee.id, name: employee.name })
    .from(employee)
    .where(and(eq(employee.isFieldWorker, true), eq(employee.status, "active"), isNotNull(employee.pinHash)))
    .orderBy(asc(employee.name), asc(employee.id));
}

/** 이 세션에서 PIN 으로 확인된, 아직 잠기지 않은 작업자. 없거나 만료됐거나 더는 현장 작업자가 아니면 null. */
export async function getActiveFloorWorker(db: DbOrTx, sessionId: number, now: Date): Promise<FloorWorker | null> {
  const rows = await db
    .select({ employeeId: employee.id, name: employee.name, lastActiveAt: session.actingStartedAt })
    .from(session)
    .innerJoin(employee, eq(session.actingEmployeeId, employee.id))
    .where(and(eq(session.id, sessionId), eq(employee.status, "active"), eq(employee.isFieldWorker, true)))
    .limit(1);
  const row = rows[0];
  if (!row?.lastActiveAt) return null;
  const expiresAt = new Date(row.lastActiveAt.getTime() + IDLE_MS);
  if (expiresAt.getTime() <= now.getTime()) return null;
  return { employeeId: row.employeeId, name: row.name, expiresAt };
}

export type SelectFloorWorkerResult =
  | { ok: true; worker: FloorWorker }
  | { ok: false; reason: "invalid"; remainingAttempts: number | null }
  | { ok: false; reason: "locked"; lockedUntil: Date };

/**
 * 작업자 타일 + PIN 으로 이 단말 세션의 작업자를 정한다.
 * 실패 횟수를 남겨야 하므로 PIN 이 틀려도 던지지 않고 결과를 돌려준다(트랜잭션 커밋).
 * 현장 단말 계정의 세션이 아니면 ForbiddenError.
 */
export async function selectFloorWorker(
  tx: Tx,
  input: { actor: { id: number; role: Role; sessionId: number }; employeeId: number; pin: string; now: Date },
): Promise<SelectFloorWorkerResult> {
  if (input.actor.role !== "floor") throw new ForbiddenError();

  const rows = await tx
    .select({
      id: employee.id,
      name: employee.name,
      status: employee.status,
      isFieldWorker: employee.isFieldWorker,
      pinHash: employee.pinHash,
      pinFailedCount: employee.pinFailedCount,
      pinLockedUntil: employee.pinLockedUntil,
    })
    .from(employee)
    .where(eq(employee.id, input.employeeId))
    .for("update")
    .limit(1);
  const target = rows[0];

  if (!target || !target.isFieldWorker || target.status !== "active" || !target.pinHash) {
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
      await writeAudit(tx, {
        actor: { id: input.actor.id },
        action: "pin_lock",
        entityTable: "employee",
        entityId: target.id,
        after: { pinLockedUntil: lockedUntil },
      });
      return { ok: false, reason: "locked", lockedUntil };
    }
    await tx.update(employee).set({ pinFailedCount: failures, pinLockedUntil: null }).where(eq(employee.id, target.id));
    return { ok: false, reason: "invalid", remainingAttempts: FLOOR_PIN_MAX_FAILURES - failures };
  }

  await tx.update(employee).set({ pinFailedCount: 0, pinLockedUntil: null }).where(eq(employee.id, target.id));
  const updated = await tx
    .update(session)
    .set({ actingEmployeeId: target.id, actingStartedAt: input.now })
    .where(and(eq(session.id, input.actor.sessionId), eq(session.userId, input.actor.id)))
    .returning({ id: session.id });
  if (updated.length === 0) throw new ForbiddenError();
  await writeAudit(tx, {
    actor: { id: input.actor.id, actingEmployeeId: target.id },
    action: "floor_worker_select",
    entityTable: "employee",
    entityId: target.id,
  });
  return { ok: true, worker: { employeeId: target.id, name: target.name, expiresAt: new Date(input.now.getTime() + IDLE_MS) } };
}

/**
 * 조작이 있었음을 기록해 만료를 뒤로 민다. 이미 만료됐거나 작업자가 없으면 아무것도 바꾸지 않고 false.
 * (만료된 서브세션은 PIN 을 다시 넣어야만 살아난다.)
 */
export async function touchFloorWorker(db: DbOrTx, input: { sessionId: number; now: Date }): Promise<boolean> {
  const updated = await db
    .update(session)
    .set({ actingStartedAt: input.now })
    .where(
      and(
        eq(session.id, input.sessionId),
        isNotNull(session.actingEmployeeId),
        gt(session.actingStartedAt, new Date(input.now.getTime() - IDLE_MS)),
      ),
    )
    .returning({ id: session.id });
  return updated.length > 0;
}

/** 작업자만 잠근다(단말 세션은 유지). 작업자 전환도 이것으로 시작한다. */
export async function lockFloorWorker(db: DbOrTx, input: { sessionId: number }): Promise<void> {
  await db.update(session).set({ actingEmployeeId: null, actingStartedAt: null }).where(eq(session.id, input.sessionId));
}
