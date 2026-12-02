import { and, asc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { appUser, employee, leaveRequest, payrollRun, payrollSlip, type PayrollSlipItem } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { ForbiddenError } from "@/lib/authz";
import { dec, parseDecimal, toAmount } from "@/lib/decimal";
import type { Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { notify } from "@/modules/notification/service";
import { monthRange, shiftDate } from "./calc";
import { blockedOwnSlip, canPayroll, isPayrollOwner, type PayrollViewer } from "./payroll-access";
import {
  isPayMonth,
  MAX_ITEM_BASIS,
  MAX_ITEM_LABEL,
  MAX_PAYROLL_NOTE,
  MAX_SLIP_ITEMS,
  NET_MISMATCH_MESSAGE,
  NET_NEGATIVE_MESSAGE,
  OWN_SLIP_MESSAGE,
  PAYROLL_FORBIDDEN_MESSAGE,
  RUN_CONFIRMED_MESSAGE,
  RUN_STALE_MESSAGE,
  type FrozenAttendance,
} from "./payroll-labels";
import { getPayrollOfficerIds, listOwnerUserIds, PAYROLL_LINK } from "./payroll-officers";
import { lockPayrollExclusive } from "./period-lock";
import { getMonthlySummary } from "./queries";

/**
 * 급여(M14)의 쓰기. Next API 를 쓰지 않는다(통합 테스트·시연 시드가 직접 부른다).
 *
 * - **계산하지 않는다.** 세무사·노무사 사무실이 만든 금액을 받아 적고, 합계(지급 − 공제 = 실지급)만 항목에서 맞춘다.
 * - 권한은 `lib/authz`의 규칙이 아니라 명시적 지정이다: 모든 함수가 `assertPayroll`(대표 또는 지정된 담당자)로 시작하고,
 *   마감 해제는 대표만 한다. 담당자 본인의 명세는 담당자가 쓰지 못한다(대표만).
 * - 잠금 순서: (확정·해제만) `payroll` advisory exclusive → `payroll_run` 행 FOR UPDATE → 명세 줄.
 *   줄의 INSERT 는 트리거가 보지 않으므로 **부모 행을 먼저 잠그고** 초안이며 차수가 같은지 본 뒤에 쓴다.
 * - 확정: 근태 요약을 줄에 **먼저** 얼리고 부모의 상태를 바꾼다. 마감 해제: 부모를 **먼저** 바꾸고 직전 차수의 줄을 새 차수로 복사한다
 *   (0013 트리거 `payroll_slip_frozen`의 조건 때문이다).
 * - 감사 기록에는 금액·항목·메모·사유가 남지 않는다(`lib/audit.ts`의 허용 키). 무슨 일이었는지는 `kind` 코드로 적는다.
 *   **UserError 문구에도 금액을 넣지 않는다.**
 * - 이 파일은 hr 의 근태 쓰기(`assertAttendanceOpen`)와 다른 종류라 `tests/unit/hr-period-lock.test.ts`의 대상에서 빠진다.
 */
export type PayrollActor = PayrollViewer & { employeeId: number | null; actingEmployeeId?: number | null };

type RunRow = typeof payrollRun.$inferSelect;
type SlipRow = typeof payrollSlip.$inferSelect;

export const CONFIRM_TOO_EARLY = (month: string): string => {
  const { to } = monthRange(month);
  return `${Number(month.slice(5, 7))}월 급여는 그 달이 끝난 뒤(${shiftDate(to, 1)}부터) 확정할 수 있습니다.`;
};
export const UNLOCK_OWNER_MESSAGE = "마감 해제는 대표만 할 수 있습니다.";
/** 금액 칸 numeric(16,2)의 한도(정수 부분 14자리) */
const AMOUNT_LIMIT = "1e14";
export const TOTAL_TOO_LARGE_MESSAGE = "지급 또는 공제 항목의 합계가 너무 큽니다. 금액을 확인해 주세요.";
export const NO_SLIP_MESSAGE = "입력된 명세가 한 건도 없습니다. 직원의 급여 내역을 먼저 입력해 주세요.";

async function assertPayroll(tx: Tx, actor: PayrollActor): Promise<number[]> {
  const officerIds = await getPayrollOfficerIds(tx);
  if (!canPayroll(actor, officerIds)) throw new ForbiddenError(PAYROLL_FORBIDDEN_MESSAGE);
  return officerIds;
}

async function lockRun(tx: Tx, runId: number): Promise<RunRow> {
  const [run] = await tx.select().from(payrollRun).where(eq(payrollRun.id, runId)).for("update").limit(1);
  if (!run) throw new UserError(RUN_STALE_MESSAGE);
  return run;
}

const monthOf = (run: Pick<RunRow, "payMonth">) => run.payMonth.slice(0, 7);
const runAudit = (run: Pick<RunRow, "id" | "payMonth" | "revision" | "status">, extra: Record<string, unknown> = {}) => ({ id: run.id, payMonth: run.payMonth, revision: run.revision, status: run.status, ...extra });

function cleanNote(note: string | null | undefined): string | null {
  const text = (note ?? "").trim();
  if (text.length > MAX_PAYROLL_NOTE) throw new UserError(`메모는 ${MAX_PAYROLL_NOTE}자까지 입력할 수 있습니다.`);
  return text === "" ? null : text;
}

// ── 항목 정리(순수) ─────────────────────────────────────────────────────────
export type SlipItemInput = { kind: unknown; label: unknown; amount: unknown; basis?: unknown };
export type NormalizedSlip = { items: PayrollSlipItem[]; gross: string; deduction: string; net: string };

/**
 * 받은 항목을 저장 모양으로 바꾸고 합계를 낸다. **금액을 만들지 않는다** — 적힌 금액을 더할 뿐이다.
 * expectedNet(선택)은 세무사 자료의 실지급액을 대조용으로 받은 것이고, 지급 − 공제와 다르면 거부한다. 문구에 금액을 넣지 않는다.
 */
export function normalizeSlipItems(raw: readonly SlipItemInput[], expectedNet?: string | null): NormalizedSlip {
  if (raw.length === 0) throw new UserError("지급·공제 항목을 한 줄 이상 입력해 주세요.");
  if (raw.length > MAX_SLIP_ITEMS) throw new UserError(`항목은 ${MAX_SLIP_ITEMS}줄까지 입력할 수 있습니다.`);
  const items: PayrollSlipItem[] = [];
  let gross = dec(0);
  let deduction = dec(0);
  raw.forEach((item, index) => {
    const at = `${index + 1}번째 항목`;
    if (item.kind !== "pay" && item.kind !== "deduction") throw new UserError(`${at}: 구분은 지급 또는 공제여야 합니다.`);
    const label = typeof item.label === "string" ? item.label.trim() : "";
    if (label === "") throw new UserError(`${at}: 항목 이름을 입력해 주세요.`);
    if (label.length > MAX_ITEM_LABEL) throw new UserError(`${at}: 항목 이름은 ${MAX_ITEM_LABEL}자까지 입력할 수 있습니다.`);
    const amount = typeof item.amount === "string" && item.amount.trim() === "" ? null : parseDecimal(item.amount);
    if (amount === null) throw new UserError(`${at}(${label}): 금액을 숫자로 입력해 주세요.`);
    if (amount.lt(0)) throw new UserError(`${at}(${label}): 금액은 0 이상이어야 합니다. 빼는 금액은 공제 항목으로 입력해 주세요.`);
    if (!amount.eq(amount.round(2, 0))) throw new UserError(`${at}(${label}): 금액은 소수 둘째 자리까지 입력할 수 있습니다.`);
    if (amount.gte("1e13")) throw new UserError(`${at}(${label}): 금액이 너무 큽니다.`);
    const basis = typeof item.basis === "string" ? item.basis.trim() : "";
    if (basis.length > MAX_ITEM_BASIS) throw new UserError(`${at}(${label}): 계산방법은 ${MAX_ITEM_BASIS}자까지 입력할 수 있습니다.`);
    items.push({ kind: item.kind, label, amount: toAmount(amount), basis: basis === "" ? null : basis });
    if (item.kind === "pay") gross = gross.plus(amount);
    else deduction = deduction.plus(amount);
  });
  // 금액 칸은 numeric(16,2)다. 항목 하나하나는 한도 안이어도 합계가 넘으면 DB 가 원인을 알 수 없는 오류로 끝난다
  if (gross.gte(AMOUNT_LIMIT) || deduction.gte(AMOUNT_LIMIT)) throw new UserError(TOTAL_TOO_LARGE_MESSAGE);
  const net = gross.minus(deduction);
  if (net.lt(0)) throw new UserError(NET_NEGATIVE_MESSAGE);
  if (expectedNet !== null && expectedNet !== undefined && expectedNet.trim() !== "") {
    const expected = parseDecimal(expectedNet);
    if (expected === null) throw new UserError("실지급액(대조용)을 숫자로 입력해 주세요.");
    if (!expected.eq(net)) throw new UserError(NET_MISMATCH_MESSAGE);
  }
  return { items, gross: toAmount(gross), deduction: toAmount(deduction), net: toAmount(net) };
}

// ── 급여 월 ─────────────────────────────────────────────────────────────────
function assertPayOn(month: string, payOn: string | null): void {
  if (payOn !== null && payOn < `${month}-01`) throw new UserError("지급일은 급여 월의 1일보다 앞일 수 없습니다.");
}

/** 급여 월 만들기(초안). 달마다 1건이고 앞으로 올 달은 만들지 않는다. */
export async function createPayrollRun(tx: Tx, args: { actor: PayrollActor; month: string; payOn: string | null; note: string | null; today: string; now: Date }): Promise<{ id: number }> {
  const { actor, month, payOn, today, now } = args;
  await assertPayroll(tx, actor);
  if (!isPayMonth(month)) throw new UserError("급여 월을 YYYY-MM 형식으로 입력해 주세요.");
  if (month > today.slice(0, 7)) throw new UserError("아직 오지 않은 달의 급여 월은 만들 수 없습니다.");
  assertPayOn(month, payOn);
  const note = cleanNote(args.note);
  const inserted = await tx
    .insert(payrollRun)
    .values({ payMonth: `${month}-01`, status: "draft", revision: 1, payOn, note, createdBy: actor.id, createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: payrollRun.payMonth })
    .returning();
  if (inserted.length === 0) throw new UserError("그 달의 급여 월은 이미 있습니다.");
  await writeAudit(tx, { actor, action: "create", entityTable: "payroll_run", entityId: inserted[0].id, after: runAudit(inserted[0], { kind: "create" }) });
  return { id: inserted[0].id };
}

/** 지급일·메모 고치기(초안만) */
export async function savePayrollRunInfo(tx: Tx, args: { actor: PayrollActor; runId: number; payOn: string | null; note: string | null; now: Date }): Promise<void> {
  const { actor, runId, payOn, now } = args;
  await assertPayroll(tx, actor);
  const run = await lockRun(tx, runId);
  if (run.status !== "draft") throw new UserError(RUN_CONFIRMED_MESSAGE);
  assertPayOn(monthOf(run), payOn);
  const note = cleanNote(args.note);
  const changedFields = [...(run.payOn !== payOn ? ["payOn"] : []), ...((run.note ?? null) !== note ? ["note"] : [])];
  if (changedFields.length === 0) return;
  await tx.update(payrollRun).set({ payOn, note, updatedAt: now }).where(eq(payrollRun.id, run.id));
  await writeAudit(tx, { actor, action: "update", entityTable: "payroll_run", entityId: run.id, after: runAudit(run, { kind: "info", changedFields }) });
}

/** 초안 급여 월 삭제. **한 번도 확정된 적 없을 때만**(draft · 1차) — 확정된 적이 있으면 옛 차수의 명세가 남아 있어야 한다. */
export async function deletePayrollRun(tx: Tx, args: { actor: PayrollActor; runId: number }): Promise<void> {
  const { actor, runId } = args;
  await assertPayroll(tx, actor);
  const run = await lockRun(tx, runId);
  if (run.status !== "draft" || run.revision !== 1) throw new UserError("한 번이라도 확정된 급여 월은 지울 수 없습니다(직원이 받은 명세가 남아 있어야 합니다).");
  const slips = await tx.select({ id: payrollSlip.id, employeeId: payrollSlip.employeeId }).from(payrollSlip).where(eq(payrollSlip.runId, run.id));
  if (actor.role !== "ceo" && slips.some((s) => blockedOwnSlip(actor, s.employeeId))) throw new ForbiddenError(`${OWN_SLIP_MESSAGE} 본인 명세가 든 급여 월은 대표가 지웁니다.`);
  await tx.delete(payrollSlip).where(eq(payrollSlip.runId, run.id));
  await tx.delete(payrollRun).where(eq(payrollRun.id, run.id));
  await writeAudit(tx, { actor, action: "delete", entityTable: "payroll_run", entityId: run.id, before: runAudit(run, { kind: "delete", slipCount: slips.length }) });
}

// ── 명세 줄 ─────────────────────────────────────────────────────────────────
/** 그 달에 재직한 직원인가(입사일 ≤ 말일, 퇴사일 ≥ 1일). 근무 형태 유무와 무관하다 */
async function assertEligible(tx: Tx, employeeId: number, month: string): Promise<{ id: number; name: string }> {
  const { from, to } = monthRange(month);
  const [row] = await tx
    .select({ id: employee.id, name: employee.name })
    .from(employee)
    .where(and(eq(employee.id, employeeId), or(isNull(employee.hiredOn), lte(employee.hiredOn, to)), or(isNull(employee.resignedOn), gte(employee.resignedOn, from))))
    .limit(1);
  if (!row) throw new UserError("그 달에 재직한 직원이 아닙니다.");
  return row;
}

const sameItems = (a: readonly PayrollSlipItem[], b: readonly PayrollSlipItem[]) =>
  a.length === b.length && a.every((x, i) => x.kind === b[i].kind && x.label === b[i].label && dec(x.amount).eq(dec(b[i].amount)) && (x.basis ?? null) === (b[i].basis ?? null));

/** 초안 차수의 줄을 넣거나 고친다(부모 행을 잠근 상태에서만 부른다). */
async function putSlip(tx: Tx, args: { run: RunRow; actor: PayrollActor; employeeId: number; slip: NormalizedSlip; note: string | null; now: Date }): Promise<{ id: number; created: boolean; changed: boolean }> {
  const { run, actor, employeeId, slip, note, now } = args;
  const [before] = await tx
    .select()
    .from(payrollSlip)
    .where(and(eq(payrollSlip.runId, run.id), eq(payrollSlip.employeeId, employeeId), eq(payrollSlip.revision, run.revision)))
    .for("update")
    .limit(1);
  const base = { runId: run.id, employeeId, payMonth: run.payMonth, revision: run.revision };
  if (!before) {
    const [created] = await tx
      .insert(payrollSlip)
      .values({ runId: run.id, employeeId, revision: run.revision, grossAmount: slip.gross, deductionAmount: slip.deduction, netAmount: slip.net, items: slip.items, attendance: null, note, createdBy: actor.id, updatedBy: actor.id, createdAt: now, updatedAt: now })
      .returning({ id: payrollSlip.id });
    await writeAudit(tx, { actor, action: "create", entityTable: "payroll_slip", entityId: created.id, after: { id: created.id, ...base, kind: "slip" } });
    return { id: created.id, created: true, changed: true };
  }
  const changedFields = [
    ...(!dec(before.grossAmount).eq(dec(slip.gross)) ? ["grossAmount"] : []),
    ...(!dec(before.deductionAmount).eq(dec(slip.deduction)) ? ["deductionAmount"] : []),
    ...(!dec(before.netAmount).eq(dec(slip.net)) ? ["netAmount"] : []),
    ...(!sameItems(before.items, slip.items) ? ["items"] : []),
    ...((before.note ?? null) !== note ? ["note"] : []),
  ];
  if (changedFields.length === 0) return { id: before.id, created: false, changed: false };
  await tx
    .update(payrollSlip)
    .set({ grossAmount: slip.gross, deductionAmount: slip.deduction, netAmount: slip.net, items: slip.items, note, updatedBy: actor.id, updatedAt: now })
    .where(eq(payrollSlip.id, before.id));
  await writeAudit(tx, { actor, action: "update", entityTable: "payroll_slip", entityId: before.id, after: { id: before.id, ...base, kind: "slip", changedFields } });
  return { id: before.id, created: false, changed: true };
}

export type SlipSaveInput = { runId: number; employeeId: number; items: readonly SlipItemInput[]; expectedNet?: string | null; note: string | null };

/** 한 직원의 명세 입력·수정(초안 급여 월만). 담당자 본인의 명세는 대표만 쓴다. */
export async function savePayrollSlip(tx: Tx, args: { actor: PayrollActor; input: SlipSaveInput; now: Date }): Promise<{ id: number; created: boolean; changed: boolean }> {
  const { actor, input, now } = args;
  await assertPayroll(tx, actor);
  if (blockedOwnSlip(actor, input.employeeId)) throw new ForbiddenError(OWN_SLIP_MESSAGE);
  const slip = normalizeSlipItems(input.items, input.expectedNet);
  const note = cleanNote(input.note);
  const run = await lockRun(tx, input.runId);
  if (run.status !== "draft") throw new UserError(RUN_CONFIRMED_MESSAGE);
  await assertEligible(tx, input.employeeId, monthOf(run));
  return putSlip(tx, { run, actor, employeeId: input.employeeId, slip, note, now });
}

/** 초안 명세 줄 삭제(잘못 넣은 직원) */
export async function deletePayrollSlip(tx: Tx, args: { actor: PayrollActor; runId: number; employeeId: number }): Promise<void> {
  const { actor, runId, employeeId } = args;
  await assertPayroll(tx, actor);
  if (blockedOwnSlip(actor, employeeId)) throw new ForbiddenError(OWN_SLIP_MESSAGE);
  const run = await lockRun(tx, runId);
  if (run.status !== "draft") throw new UserError(RUN_CONFIRMED_MESSAGE);
  const deleted = await tx
    .delete(payrollSlip)
    .where(and(eq(payrollSlip.runId, run.id), eq(payrollSlip.employeeId, employeeId), eq(payrollSlip.revision, run.revision)))
    .returning({ id: payrollSlip.id });
  if (deleted.length === 0) throw new UserError("지울 명세가 없습니다. 화면을 새로 고쳐 주세요.");
  await writeAudit(tx, { actor, action: "delete", entityTable: "payroll_slip", entityId: deleted[0].id, before: { id: deleted[0].id, runId: run.id, employeeId, payMonth: run.payMonth, revision: run.revision, kind: "slip" } });
}

export type ReplaceSlipInput = { employeeId: number; slip: NormalizedSlip };

/**
 * CSV 가져오기의 본체: 초안 차수의 줄을 **통째로 바꾼다**(파일에 없는 직원의 초안 줄은 지운다).
 * 담당자가 올릴 때 담당자 본인의 줄은 건드리지 않는다(지우지도, 쓰지도 않는다 — 부르는 쪽이 본인 사번의 줄을 오류로 돌려준다).
 */
export async function replaceDraftSlips(tx: Tx, args: { actor: PayrollActor; runId: number; slips: readonly ReplaceSlipInput[]; now: Date }): Promise<{ run: RunRow; removed: number; written: number }> {
  const { actor, runId, slips, now } = args;
  await assertPayroll(tx, actor);
  const run = await lockRun(tx, runId);
  if (run.status !== "draft") throw new UserError(RUN_CONFIRMED_MESSAGE);
  if (slips.some((s) => blockedOwnSlip(actor, s.employeeId))) throw new ForbiddenError(OWN_SLIP_MESSAGE);
  const current = await tx.select({ id: payrollSlip.id, employeeId: payrollSlip.employeeId }).from(payrollSlip).where(and(eq(payrollSlip.runId, run.id), eq(payrollSlip.revision, run.revision)));
  const keep = new Set(slips.map((s) => s.employeeId));
  const removeIds = current.filter((c) => !keep.has(c.employeeId) && !blockedOwnSlip(actor, c.employeeId)).map((c) => c.id);
  if (removeIds.length > 0) await tx.delete(payrollSlip).where(inArray(payrollSlip.id, removeIds));
  for (const s of slips) await putSlip(tx, { run, actor, employeeId: s.employeeId, slip: s.slip, note: null, now });
  await writeAudit(tx, { actor, action: "update", entityTable: "payroll_run", entityId: run.id, after: runAudit(run, { kind: "import_csv", slipCount: slips.length }) });
  return { run, removed: removeIds.length, written: slips.length };
}

// ── 확정·마감 해제 ──────────────────────────────────────────────────────────
async function accountsOfEmployees(tx: Tx, employeeIds: readonly number[]): Promise<{ userId: number; employeeId: number }[]> {
  if (employeeIds.length === 0) return [];
  const rows = await tx
    .select({ userId: appUser.id, employeeId: appUser.employeeId })
    .from(appUser)
    .where(and(inArray(appUser.employeeId, [...employeeIds]), eq(appUser.isActive, true)))
    .orderBy(asc(appUser.id));
  return rows.filter((r): r is { userId: number; employeeId: number } => r.employeeId !== null);
}

const slipsDiffer = (a: SlipRow, b: SlipRow) => !dec(a.grossAmount).eq(dec(b.grossAmount)) || !dec(a.deductionAmount).eq(dec(b.deductionAmount)) || !sameItems(a.items, b.items);

export type ConfirmResult = { revision: number; slipCount: number; /** 직전 확정 차수와 달라진 직원 수(새로 생긴·빠진 직원 포함). 1차면 null */ changedCount: number | null; includesOfficer: boolean; missingOutCount: number };

/**
 * 확정. 그 달이 끝난 뒤에만(익월 지급) 되고, 그 달 근태에 승인 대기 휴가가 없어야 한다. 퇴근 누락이 남아 있으면
 * `ackMissingOut`(확인했음)이 있어야 넘어간다(감사 기록의 kind 가 `confirm_ack_missing_out`).
 * 하는 일: 직원별 월 근태 요약을 줄에 얼림 → 상태 confirmed → 본인·대표에게 알림(금액 없음). **이때부터 그 달의 근태가 잠긴다.**
 */
export async function confirmPayrollRun(tx: Tx, args: { actor: PayrollActor; runId: number; ackMissingOut: boolean; today: string; now: Date }): Promise<ConfirmResult> {
  const { actor, runId, ackMissingOut, today, now } = args;
  const officerIds = await assertPayroll(tx, actor);
  await lockPayrollExclusive(tx);
  const run = await lockRun(tx, runId);
  if (run.status !== "draft") throw new UserError("이미 확정된 급여 월입니다. 화면을 새로 고쳐 주세요.");
  const month = monthOf(run);
  const { from, to } = monthRange(month);
  const m = Number(month.slice(5, 7));
  if (today <= to) throw new UserError(CONFIRM_TOO_EARLY(month));
  const slips = await tx.select().from(payrollSlip).where(and(eq(payrollSlip.runId, run.id), eq(payrollSlip.revision, run.revision))).orderBy(asc(payrollSlip.employeeId));
  if (slips.length === 0) throw new UserError(NO_SLIP_MESSAGE);

  const pending = await tx.select({ id: leaveRequest.id }).from(leaveRequest).where(and(eq(leaveRequest.status, "requested"), lte(leaveRequest.startOn, to), gte(leaveRequest.endOn, from)));
  if (pending.length > 0) throw new UserError(`${m}월에 승인 대기 중인 휴가가 ${pending.length}건 있습니다. 승인하거나 반려한 뒤 확정해 주세요.`);

  // 근태 설정이 없거나 근무 형태가 없는 직원은 요약 없이(null) 확정한다 — 근태를 쓰지 않는 회사도 급여는 기록할 수 있다
  const summary = await getMonthlySummary(month, { today, now }, { kind: "all" }, tx);
  const missingOut = summary.anomalies.filter((a) => a.kind === "missing_out");
  if (missingOut.length > 0 && !ackMissingOut) {
    const shown = missingOut.slice(0, 8).map((a) => `${a.employeeName} ${a.date.slice(5)}`).join(", ");
    throw new UserError(`${m}월 근태에 퇴근 누락이 ${missingOut.length}건 있습니다(${shown}${missingOut.length > 8 ? " 외" : ""}). 정정한 뒤 확정하거나, "퇴근 누락을 확인했음"에 표시하고 확정해 주세요.`);
  }

  // ① 근태 요약을 줄에 먼저 얼린다(부모가 아직 draft 라 트리거가 통과시킨다)
  const rowOf = new Map((summary.rows ?? []).map((r) => [r.employee.id, r.summary]));
  const weeksOf = new Map((summary.weekly ?? []).map((r) => [r.employee.id, r.weeks]));
  for (const slip of slips) {
    const row = rowOf.get(slip.employeeId);
    const attendance: FrozenAttendance | null = row && summary.settings ? { version: 1, month, asOf: today, summary: row, weeks: weeksOf.get(slip.employeeId) ?? [], settings: summary.settings } : null;
    await tx.update(payrollSlip).set({ attendance: attendance as Record<string, unknown> | null }).where(eq(payrollSlip.id, slip.id));
  }
  // ② 부모의 상태를 바꾼다
  await tx.update(payrollRun).set({ status: "confirmed", confirmedAt: now, confirmedBy: actor.id, updatedAt: now }).where(eq(payrollRun.id, run.id));

  let changedCount: number | null = null;
  if (run.revision > 1) {
    const previous = await tx.select().from(payrollSlip).where(and(eq(payrollSlip.runId, run.id), eq(payrollSlip.revision, run.revision - 1)));
    const prevOf = new Map(previous.map((p) => [p.employeeId, p]));
    const nowIds = new Set(slips.map((s) => s.employeeId));
    changedCount = slips.filter((s) => { const p = prevOf.get(s.employeeId); return !p || slipsDiffer(p, s); }).length + previous.filter((p) => !nowIds.has(p.employeeId)).length;
  }
  const accounts = await accountsOfEmployees(tx, slips.map((s) => s.employeeId));
  const includesOfficer = accounts.some((a) => officerIds.includes(a.userId));
  const kind = missingOut.length > 0 ? "confirm_ack_missing_out" : "confirm";
  await writeAudit(tx, { actor, action: "status", entityTable: "payroll_run", entityId: run.id, before: runAudit(run), after: { ...runAudit(run), status: "confirmed", slipCount: slips.length, kind } });
  if (includesOfficer) await writeAudit(tx, { actor, action: "status", entityTable: "payroll_run", entityId: run.id, after: { ...runAudit(run), status: "confirmed", kind: "confirm_includes_officer_slip" } });

  const again = run.revision > 1;
  for (const account of accounts) {
    await notify(tx, { recipientUserId: account.userId, kind: "payroll", title: `${m}월 급여명세서가 ${again ? "다시 " : ""}등록되었습니다`, body: "급여 › 내 명세에서 확인해 주세요.", link: `${PAYROLL_LINK}?tab=my`, now });
  }
  const summaryText = [`직원 ${slips.length}명`, changedCount === null ? "첫 확정" : `직전 확정 대비 바뀐 직원 ${changedCount}명`, includesOfficer ? "급여 담당자 본인 명세 포함" : "급여 담당자 본인 명세 없음", ...(missingOut.length > 0 ? [`퇴근 누락 ${missingOut.length}건을 확인하고 확정`] : [])].join(" · ");
  for (const recipientUserId of await listOwnerUserIds(tx)) {
    await notify(tx, { recipientUserId, kind: "payroll", title: `${m}월 급여가 확정되었습니다(${run.revision}차)`, body: summaryText, link: `${PAYROLL_LINK}?tab=ledger&month=${month}`, now });
  }
  return { revision: run.revision, slipCount: slips.length, changedCount, includesOfficer, missingOutCount: missingOut.length };
}

/**
 * 마감 해제(대표만, 사유 필수). 상태 draft · 차수 +1 로 돌리고 직전 차수의 줄을 새 차수로 복사한다(근태 요약은 비운다 — 다시 확정할 때 얼린다).
 * 옛 차수의 줄은 그대로 남고, 직원 본인 화면에는 다시 확정될 때까지 직전 확정본이 보인다. 그 달의 근태 잠금이 풀린다.
 * 사유는 감사 기록에 남지 않으므로(급여 테이블의 감사 기록은 허용 키만) 급여 월의 메모에 덧붙인다.
 */
export async function unlockPayrollRun(tx: Tx, args: { actor: PayrollActor; runId: number; reason: string; today: string; now: Date }): Promise<{ revision: number; copied: number }> {
  const { actor, runId, today, now } = args;
  if (!isPayrollOwner(actor)) throw new ForbiddenError(UNLOCK_OWNER_MESSAGE);
  const reason = args.reason.trim();
  if (reason === "") throw new UserError("마감 해제 사유를 입력해 주세요.");
  if (reason.length > 200) throw new UserError("마감 해제 사유는 200자까지 입력할 수 있습니다.");
  await lockPayrollExclusive(tx);
  const run = await lockRun(tx, runId);
  if (run.status !== "confirmed") throw new UserError("확정된 급여 월이 아닙니다. 화면을 새로 고쳐 주세요.");
  const next = run.revision + 1;
  const line = `[${today} ${run.revision}차 마감 해제] ${reason}`;
  const note = [run.note, line].filter((v): v is string => !!v).join("\n").slice(-2000);
  // ① 부모를 먼저 바꾼다(그래야 새 차수의 줄이 "초안 차수"가 된다)
  await tx.update(payrollRun).set({ status: "draft", revision: next, confirmedAt: null, confirmedBy: null, note, updatedAt: now }).where(eq(payrollRun.id, run.id));
  // ② 직전 차수의 줄을 새 차수로 복사한다
  const previous = await tx.select().from(payrollSlip).where(and(eq(payrollSlip.runId, run.id), eq(payrollSlip.revision, run.revision))).orderBy(asc(payrollSlip.employeeId));
  if (previous.length > 0) {
    await tx.insert(payrollSlip).values(
      previous.map((p) => ({ runId: run.id, employeeId: p.employeeId, revision: next, grossAmount: p.grossAmount, deductionAmount: p.deductionAmount, netAmount: p.netAmount, items: p.items, attendance: null, note: p.note, createdBy: p.createdBy, updatedBy: p.updatedBy, createdAt: now, updatedAt: now })),
    );
  }
  await writeAudit(tx, { actor, action: "status", entityTable: "payroll_run", entityId: run.id, before: runAudit(run), after: { id: run.id, payMonth: run.payMonth, revision: next, status: "draft", slipCount: previous.length, kind: "unlock" } });
  return { revision: next, copied: previous.length };
}
