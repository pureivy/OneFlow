"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { now } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { setActiveSchema } from "@/modules/master/validators";
import { saveManual, savePositionDuty, setManualActive, setPositionDutyActive } from "./service";
import { manualSchema, positionDutySchema } from "./validators";

/**
 * 업무분장·매뉴얼 액션(/duties). 진입 권한은 duty.edit / manual.edit(부서장 이상)이고,
 * "자기 부서만"은 대상의 부서를 알게 된 뒤 service 가 검사한다.
 */
export async function savePositionDutyAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("duty.edit");
    const input = positionDutySchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => savePositionDuty(tx, { actor: user, input, now: at }));
    revalidatePath("/duties", "layout");
    return { ok: true, message: "업무분장 항목을 저장했습니다." };
  });
}

export async function setPositionDutyActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("duty.edit");
    const input = setActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setPositionDutyActive(tx, { actor: user, ...input, now: at }));
    revalidatePath("/duties", "layout");
    return { ok: true, message: input.isActive ? "다시 사용하도록 바꿨습니다." : "사용 중지했습니다." };
  });
}

/** 저장한 매뉴얼의 id(새로 만든 뒤 그 매뉴얼로 이동할 때 쓴다) */
export type SavedManual = { manualId: number };

export async function saveManualAction(_prev: ActionResult<SavedManual> | null, formData: FormData): Promise<ActionResult<SavedManual>> {
  return runAction<SavedManual>(async () => {
    const user = await requireActionUser("manual.edit");
    const input = manualSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => saveManual(tx, { actor: user, input, now: at }));
    revalidatePath("/duties", "layout");
    return {
      ok: true,
      message: input.id === undefined ? "매뉴얼을 만들었습니다." : result.versionAdded ? `매뉴얼을 개정했습니다(${result.versionNo}판).` : "매뉴얼을 저장했습니다.",
      data: { manualId: result.manualId },
    };
  });
}

export async function setManualActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("manual.edit");
    const input = setActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setManualActive(tx, { actor: user, ...input, now: at }));
    revalidatePath("/duties", "layout");
    return { ok: true, message: input.isActive ? "매뉴얼을 다시 사용합니다." : "매뉴얼을 보관했습니다." };
  });
}
