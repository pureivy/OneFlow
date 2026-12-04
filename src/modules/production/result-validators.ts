import { z } from "zod";
import { QC_CHECK_TYPES } from "@/db/schema";
import { parseDecimal, toAmount, toQty } from "@/lib/decimal";
import { checkbox, optionalId, optionalText, requiredId, requiredText } from "@/modules/master/validators";
import { MAX_CONSUMPTION_LINES, MAX_WORK_MINUTES } from "./result-labels";

/** 생산 실적·품질·설정(M7) 폼 검증. 수량은 문자열로 받아 big.js 로 확인한 뒤 DB 형식 문자열로 돌려준다. */

const asText = (v: unknown) => (typeof v === "number" ? String(v) : v);
const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

/** 수량 numeric(14,3). allowZero 면 0 이상, 아니면 0 보다 커야 한다. 빈 값은 allowZero 일 때 0 으로 본다. */
function qtyText(label: string, options: { allowZero?: boolean } = {}) {
  return z.preprocess(asText, z.string({ error: `${label}을 숫자로 입력해 주세요.` }).optional()).transform((value, ctx) => {
    const text = (value ?? "").trim();
    if (text === "" && options.allowZero) return toQty(0);
    const parsed = text === "" ? null : parseDecimal(text);
    if (parsed === null) {
      ctx.addIssue({ code: "custom", message: `${label}을 숫자로 입력해 주세요.` });
      return z.NEVER;
    }
    if (options.allowZero ? parsed.lt(0) : parsed.lte(0)) {
      ctx.addIssue({ code: "custom", message: options.allowZero ? `${label}은 0 이상이어야 합니다.` : `${label}은 0 보다 커야 합니다.` });
      return z.NEVER;
    }
    if (!parsed.round(3, 0).eq(parsed)) {
      ctx.addIssue({ code: "custom", message: `${label}은 소수 셋째 자리까지 입력할 수 있습니다.` });
      return z.NEVER;
    }
    if (parsed.gte("100000000000")) {
      ctx.addIssue({ code: "custom", message: `${label}이 너무 큽니다.` });
      return z.NEVER;
    }
    return toQty(parsed);
  });
}

/** 폼은 목록을 JSON 문자열 한 칸으로 보낸다. 비어 있으면 빈 목록. */
const jsonArray = z.preprocess(blankToUndefined, z.string().optional()).transform((value, ctx) => {
  if (value === undefined) return [] as unknown[];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed as unknown[];
  } catch {
    // 아래에서 오류로 처리한다
  }
  ctx.addIssue({ code: "custom", message: "입력한 목록을 읽을 수 없습니다." });
  return z.NEVER;
});

const requestId = z
  .string({ error: "요청 번호가 없습니다. 화면을 새로 고친 뒤 다시 시도해 주세요." })
  .min(1, "요청 번호가 없습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.");
const workOrderId = requiredId("생산지시를 찾을 수 없습니다.");
const positiveId = z.coerce.number().int().positive();

// ───────────────────────── 패드 ─────────────────────────

/** 작업 시작: 작업자 본인은 서버 세션에서 읽고, 함께 일하는 작업자만 받는다 */
export const floorStartSchema = z.object({
  requestId,
  workOrderId,
  extraWorkerIds: jsonArray.pipe(z.array(positiveId, { error: "작업자를 다시 골라 주세요." }).max(30, "작업자가 너무 많습니다.")),
});

export const consumptionLineSchema = z.object({
  lotId: requiredId("투입 LOT 을 찾을 수 없습니다."),
  warehouseId: requiredId("투입 LOT 의 창고를 찾을 수 없습니다."),
  qty: qtyText("투입 수량"),
});
export type ConsumptionLineInput = z.infer<typeof consumptionLineSchema>;

const resultBody = {
  workOrderId,
  goodQty: qtyText("양품 수량", { allowZero: true }),
  defectQty: qtyText("불량 수량", { allowZero: true }),
  lossQty: qtyText("로스 수량", { allowZero: true }),
  defectReason: optionalText(100),
  lossReason: optionalText(100),
  /** 양품을 넣을 창고(양품이 있으면 필수 — service 가 검사한다) */
  warehouseId: optionalId.transform((v) => v ?? null),
  consumptions: jsonArray.pipe(z.array(consumptionLineSchema).max(MAX_CONSUMPTION_LINES, `자재는 한 번에 ${MAX_CONSUMPTION_LINES}줄까지 넣을 수 있습니다.`)),
  /** BOM 에 없는 자재를 넣었을 때의 사유 */
  offBomReason: optionalText(100),
};
export const productionResultSchema = z.object(resultBody);
export type ProductionResultInput = z.infer<typeof productionResultSchema>;

export const floorResultSchema = z.object({ requestId, ...resultBody });

