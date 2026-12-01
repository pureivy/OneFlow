"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { now, today } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { cancelOrder, createOrder, saveLead, updateOrder } from "./service";
import { cancelOrderSchema, createOrderSchema, leadSchema, orderLinesSchema, updateOrderSchema, type OrderLineInput } from "./validators";

/** 줄 목록(JSON)을 검증한다. 틀린 줄은 "n번째 줄: 문구"로 알려 준다. */
function parseLines(raw: unknown[]): OrderLineInput[] {
  const result = orderLinesSchema.safeParse(raw);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const index = typeof issue.path[0] === "number" ? issue.path[0] : null;
  throw new UserError(index === null ? issue.message : `${index + 1}번째 줄: ${issue.message}`);
}

/** 발주가 바뀌면 보드와 현황판(발주 패널·주의 필요)이 함께 달라진다. */
function revalidateOrders(): void {
  revalidatePath("/orders");
  revalidatePath("/dashboard");
}

/** 발주 등록(order.edit = 영업 부서장·직원, 대표, 시스템 관리자). 등록 즉시 확정이다. */
export async function createOrderAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("order.edit");
    const { lines: raw, ...head } = createOrderSchema.parse(formToObject(formData));
    const lines = parseLines(raw);
    const [at, todayStr] = [await now(), await today()];
    const created = await withTx((tx) => createOrder(tx, { actor: user, input: { ...head, lines }, today: todayStr, now: at }));
    revalidateOrders();
    return { ok: true, message: `발주 ${created.orderNo} 을 등록했습니다.` };
  });
}

/** 발주 변경(사유 필수). 변경 이력 1건이 남고 생산·물류에 알림이 간다. */
export async function updateOrderAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("order.edit");
    const { lines: raw, ...head } = updateOrderSchema.parse(formToObject(formData));
    const lines = parseLines(raw);
    const [at, todayStr] = [await now(), await today()];
    const result = await withTx((tx) => updateOrder(tx, { actor: user, input: { ...head, lines }, today: todayStr, now: at }));
    revalidateOrders();
    return { ok: true, message: result.status === "closed" ? "발주를 변경했습니다. 남은 수량이 없어 종결됐습니다." : "발주를 변경했습니다." };
  });
}

/** 발주 취소(사유 필수). 출고가 걸려 있으면 service 가 막는다. */
export async function cancelOrderAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("order.edit");
    const input = cancelOrderSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    await withTx((tx) => cancelOrder(tx, { actor: user, input, today: todayStr, now: at }));
    revalidateOrders();
    return { ok: true, message: "발주를 취소했습니다." };
  });
}

/** 영업 진행 등록·수정(lead.edit = 영업 부서장·직원, 대표, 시스템 관리자) */
export async function saveLeadAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("lead.edit");
    const input = leadSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => saveLead(tx, { actor: user, input, now: at, canAmount: can(user, "view_amount") }));
    revalidateOrders();
    return { ok: true, message: "영업 진행을 저장했습니다." };
  });
}
