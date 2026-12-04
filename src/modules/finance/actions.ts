"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { can, ForbiddenError } from "@/lib/authz";
import { now, today } from "@/lib/clock";
import { withTx } from "@/lib/db";
import { formatAmount } from "@/lib/decimal";
import { UserError } from "@/lib/errors";
import { correctPurchaseReceiptPrice, setPurchaseReceiptPrice } from "@/modules/inventory/operations";
import { cancelShipment } from "@/modules/shipping/service";
import { cancelShipmentSchema } from "@/modules/shipping/validators";
import { cancelPurchaseOrder, closePurchaseOrder, createPurchaseOrder, updatePurchaseOrder } from "./purchase-service";
import { createPayment, deletePayment } from "./service";
import { correctReceiptPriceSchema, deletePaymentSchema, paymentSchema, purchaseOrderLinesSchema, purchaseOrderReasonSchema, purchaseOrderSchema, receiptPriceSchema } from "./validators";

/**
 * 재무(M10)의 Server Action. 순서: 권한 → zod 검증 → service(한 트랜잭션) → revalidatePath.
 * - 구매발주(등록·수정·취소·종결)는 `purchase.edit`(관리·생산·물류). 단가는 금액 권한자(view_amount)만 넣고 바꾼다.
 * - 입금·지급, 단가 미입력 입고의 단가 입력은 `finance.edit`(관리). 금액을 다루므로 view_amount 도 다시 확인한다.
 */
function revalidateFinance(): void {
  revalidatePath("/finance");
  revalidatePath("/dashboard");
}

function parseLines<T>(schema: z.ZodType<T>, raw: unknown[]): T {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const index = typeof issue.path[0] === "number" ? issue.path[0] : null;
  throw new UserError(index === null ? issue.message : `${index + 1}번째 줄: ${issue.message}`);
}

/** 구매발주 등록(id 없음)·수정(id + 버전). */
export async function savePurchaseOrderAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("purchase.edit");
    const { lines: raw, ...head } = purchaseOrderSchema.parse(formToObject(formData));
    const lines = parseLines(purchaseOrderLinesSchema, raw);
    const canSetPrice = can(user, "view_amount");
    const [at, todayStr] = [await now(), await today()];
    let message: string;
    if (head.id === undefined) {
      const created = await withTx((tx) =>
        createPurchaseOrder(tx, { actor: user, input: { partnerId: head.partnerId!, orderedOn: head.orderedOn!, expectedOn: head.expectedOn, note: head.note, lines }, canSetPrice, today: todayStr, now: at }),
      );
      message = `${created.poNo} 구매발주를 등록했습니다.`;
    } else {
      const saved = await withTx((tx) => updatePurchaseOrder(tx, { actor: user, input: { id: head.id!, version: head.version!, expectedOn: head.expectedOn, note: head.note, lines }, canSetPrice, now: at }));
      message = saved.status === "closed" ? "저장했습니다. 모든 줄이 입고돼 종결됐습니다." : "저장했습니다.";
    }
    revalidateFinance();
    revalidatePath("/inventory");
    revalidatePath("/floor/receive");
    return { ok: true, message };
  });
}

export async function cancelPurchaseOrderAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("purchase.edit");
    const { id, reason } = purchaseOrderReasonSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => cancelPurchaseOrder(tx, { actor: user, id, reason, now: at }));
    revalidateFinance();
    revalidatePath("/inventory");
    revalidatePath("/floor/receive");
    return { ok: true, message: "구매발주를 취소했습니다." };
  });
}

export async function closePurchaseOrderAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("purchase.edit");
    const { id, reason } = purchaseOrderReasonSchema.parse(formToObject(formData));
    const at = await now();
    await withTx((tx) => closePurchaseOrder(tx, { actor: user, id, reason, now: at }));
    revalidateFinance();
    revalidatePath("/inventory");
    revalidatePath("/floor/receive");
    return { ok: true, message: "구매발주를 종결했습니다." };
  });
}