export const qcEntrySchema = z.object({
  qcCheckId: requiredId("점검 항목을 찾을 수 없습니다."),
  value: z.preprocess(asText, z.string({ error: "값을 입력해 주세요." }).trim().min(1, "값을 입력해 주세요.").max(200, "값이 너무 깁니다.")),
});
export type QcEntryInput = z.infer<typeof qcEntrySchema>;

export const floorQcSchema = z.object({
  requestId,
  workOrderId,
  entries: jsonArray.pipe(z.array(qcEntrySchema).min(1, "기록할 점검 항목이 없습니다.").max(100, "점검 항목이 너무 많습니다.")),
});

export const workMinutesSchema = z.object({
  employeeId: requiredId("작업자를 찾을 수 없습니다."),
  minutes: z.coerce
    .number({ error: "작업시간을 분 단위 숫자로 입력해 주세요." })
    .int("작업시간은 분 단위 정수로 입력해 주세요.")
    .min(1, "작업시간은 1분 이상이어야 합니다.")
    .max(MAX_WORK_MINUTES, "작업시간이 너무 깁니다."),
});
export type WorkMinutesInput = z.infer<typeof workMinutesSchema>;

export const floorCompleteSchema = z.object({
  requestId,
  workOrderId,
  /** 작업자별 작업 분을 직접 고친 값(없으면 시작 시각부터 지금까지로 계산한다) */
  workMinutes: jsonArray.pipe(z.array(workMinutesSchema).max(60, "작업자가 너무 많습니다.")),
});

// ───────────────────────── 사무 ─────────────────────────

export const verifyQcSchema = z.object({
  id: requiredId("품질 기록을 찾을 수 없습니다."),
  /** 부적합 기록을 확인할 때는 필수(service 가 검사한다) */
  actionNote: optionalText(500),
});

/** 범위 값 numeric(14,3): 비우면 null */
const optionalBound = (label: string) =>
  z.preprocess(blankToUndefined, z.string().optional()).transform((value, ctx) => {
    if (value === undefined) return null;
    const parsed = parseDecimal(value);
    if (parsed === null || !parsed.round(3, 0).eq(parsed) || parsed.abs().gte("100000000000")) {
      ctx.addIssue({ code: "custom", message: `${label}은 숫자로 입력해 주세요(소수 셋째 자리까지).` });
      return z.NEVER;
    }
    return toQty(parsed);
  });

export const qcCheckSchema = z
  .object({
    id: optionalId,
    /** 비우면 전 품목 공통 */
    itemId: optionalId.transform((v) => v ?? null),
    label: requiredText(100, "점검 항목 이름을 입력해 주세요."),
    checkType: z.enum(QC_CHECK_TYPES, { error: "점검 유형을 선택해 주세요." }),
    minValue: optionalBound("최소값"),
    maxValue: optionalBound("최대값"),
    unit: optionalText(20),
    isRequired: checkbox,
    sortOrder: z.preprocess(blankToUndefined, z.coerce.number({ error: "순서는 숫자로 입력해 주세요." }).int("순서는 정수로 입력해 주세요.").min(0, "순서는 0 이상이어야 합니다.").max(9999, "순서가 너무 큽니다.").default(0)),
  })
  .superRefine((input, ctx) => {
    if (input.checkType !== "range") return;
    if (input.minValue === null && input.maxValue === null) ctx.addIssue({ code: "custom", message: "숫자 범위 항목은 최소값이나 최대값 중 하나는 있어야 합니다.", path: ["minValue"] });
    if (input.minValue !== null && input.maxValue !== null && parseDecimal(input.minValue)!.gt(input.maxValue)) {
      ctx.addIssue({ code: "custom", message: "최대값은 최소값보다 작을 수 없습니다.", path: ["maxValue"] });
    }
  });
export type QcCheckInput = z.infer<typeof qcCheckSchema>;

/** 표준 가공비 단가(원/시간) numeric(16,2), 0 이상 */
export const laborRateSchema = z.object({
  rate: z.preprocess(asText, z.string({ error: "단가를 숫자로 입력해 주세요." })).transform((value, ctx) => {
    const parsed = value.trim() === "" ? null : parseDecimal(value);
    if (parsed === null || parsed.lt(0)) {
      ctx.addIssue({ code: "custom", message: "단가는 0 이상의 숫자로 입력해 주세요." });
      return z.NEVER;
    }
    if (parsed.gte("1000000000")) {
      ctx.addIssue({ code: "custom", message: "단가가 너무 큽니다." });
      return z.NEVER;
    }
    return toAmount(parsed);
  }),
});

/** 생산 실적 취소(2026-12-04): 작업 중인 지시에서만, 사유 필수 */
export const cancelResultSchema = z.object({
  id: requiredId("실적을 찾을 수 없습니다."),
  reason: requiredText(200, "취소 사유를 적어 주세요."),
});
