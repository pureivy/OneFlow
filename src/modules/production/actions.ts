"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { now, today } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { cancelWorkOrder, createWorkOrder, releaseWorkOrder, updateWorkOrder } from "./service";
import { cancelWorkOrderSchema, createWorkOrderSchema, releaseWorkOrderSchema, updateWorkOrderSchema } from "./validators";

/** 생산지시가 바뀌면 생산 화면, 발주 보드(줄 상태·필요수량), 현황판(생산계획 패널)이 함께 달라진다. */
function revalidateProduction(): void {
  revalidatePath("/production");
  revalidatePath("/orders");
  revalidatePath("/dashboard");
}

/** 생산계획 등록(production.plan = 생산 부서장·직원, 대표, 시스템 관리자). 등록하면 "계획" 상태다. */
export async function createWorkOrderAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("production.plan");
    const input = createWorkOrderSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const created = await withTx((tx) => createWorkOrder(tx, { actor: user, input, today: todayStr, now: at }));
    revalidateProduction();
    return { ok: true, message: `생산지시 ${created.woNo} 을 계획으로 등록했습니다.` };
  });
}

/** 계획 수량·예정일·연결 발주·메모 수정(작업을 시작하기 전까지). */
export async function updateWorkOrderAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("production.plan");
    const input = updateWorkOrderSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const result = await withTx((tx) => updateWorkOrder(tx, { actor: user, input, today: todayStr, now: at }));
    revalidateProduction();
    return { ok: true, message: result.changed ? "생산지시를 수정했습니다." : "바뀐 내용이 없습니다." };
  });
}

/** 계획 → 지시 확정. */
export async function releaseWorkOrderAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("production.plan");
    const input = releaseWorkOrderSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => releaseWorkOrder(tx, { actor: user, input, now: at }));
    revalidateProduction();
    return { ok: true, message: `생산지시 ${result.woNo} 을 확정했습니다.` };
  });
}

/** 생산지시 취소(사유 필수). 생산예정에서 빠진다. */
export async function cancelWorkOrderAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("production.plan");
    const input = cancelWorkOrderSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => cancelWorkOrder(tx, { actor: user, input, now: at }));
    revalidateProduction();
    return { ok: true, message: `생산지시 ${result.woNo} 을 취소했습니다.` };
  });
}
