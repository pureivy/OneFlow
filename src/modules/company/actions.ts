"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { now } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { setActiveSchema } from "@/modules/master/validators";
import { savePartner, setPartnerActive } from "./service";
import { partnerSchema } from "./validators";

export async function savePartnerAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = partnerSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => savePartner(tx, { actor: user, input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: "거래처를 저장했습니다." };
  });
}

export async function setPartnerActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = setActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setPartnerActive(tx, { actor: user, ...input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: input.isActive ? "다시 사용하도록 바꿨습니다." : "사용 중지했습니다." };
  });
}
