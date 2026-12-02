"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { can, ForbiddenError } from "@/lib/authz";
import { now } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { formatAmount } from "@/lib/decimal";
import { deletePeriodCost, savePeriodCost } from "./service";
import { deletePeriodCostSchema, periodCostSchema } from "./validators";

/**
 * 보고(M11)의 Server Action: 월 손익의 기타비용 입력·삭제. `finance.edit`(관리) + 금액을 다루므로 view_amount 도 다시 확인한다.
 * 순서: 권한 → zod 검증 → service(한 트랜잭션, 감사 기록) → revalidatePath.
 */
function revalidateReports(): void {
  revalidatePath("/reports");
  revalidatePath("/dashboard");
}

export async function savePeriodCostAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("finance.edit");
    if (!can(user, "view_amount")) throw new ForbiddenError();
    const input = periodCostSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => savePeriodCost(tx, { actor: user, input, now: at }));
    revalidateReports();
    return { ok: true, message: `${input.label} ${formatAmount(input.amount)}원을 저장했습니다.` };
  });
}

export async function deletePeriodCostAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("finance.edit");
    if (!can(user, "view_amount")) throw new ForbiddenError();
    const { id } = deletePeriodCostSchema.parse(formToObject(formData));
    await withTx((tx) => deletePeriodCost(tx, { actor: user, id }));
    revalidateReports();
    return { ok: true, message: "삭제했습니다." };
  });
}
