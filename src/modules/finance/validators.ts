import { z } from "zod";
import { PAYMENT_DIRECTIONS } from "@/db/schema";
import { parseDecimal, toAmount, toQty } from "@/lib/decimal";
import { jsonLinesField } from "@/modules/inventory/validators";
import { optionalDate, optionalId, optionalText, requiredDate, requiredId, requiredText } from "@/modules/master/validators";
import { MAX_PURCHASE_ORDER_LINES } from "./labels";

/** 재무 폼 검증(M10). 수량·금액은 문자열로 받아 big.js 로 확인한 뒤 DB 형식 문자열로 돌려준다. */

const blank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");
const asText = (v: unknown) => (typeof v === "number" ? String(v) : v);

const qtyText = z.preprocess(asText, z.string({ error: "수량을 숫자로 입력해 주세요." })).transform((value, ctx) => {
  const parsed = value.trim() === "" ? null : parseDecimal(value);
  if (parsed === null) {
    ctx.addIssue({ code: "custom", message: "수량을 숫자로 입력해 주세요." });
    return z.NEVER;
  }
  if (parsed.lte(0)) {
    ctx.addIssue({ code: "custom", message: "수량은 0 보다 커야 합니다." });
    return z.NEVER;
  }
  if (!parsed.round(3, 0).eq(parsed)) {
    ctx.addIssue({ code: "custom", message: "수량은 소수 셋째 자리까지 입력할 수 있습니다." });
    return z.NEVER;
  }
  if (parsed.gte("100000000000")) {
    ctx.addIssue({ code: "custom", message: "수량이 너무 큽니다." });
    return z.NEVER;
  }
  return toQty(parsed);
});

/** 금액 numeric(16,2). `positive` 면 0 보다 커야 한다. */
function amountText(label: string, options: { positive?: boolean; vowel?: boolean } = {}) {
  // 조사: 받침 없는 말(단가)은 를·는·가, 있는 말(금액)은 을·은·이
  const [eul, eun, i] = options.vowel ? ["를", "는", "가"] : ["을", "은", "이"];
  return z.preprocess(asText, z.string({ error: `${label}${eul} 숫자로 입력해 주세요.` })).transform((value, ctx) => {
    const parsed = value.trim() === "" ? null : parseDecimal(value);
    if (parsed === null || parsed.lt(0) || (options.positive && parsed.eq(0))) {
      ctx.addIssue({ code: "custom", message: options.positive ? `${label}${eun} 0 보다 큰 숫자로 입력해 주세요.` : `${label}${eun} 0 이상의 숫자로 입력해 주세요.` });
      return z.NEVER;
    }
    if (!parsed.round(2, 0).eq(parsed)) {
      ctx.addIssue({ code: "custom", message: `${label}${eun} 소수 둘째 자리까지 입력할 수 있습니다.` });
      return z.NEVER;
    }
    if (parsed.gte("100000000000000")) {
      ctx.addIssue({ code: "custom", message: `${label}${i} 너무 큽니다.` });
      return z.NEVER;
    }
    return toAmount(parsed);
  });
}

/** 단가: 비우면 null(금액 권한이 없는 사람의 폼에는 칸이 없다) */
const optionalPrice = z.preprocess((v) => (blank(v) ? undefined : asText(v)), z.string().optional()).transform((value, ctx) => {
  if (value === undefined) return null;
  const parsed = parseDecimal(value);
  if (parsed === null || parsed.lt(0)) {
    ctx.addIssue({ code: "custom", message: "단가는 0 이상의 숫자로 입력해 주세요." });
    return z.NEVER;
  }
  if (!parsed.round(2, 0).eq(parsed)) {
    ctx.addIssue({ code: "custom", message: "단가는 소수 둘째 자리까지 입력할 수 있습니다." });
    return z.NEVER;
  }
  if (parsed.gte("100000000000000")) {
    ctx.addIssue({ code: "custom", message: "단가가 너무 큽니다." });
    return z.NEVER;
  }
  return toAmount(parsed);
});

