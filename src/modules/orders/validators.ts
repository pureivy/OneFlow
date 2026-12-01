import { z } from "zod";
import { PARTNER_REGIONS, SALES_LEAD_STAGES } from "@/db/schema";
import { parseDecimal, toAmount, toQty } from "@/lib/decimal";
import { jsonLinesField } from "@/modules/inventory/validators";
import { MAX_ORDER_LINES } from "./labels";
import { optionalDate, optionalId, optionalText, requiredDate, requiredId, requiredText } from "@/modules/master/validators";

/** 발주·영업 진행 폼 검증. 수량·금액은 문자열로 받아 big.js 로 확인한 뒤 DB 형식 문자열로 돌려준다. */

const blank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");
const asText = (v: unknown) => (typeof v === "number" ? String(v) : v);

/** 수량 numeric(14,3): 0 보다 크고 소수 셋째 자리까지 */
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

/** 금액 numeric(16,2): 0 이상, 소수 둘째 자리까지 */
function amountText(label: string) {
  return z.preprocess(asText, z.string({ error: `${label}를 숫자로 입력해 주세요.` })).transform((value, ctx) => {
    const parsed = value.trim() === "" ? null : parseDecimal(value);
    if (parsed === null || parsed.lt(0)) {
      ctx.addIssue({ code: "custom", message: `${label}는 0 이상의 숫자로 입력해 주세요.` });
      return z.NEVER;
    }
    if (!parsed.round(2, 0).eq(parsed)) {
      ctx.addIssue({ code: "custom", message: `${label}는 소수 둘째 자리까지 입력할 수 있습니다.` });
      return z.NEVER;
    }
    if (parsed.gte("100000000000000")) {
      ctx.addIssue({ code: "custom", message: `${label}가 너무 큽니다.` });
      return z.NEVER;
    }
    return toAmount(parsed);
  });
}

/** 환율 numeric(18,6): 비우면 null(원화 발주는 서버가 1 로 둔다). 0 보다 커야 한다. */
const optionalExchangeRate = z.preprocess((v) => (blank(v) ? undefined : asText(v)), z.string().optional()).transform((value, ctx) => {
  if (value === undefined) return null;
  const parsed = parseDecimal(value);
  if (parsed === null || parsed.lte(0)) {
    ctx.addIssue({ code: "custom", message: "환율은 0 보다 큰 숫자로 입력해 주세요." });
    return z.NEVER;
  }
  if (!parsed.round(6, 0).eq(parsed)) {
    ctx.addIssue({ code: "custom", message: "환율은 소수 여섯째 자리까지 입력할 수 있습니다." });
    return z.NEVER;
  }
  if (parsed.gte("1000000000000")) {
    ctx.addIssue({ code: "custom", message: "환율이 너무 큽니다." });
    return z.NEVER;
  }
  return parsed.toFixed(6);
});

const revision = z.coerce.number({ error: "발주를 다시 열어 주세요." }).int("발주를 다시 열어 주세요.").min(0, "발주를 다시 열어 주세요.");
const reasonText = requiredText(200, "사유를 입력해 주세요.");

/** 발주 줄(폼이 JSON 으로 보낸다). id 가 있으면 기존 줄, 없으면 새 줄. */
export const orderLineSchema = z.object({
  id: z.preprocess((v) => (blank(v) ? undefined : v), z.coerce.number().int().positive().optional()),
  itemId: requiredId("품목을 선택해 주세요."),
  qty: qtyText,
  unitPrice: amountText("단가"),
  /** 줄 납기(비우면 발주의 납기) */
  dueOn: z.preprocess((v) => (v === null ? undefined : v), optionalDate),
  note: z.preprocess((v) => (v === null ? undefined : v), optionalText(200)),
  /** 기존 줄을 취소한다(수정 때만 의미가 있다) */
  isCancelled: z.preprocess((v) => v === true || v === "true", z.boolean()),
});
export type OrderLineInput = z.infer<typeof orderLineSchema>;

export const orderLinesSchema = z
  .array(orderLineSchema, { error: "품목을 한 줄 이상 넣어 주세요." })
  .min(1, "품목을 한 줄 이상 넣어 주세요.")
  .max(MAX_ORDER_LINES, `품목은 ${MAX_ORDER_LINES}줄까지 넣을 수 있습니다.`);

const orderHead = {
  dueOn: requiredDate("납기일을 입력해 주세요."),
  exchangeRate: optionalExchangeRate,
  shipTo: optionalText(200),
  partnerOrderRef: optionalText(50),
  note: optionalText(500),
  lines: jsonLinesField,
};

export const createOrderSchema = z
  .object({
    partnerId: requiredId("거래처를 선택해 주세요."),
    orderedOn: requiredDate("발주일을 입력해 주세요."),
    ...orderHead,
  })
  .refine((input) => input.dueOn >= input.orderedOn, { message: "납기일은 발주일보다 빠를 수 없습니다.", path: ["dueOn"] });
export type CreateOrderInput = Omit<z.infer<typeof createOrderSchema>, "lines"> & { lines: OrderLineInput[] };

export const updateOrderSchema = z.object({
  id: requiredId("발주를 찾을 수 없습니다."),
  revision,
  reason: reasonText,
  ...orderHead,
});
export type UpdateOrderInput = Omit<z.infer<typeof updateOrderSchema>, "lines"> & { lines: OrderLineInput[] };

export const cancelOrderSchema = z.object({
  id: requiredId("발주를 찾을 수 없습니다."),
  revision,
  reason: reasonText,
});
export type CancelOrderInput = z.infer<typeof cancelOrderSchema>;

/** 영업 진행 1건. 기존 거래처(partnerId) 또는 아직 거래처가 아닌 곳의 이름(prospectName) 중 하나만 채운다. */
export const leadSchema = z
  .object({
    id: optionalId,
    partnerId: optionalId,
    prospectName: optionalText(100),
    region: z.enum(PARTNER_REGIONS, { error: "국내·해외를 선택해 주세요." }),
    stage: z.enum(SALES_LEAD_STAGES, { error: "진행 단계를 선택해 주세요." }),
    expectedAmount: z.preprocess((v) => (blank(v) ? undefined : v), amountText("예상 금액").optional()).transform((v) => v ?? null),
    currency: z
      .preprocess((v) => (blank(v) ? "KRW" : v), z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "통화는 영문 3자리로 입력해 주세요(예: KRW, USD)."))
      .default("KRW"),
    note: optionalText(500),
    ownerPositionId: optionalId,
  })
  .superRefine((input, ctx) => {
    const hasPartner = input.partnerId !== undefined;
    const hasProspect = input.prospectName !== null;
    if (hasPartner === hasProspect) {
      ctx.addIssue({
        code: "custom",
        path: [hasPartner ? "prospectName" : "partnerId"],
        message: hasPartner ? "거래처를 골랐으면 잠재 거래처 이름은 비워 주세요." : "거래처를 고르거나 잠재 거래처 이름을 입력해 주세요.",
      });
    }
  });
export type LeadInput = z.infer<typeof leadSchema>;
