"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { ForbiddenError } from "@/lib/authz";
import { now, today } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { formatQty } from "@/lib/decimal";
import { newPadRequestId, withPadRequest } from "@/modules/inventory/pad-request";
import { cancelShipment, createReturn, officeConfirmShipment, createShipment, inspectReturn, reallocateShipment, receiveReturn, saveShipmentInfo } from "./service";
import { cancelShipmentSchema, createReturnSchema, officeConfirmSchema, createShipmentSchema, inspectReturnSchema, returnIdSchema, shipmentIdSchema, shipmentInfoSchema } from "./validators";

/**
 * 출고·물류 사무 화면의 액션(M9).
 * - 출고계획 등록·정보 저장·다시 할당·취소: `shipment.plan`(물류 부서장·직원). 반품·교환: `return.manage`(물류·영업).
 * - 스캔과 출고 확정은 패드 액션(floor-actions.ts)만 한다. 사무 화면에서는 확정하지 않는다(오출고 방지의 스캔을 건너뛰지 않게).
 */
function revalidateShipping(): void {
  for (const path of ["/shipments", "/floor/ship", "/orders", "/inventory", "/dashboard", "/finance"]) revalidatePath(path);
}

const shortageText = (shortages: { itemName: string; unit: string; shortage: string }[]) =>
  shortages.length === 0 ? "" : ` 재고가 모자라 잡지 못한 수량이 있습니다: ${shortages.map((s) => `${s.itemName} ${formatQty(s.shortage)} ${s.unit}`).join(", ")}`;

/**
 * 출고계획 등록. 폼의 요청 번호(`requestId`)로 재전송을 막는다(사무 구매 입고와 같은 방식): 같은 번호가 다시 오면
 * 다시 만들지 않고 처음 결과를 돌려준다. 화면은 성공한 뒤에만 응답의 `nextRequestId` 로 번호를 바꾼다.
 */
export async function createShipmentAction(
  _prev: ActionResult<{ id: number; nextRequestId: string }> | null,
  formData: FormData,
): Promise<ActionResult<{ id: number; nextRequestId: string }>> {
  return runAction(async () => {
    const user = await requireActionUser("shipment.plan");
    const { requestId, ...input } = createShipmentSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const { result: created } = await withTx((tx) =>
      withPadRequest(tx, requestId, "office.shipment.create", () => createShipment(tx, { actor: user, input, today: todayStr, now: at }), { userId: user.id }),
    );
    revalidateShipping();
    return {
      ok: true,
      message: `출고계획 ${created.shipmentNo} 을 만들었습니다.${shortageText(created.shortages)}`,
      data: { id: created.id, nextRequestId: newPadRequestId() },
    };
  });
}

export async function saveShipmentInfoAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("shipment.plan");
    const input = shipmentInfoSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const saved = await withTx((tx) => saveShipmentInfo(tx, { actor: user, input: { ...input, plannedOn: input.plannedOn ?? undefined, deliveryStatus: input.deliveryStatus ?? undefined }, today: todayStr, now: at }));
    revalidateShipping();
    return { ok: true, message: saved.reallocated ? `저장했습니다. 바뀐 예정일 기준으로 재고를 다시 할당했습니다.${shortageText(saved.shortages)}` : "저장했습니다." };
  });
}

export async function reallocateShipmentAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("shipment.plan");
    const { shipmentId } = shipmentIdSchema.parse(formToObject(formData));
    const at = await now();
    const { shortages } = await withTx((tx) => reallocateShipment(tx, { actor: user, shipmentId, now: at }));
    revalidateShipping();
    return { ok: true, message: `다시 할당했습니다.${shortageText(shortages)}` };
  });
}

export async function cancelShipmentAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("shipment.plan");
    const { shipmentId, reason } = cancelShipmentSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => cancelShipment(tx, { actor: user, shipmentId, reason, now: at }));
    revalidateShipping();
    return { ok: true, message: "출고를 취소했습니다." };
  });
}

/** 반품·교환 접수. 출고계획 등록과 같은 요청 번호 방식으로 재전송(두 번 누름)을 막는다. */
export async function createReturnAction(
  _prev: ActionResult<{ nextRequestId: string }> | null,
  formData: FormData,
): Promise<ActionResult<{ nextRequestId: string }>> {
  return runAction(async () => {
    const user = await requireActionUser("return.manage");
    const { requestId, ...input } = createReturnSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const { result: created } = await withTx((tx) =>
      withPadRequest(tx, requestId, "office.return.create", () => createReturn(tx, { actor: user, input, today: todayStr, now: at }), { userId: user.id }),
    );
    revalidateShipping();
    return { ok: true, message: `${created.returnNo} 을 접수했습니다.`, data: { nextRequestId: newPadRequestId() } };
  });
}

export async function receiveReturnAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("return.manage");
    const { returnId } = returnIdSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => receiveReturn(tx, { actor: user, returnId, now: at }));
    revalidateShipping();
    return { ok: true, message: "입고를 확인했습니다." };
  });
}

export async function inspectReturnAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("return.manage");
    const input = inspectReturnSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => inspectReturn(tx, { actor: user, input, now: at }));
    revalidateShipping();
    return { ok: true, message: `검수를 마쳤습니다(재입고 ${result.restocked}줄, 폐기 ${result.scrapped}줄).` };
  });
}

/**
 * 사무 PC 출고 확정(shipment.plan = 물류 부서장·직원, 2026-12-04). 현장 단말은 거부한다(패드는 LOT 을 찍어 확정한다).
 * 저장된 할당대로 담아 확정한다 — 사유가 출고에 남고 목록·패널에 "사무 확정"으로 보인다.
 */
export async function officeConfirmShipmentAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("shipment.plan");
    if (user.role === "floor") throw new ForbiddenError();
    const { shipmentId, reason, partial } = officeConfirmSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const result = await withTx((tx) => officeConfirmShipment(tx, { actor: user, shipmentId, reason, partial, today: todayStr, now: at }));
    revalidateShipping();
    revalidatePath("/finance");
    return { ok: true, message: `${result.shipmentNo} 을(를) 확정했습니다. 거래명세서 ${result.statementNo}.` };
  });
}
