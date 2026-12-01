import { and, asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  appUser,
  auditLog,
  department,
  employee,
  manual,
  manualVersion,
  position,
  positionAssignment,
  positionDuty,
  session,
  task,
  type DepartmentFunction,
  type Role,
} from "@/db/schema";
import { createSession, getSessionUser } from "@/lib/auth-core";
import { ForbiddenError } from "@/lib/authz";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import {
  getOrgChart,
  getPositionDetail,
  listCurrentPositionsByEmployee,
  listPendingAcknowledgements,
  listResponsiblePositions,
  resolveResponsible,
} from "@/modules/org/position-queries";
import {
  acknowledgeHandover,
  assignPosition,
  cancelHandoverDraft,
  confirmHandover,
  periodsOverlap,
  saveHandoverDraft,
  savePosition,
  setPositionActive,
  type DutyActor,
} from "@/modules/org/position-service";
import { confirmHandoverSchema, positionSchema } from "@/modules/org/position-validators";
import { reinstateEmployee, resignEmployee, updateAccount } from "@/modules/org/service";
import {
  countDutiesAndManuals,
  getEmployeeDuties,
  getManualDetail,
  listDepartmentManuals,
  listEmployeeDuties,
  listPositionDuties,
  listPositionManuals,
} from "@/modules/work/queries";
import { saveManual, savePositionDuty, setManualActive, setPositionDutyActive } from "@/modules/work/service";
import { manualSchema, positionDutySchema } from "@/modules/work/validators";
import { createTestUser, resetData, testDb, testPasswordHash } from "../helpers/db";
import { holdLock, waitForLockWaiters } from "../helpers/locks";

/**
 * M2 조직·직무: 담당자 배정·인수인계·퇴사 처리·책임 승계·업무분장·매뉴얼(service 와 조회 함수).
 * 날짜는 인자로 넘긴다(오늘 = 2026-12-01).
 */
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T00:00:00Z");

function tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return testDb().transaction(fn);
}

async function expectError(promise: Promise<unknown>, type: typeof UserError | typeof ForbiddenError, message: string | RegExp): Promise<void> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error, `${type.name} 가 나야 합니다`).toBeInstanceOf(type);
  expect((error as Error).message).toMatch(message);
}

type Person = { actor: DutyActor; userId: number; employeeId: number; departmentId: number | null };

/** 새 부서 + 직원 + 계정 */
async function person(role: Role, fn: DepartmentFunction | null, isAdmin = false): Promise<Person> {
  const created = await createTestUser({ role, departmentFunction: fn, isAdmin });
  return {
    userId: created.userId,
    employeeId: created.employeeId!,
    departmentId: created.departmentId,
    actor: {
      id: created.userId,
      role,
      isAdmin,
      departmentFunction: fn,
      departmentId: created.departmentId,
      employeeId: created.employeeId,
    },
  };
}

let memberSeq = 0;
/** 이미 있는 부서에 직원을 더한다. role 을 주면 계정도 만든다. */
async function member(departmentId: number | null, role: Role | null = "staff", fn: DepartmentFunction | null = "production"): Promise<Person> {
  const db = testDb();
  const no = `M${String(++memberSeq).padStart(4, "0")}-${Date.now() % 100000}`;
  const [e] = await db.insert(employee).values({ employeeNo: no, name: `[테스트] 구성원 ${no}`, departmentId }).returning({ id: employee.id });
  let userId = 0;
  if (role) {
    const [u] = await db
      .insert(appUser)
      .values({ loginId: no, employeeId: e.id, passwordHash: await testPasswordHash(), role, mustChangePassword: false })
      .returning({ id: appUser.id });
    userId = u.id;
  }
  return {
    userId,
    employeeId: e.id,
    departmentId,
    actor: { id: userId, role: role ?? "staff", isAdmin: false, departmentFunction: fn, departmentId, employeeId: e.id },
  };
}

let positionSeq = 0;
async function mkPosition(departmentId: number, options: { isHead?: boolean; holder?: number; startedOn?: string } = {}): Promise<number> {
  const db = testDb();
  const code = `TP-${++positionSeq}-${Date.now() % 100000}`;
  const [p] = await db
    .insert(position)
    .values({ code, departmentId, name: `[테스트] 직무 ${code}`, isHead: options.isHead ?? false })
    .returning({ id: position.id });
  if (options.holder !== undefined) {
    await db.insert(positionAssignment).values({ positionId: p.id, employeeId: options.holder, startedOn: options.startedOn ?? "2026-11-01" });
  }
  return p.id;
}

async function currentRow(positionId: number) {
  const [row] = await testDb()
    .select()
    .from(positionAssignment)
    .where(sql`${positionAssignment.positionId} = ${positionId} and ${positionAssignment.endedOn} is null and ${positionAssignment.assignmentRole} = 'primary'`);
  return row ?? null;
}

async function count(table: typeof positionDuty | typeof manual | typeof manualVersion | typeof position | typeof task): Promise<number> {
  const [row] = await testDb().select({ n: sql<number>`count(*)`.mapWith(Number) }).from(table);
  return row.n;
}

async function audits(entityTable: string, entityId: number) {
  return testDb()
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityTable, entityTable), eq(auditLog.entityId, String(entityId))))
    .orderBy(asc(auditLog.id));
}

let ceo: Person;
let head: Person;
let deptId: number;

beforeEach(async () => {
  await resetData();
  ceo = await person("ceo", null);
  head = await person("manager", "production");
  deptId = head.departmentId!;
});

describe("기간 겹침 판정(반열림 구간)", () => {
  it("끝나는 날과 시작하는 날이 같으면 겹치지 않고, 하루라도 걸치면 겹친다", () => {
    expect(periodsOverlap({ start: "2026-11-01", end: "2026-11-20" }, { start: "2026-11-20", end: null })).toBe(false);
    expect(periodsOverlap({ start: "2026-11-01", end: "2026-11-20" }, { start: "2026-11-19", end: null })).toBe(true);
    expect(periodsOverlap({ start: "2026-11-01", end: null }, { start: "2026-12-01", end: null })).toBe(true);
    // 같은 날 시작해 같은 날 끝난 길이 0 인 기간은 어느 것과도 겹치지 않는다.
    expect(periodsOverlap({ start: "2026-12-01", end: "2026-12-01" }, { start: "2026-12-01", end: null })).toBe(false);
  });
});