const reasonText = requiredText(200, "사유를 입력해 주세요.");
const version = z.coerce.number({ error: "구매발주를 다시 열어 주세요." }).int("구매발주를 다시 열어 주세요.").min(0, "구매발주를 다시 열어 주세요.");

/** 구매발주 줄(폼이 JSON 으로 보낸다). id 가 있으면 기존 줄, 없으면 새 줄. */
export const purchaseOrderLineSchema = z.object({
  id: z.preprocess((v) => (blank(v) ? undefined : v), z.coerce.number().int().positive().optional()),
  itemId: requiredId("품목을 선택해 주세요."),
  qty: qtyText,
  unitPrice: optionalPrice,
  isCancelled: z.preprocess((v) => v === true || v === "true", z.boolean()),
  note: optionalText(200),
});
export type PurchaseOrderLineFormInput = z.infer<typeof purchaseOrderLineSchema>;

export const purchaseOrderLinesSchema = z
  .array(purchaseOrderLineSchema, { error: "품목을 한 줄 이상 넣어 주세요." })
  .min(1, "품목을 한 줄 이상 넣어 주세요.")
  .max(MAX_PURCHASE_ORDER_LINES, `한 구매발주에 ${MAX_PURCHASE_ORDER_LINES}줄까지 넣을 수 있습니다.`);

/** 구매발주 등록·수정. id 가 있으면 수정(공급처·발주일은 바꾸지 않는다) */
export const purchaseOrderSchema = z
  .object({
    id: optionalId,
    version: z.preprocess((v) => (blank(v) ? undefined : v), version.optional()),
    partnerId: z.preprocess((v) => (blank(v) ? undefined : v), z.coerce.number().int().positive().optional()),
    orderedOn: optionalDate,
    expectedOn: optionalDate,
    note: optionalText(500),
    lines: jsonLinesField,
  })
  .superRefine((input, ctx) => {
    if (input.id === null || input.id === undefined) {
      if (input.partnerId === undefined) ctx.addIssue({ code: "custom", message: "공급처를 선택해 주세요.", path: ["partnerId"] });
      if (!input.orderedOn) ctx.addIssue({ code: "custom", message: "발주일을 입력해 주세요.", path: ["orderedOn"] });
    } else if (input.version === undefined) ctx.addIssue({ code: "custom", message: "구매발주를 다시 열어 주세요.", path: ["version"] });
    if (input.orderedOn && input.expectedOn && input.expectedOn < input.orderedOn) ctx.addIssue({ code: "custom", message: "입고 예정일은 발주일보다 빠를 수 없습니다.", path: ["expectedOn"] });
  });

export const purchaseOrderReasonSchema = z.object({ id: requiredId("구매발주를 찾을 수 없습니다."), reason: reasonText });

export const paymentSchema = z.object({
  partnerId: requiredId("거래처를 선택해 주세요."),
  direction: z.enum(PAYMENT_DIRECTIONS, { error: "입금·지급 중 하나를 선택해 주세요." }),
  amount: amountText("금액", { positive: true }),
  paidOn: requiredDate("날짜를 입력해 주세요."),
  method: optionalText(50),
  note: optionalText(200),
});

export const deletePaymentSchema = z.object({ id: requiredId("입금·지급 기록을 찾을 수 없습니다."), reason: reasonText });

export const receiptPriceSchema = z.object({
  receiptId: requiredId("구매 입고를 찾을 수 없습니다."),
  unitPrice: amountText("단가", { vowel: true }),
});

/** 입고 단가 정정(2026-12-04): 매입을 되돌리고 새 단가로 다시 만든다. 사유 필수 */
export const correctReceiptPriceSchema = z.object({
  receiptId: requiredId("구매 입고를 찾을 수 없습니다."),
  unitPrice: amountText("단가", { vowel: true }),
  reason: reasonText,
});
