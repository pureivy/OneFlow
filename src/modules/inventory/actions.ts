"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { now } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { setActiveSchema } from "@/modules/master/validators";
import { saveItem, saveWarehouse, setItemActive, setWarehouseActive } from "./service";
import { itemSchema, warehouseSchema } from "./validators";

export async function saveItemAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    // 바코드는 한 칸(textarea)에 줄바꿈으로 여러 개를 넣는다. 스키마가 나눠서 검증한다.
    const input = itemSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveItem(tx, { actor: user, input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: "품목을 저장했습니다." };
  });
}

export async function setItemActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = setActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setItemActive(tx, { actor: user, ...input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: input.isActive ? "다시 사용하도록 바꿨습니다." : "사용 중지했습니다." };
  });
}

export async function saveWarehouseAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = warehouseSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveWarehouse(tx, { actor: user, input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: "창고를 저장했습니다." };
  });
}

export async function setWarehouseActiveAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("master.edit");
    const input = setActiveSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => setWarehouseActive(tx, { actor: user, ...input, now: at }));
    revalidatePath("/master");
    return { ok: true, message: input.isActive ? "다시 사용하도록 바꿨습니다." : "사용 중지했습니다." };
  });
}