describe("담당자 변경(인수인계)", () => {
  it("확정하면 업무분장·매뉴얼 행 수는 그대로이고 새 담당자에게 조회되며, 새 담당자가 인수 확인을 한다", async () => {
    const before = await member(deptId);
    const after = await member(deptId);
    const positionId = await mkPosition(deptId, { holder: before.employeeId });
    await tx((t) => savePositionDuty(t, { actor: head.actor, input: positionDutySchema.parse({ positionId: String(positionId), title: "[테스트] 출고 서류 확인" }), now: NOW }));
    await tx((t) => savePositionDuty(t, { actor: head.actor, input: positionDutySchema.parse({ positionId: String(positionId), title: "[테스트] 냉동 창고 점검", sortOrder: "2" }), now: NOW }));
    const { manualId } = await tx((t) =>
      saveManual(t, { actor: head.actor, input: manualSchema.parse({ positionId: String(positionId), title: "[테스트] 출고 매뉴얼", content: "1판 본문" }), now: NOW }),
    );
    await tx((t) =>
      saveManual(t, { actor: head.actor, input: manualSchema.parse({ id: String(manualId), title: "[테스트] 출고 매뉴얼", content: "2판 본문", changeNote: "절차 추가" }), now: NOW }),
    );
    // 업무 이력: 끝낸 업무 1건과 남은 업무 1건. 업무는 사람이 아니라 직무에 붙는다.
    await testDb().insert(task).values([
      { positionId, title: "[테스트] 끝낸 업무", dueOn: "2026-11-28", status: "done", doneAt: new Date("2026-11-28T03:00:00Z"), doneByEmployeeId: before.employeeId, createdBy: before.userId },
      { positionId, title: "[테스트] 남은 업무", dueOn: TODAY, createdBy: before.userId },
    ]);
    const taskRows = () => testDb().select().from(task).orderBy(asc(task.id));
    const tasksBefore = await taskRows();
    const counts = { duties: await count(positionDuty), manuals: await count(manual), versions: await count(manualVersion), tasks: await count(task) };
    expect(counts).toEqual({ duties: 2, manuals: 1, versions: 2, tasks: 2 });

    // 바꾸기 전: 전임자에게만 보인다.
    expect((await getEmployeeDuties(before.employeeId))?.positions.map((p) => p.positionId)).toEqual([positionId]);
    expect((await getEmployeeDuties(after.employeeId))?.positions).toEqual([]);

    const old = await currentRow(positionId);
    const result = await tx((t) =>
      confirmHandover(t, {
        actor: head.actor,
        canManageUsers: false,
        positionId,
        assignmentId: old!.id,
        toEmployeeId: after.employeeId,
        note: "거래처별 출고 요일은 매뉴얼 3쪽",
        today: TODAY,
        now: NOW,
      }),
    );
    expect(result.newAssignmentId).not.toBeNull();

    // 행 수 불변: 업무분장·매뉴얼·버전·업무 이력은 직무에 붙어 있다.
    expect({ duties: await count(positionDuty), manuals: await count(manual), versions: await count(manualVersion), tasks: await count(task) }).toEqual(counts);
    // 업무 행은 한 글자도 바뀌지 않는다(직무·완료자·완료 시각 그대로). 남은 업무는 새 담당자의 직무에 그대로 있다.
    expect(await taskRows()).toEqual(tasksBefore);
    expect((await taskRows()).map((t) => t.positionId)).toEqual([positionId, positionId]);

    // 새 담당자에게 조회되고 전임자에게서는 빠진다.
    const mine = await getEmployeeDuties(after.employeeId);
    expect(mine?.positions).toHaveLength(1);
    expect(mine?.positions[0]).toMatchObject({ positionId, assignmentRole: "primary", startedOn: TODAY });
    expect(mine?.positions[0].duties.map((d) => d.title)).toEqual(["[테스트] 출고 서류 확인", "[테스트] 냉동 창고 점검"]);
    expect(mine?.positions[0].manuals).toEqual([{ id: manualId, title: "[테스트] 출고 매뉴얼", versionNo: 2 }]);
    expect((await getEmployeeDuties(before.employeeId))?.positions).toEqual([]);

    // 이력: 전임자 행이 오늘로 닫히고 메모·후임이 남는다. 새 행은 오늘 시작.
    const rows = await testDb().select().from(positionAssignment).where(eq(positionAssignment.positionId, positionId)).orderBy(asc(positionAssignment.id));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ employeeId: before.employeeId, endedOn: TODAY, endReason: "인수인계", handoverNote: "거래처별 출고 요일은 매뉴얼 3쪽", handoverToEmployeeId: after.employeeId });
    expect(rows[1]).toMatchObject({ employeeId: after.employeeId, startedOn: TODAY, endedOn: null, handoverNote: null, handoverConfirmedAt: null });

    const detail = await getPositionDetail(positionId);
    expect(detail?.current?.employeeId).toBe(after.employeeId);
    expect(detail?.received).toMatchObject({ note: "거래처별 출고 요일은 매뉴얼 3쪽", endedOn: TODAY });
    expect(detail?.history.map((h) => h.employeeId)).toEqual([after.employeeId, before.employeeId]);

    // 인수 확인: 새 담당자 본인만.
    expect((await listPendingAcknowledgements(after.employeeId)).map((p) => p.positionId)).toEqual([positionId]);
    expect(await listPendingAcknowledgements(before.employeeId)).toEqual([]);
    await expectError(tx((t) => acknowledgeHandover(t, { actor: head.actor, assignmentId: rows[1].id, now: NOW })), ForbiddenError, "새 담당자 본인만");
    await tx((t) => acknowledgeHandover(t, { actor: after.actor, assignmentId: rows[1].id, now: NOW }));
    expect((await currentRow(positionId))?.handoverConfirmedAt).toEqual(NOW);
    expect(await listPendingAcknowledgements(after.employeeId)).toEqual([]);
    await expectError(tx((t) => acknowledgeHandover(t, { actor: before.actor, assignmentId: rows[0].id, now: NOW })), UserError, "현재 맡고 있는 직무가 아닙니다");

    const logs = await audits("position_assignment", rows[0].id);
    expect(logs.at(-1)).toMatchObject({ action: "handover_confirm", userId: head.userId });
    expect(logs.at(-1)?.after).toMatchObject({ newAssignmentId: rows[1].id, vacant: false });
    expect((await audits("position_assignment", rows[1].id)).map((l) => l.action)).toEqual(["handover_ack"]);
  });

  it("인계 작성은 현재 담당자 본인만 하고, 확정 전까지 고치거나 취소할 수 있다", async () => {
    const holder = await member(deptId);
    const next = await member(deptId);
    const positionId = await mkPosition(deptId, { holder: holder.employeeId });

    await expectError(
      tx((t) => saveHandoverDraft(t, { actor: head.actor, positionId, toEmployeeId: next.employeeId, note: "메모", now: NOW })),
      ForbiddenError,
      "현재 담당자 본인만",
    );
    await expectError(
      tx((t) => saveHandoverDraft(t, { actor: holder.actor, positionId, toEmployeeId: holder.employeeId, note: "메모", now: NOW })),
      UserError,
      "본인을 후임으로",
    );

    await tx((t) => saveHandoverDraft(t, { actor: holder.actor, positionId, toEmployeeId: null, note: "후임 미정 메모", now: NOW }));
    expect(await currentRow(positionId)).toMatchObject({ handoverNote: "후임 미정 메모", handoverToEmployeeId: null, handoverDraftedAt: NOW, endedOn: null });
    expect((await getOrgChart()).flatMap((d) => d.positions).find((p) => p.id === positionId)?.handoverDrafted).toBe(true);

    // 고쳐 저장해도 처음 작성한 시각은 그대로다.
    const LATER = new Date("2026-12-01T03:00:00Z");
    await tx((t) => saveHandoverDraft(t, { actor: holder.actor, positionId, toEmployeeId: next.employeeId, note: "후임 지정 메모", now: LATER }));
    expect(await currentRow(positionId)).toMatchObject({ handoverNote: "후임 지정 메모", handoverToEmployeeId: next.employeeId, handoverDraftedAt: NOW });

    await expectError(tx((t) => cancelHandoverDraft(t, { actor: next.actor, positionId, now: NOW })), ForbiddenError, "본인만");
    await tx((t) => cancelHandoverDraft(t, { actor: holder.actor, positionId, now: NOW }));
    expect(await currentRow(positionId)).toMatchObject({ handoverNote: null, handoverToEmployeeId: null, handoverDraftedAt: null, endedOn: null });
    expect((await getOrgChart()).flatMap((d) => d.positions).find((p) => p.id === positionId)?.handoverDrafted).toBe(false);

    const row = await currentRow(positionId);
    expect((await audits("position_assignment", row!.id)).map((l) => l.action)).toEqual(["handover_draft", "handover_draft", "handover_cancel"]);
  });

  it("메모도 후임도 없는 인계 작성도 '작성 중'이고, 취소하면 초안이 없는 상태와 구분된다", async () => {
    const holder = await member(deptId);
    const positionId = await mkPosition(deptId, { holder: holder.employeeId });
    const drafted = async () => (await getOrgChart()).flatMap((d) => d.positions).find((p) => p.id === positionId)?.handoverDrafted;
    expect(await drafted()).toBe(false);

    // 빈 문자열·공백만 있는 메모는 null 로 저장된다.
    await tx((t) => saveHandoverDraft(t, { actor: holder.actor, positionId, toEmployeeId: null, note: "   ", now: NOW }));
    expect(await currentRow(positionId)).toMatchObject({ handoverNote: null, handoverToEmployeeId: null, handoverDraftedAt: NOW, endedOn: null });
    expect(await drafted()).toBe(true);
    expect((await getPositionDetail(positionId))?.current).toMatchObject({ handoverNote: null, handoverDraftedAt: NOW });

    await tx((t) => cancelHandoverDraft(t, { actor: holder.actor, positionId, now: NOW }));
    expect(await currentRow(positionId)).toMatchObject({ handoverNote: null, handoverToEmployeeId: null, handoverDraftedAt: null });
    expect(await drafted()).toBe(false);
    // 초안이 없을 때의 취소는 아무것도 하지 않는다(감사 로그도 늘지 않는다).
    await tx((t) => cancelHandoverDraft(t, { actor: holder.actor, positionId, now: NOW }));
    const row = await currentRow(positionId);
    expect((await audits("position_assignment", row!.id)).map((l) => l.action)).toEqual(["handover_draft", "handover_cancel"]);
  });

  it("확정하면 새 담당자 행은 초안이 없는 상태로 시작하고, 전임자 행에는 작성 시각이 남는다", async () => {
    const holder = await member(deptId);
    const next = await member(deptId);
    const positionId = await mkPosition(deptId, { holder: holder.employeeId });
    await tx((t) => saveHandoverDraft(t, { actor: holder.actor, positionId, toEmployeeId: next.employeeId, note: null, now: NOW }));
    const before = await currentRow(positionId);
    await tx((t) =>
      confirmHandover(t, { actor: head.actor, canManageUsers: false, positionId, assignmentId: before!.id, toEmployeeId: next.employeeId, note: "확정 때 적은 메모", today: TODAY, now: NOW }),
    );
    const detail = await getPositionDetail(positionId);
    expect(detail?.current).toMatchObject({ employeeId: next.employeeId, handoverNote: null, handoverDraftedAt: null });
    expect(detail?.received).toMatchObject({ note: "확정 때 적은 메모" });
    expect(detail?.history.find((h) => h.id === before!.id)).toMatchObject({ handoverDraftedAt: NOW, handoverNote: "확정 때 적은 메모" });
    expect((await getOrgChart()).flatMap((d) => d.positions).find((p) => p.id === positionId)?.handoverDrafted).toBe(false);
  });

  it("확정은 그 부서의 부서장과 대표만 한다. 다른 부서 부서장·직원은 거부된다", async () => {
    const holder = await member(deptId);
    const next = await member(deptId);
    const positionId = await mkPosition(deptId, { holder: holder.employeeId });
    const row = await currentRow(positionId);
    const otherHead = await person("manager", "sales");
    const base = { canManageUsers: false, positionId, assignmentId: row!.id, toEmployeeId: next.employeeId, note: null, today: TODAY, now: NOW };

    await expectError(tx((t) => confirmHandover(t, { ...base, actor: otherHead.actor })), ForbiddenError, "자기 부서");
    await expectError(tx((t) => confirmHandover(t, { ...base, actor: holder.actor })), ForbiddenError, "자기 부서");
    expect((await currentRow(positionId))?.employeeId).toBe(holder.employeeId);

    // 화면을 연 뒤 담당자가 바뀌었으면(배정 행이 다르면) 거부한다.
    await expectError(tx((t) => confirmHandover(t, { ...base, actor: head.actor, assignmentId: row!.id + 999 })), UserError, "이미 바뀌었습니다");
    // 퇴사자·현재 담당자는 후임이 될 수 없다.
    await expectError(tx((t) => confirmHandover(t, { ...base, actor: head.actor, toEmployeeId: holder.employeeId })), UserError, "현재 담당자를 후임으로");
    const gone = await member(deptId, null);
    await testDb().update(employee).set({ status: "resigned", resignedOn: "2026-11-30" }).where(eq(employee.id, gone.employeeId));
    await expectError(tx((t) => confirmHandover(t, { ...base, actor: head.actor, toEmployeeId: gone.employeeId })), UserError, "퇴사한 직원");
    // 현재 담당자의 시작일보다 앞선 날짜로는 인계할 수 없다.
    await expectError(tx((t) => confirmHandover(t, { ...base, actor: head.actor, today: "2026-10-31" })), UserError, "시작일");

    await tx((t) => confirmHandover(t, { ...base, actor: ceo.actor }));
    expect((await currentRow(positionId))?.employeeId).toBe(next.employeeId);
  });

  it("확정 폼: 후임을 고르거나 공석을 명시해야 한다", () => {
    const base = { positionId: "1", assignmentId: "2", assignmentVersion: "1796083200000" };
    expect(confirmHandoverSchema.safeParse({ ...base }).success).toBe(false);
    expect(confirmHandoverSchema.safeParse({ ...base, mode: "successor" }).success).toBe(false);
    expect(confirmHandoverSchema.parse({ ...base, mode: "successor", toEmployeeId: "7" })).toMatchObject({ toEmployeeId: 7, note: null });
    // 공석을 고르면 함께 넘어온 후임 값은 버린다.
    expect(confirmHandoverSchema.parse({ ...base, mode: "vacant", toEmployeeId: "7", note: " 메모 " })).toMatchObject({ toEmployeeId: null, note: "메모" });
  });
});

