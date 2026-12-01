"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { now, seoulDate } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { setActiveSchema } from "@/modules/master/validators";
import {
  acknowledgeHandover,
  assignPosition,
  cancelHandoverDraft,
  confirmHandover,
  saveHandoverDraft,
  savePosition,
  setPositionActive,
} from "./position-service";
import {
  acknowledgeHandoverSchema,
  assignPositionSchema,
  confirmHandoverSchema,
  handoverDraftSchema,
  positionIdSchema,
  positionSchema,
} from "./position-validators";

/**
 * 직무·담당자 배정·인수인계 액션(/duties).
 * 진입 권한은 duty.edit(부서장 이상) 또는 handover.write(사무 전원)이고, "자기 부서만"·"담당자 본인만"·
 * "부서장 직무는 user.manage"는 대상을 알게 된 뒤 service 가 검사한다.
 */
function revalidateDuties(): void {
  revalidatePath("/duties", "layout");
  revalidatePath("/master");
}

export async function savePositionAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("duty.edit");
    const input = positionSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => savePosition(tx, { actor: user, input, now: at }));
    revalidateDuties();
    return { ok: true, message: "직무를 저장했습니다." };
  });
}

export async function setPositionActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("duty.edit");
    const input = setActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setPositionActive(tx, { actor: user, ...input, now: at }));
    revalidateDuties();
    return { ok: true, message: input.isActive ? "다시 사용하도록 바꿨습니다." : "사용 중지했습니다." };
  });
}

export async function assignPositionAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("duty.edit");
    const input = assignPositionSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) =>
      assignPosition(tx, { actor: user, canManageUsers: can(user, "user.manage"), ...input, today: seoulDate(at), now: at }),
    );
    revalidateDuties();
    return { ok: true, message: "담당자를 지정했습니다." };
  });
}

export async function saveHandoverDraftAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("handover.write");
    const input = handoverDraftSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveHandoverDraft(tx, { actor: user, ...input, now: at }));
    revalidateDuties();
    return { ok: true, message: "인계 작성을 저장했습니다." };
  });
}

export async function cancelHandoverDraftAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("handover.write");
    const input = positionIdSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => cancelHandoverDraft(tx, { actor: user, ...input, now: at }));
    revalidateDuties();
    return { ok: true, message: "인계 작성을 취소했습니다." };
  });
}

export async function confirmHandoverAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("duty.edit");
    const { mode, ...input } = confirmHandoverSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) =>
      confirmHandover(tx, { actor: user, canManageUsers: can(user, "user.manage"), ...input, today: seoulDate(at), now: at }),
    );
    revalidateDuties();
    return { ok: true, message: mode === "vacant" ? "인계를 확정했습니다. 직무는 공석입니다." : "인계를 확정했습니다. 담당자가 바뀌었습니다." };
  });
}

export async function acknowledgeHandoverAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("handover.write");
    const input = acknowledgeHandoverSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => acknowledgeHandover(tx, { actor: user, ...input, now: at }));
    revalidateDuties();
    return { ok: true, message: "인수를 확인했습니다." };
  });
}
