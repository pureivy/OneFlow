import { z } from "zod";
import { DELIVERY_METHODS, DELIVERY_STATUSES, RETURN_DISPOSITIONS, SALES_RETURN_KINDS, SHIPMENT_KINDS } from "@/db/schema";
import { isDateString } from "@/lib/dates";
import { checkbox } from "@/modules/master/validators";
import { MAX_SHIPMENT_LINES } from "./labels";

/** 출고 폼 검증(서버 전용 import 없음). 수량은 문자열로 받아 service 가 검사한다. */
const blank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");
const requiredId = (message: string) => z.coerce.number({ error: message }).int(message).positive(message);
const optionalId = z.preprocess((v) => (blank(v) ? undefined : v), z.coerce.number().int().positive().optional()).transform((v) => v ?? null);
const optionalText = (max: number) =>
  z.preprocess((v) => (blank(v) ? undefined : v), z.string().trim().max(max, `${max}자 이내로 입력해 주세요.`).optional()).transform((v) => v ?? null);
const qtyText = z
  .string({ error: "수량을 입력해 주세요." })
  .trim()
  .regex(/^\d{1,9}(\.\d{1,3})?$/, "수량은 0 보다 큰 숫자(소수 셋째 자리까지)로 입력해 주세요.");
const dateText = (message: string) => z.string({ error: message }).refine(isDateString, message);
const reasonText = z.string({ error: "사유를 입력해 주세요." }).trim().min(1, "사유를 입력해 주세요.").max(200, "사유는 200자 이내로 입력해 주세요.");
const requestId = z.string({ error: "요청 번호가 없습니다. 화면을 새로 고쳐 주세요." }).uuid("요청 번호가 올바르지 않습니다. 화면을 새로 고쳐 주세요.");

function jsonArray<T extends z.ZodType>(schema: T, message: string) {
  return z.string({ error: message }).transform((value, ctx) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      ctx.addIssue({ code: "custom", message });
      return z.NEVER;
    }
    const result = z.array(schema).min(1, message).max(MAX_SHIPMENT_LINES, `한 번에 ${MAX_SHIPMENT_LINES}줄까지 넣을 수 있습니다.`).safeParse(parsed);
    if (!result.success) {
      ctx.addIssue({ code: "custom", message: result.error.issues[0]?.message ?? message });
      return z.NEVER;
    }
    return result.data as z.infer<T>[];
  });
}

const deliveryMethod = z.preprocess((v) => (blank(v) ? undefined : v), z.enum(DELIVERY_METHODS, { error: "배송 방식을 다시 골라 주세요." }).optional()).transform((v) => v ?? null);

export const createShipmentSchema = z.object({
  requestId,
  kind: z.enum(SHIPMENT_KINDS, { error: "출고 구분을 골라 주세요." }),
  salesOrderId: optionalId,
  partnerId: optionalId,
  salesReturnId: optionalId,
  plannedOn: dateText("출고 예정일을 입력해 주세요."),
  shipTo: optionalText(200),
  deliveryMethod,
  note: optionalText(500),
  lines: jsonArray(z.object({ salesOrderLineId: optionalId, itemId: optionalId, qty: qtyText }), "출고할 품목을 한 줄 이상 넣어 주세요."),
});

export const shipmentInfoSchema = z.object({
  shipmentId: requiredId("출고를 찾을 수 없습니다."),
  plannedOn: z.preprocess((v) => (blank(v) ? undefined : v), dateText("출고 예정일 형식이 맞지 않습니다.").optional()).transform((v) => v ?? null),
  shipTo: optionalText(200),
  deliveryMethod,
  carrier: optionalText(50),
  trackingNo: optionalText(50),
  deliveryStatus: z.preprocess((v) => (blank(v) ? undefined : v), z.enum(DELIVERY_STATUSES, { error: "배송 상태를 다시 골라 주세요." }).optional()).transform((v) => v ?? null),
  note: optionalText(500),
});

export const shipmentIdSchema = z.object({ shipmentId: requiredId("출고를 찾을 수 없습니다.") });
export const cancelShipmentSchema = z.object({ shipmentId: requiredId("출고를 찾을 수 없습니다."), reason: reasonText });

export const createReturnSchema = z.object({
  requestId,
  shipmentId: requiredId("출고를 찾을 수 없습니다."),
  kind: z.enum(SALES_RETURN_KINDS, { error: "반품·교환 중 하나를 골라 주세요." }),
  reason: reasonText,
  note: optionalText(500),
  lines: jsonArray(z.object({ shipmentPickId: requiredId("LOT 을 찾을 수 없습니다."), qty: qtyText }), "반품할 LOT 과 수량을 넣어 주세요."),
});
export const returnIdSchema = z.object({ returnId: requiredId("반품을 찾을 수 없습니다.") });
export const inspectReturnSchema = z.object({
  returnId: requiredId("반품을 찾을 수 없습니다."),
  lines: jsonArray(z.object({ lineId: requiredId("반품 줄을 찾을 수 없습니다."), disposition: z.enum(RETURN_DISPOSITIONS, { error: "재입고·폐기 중 하나를 골라 주세요." }), warehouseId: optionalId }), "줄마다 재입고·폐기를 골라 주세요."),
});

// ── 패드 ──
export const floorScanSchema = z.object({
  shipmentId: requiredId("출고를 찾을 수 없습니다."),
  code: z.string({ error: "라벨을 읽지 못했습니다." }).trim().min(1, "라벨을 읽지 못했습니다.").max(64, "라벨을 읽지 못했습니다."),
});
export const floorPickSchema = z.object({
  requestId,
  shipmentId: requiredId("출고를 찾을 수 없습니다."),
  lotId: requiredId("LOT 을 찾을 수 없습니다."),
  qty: qtyText,
  acceptOlderLot: z.preprocess((v) => v === "true" || v === true, z.boolean()),
});
export const floorResetPickSchema = z.object({ requestId, shipmentId: requiredId("출고를 찾을 수 없습니다."), pickId: requiredId("스캔 기록을 찾을 수 없습니다.") });
export const floorConfirmSchema = z.object({ requestId, shipmentId: requiredId("출고를 찾을 수 없습니다."), partial: z.preprocess((v) => v === "true" || v === true, z.boolean()) });

/** 사무 PC 출고 확정(2026-12-04): 사유 필수, 할당이 계획보다 적으면 부분출고 표시 */
export const officeConfirmSchema = z.object({ shipmentId: requiredId("출고를 찾을 수 없습니다."), reason: reasonText, partial: checkbox });