describe("배정 이력의 기간 겹침", () => {
  it("공석 직무에 담당자를 지정할 때 기존 이력과 겹치는 시작일은 거부한다", async () => {
    const first = await member(deptId);
    const second = await member(deptId);
    const positionId = await mkPosition(deptId);
    await testDb().insert(positionAssignment).values({ positionId, employeeId: first.employeeId, startedOn: "2026-11-01", endedOn: "2026-11-20", endReason: "인수인계" });
    const base = { actor: head.actor, canManageUsers: false, positionId, employeeId: second.employeeId, today: TODAY, now: NOW };

    await expectError(tx((t) => assignPosition(t, { ...base, startedOn: "2026-11-10" })), UserError, /기존 담당 이력\(2026-11-01 ~ 2026-11-20\)과 겹칩니다/);
    await expectError(tx((t) => assignPosition(t, { ...base, startedOn: "2026-10-15" })), UserError, "겹칩니다");
    await expectError(tx((t) => assignPosition(t, { ...base, startedOn: "2026-12-02" })), UserError, "오늘보다 뒤");
    expect(await testDb().select().from(positionAssignment).where(eq(positionAssignment.positionId, positionId))).toHaveLength(1);

    // 전임자가 끝난 날부터는 된다(반열림 구간).
    const id = await tx((t) => assignPosition(t, { ...base, startedOn: "2026-11-20" }));
    expect(await currentRow(positionId)).toMatchObject({ id, employeeId: second.employeeId, startedOn: "2026-11-20" });
    expect((await audits("position_assignment", id)).map((l) => l.action)).toEqual(["assign"]);

    // 이미 담당자가 있으면 지정이 아니라 인수인계로 바꿔야 한다.
    await expectError(tx((t) => assignPosition(t, { ...base, employeeId: first.employeeId, startedOn: TODAY })), UserError, "이미 담당자가 있습니다");
    // 다른 부서 부서장은 지정할 수 없다.
    const otherHead = await person("manager", "sales");
    const vacant = await mkPosition(deptId);
    await expectError(
      tx((t) => assignPosition(t, { ...base, actor: otherHead.actor, positionId: vacant, startedOn: TODAY })),
      ForbiddenError,
      "자기 부서",
    );
  });

  it("같은 날 A → B → A 로 바꿔도 이력이 겹치지 않고 현재 담당자는 한 명이다", async () => {
    const a = await member(deptId);
    const b = await member(deptId);
    const positionId = await mkPosition(deptId, { holder: a.employeeId, startedOn: TODAY });
    const swap = async (to: number) => {
      const row = await currentRow(positionId);
      await tx((t) => confirmHandover(t, { actor: head.actor, canManageUsers: false, positionId, assignmentId: row!.id, toEmployeeId: to, note: null, today: TODAY, now: NOW }));
    };
    await swap(b.employeeId);
    await swap(a.employeeId);

    const rows = await testDb().select().from(positionAssignment).where(eq(positionAssignment.positionId, positionId)).orderBy(asc(positionAssignment.id));
    expect(rows.map((r) => [r.employeeId, r.startedOn, r.endedOn])).toEqual([
      [a.employeeId, TODAY, TODAY],
      [b.employeeId, TODAY, TODAY],
      [a.employeeId, TODAY, null],
    ]);
    for (const [i, x] of rows.entries()) {
      for (const y of rows.slice(i + 1)) {
        expect(periodsOverlap({ start: x.startedOn, end: x.endedOn }, { start: y.startedOn, end: y.endedOn })).toBe(false);
      }
    }
    expect(await resolveResponsible(positionId, TODAY)).toMatchObject({ employeeId: a.employeeId, via: "holder" });
    expect((await getEmployeeDuties(b.employeeId))?.positions).toEqual([]);
  });
});