/** 입금·지급 등록(거래처 단위). */
export async function createPaymentAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("finance.edit");
    if (!can(user, "view_amount")) throw new ForbiddenError();
    const input = paymentSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    await withTx((tx) => createPayment(tx, { actor: user, input, today: todayStr, now: at }));
    revalidateFinance();
    return { ok: true, message: `${input.direction === "in" ? "입금" : "지급"} ${formatAmount(input.amount)}원을 등록했습니다.` };
  });
}

/** 입금·지급 삭제(사유 필수. 지운 행은 감사 로그에 남는다). */
export async function deletePaymentAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("finance.edit");
    if (!can(user, "view_amount")) throw new ForbiddenError();
    const { id, reason } = deletePaymentSchema.parse(formToObject(formData));
    await withTx((tx) => deletePayment(tx, { actor: user, id, reason }));
    revalidateFinance();
    return { ok: true, message: "삭제했습니다." };
  });
}

/** 단가 미입력 입고에 단가를 넣는다 → 매입 생성 + 입고 단가 + (비어 있을 때만) LOT 단가. */
export async function setReceiptPriceAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("finance.edit");
    if (!can(user, "view_amount")) throw new ForbiddenError();
    const { receiptId, unitPrice } = receiptPriceSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => setPurchaseReceiptPrice(tx, { actor: user, receiptId, unitPrice, now: at }));
    revalidateFinance();
    revalidatePath("/inventory");
    return { ok: true, message: `${result.receiptNo}: 매입 ${formatAmount(result.totalAmount)}원(부가세 포함)을 만들었습니다.` };
  });
}

/** 입고 단가 정정(2026-12-04): 매입 되돌림(오늘) + 입고·LOT 단가 변경 + 새 매입(오늘). 재고는 그대로, 이미 굳은 원가는 다시 계산하지 않는다. */
export async function correctReceiptPriceAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("finance.edit");
    if (!can(user, "view_amount")) throw new ForbiddenError();
    const { receiptId, unitPrice, reason } = correctReceiptPriceSchema.parse(formToObject(formData));
    const [at, todayStr] = [await now(), await today()];
    const result = await withTx((tx) => correctPurchaseReceiptPrice(tx, { actor: user, receiptId, unitPrice, reason, today: todayStr, now: at }));
    revalidateFinance();
    revalidatePath("/inventory");
    return { ok: true, message: `${result.receiptNo}: 원 매입을 되돌리고 새 매입 ${formatAmount(result.totalAmount)}원(부가세 포함)을 만들었습니다.` };
  });
}

/**
 * 매출 취소(finance.edit + view_amount, 2026-12-04): 매출이 있는 확정 출고를 취소한다. 재고는 원 LOT·원 창고로 돌아오고(adjust +),
 * 매출은 오늘 날짜의 음수 cancel 행으로 되돌리며, 발주는 다시 열린다. 반품·교환이 접수된 출고는 service 가 거부한다.
 * 다시 입력: 발주 단가를 고친 뒤 새 출고계획 → 사무 확정(물건이 이미 나갔으므로).
 */
export async function cancelSaleAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("finance.edit");
    if (!can(user, "view_amount")) throw new ForbiddenError();
    const { shipmentId, reason } = cancelShipmentSchema.parse(formToObject(formData));
    const at = await now();
    const result = await withTx((tx) => cancelShipment(tx, { actor: user, shipmentId, reason, now: at, cancelSale: true }));
    revalidateFinance();
    for (const path of ["/shipments", "/orders", "/inventory", "/reports"]) revalidatePath(path);
    return { ok: true, message: result.cancelInvoiceNo ? `출고와 매출을 취소했습니다(취소 매출 ${result.cancelInvoiceNo}). 발주에서 새 출고계획을 만들어 다시 확정하세요.` : "출고를 취소했습니다." };
  });
}
