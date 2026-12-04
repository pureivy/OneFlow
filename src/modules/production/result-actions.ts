"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { now } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { checkbox, requiredId } from "@/modules/master/validators";
import { cancelProductionResult, saveLaborRate, saveQcCheck, setQcCheckActive, verifyQcRecord } from "./result-service";
import { cancelResultSchema, laborRateSchema, qcCheckSchema, verifyQcSchema } from "./result-validators";

/** 사무 화면의 품질·설정 액션(M7). 실적 등록은 패드 액션(floor-actions.ts)으로만 한다. */

/** 품질 기록 확인(qc.verify = 대표, 생산·관리 부서장). 부적합 기록은 조치 내용이 필수다. */
export async function verifyQcRecordAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("qc.verify");
    const input = verifyQcSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => verifyQcRecord(tx, { actor: user, id: input.id, actionNote: input.actionNote ?? null, now: at }));
    revalidatePath("/production");
    revalidatePath("/dashboard");
    return { ok: true, message: result.isPass ? "기록을 확인했습니다." : "부적합 기록을 확인했습니다. 보류된 LOT 은 재고 화면에서 해제합니다." };
  });
}

/** 품질 점검 항목 등록·수정(qc.verify). */
export async function saveQcCheckAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("qc.verify");
    const input = qcCheckSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveQcCheck(tx, { actor: user, input, now: at }));
    revalidatePath("/settings");
    revalidatePath("/floor/production");
    return { ok: true, message: "점검 항목을 저장했습니다." };
  });
}

const qcCheckActiveSchema = z.object({ id: requiredId("점검 항목을 찾을 수 없습니다."), isActive: checkbox });

/** 품질 점검 항목 사용 중지·재사용(qc.verify). 지난 기록은 그대로 남는다. */
export async function setQcCheckActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("qc.verify");
    const input = qcCheckActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setQcCheckActive(tx, { actor: user, ...input, now: at }));
    revalidatePath("/settings");
    revalidatePath("/floor/production");
    return { ok: true, message: input.isActive ? "점검 항목을 다시 사용합니다." : "점검 항목을 사용 중지했습니다." };
  });
}

/** 표준 가공비 단가 저장(금액이라 view_amount 권한자만). 이미 완료한 지시의 원가는 바뀌지 않는다. */
export async function saveLaborRateAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("view_amount");
    const input = laborRateSchema.parse(formToObject(formData));
    const result = await withTx((tx) => saveLaborRate(tx, { actor: user, rate: input.rate }));
    revalidatePath("/settings");
    return { ok: true, message: result.changed ? "표준 가공비 단가를 저장했습니다." : "바뀐 내용이 없습니다." };
  });
}

/** 생산 실적 취소(production.plan = 생산 부서장·직원, 2026-12-04). 작업 중인 지시에서만 — service 가 검사한다. 다시 입력은 패드에서 한다. */
export async function cancelProductionResultAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("production.plan");
    const input = cancelResultSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => cancelProductionResult(tx, { actor: user, resultId: input.id, reason: input.reason, now: at }));
    revalidatePath("/production");
    revalidatePath("/inventory");
    revalidatePath("/floor/production");
    return { ok: true, message: `${result.woNo} 의 실적을 취소했습니다. 재고를 되돌렸습니다. 맞는 수량은 패드에서 다시 입력합니다.` };
  });
}