describe("공석 직무의 책임 승계(resolveResponsible)", () => {
  it("담당자 → 부서장 직무 담당자 → 대표 순으로 넘어가고, 아무도 없으면 null 이다", async () => {
    const holder = await member(deptId);
    const headPosition = await mkPosition(deptId, { isHead: true, holder: head.employeeId });
    const positionId = await mkPosition(deptId, { holder: holder.employeeId });

    expect(await resolveResponsible(positionId, TODAY)).toMatchObject({ employeeId: holder.employeeId, via: "holder" });
    expect(await resolveResponsible(999_999, TODAY)).toBeNull();

    // 공석으로 두기
    const row = await currentRow(positionId);
    const result = await tx((t) =>
      confirmHandover(t, { actor: head.actor, canManageUsers: false, positionId, assignmentId: row!.id, toEmployeeId: null, note: "후임 미정", today: TODAY, now: NOW }),
    );
    expect(result.newAssignmentId).toBeNull();
    expect(await currentRow(positionId)).toBeNull();
    expect((await getOrgChart()).flatMap((d) => d.positions).find((p) => p.id === positionId)?.holder).toBeNull();
    expect(await resolveResponsible(positionId, TODAY)).toMatchObject({ employeeId: head.employeeId, via: "head" });
    // 지난 날짜 기준으로는 그때의 담당자다.
    expect(await resolveResponsible(positionId, "2026-11-15")).toMatchObject({ employeeId: holder.employeeId, via: "holder" });
    expect(await listResponsiblePositions(head.employeeId, TODAY)).toEqual([
      { positionId: headPosition, via: "holder" },
      { positionId, via: "head" },
    ]);

    // 부담당(backup)은 책임자로 보지 않는다.
    const backup = await member(deptId);
    await testDb().insert(positionAssignment).values({ positionId, employeeId: backup.employeeId, assignmentRole: "backup", startedOn: "2026-11-01" });
    expect(await resolveResponsible(positionId, TODAY)).toMatchObject({ employeeId: head.employeeId, via: "head" });

    // 부서장 직무도 공석이면 대표.
    await testDb().update(positionAssignment).set({ endedOn: TODAY }).where(eq(positionAssignment.positionId, headPosition));
    expect(await resolveResponsible(positionId, TODAY)).toMatchObject({ employeeId: ceo.employeeId, via: "ceo" });
    expect(await resolveResponsible(headPosition, TODAY)).toMatchObject({ employeeId: ceo.employeeId, via: "ceo" });
    expect((await listResponsiblePositions(ceo.employeeId, TODAY)).map((p) => p.via)).toEqual(["ceo", "ceo"]);

    // 대표 계정이 꺼져 있으면 넘길 사람이 없다.
    await testDb().update(appUser).set({ isActive: false }).where(eq(appUser.id, ceo.userId));
    expect(await resolveResponsible(positionId, TODAY)).toBeNull();
  });
});

