import { desc, eq } from "drizzle-orm";
import { department, manual, manualVersion, position, positionDuty } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { assertCanForDepartment, type AuthUser } from "@/lib/authz";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import type { ManualInput, PositionDutyInput } from "./validators";

/**
 * 업무분장 항목·매뉴얼의 쓰기 로직(M2). 둘 다 사람이 아니라 직무(또는 부서)에 붙으므로 담당자가 바뀌어도 행은 그대로다.
 * - 삭제는 없다. 업무분장 항목은 사용 중지, 매뉴얼은 보관(is_active=false)으로 남긴다.
 * - 매뉴얼 본문은 manual_version 에 쌓기만 한다(개정 = 새 version_no). 지난 버전은 고치거나 지우지 않는다.
 * - 부서장은 자기 부서 것만(assertCanForDepartment). 대표·시스템 관리자는 전 부서.
 */
export type WorkActor = AuthUser & { departmentId: number | null; employeeId: number | null; actingEmployeeId?: number | null };

async function departmentOfPosition(tx: Tx, positionId: number): Promise<number> {
  const [row] = await tx.select({ departmentId: position.departmentId }).from(position).where(eq(position.id, positionId)).limit(1);
  if (!row) throw new UserError("직무를 찾을 수 없습니다.");
  return row.departmentId;
}

// ───────────────────────── 업무분장 ─────────────────────────

