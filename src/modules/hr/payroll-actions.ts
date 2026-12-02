"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { now, today } from "@/lib/clock";
import { getDb, withTx } from "@/lib/db";
import { importPayrollCsv, type PayrollImportResult } from "./payroll-import";
import { releaseSlipHold, setPayrollOfficer } from "./payroll-officers";
import { confirmPayrollRun, createPayrollRun, deletePayrollRun, deletePayrollSlip, savePayrollRunInfo, savePayrollSlip, unlockPayrollRun, type SlipItemInput } from "./payroll-service";
import { confirmSchema, createRunSchema, importSchema, officerSchema, runIdSchema, runInfoSchema, slipDeleteSchema, slipHoldSchema, slipSchema, unlockSchema } from "./payroll-validators";

/**
 * 급여(M14) 액션. 순서는 진입 권한(`payroll.view` — 사무 전원) → zod → service.
 * **`payroll.view`는 급여를 다루는 권한이 아니다.** 실제 권한(대표 + 대표가 지정한 담당자, 마감 해제·담당자 지정은 대표만,
 * 담당자 본인 명세는 대표만)은 service 가 DB 의 지정 목록을 읽어 가른다 — 권한 매트릭스에는 진입 권한만 적고
 * `tests/integration/payroll.test.ts`가 나머지를 고정한다. 성공·실패 문구에 금액을 넣지 않는다.
 */
function revalidatePayroll(withHr = false): void {
  revalidatePath("/payroll");
  if (withHr) revalidatePath("/hr");
}

export async function createPayrollRunAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("payroll.view");
    const input = createRunSchema.parse(formToObject(formData));
    const [todayStr, at] = [await today(), await now()];
    const { id } = await withTx((tx) => createPayrollRun(tx, { actor: user, month: input.month, payOn: input.payOn, note: input.note, today: todayStr, now: at }));
    revalidatePayroll();
    // 만든 달의 상세를 바로 연다. 가장 최근 달이 기본으로 열리므로, 지난 달을 뒤늦게 만들면 다른 달의 상세가 떠 있어
    // 그 달에 CSV 를 올리는 실수를 하기 쉽다.
    redirect(`/payroll?tab=run&run=${id}`);
  });
}

export async function savePayrollRunInfoAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("payroll.view");
    const input = runInfoSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => savePayrollRunInfo(tx, { actor: user, runId: input.runId, payOn: input.payOn, note: input.note, now: at }));
    revalidatePayroll();
    return { ok: true, message: "저장했습니다." };
  });
}

export async function deletePayrollRunAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("payroll.view");
    const input = runIdSchema.parse(formToObject(formData));
    await withTx((tx) => deletePayrollRun(tx, { actor: user, runId: input.runId }));
    revalidatePayroll();
    return { ok: true, message: "급여 월을 지웠습니다." };
  });
}

export async function savePayrollSlipAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("payroll.view");
    const input = slipSchema.parse(formToObject(formData));
    const at = await now();
    const items = input.items.map((raw): SlipItemInput => {
      const item = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
      return { kind: item.kind, label: item.label, amount: item.amount, basis: item.basis };
    });
    await withTx((tx) => savePayrollSlip(tx, { actor: user, input: { runId: input.runId, employeeId: input.employeeId, items, expectedNet: input.expectedNet, note: input.note }, now: at }));
    revalidatePayroll();
    return { ok: true, message: "명세를 저장했습니다." };
  });
}

export async function deletePayrollSlipAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("payroll.view");
    const input = slipDeleteSchema.parse(formToObject(formData));
    await withTx((tx) => deletePayrollSlip(tx, { actor: user, runId: input.runId, employeeId: input.employeeId }));
    revalidatePayroll();
    return { ok: true, message: "명세를 지웠습니다." };
  });
}

/** 급여 CSV 가져오기. mode "preview"는 검증만, "commit"은 같은 검증 뒤 오류가 없을 때만 초안 줄을 통째로 바꾼다. */
export async function importPayrollCsvAction(_prev: ActionResult<PayrollImportResult> | null, formData: FormData): Promise<ActionResult<PayrollImportResult>> {
  return runAction<PayrollImportResult>(async () => {
    const user = await requireActionUser("payroll.view");
    const input = importSchema.parse(formToObject(formData));
    const result = await importPayrollCsv(getDb(), { actor: user, runId: input.runId, text: input.csv, commit: input.mode === "commit", now: await now() });
    if (result.committed) {
      revalidatePayroll();
      return { ok: true, message: `직원 ${result.employeeCount}명의 명세를 가져왔습니다.`, data: result };
    }
    return { ok: true, data: result };
  });
}

export async function confirmPayrollRunAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("payroll.view");
    const input = confirmSchema.parse(formToObject(formData));
    const [todayStr, at] = [await today(), await now()];
    const result = await withTx((tx) => confirmPayrollRun(tx, { actor: user, runId: input.runId, ackMissingOut: input.ackMissingOut, today: todayStr, now: at }));
    revalidatePayroll(true);
    for (const path of ["/dashboard", "/today"]) revalidatePath(path);
    return { ok: true, message: `직원 ${result.slipCount}명의 급여를 확정했습니다(${result.revision}차). 이 달의 근태는 잠겼습니다.` };
  });
}

/** 마감 해제(대표만 — service 가 거부한다) */
export async function unlockPayrollRunAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("payroll.view");
    const input = unlockSchema.parse(formToObject(formData));
    const [todayStr, at] = [await today(), await now()];
    const result = await withTx((tx) => unlockPayrollRun(tx, { actor: user, runId: input.runId, reason: input.reason, today: todayStr, now: at }));
    revalidatePayroll(true);
    return { ok: true, message: `마감을 해제했습니다(${result.revision}차 입력 중). 직원에게는 다시 확정할 때까지 직전 확정본이 보입니다.` };
  });
}

/** 급여 담당자 지정·해제(대표만 — service 가 거부한다) */
export async function setPayrollOfficerAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("payroll.view");
    const input = officerSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setPayrollOfficer(tx, { actor: user, userId: input.userId, designate: input.designate === "on", now: at }));
    revalidatePayroll();
    return { ok: true, message: input.designate === "on" ? "급여 담당자로 지정했습니다." : "급여 담당자 지정을 해제했습니다." };
  });
}

/** 명세 열람 보류 풀기(대표만 — service 가 거부한다) */
export async function releaseSlipHoldAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("payroll.view");
    const input = slipHoldSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => releaseSlipHold(tx, { actor: user, userId: input.userId, now: at }));
    revalidatePayroll();
    return { ok: true, message: "급여명세 열람을 허용했습니다." };
  });
}