describe("부서장 직무(is_head) 인계", () => {
  it("계정 관리 권한이 있어야 하고, 두 사람의 새 역할을 받아 같은 트랜잭션에서 바꾼다", async () => {
    const next = await member(deptId, "staff");
    const headPosition = await mkPosition(deptId, { isHead: true, holder: head.employeeId });
    const row = await currentRow(headPosition);
    const base = { positionId: headPosition, assignmentId: row!.id, toEmployeeId: next.employeeId, note: "부서 운영 인계", today: TODAY, now: NOW };
    await createSession(testDb(), { userId: head.userId, role: "manager", now: new Date() });
    await createSession(testDb(), { userId: next.userId, role: "staff", now: new Date() });

    // 부서장 본인(duty.edit 는 있지만 user.manage 없음)은 할 수 없다.
    await expectError(
      tx((t) => confirmHandover(t, { ...base, actor: head.actor, canManageUsers: false, outgoingRole: "staff", incomingRole: "manager" })),
      ForbiddenError,
      "대표 또는 시스템 관리자만",
    );
    // 역할은 필수 입력이다. 하나라도 빠지면 전체가 롤백된다.
    await expectError(tx((t) => confirmHandover(t, { ...base, actor: ceo.actor, canManageUsers: true })), UserError, "전임자의 새 역할");
    await expectError(tx((t) => confirmHandover(t, { ...base, actor: ceo.actor, canManageUsers: true, outgoingRole: "staff" })), UserError, "후임자의 새 역할");
    expect((await currentRow(headPosition))?.employeeId).toBe(head.employeeId);
    expect((await testDb().select().from(appUser).where(eq(appUser.id, head.userId)))[0].role).toBe("manager");
    // 다른 부서 직원은 부서장 직무를 맡을 수 없다.
    const outsider = await person("staff", "sales");
    await expectError(
      tx((t) => confirmHandover(t, { ...base, actor: ceo.actor, canManageUsers: true, toEmployeeId: outsider.employeeId, outgoingRole: "staff", incomingRole: "manager" })),
      UserError,
      "그 부서 소속 직원만",
    );

    await tx((t) => confirmHandover(t, { ...base, actor: ceo.actor, canManageUsers: true, outgoingRole: "staff", incomingRole: "manager" }));
    expect((await currentRow(headPosition))?.employeeId).toBe(next.employeeId);
    const accounts = await testDb().select({ id: appUser.id, role: appUser.role }).from(appUser);
    expect(accounts.find((a) => a.id === head.userId)?.role).toBe("staff");
    expect(accounts.find((a) => a.id === next.userId)?.role).toBe("manager");
    // 역할이 바뀐 두 사람은 다시 로그인해야 한다.
    expect(await testDb().select().from(session)).toHaveLength(0);
    expect((await audits("app_user", head.userId)).at(-1)).toMatchObject({ action: "update", userId: ceo.userId });
    expect((await audits("app_user", next.userId)).at(-1)).toMatchObject({ action: "update", userId: ceo.userId });
    expect((await audits("position_assignment", row!.id)).at(-1)?.after).toMatchObject({
      roleChanges: { outgoing: { from: "manager", to: "staff" }, incoming: { from: "staff", to: "manager" } },
    });
    expect((await getOrgChart()).find((d) => d.id === deptId)).toMatchObject({ headName: expect.stringContaining("구성원"), hasHeadPosition: true });
  });

  it("공석으로 둘 때는 전임자의 역할만, 공석에 지정할 때는 새 담당자의 역할을 받는다. 본인 역할은 바꾸지 못한다", async () => {
    const headPosition = await mkPosition(deptId, { isHead: true, holder: head.employeeId });
    const row = await currentRow(headPosition);
    await tx((t) =>
      confirmHandover(t, { actor: ceo.actor, canManageUsers: true, positionId: headPosition, assignmentId: row!.id, toEmployeeId: null, note: null, today: TODAY, outgoingRole: "staff", now: NOW }),
    );
    expect(await currentRow(headPosition)).toBeNull();
    expect((await testDb().select().from(appUser).where(eq(appUser.id, head.userId)))[0].role).toBe("staff");

    const next = await member(deptId, "staff");
    const assign = { positionId: headPosition, employeeId: next.employeeId, startedOn: TODAY, today: TODAY, now: NOW };
    await expectError(tx((t) => assignPosition(t, { ...assign, actor: head.actor, canManageUsers: false })), ForbiddenError, "대표 또는 시스템 관리자만");
    await expectError(tx((t) => assignPosition(t, { ...assign, actor: ceo.actor, canManageUsers: true })), UserError, "새 담당자의 새 역할");
    expect(await currentRow(headPosition)).toBeNull();
    await tx((t) => assignPosition(t, { ...assign, actor: ceo.actor, canManageUsers: true, incomingRole: "manager" }));
    expect((await testDb().select().from(appUser).where(eq(appUser.id, next.userId)))[0].role).toBe("manager");

    // 시스템 관리자인 부서장이 자기 부서장 직무를 넘기면서 자기 역할을 바꾸는 것은 계정 관리 규칙(본인 계정 변경 금지)에 걸린다.
    const admin = await person("manager", "admin", true);
    const adminNext = await member(admin.departmentId, "staff", "admin");
    const adminHead = await mkPosition(admin.departmentId!, { isHead: true, holder: admin.employeeId });
    const adminRow = await currentRow(adminHead);
    await expectError(
      tx((t) =>
        confirmHandover(t, {
          actor: admin.actor,
          canManageUsers: true,
          positionId: adminHead,
          assignmentId: adminRow!.id,
          toEmployeeId: adminNext.employeeId,
          note: null,
          today: TODAY,
          outgoingRole: "staff",
          incomingRole: "manager",
          now: NOW,
        }),
      ),
      UserError,
      "본인 계정",
    );
    expect((await currentRow(adminHead))?.employeeId).toBe(admin.employeeId);
    expect((await testDb().select().from(appUser).where(eq(appUser.id, adminNext.userId)))[0].role).toBe("staff");
  });
});

describe("퇴사 처리와 복구", () => {
  it("퇴사하면 세션이 무효가 되고 배정이 끝나지만 직무·업무분장·매뉴얼은 남는다. 그 직무의 책임은 부서장에게 넘어간다", async () => {
    const leaver = await member(deptId, "staff");
    const other = await member(deptId, "staff");
    await mkPosition(deptId, { isHead: true, holder: head.employeeId });
    const positionId = await mkPosition(deptId, { holder: leaver.employeeId });
    const otherPosition = await mkPosition(deptId, { holder: other.employeeId });
    await tx((t) => savePositionDuty(t, { actor: head.actor, input: positionDutySchema.parse({ positionId: String(positionId), title: "[테스트] 항목" }), now: NOW }));
    const { manualId } = await tx((t) =>
      saveManual(t, { actor: head.actor, input: manualSchema.parse({ positionId: String(positionId), title: "[테스트] 매뉴얼", content: "본문" }), now: NOW }),
    );
    // 다른 사람이 퇴사 예정자를 후임으로 적어 둔 인계 초안
    await tx((t) => saveHandoverDraft(t, { actor: other.actor, positionId: otherPosition, toEmployeeId: leaver.employeeId, note: "초안", now: NOW }));
    const { token } = await createSession(testDb(), { userId: leaver.userId, role: "staff", now: new Date() });
    expect(await getSessionUser(testDb(), token, new Date())).not.toBeNull();
    const counts = { positions: await count(position), duties: await count(positionDuty), manuals: await count(manual), versions: await count(manualVersion) };

    await tx((t) => resignEmployee(t, { actor: ceo.actor, canManageUsers: true, employeeId: leaver.employeeId, resignedOn: TODAY, today: TODAY, now: NOW }));

    // 세션 무효·계정 비활성
    expect(await getSessionUser(testDb(), token, new Date())).toBeNull();
    expect(await testDb().select().from(session).where(eq(session.userId, leaver.userId))).toHaveLength(0);
    expect((await testDb().select().from(appUser).where(eq(appUser.id, leaver.userId)))[0].isActive).toBe(false);
    // 직무·업무분장·매뉴얼 보존
    expect({ positions: await count(position), duties: await count(positionDuty), manuals: await count(manual), versions: await count(manualVersion) }).toEqual(counts);
    expect((await listPositionDuties(positionId)).map((d) => d.title)).toEqual(["[테스트] 항목"]);
    expect((await listPositionManuals(positionId)).map((m) => m.id)).toEqual([manualId]);
    // 배정 종료 → 공석 → 부서장 책임
    expect(await currentRow(positionId)).toBeNull();
    const detail = await getPositionDetail(positionId);
    expect(detail?.history[0]).toMatchObject({ employeeId: leaver.employeeId, endedOn: TODAY, endReason: "퇴사", employeeStatus: "resigned" });
    expect(await resolveResponsible(positionId, TODAY)).toMatchObject({ employeeId: head.employeeId, via: "head" });
    // 퇴사자가 후임으로 적힌 초안에서는 후임만 지워진다(메모는 남는다).
    expect(await currentRow(otherPosition)).toMatchObject({ handoverToEmployeeId: null, handoverNote: "초안", handoverDraftedAt: NOW, endedOn: null });
    expect((await audits("employee", leaver.employeeId)).at(-1)?.after).toMatchObject({ clearedHandoverDraftIds: [(await currentRow(otherPosition))!.id] });
    // 퇴사자는 직원별 담당업무 조회에 나오지 않는다.
    expect(await getEmployeeDuties(leaver.employeeId)).toBeNull();
    expect((await listEmployeeDuties()).map((e) => e.employeeId)).not.toContain(leaver.employeeId);
    expect((await listCurrentPositionsByEmployee()).has(leaver.employeeId)).toBe(false);
  });

  it("퇴사를 되돌리면 재직으로 돌아오지만 배정과 계정은 저절로 살아나지 않는다. 계정은 계정 관리로 다시 켠다", async () => {
    const leaver = await member(deptId, "staff");
    const positionId = await mkPosition(deptId, { holder: leaver.employeeId });
    await expectError(tx((t) => reinstateEmployee(t, { actor: ceo.actor, employeeId: leaver.employeeId, now: NOW })), UserError, "퇴사 처리된 직원이 아닙니다");
    await tx((t) => resignEmployee(t, { actor: ceo.actor, canManageUsers: true, employeeId: leaver.employeeId, resignedOn: TODAY, today: TODAY, now: NOW }));
    // 퇴사 상태에서는 계정을 다시 켤 수 없다.
    await expectError(
      tx((t) => updateAccount(t, { actor: ceo.actor, input: { userId: leaver.userId, role: "staff", isAdmin: false, isActive: true }, now: NOW })),
      UserError,
      "퇴사한 직원의 계정",
    );

    const result = await tx((t) => reinstateEmployee(t, { actor: head.actor, employeeId: leaver.employeeId, now: NOW }));
    expect(result).toEqual({ hasInactiveAccount: true });
    expect((await testDb().select().from(employee).where(eq(employee.id, leaver.employeeId)))[0]).toMatchObject({ status: "active", resignedOn: null });
    expect(await currentRow(positionId)).toBeNull();
    expect((await testDb().select().from(appUser).where(eq(appUser.id, leaver.userId)))[0].isActive).toBe(false);
    expect((await audits("employee", leaver.employeeId)).map((l) => l.action)).toEqual(["resign", "reinstate"]);

    // 계정 재활성(user.manage 쪽 service)과 직무 재지정이 이제 된다.
    await tx((t) => updateAccount(t, { actor: ceo.actor, input: { userId: leaver.userId, role: "staff", isAdmin: false, isActive: true }, now: NOW }));
    expect((await testDb().select().from(appUser).where(eq(appUser.id, leaver.userId)))[0].isActive).toBe(true);
    await tx((t) => assignPosition(t, { actor: head.actor, canManageUsers: false, positionId, employeeId: leaver.employeeId, startedOn: TODAY, today: TODAY, now: NOW }));
    expect((await currentRow(positionId))?.employeeId).toBe(leaver.employeeId);
    expect(await testDb().select().from(positionAssignment).where(eq(positionAssignment.positionId, positionId))).toHaveLength(2);
  });

  it("퇴사일은 오늘보다 뒤일 수 없고, 퇴사 처리한 날 바로 그 직무에 새 담당자를 지정할 수 있다", async () => {
    const leaver = await member(deptId, "staff");
    const next = await member(deptId, "staff");
    const positionId = await mkPosition(deptId, { holder: leaver.employeeId });

    // 미래 날짜로 닫으면 직무는 공석으로 보이는데 그 날까지 새 담당자를 넣을 수 없게 된다. 그래서 받지 않는다.
    await expectError(
      tx((t) => resignEmployee(t, { actor: ceo.actor, canManageUsers: true, employeeId: leaver.employeeId, resignedOn: "2026-12-31", today: TODAY, now: NOW })),
      UserError,
      "퇴사일은 오늘보다 뒤로 지정할 수 없습니다",
    );
    expect((await testDb().select().from(employee).where(eq(employee.id, leaver.employeeId)))[0].status).toBe("active");
    expect((await currentRow(positionId))?.employeeId).toBe(leaver.employeeId);

    await tx((t) => resignEmployee(t, { actor: ceo.actor, canManageUsers: true, employeeId: leaver.employeeId, resignedOn: TODAY, today: TODAY, now: NOW }));
    expect(await currentRow(positionId)).toBeNull();
    await tx((t) => assignPosition(t, { actor: head.actor, canManageUsers: false, positionId, employeeId: next.employeeId, startedOn: TODAY, today: TODAY, now: NOW }));
    expect((await currentRow(positionId))?.employeeId).toBe(next.employeeId);
    expect(await resolveResponsible(positionId, TODAY)).toMatchObject({ employeeId: next.employeeId, via: "holder" });

    // 되돌려도(재입사) 닫힌 배정이 날짜 기준 조회에서 되살아나지 않는다.
    await tx((t) => reinstateEmployee(t, { actor: ceo.actor, employeeId: leaver.employeeId, now: NOW }));
    expect(await resolveResponsible(positionId, TODAY)).toMatchObject({ employeeId: next.employeeId, via: "holder" });
    expect((await listResponsiblePositions(leaver.employeeId, TODAY)).map((p) => p.positionId)).not.toContain(positionId);
  });
});