export async function savePositionDuty(tx: Tx, args: { actor: WorkActor; input: PositionDutyInput; now: Date }): Promise<number> {
  const { actor, input, now } = args;
  if (input.id === undefined) {
    assertCanForDepartment(actor, "duty.edit", await departmentOfPosition(tx, input.positionId));
    const [created] = await tx
      .insert(positionDuty)
      .values({
        positionId: input.positionId,
        title: input.title,
        description: input.description,
        sortOrder: input.sortOrder,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await writeAudit(tx, { actor, action: "create", entityTable: "position_duty", entityId: created.id, after: created });
    return created.id;
  }
  const [before] = await tx.select().from(positionDuty).where(eq(positionDuty.id, input.id)).for("update").limit(1);
  if (!before) throw new UserError("업무분장 항목을 찾을 수 없습니다.");
  // 항목을 다른 직무로 옮기지 않는다(직무는 원래 행의 것을 쓴다).
  assertCanForDepartment(actor, "duty.edit", await departmentOfPosition(tx, before.positionId));
  const [after] = await tx
    .update(positionDuty)
    .set({ title: input.title, description: input.description, sortOrder: input.sortOrder, updatedAt: now })
    .where(eq(positionDuty.id, before.id))
    .returning();
  await writeAudit(tx, { actor, action: "update", entityTable: "position_duty", entityId: after.id, before, after });
  return after.id;
}

export async function setPositionDutyActive(tx: Tx, args: { actor: WorkActor; id: number; isActive: boolean; now: Date }): Promise<void> {
  const { actor, id, isActive, now } = args;
  const [before] = await tx.select().from(positionDuty).where(eq(positionDuty.id, id)).for("update").limit(1);
  if (!before) throw new UserError("업무분장 항목을 찾을 수 없습니다.");
  assertCanForDepartment(actor, "duty.edit", await departmentOfPosition(tx, before.positionId));
  if (before.isActive === isActive) return;
  const [after] = await tx.update(positionDuty).set({ isActive, updatedAt: now }).where(eq(positionDuty.id, id)).returning();
  await writeAudit(tx, { actor, action: "status", entityTable: "position_duty", entityId: id, before, after });
}

// ───────────────────────── 매뉴얼 ─────────────────────────

async function departmentOfManual(tx: Tx, row: { positionId: number | null; departmentId: number | null }): Promise<number> {
  if (row.departmentId !== null) return row.departmentId;
  if (row.positionId !== null) return departmentOfPosition(tx, row.positionId);
  throw new UserError("매뉴얼이 붙은 직무·부서를 찾을 수 없습니다.");
}

/**
 * 매뉴얼 작성·개정.
 * - 새로 만들면 버전 1 이 함께 생긴다.
 * - 고칠 때 내용이 현재 버전과 다르면 새 버전을 쌓는다. 제목·분류만 바꾸면 버전은 늘지 않는다.
 */
export async function saveManual(
  tx: Tx,
  args: { actor: WorkActor; input: ManualInput; now: Date },
): Promise<{ manualId: number; versionNo: number; versionAdded: boolean }> {
  const { actor, input, now } = args;
  const author = { authoredByEmployeeId: actor.employeeId, createdBy: actor.id, createdAt: now };

  if (input.id === undefined) {
    const owner = { positionId: input.positionId ?? null, departmentId: input.departmentId ?? null };
    if ((owner.positionId === null) === (owner.departmentId === null)) {
      throw new UserError("매뉴얼을 붙일 직무 또는 부서가 올바르지 않습니다.");
    }
    if (owner.departmentId !== null) {
      const [dept] = await tx.select({ id: department.id }).from(department).where(eq(department.id, owner.departmentId)).limit(1);
      if (!dept) throw new UserError("부서를 찾을 수 없습니다.");
    }
    assertCanForDepartment(actor, "manual.edit", await departmentOfManual(tx, owner));
    const [created] = await tx
      .insert(manual)
      .values({ ...owner, title: input.title, category: input.category, createdAt: now, updatedAt: now })
      .returning();
    await tx.insert(manualVersion).values({ manualId: created.id, versionNo: 1, content: input.content, changeNote: input.changeNote, ...author });
    await writeAudit(tx, { actor, action: "create", entityTable: "manual", entityId: created.id, after: { ...created, versionNo: 1 } });
    return { manualId: created.id, versionNo: 1, versionAdded: true };
  }

  // 매뉴얼 행 잠금으로 같은 매뉴얼의 개정을 직렬화한다(버전 번호가 겹치지 않게).
  const [before] = await tx.select().from(manual).where(eq(manual.id, input.id)).for("update").limit(1);
  if (!before) throw new UserError("매뉴얼을 찾을 수 없습니다.");
  assertCanForDepartment(actor, "manual.edit", await departmentOfManual(tx, before));
  const [latest] = await tx
    .select({ versionNo: manualVersion.versionNo, content: manualVersion.content })
    .from(manualVersion)
    .where(eq(manualVersion.manualId, before.id))
    .orderBy(desc(manualVersion.versionNo))
    .limit(1);
  const currentNo = latest?.versionNo ?? 0;
  const contentChanged = latest === undefined || latest.content !== input.content;
  const metaChanged = before.title !== input.title || before.category !== input.category;
  if (!contentChanged && !metaChanged) return { manualId: before.id, versionNo: currentNo, versionAdded: false };

  const [after] = await tx
    .update(manual)
    .set({ title: input.title, category: input.category, updatedAt: now })
    .where(eq(manual.id, before.id))
    .returning();
  const versionNo = contentChanged ? currentNo + 1 : currentNo;
  if (contentChanged) {
    await tx.insert(manualVersion).values({ manualId: before.id, versionNo, content: input.content, changeNote: input.changeNote, ...author });
  }
  await writeAudit(tx, {
    actor,
    action: contentChanged ? "revise" : "update",
    entityTable: "manual",
    entityId: before.id,
    before: { ...before, versionNo: currentNo },
    after: { ...after, versionNo },
    reason: contentChanged ? input.changeNote : null,
  });
  return { manualId: before.id, versionNo, versionAdded: contentChanged };
}

/** 매뉴얼 보관 / 다시 사용. 보관해도 버전 이력은 남는다. */
export async function setManualActive(tx: Tx, args: { actor: WorkActor; id: number; isActive: boolean; now: Date }): Promise<void> {
  const { actor, id, isActive, now } = args;
  const [before] = await tx.select().from(manual).where(eq(manual.id, id)).for("update").limit(1);
  if (!before) throw new UserError("매뉴얼을 찾을 수 없습니다.");
  assertCanForDepartment(actor, "manual.edit", await departmentOfManual(tx, before));
  if (before.isActive === isActive) return;
  const [after] = await tx.update(manual).set({ isActive, updatedAt: now }).where(eq(manual.id, id)).returning();
  await writeAudit(tx, { actor, action: "status", entityTable: "manual", entityId: id, before, after });
}