describe("인계 확정과 퇴사 처리의 동시 실행(잠금 순서)", () => {
  /** 실패한 쪽이 있으면 그것은 업무 규칙 위반(UserError)이어야 하고, 교착(40P01)이어서는 안 된다. */
  function expectNoDeadlock(results: PromiseSettledResult<unknown>[]): void {
    for (const result of results) {
      if (result.status === "fulfilled") continue;
      const reason = result.reason as { code?: string; cause?: { code?: string }; message?: string };
      expect(reason.code ?? reason.cause?.code, `교착이 났습니다: ${reason.message}`).not.toBe("40P01");
      expect(result.reason).toBeInstanceOf(UserError);
    }
  }

  it("후임으로 적힌 사람의 퇴사 처리와 그 사람에게 넘기는 인계 확정이 겹쳐도 교착하지 않는다", async () => {
    const holder = await member(deptId, "staff");
    const successor = await member(deptId, "staff");
    const positionId = await mkPosition(deptId, { holder: holder.employeeId });
    await tx((t) => saveHandoverDraft(t, { actor: holder.actor, positionId, toEmployeeId: successor.employeeId, note: "초안", now: NOW }));
    const row = (await currentRow(positionId))!;

    // 세 번째 커넥션이 전임자의 배정 행을 쥐고 있어, 두 트랜잭션이 각자 첫 잠금을 얻은 채 여기서 만난다.
    const gate = await holdLock(sql`select id from position_assignment where id = ${row.id} for update`);
    const confirm = tx((t) =>
      confirmHandover(t, { actor: head.actor, canManageUsers: false, positionId, assignmentId: row.id, toEmployeeId: successor.employeeId, note: "초안", today: TODAY, now: NOW }),
    );
    const confirmSettled = confirm.then(() => undefined, () => undefined);
    let resign: Promise<void>;
    try {
      await waitForLockWaiters(1);
      resign = tx((t) => resignEmployee(t, { actor: ceo.actor, canManageUsers: true, employeeId: successor.employeeId, resignedOn: TODAY, today: TODAY, now: NOW }));
      resign.catch(() => undefined);
      await waitForLockWaiters(2);
    } finally {
      await gate.release();
    }
    await Promise.allSettled([confirmSettled, resign]);

    expectNoDeadlock(await Promise.allSettled([confirm, resign]));
    // 어느 순서로 끝났든 퇴사자는 담당자로 남지 않는다.
    expect((await testDb().select().from(employee).where(eq(employee.id, successor.employeeId)))[0].status).toBe("resigned");
    const current = await currentRow(positionId);
    expect(current?.employeeId ?? null).not.toBe(successor.employeeId);
    expect(current?.handoverToEmployeeId ?? null).toBeNull();
  });

  it("부서장 직무의 인계 확정과 전임자의 퇴사 처리가 겹쳐도 교착하지 않는다", async () => {
    const outgoing = await member(deptId, "manager");
    const headPosition = await mkPosition(deptId, { isHead: true, holder: outgoing.employeeId });
    const row = (await currentRow(headPosition))!;

    const gate = await holdLock(sql`select id from position_assignment where id = ${row.id} for update`);
    const confirm = tx((t) =>
      confirmHandover(t, { actor: ceo.actor, canManageUsers: true, positionId: headPosition, assignmentId: row.id, toEmployeeId: null, note: null, outgoingRole: "staff", today: TODAY, now: NOW }),
    );
    const confirmSettled = confirm.then(() => undefined, () => undefined);
    let resign: Promise<void>;
    try {
      await waitForLockWaiters(1);
      resign = tx((t) => resignEmployee(t, { actor: ceo.actor, canManageUsers: true, employeeId: outgoing.employeeId, resignedOn: TODAY, today: TODAY, now: NOW }));
      resign.catch(() => undefined);
      await waitForLockWaiters(2);
    } finally {
      await gate.release();
    }
    await Promise.allSettled([confirmSettled, resign]);

    expectNoDeadlock(await Promise.allSettled([confirm, resign]));
    expect(await currentRow(headPosition)).toBeNull();
    expect((await testDb().select().from(employee).where(eq(employee.id, outgoing.employeeId)))[0].status).toBe("resigned");
    expect((await testDb().select().from(appUser).where(eq(appUser.id, outgoing.userId)))[0].isActive).toBe(false);
  });
});

describe("인계 확정 중에 초안이 바뀐 경우", () => {
  it("확정 화면을 연 뒤 담당자가 초안을 고쳤으면 옛 메모로 덮어쓰지 않고 거부한다", async () => {
    const holder = await member(deptId, "staff");
    const successor = await member(deptId, "staff");
    const positionId = await mkPosition(deptId, { holder: holder.employeeId });
    await tx((t) => saveHandoverDraft(t, { actor: holder.actor, positionId, toEmployeeId: successor.employeeId, note: "처음 적은 메모", now: NOW }));

    // 부서장이 확정 화면을 연다(이때의 행 버전을 쥔다). 그 뒤 담당자가 메모를 고친다.
    // 시계가 멈춰 있어도(E2E 의 test_now 처럼 같은 시각) 버전은 달라져야 한다.
    const opened = (await getPositionDetail(positionId))!.current!;
    await tx((t) => saveHandoverDraft(t, { actor: holder.actor, positionId, toEmployeeId: successor.employeeId, note: "고쳐 적은 최신 메모", now: NOW }));

    const confirmWith = (version: number, note: string) =>
      tx((t) =>
        confirmHandover(t, { actor: head.actor, canManageUsers: false, positionId, assignmentId: opened.id, assignmentVersion: version, toEmployeeId: successor.employeeId, note, today: TODAY, now: NOW }),
      );
    await expectError(confirmWith(opened.version, "처음 적은 메모"), UserError, "인계 내용이 그 사이 바뀌었습니다");
    expect(await currentRow(positionId)).toMatchObject({ employeeId: holder.employeeId, handoverNote: "고쳐 적은 최신 메모", endedOn: null });

    // 화면을 새로 고쳐 최신 버전으로 확정하면 최신 메모가 남는다.
    const fresh = (await getPositionDetail(positionId))!.current!;
    expect(fresh.version).toBeGreaterThan(opened.version);
    await confirmWith(fresh.version, fresh.handoverNote!);
    expect((await getPositionDetail(positionId))?.received).toMatchObject({ note: "고쳐 적은 최신 메모" });

    // 초안 취소도 버전을 올린다(취소된 초안의 메모로 확정되지 않는다).
    const nextPosition = await mkPosition(deptId, { holder: holder.employeeId });
    await tx((t) => saveHandoverDraft(t, { actor: holder.actor, positionId: nextPosition, toEmployeeId: null, note: "취소할 메모", now: NOW }));
    const beforeCancel = (await getPositionDetail(nextPosition))!.current!;
    await tx((t) => cancelHandoverDraft(t, { actor: holder.actor, positionId: nextPosition, now: NOW }));
    await expectError(
      tx((t) =>
        confirmHandover(t, { actor: head.actor, canManageUsers: false, positionId: nextPosition, assignmentId: beforeCancel.id, assignmentVersion: beforeCancel.version, toEmployeeId: null, note: "취소할 메모", today: TODAY, now: NOW }),
      ),
      UserError,
      "인계 내용이 그 사이 바뀌었습니다",
    );
  });

  it("확정 폼은 화면을 열었을 때의 버전을 반드시 보낸다", () => {
    const base = { positionId: "1", assignmentId: "2", mode: "vacant" };
    expect(confirmHandoverSchema.safeParse(base).success).toBe(false);
    expect(confirmHandoverSchema.parse({ ...base, assignmentVersion: "1796083200000" })).toMatchObject({ assignmentVersion: 1796083200000, toEmployeeId: null });
  });
});

describe("직무", () => {
  const input = (overrides: Record<string, string> = {}) =>
    positionSchema.parse({ departmentId: String(deptId), code: "tp-new", name: "[테스트] 새 직무", sortOrder: "3", ...overrides });

  it("부서장은 자기 부서의 직무만 만들고 고친다. 코드 중복과 부서장 직무 중복은 막는다", async () => {
    const id = await tx((t) => savePosition(t, { actor: head.actor, input: input(), now: NOW }));
    expect((await testDb().select().from(position).where(eq(position.id, id)))[0]).toMatchObject({ code: "TP-NEW", departmentId: deptId, isHead: false, sortOrder: 3 });
    expect((await audits("position", id)).map((l) => l.action)).toEqual(["create"]);

    await expectError(tx((t) => savePosition(t, { actor: head.actor, input: input({ name: "[테스트] 중복" }), now: NOW })), UserError, "직무 코드 TP-NEW는 이미 쓰고 있습니다.");
    const otherHead = await person("manager", "sales");
    await expectError(tx((t) => savePosition(t, { actor: otherHead.actor, input: input({ code: "TP-X" }), now: NOW })), ForbiddenError, "자기 부서");
    await expectError(
      tx((t) => savePosition(t, { actor: otherHead.actor, input: input({ id: String(id), name: "[테스트] 남의 부서" }), now: NOW })),
      ForbiddenError,
      "자기 부서",
    );
    const staff = await member(deptId);
    await expectError(tx((t) => savePosition(t, { actor: staff.actor, input: input({ code: "TP-Y" }), now: NOW })), ForbiddenError, "자기 부서");

    const headId = await tx((t) => savePosition(t, { actor: head.actor, input: input({ code: "TP-HEAD", isHead: "on" }), now: NOW }));
    await expectError(tx((t) => savePosition(t, { actor: head.actor, input: input({ code: "TP-HEAD2", isHead: "on" }), now: NOW })), UserError, "이미 부서장 직무");
    await expectError(tx((t) => savePosition(t, { actor: head.actor, input: input({ id: String(id), isHead: "on" }), now: NOW })), UserError, "이미 부서장 직무");
    await expectError(
      tx((t) => savePosition(t, { actor: ceo.actor, input: input({ id: String(id), departmentId: String(otherHead.departmentId) }), now: NOW })),
      UserError,
      "부서는 바꿀 수 없습니다",
    );

    // 담당자가 있는 동안에는 부서장 여부를 바꾸거나 사용 중지할 수 없다.
    await testDb().insert(positionAssignment).values({ positionId: headId, employeeId: head.employeeId, startedOn: "2026-11-01" });
    await expectError(
      tx((t) => savePosition(t, { actor: head.actor, input: input({ id: String(headId), code: "TP-HEAD" }), now: NOW })),
      UserError,
      "부서장 직무 여부를 바꿀 수 없습니다",
    );
    await expectError(tx((t) => setPositionActive(t, { actor: head.actor, id: headId, isActive: false, now: NOW })), UserError, "담당자가 있는 직무");

    await tx((t) => setPositionActive(t, { actor: head.actor, id, isActive: false, now: NOW }));
    expect((await getOrgChart()).flatMap((d) => d.positions).map((p) => p.id)).not.toContain(id);
    expect((await getOrgChart({ includeInactive: true })).flatMap((d) => d.positions).find((p) => p.id === id)?.isActive).toBe(false);
    const someone = await member(deptId);
    await expectError(
      tx((t) => assignPosition(t, { actor: head.actor, canManageUsers: false, positionId: id, employeeId: someone.employeeId, startedOn: TODAY, today: TODAY, now: NOW })),
      UserError,
      "사용 중지된 직무",
    );
  });
});

describe("업무분장·매뉴얼", () => {
  it("업무분장 항목은 그 부서의 부서장만 고치고, 사용 중지하면 목록과 건수에서 빠진다", async () => {
    const positionId = await mkPosition(deptId);
    const parse = (o: Record<string, string>) => positionDutySchema.parse({ positionId: String(positionId), ...o });
    const first = await tx((t) => savePositionDuty(t, { actor: head.actor, input: parse({ title: "[테스트] 항목 1", description: "설명", sortOrder: "2" }), now: NOW }));
    await tx((t) => savePositionDuty(t, { actor: ceo.actor, input: parse({ title: "[테스트] 항목 0", sortOrder: "1" }), now: NOW }));
    expect((await listPositionDuties(positionId)).map((d) => d.title)).toEqual(["[테스트] 항목 0", "[테스트] 항목 1"]);

    const otherHead = await person("manager", "sales");
    await expectError(tx((t) => savePositionDuty(t, { actor: otherHead.actor, input: parse({ title: "[테스트] 남의 부서" }), now: NOW })), ForbiddenError, "자기 부서");
    await expectError(
      tx((t) => savePositionDuty(t, { actor: otherHead.actor, input: parse({ id: String(first), title: "[테스트] 남의 부서" }), now: NOW })),
      ForbiddenError,
      "자기 부서",
    );
    await expectError(tx((t) => setPositionDutyActive(t, { actor: otherHead.actor, id: first, isActive: false, now: NOW })), ForbiddenError, "자기 부서");

    await tx((t) => savePositionDuty(t, { actor: head.actor, input: parse({ id: String(first), title: "[테스트] 항목 1 수정", sortOrder: "2" }), now: NOW }));
    await tx((t) => setPositionDutyActive(t, { actor: head.actor, id: first, isActive: false, now: NOW }));
    expect((await listPositionDuties(positionId)).map((d) => d.title)).toEqual(["[테스트] 항목 0"]);
    expect((await listPositionDuties(positionId, { includeInactive: true })).map((d) => [d.title, d.isActive])).toEqual([
      ["[테스트] 항목 0", true],
      ["[테스트] 항목 1 수정", false],
    ]);
    expect((await countDutiesAndManuals()).get(positionId)).toEqual({ duties: 1, manuals: 0 });
    expect((await audits("position_duty", first)).map((l) => l.action)).toEqual(["create", "update", "status"]);
  });

  it("매뉴얼은 개정할 때마다 버전이 쌓이고 이전 버전을 그대로 읽을 수 있다", async () => {
    const positionId = await mkPosition(deptId);
    const created = await tx((t) =>
      saveManual(t, { actor: head.actor, input: manualSchema.parse({ positionId: String(positionId), title: "[테스트] 매뉴얼", category: "출고", content: "1판" }), now: NOW }),
    );
    expect(created).toEqual({ manualId: created.manualId, versionNo: 1, versionAdded: true });
    const revise = (o: Record<string, string>) => manualSchema.parse({ id: String(created.manualId), title: "[테스트] 매뉴얼", category: "출고", content: "1판", ...o });

    // 바뀐 것이 없으면 아무것도 쌓이지 않는다. 제목만 바꾸면 버전은 그대로다.
    expect(await tx((t) => saveManual(t, { actor: head.actor, input: revise({}), now: NOW }))).toMatchObject({ versionNo: 1, versionAdded: false });
    expect(await tx((t) => saveManual(t, { actor: head.actor, input: revise({ title: "[테스트] 매뉴얼(개명)" }), now: NOW }))).toMatchObject({ versionNo: 1, versionAdded: false });
    expect(await tx((t) => saveManual(t, { actor: ceo.actor, input: revise({ title: "[테스트] 매뉴얼(개명)", content: "2판", changeNote: "절차 변경" }), now: NOW }))).toMatchObject({
      versionNo: 2,
      versionAdded: true,
    });

    const current = await getManualDetail(created.manualId);
    expect(current).toMatchObject({ title: "[테스트] 매뉴얼(개명)", currentVersionNo: 2, positionId, departmentId: deptId });
    expect(current?.shown).toMatchObject({ versionNo: 2, content: "2판", changeNote: "절차 변경" });
    expect(current?.versions.map((v) => v.versionNo)).toEqual([2, 1]);
    expect((await getManualDetail(created.manualId, 1))?.shown).toMatchObject({ versionNo: 1, content: "1판" });
    // 없는 버전을 달라고 하면 현재 버전을 준다.
    expect((await getManualDetail(created.manualId, 99))?.shown.versionNo).toBe(2);
    expect(await getManualDetail(999_999)).toBeNull();
    const versions = await testDb().select().from(manualVersion).where(eq(manualVersion.manualId, created.manualId)).orderBy(asc(manualVersion.versionNo));
    expect(versions.map((v) => [v.versionNo, v.content, v.authoredByEmployeeId, v.createdBy])).toEqual([
      [1, "1판", head.employeeId, head.userId],
      [2, "2판", ceo.employeeId, ceo.userId],
    ]);
    expect((await audits("manual", created.manualId)).map((l) => l.action)).toEqual(["create", "update", "revise"]);

    // 다른 부서 부서장·직원은 고치지 못한다.
    const otherHead = await person("manager", "sales");
    await expectError(tx((t) => saveManual(t, { actor: otherHead.actor, input: revise({ content: "3판" }), now: NOW })), ForbiddenError, "자기 부서");
    await expectError(
      tx((t) => saveManual(t, { actor: otherHead.actor, input: manualSchema.parse({ positionId: String(positionId), title: "x", content: "y" }), now: NOW })),
      ForbiddenError,
      "자기 부서",
    );
    const staff = await member(deptId);
    await expectError(tx((t) => saveManual(t, { actor: staff.actor, input: revise({ content: "3판" }), now: NOW })), ForbiddenError, "자기 부서");
    await expectError(tx((t) => setManualActive(t, { actor: otherHead.actor, id: created.manualId, isActive: false, now: NOW })), ForbiddenError, "자기 부서");

    // 보관하면 목록에서 빠지지만 버전은 남는다.
    await tx((t) => setManualActive(t, { actor: head.actor, id: created.manualId, isActive: false, now: NOW }));
    expect(await listPositionManuals(positionId)).toEqual([]);
    expect((await listPositionManuals(positionId, { includeInactive: true })).map((m) => [m.id, m.versionNo, m.isActive])).toEqual([[created.manualId, 2, false]]);
    expect(await count(manualVersion)).toBe(2);
  });

  it("부서 공통 매뉴얼은 부서에 붙고, 직무와 부서를 둘 다 주거나 둘 다 비우면 거부한다", async () => {
    const [dept] = await testDb().select({ id: department.id }).from(department).where(eq(department.id, deptId));
    const { manualId } = await tx((t) =>
      saveManual(t, { actor: head.actor, input: manualSchema.parse({ departmentId: String(dept.id), title: "[테스트] 부서 공통", content: "공통 본문" }), now: NOW }),
    );
    expect((await listDepartmentManuals()).get(deptId)?.map((m) => [m.id, m.versionNo])).toEqual([[manualId, 1]]);
    expect(await getManualDetail(manualId)).toMatchObject({ positionId: null, positionName: null, departmentId: deptId });

    const positionId = await mkPosition(deptId);
    expect(manualSchema.safeParse({ title: "x", content: "y" }).success).toBe(false);
    expect(manualSchema.safeParse({ positionId: String(positionId), departmentId: String(deptId), title: "x", content: "y" }).success).toBe(false);
    expect(manualSchema.safeParse({ positionId: String(positionId), title: "x", content: "   " }).success).toBe(false);
    expect(await count(manual)).toBe(1);
  });
});
