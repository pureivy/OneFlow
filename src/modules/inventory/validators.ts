import { z } from "zod";
import { ITEM_TYPES, STORAGE_CONDITIONS } from "@/db/schema";
import { parseDecimal, toAmount, toQty } from "@/lib/decimal";
import { LOT_STATUS_TARGETS } from "./labels";
import { checkbox, codeText, optionalDate, optionalId, optionalText, requiredId, requiredText } from "@/modules/master/validators";

export const MAX_ITEM_BARCODES = 20;

/** 수량 numeric(14,3): 0 이상, 소수 3자리까지. 비우면 0. */
const safetyStock = z
  .preprocess((v) => (typeof v === "string" && v.trim() === "" ? "0" : v), z.string({ error: "안전재고를 숫자로 입력해 주세요." }))
  .transform((value, ctx) => {
    const parsed = parseDecimal(value);
    if (parsed === null) {
      ctx.addIssue({ code: "custom", message: "안전재고를 숫자로 입력해 주세요." });
      return z.NEVER;
    }
    if (parsed.lt(0)) {
      ctx.addIssue({ code: "custom", message: "안전재고는 0 이상이어야 합니다." });
      return z.NEVER;
    }
    if (!parsed.round(3, 0).eq(parsed)) {
      ctx.addIssue({ code: "custom", message: "안전재고는 소수 셋째 자리까지 입력할 수 있습니다." });
      return z.NEVER;
    }
    if (parsed.gte("100000000000")) {
      ctx.addIssue({ code: "custom", message: "안전재고가 너무 큽니다." });
      return z.NEVER;
    }
    return toQty(parsed);
  });

const shelfLifeDays = z
  .preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.coerce
      .number({ error: "소비기한 기준일수는 숫자로 입력해 주세요." })
      .int("소비기한 기준일수는 정수로 입력해 주세요.")
      .min(1, "소비기한 기준일수는 1일 이상이어야 합니다.")
      .max(36500, "소비기한 기준일수가 너무 큽니다.")
      .optional(),
  )
  .transform((v) => v ?? null);

/** 줄바꿈·쉼표·공백으로 나눠 입력한 바코드 목록(숫자만). 중복은 하나로 합친다. */
const barcodes = z
  .preprocess((v) => {
    if (Array.isArray(v)) return v;
    if (typeof v !== "string") return [];
    return v.split(/[\s,]+/).filter((s) => s !== "");
  }, z.array(z.string().regex(/^[0-9]{1,30}$/, "바코드는 숫자만 30자리까지 입력할 수 있습니다.")).max(MAX_ITEM_BARCODES, `바코드는 ${MAX_ITEM_BARCODES}개까지 등록할 수 있습니다.`))
  .transform((list) => [...new Set(list)]);

export const itemSchema = z.object({
  id: optionalId,
  code: codeText("품목 코드를 입력해 주세요."),
  name: requiredText(100, "품목명을 입력해 주세요."),
  itemType: z.enum(ITEM_TYPES, { error: "품목 유형을 선택해 주세요." }),
  category: optionalText(50),
  unit: requiredText(10, "단위를 입력해 주세요."),
  spec: optionalText(100),
  storageCondition: z.enum(STORAGE_CONDITIONS, { error: "보관 조건을 선택해 주세요." }),
  safetyStock,
  shelfLifeDays,
  showInBrochure: checkbox,
  brochureText: optionalText(500),
  note: optionalText(500),
  barcodes,
});
export type ItemInput = z.infer<typeof itemSchema>;

export const warehouseSchema = z.object({
  id: optionalId,
  code: codeText("창고 코드를 입력해 주세요."),
  name: requiredText(50, "창고명을 입력해 주세요."),
  storageCondition: z.enum(STORAGE_CONDITIONS, { error: "보관 조건을 선택해 주세요." }),
});
export type WarehouseInput = z.infer<typeof warehouseSchema>;

// ───────────────────────── 재고 ─────────────────────────

/** 수량 numeric(14,3). signed 면 음수 허용(0 은 안 됨), 아니면 0 보다 커야 한다. */
function qtyText(label: string, options: { signed?: boolean; allowZero?: boolean } = {}) {
  return z.string({ error: `${label}을 숫자로 입력해 주세요.` }).transform((value, ctx) => {
    const parsed = value.trim() === "" ? null : parseDecimal(value);
    if (parsed === null) {
      ctx.addIssue({ code: "custom", message: `${label}을 숫자로 입력해 주세요.` });
      return z.NEVER;
    }
    if (options.signed ? parsed.eq(0) && !options.allowZero : options.allowZero ? parsed.lt(0) : parsed.lte(0)) {
      ctx.addIssue({ code: "custom", message: options.signed ? `${label}은 0 일 수 없습니다.` : options.allowZero ? `${label}은 0 이상이어야 합니다.` : `${label}은 0 보다 커야 합니다.` });
      return z.NEVER;
    }
    if (!parsed.round(3, 0).eq(parsed)) {
      ctx.addIssue({ code: "custom", message: `${label}은 소수 셋째 자리까지 입력할 수 있습니다.` });
      return z.NEVER;
    }
    if (parsed.abs().gte("100000000000")) {
      ctx.addIssue({ code: "custom", message: `${label}이 너무 큽니다.` });
      return z.NEVER;
    }
    return toQty(parsed);
  });
}

/** 단가 numeric(16,2): 비우면 null, 0 이상 */
const optionalUnitCost = z
  .preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.string().optional())
  .transform((value, ctx) => {
    if (value === undefined) return null;
    const parsed = parseDecimal(value);
    if (parsed === null || parsed.lt(0)) {
      ctx.addIssue({ code: "custom", message: "단가는 0 이상의 숫자로 입력해 주세요." });
      return z.NEVER;
    }
    if (parsed.gte("100000000000000")) {
      ctx.addIssue({ code: "custom", message: "단가가 너무 큽니다." });
      return z.NEVER;
    }
    return toAmount(parsed);
  });

const reasonText = requiredText(200, "사유를 입력해 주세요.");

export const MAX_OPENING_LINES = 200;

export const openingLineSchema = z
  .object({
    itemId: requiredId("품목을 선택해 주세요."),
    warehouseId: requiredId("창고를 선택해 주세요."),
    qty: qtyText("수량"),
    manufacturedOn: optionalDate,
    /** 비우면 제조일 + 품목의 소비기한 기준일수로 서버가 채운다 */
    expiresOn: optionalDate,
    unitCost: optionalUnitCost,
  })
  .refine((line) => !line.manufacturedOn || !line.expiresOn || line.expiresOn >= line.manufacturedOn, {
    message: "소비기한은 제조일자보다 빠를 수 없습니다.",
    path: ["expiresOn"],
  });
export type OpeningLineInput = z.infer<typeof openingLineSchema>;

export const openingLinesSchema = z
  .array(openingLineSchema, { error: "등록할 줄이 없습니다." })
  .min(1, "등록할 줄이 없습니다.")
  .max(MAX_OPENING_LINES, `한 번에 ${MAX_OPENING_LINES}줄까지 등록할 수 있습니다.`);

/** 폼은 줄 목록을 JSON 문자열 한 칸(lines)으로 보낸다. */
export const jsonLinesField = z.string({ error: "등록할 줄이 없습니다." }).transform((value, ctx) => {
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed as unknown[];
  } catch {
    // 아래에서 오류로 처리한다
  }
  ctx.addIssue({ code: "custom", message: "입력한 줄을 읽을 수 없습니다." });
  return z.NEVER;
});

export const openingStockSchema = z.object({ lines: jsonLinesField });

export const adjustStockSchema = z
  .object({
    lotId: requiredId("LOT 을 찾을 수 없습니다."),
    warehouseId: requiredId("창고를 선택해 주세요."),
    mode: z.enum(["counted", "delta"], { error: "조정 방식을 선택해 주세요." }),
    qty: qtyText("수량", { signed: true, allowZero: true }),
    reason: reasonText,
  })
  .superRefine((input, ctx) => {
    if (input.mode === "counted" && input.qty.startsWith("-")) ctx.addIssue({ code: "custom", message: "실사 수량은 0 이상이어야 합니다.", path: ["qty"] });
    if (input.mode === "delta" && parseDecimal(input.qty)?.eq(0)) ctx.addIssue({ code: "custom", message: "증감 수량은 0 일 수 없습니다.", path: ["qty"] });
  });

export const transferStockSchema = z
  .object({
    lotId: requiredId("LOT 을 찾을 수 없습니다."),
    fromWarehouseId: requiredId("보내는 창고를 선택해 주세요."),
    toWarehouseId: requiredId("받는 창고를 선택해 주세요."),
    qty: qtyText("수량"),
    reason: reasonText,
  })
  .refine((input) => input.fromWarehouseId !== input.toWarehouseId, { message: "보내는 창고와 받는 창고가 같습니다.", path: ["toWarehouseId"] });

export const scrapStockSchema = z.object({
  lotId: requiredId("LOT 을 찾을 수 없습니다."),
  warehouseId: requiredId("창고를 선택해 주세요."),
  qty: qtyText("수량"),
  reason: reasonText,
});

export const lotStatusSchema = z.object({
  lotId: requiredId("LOT 을 찾을 수 없습니다."),
  status: z.enum(LOT_STATUS_TARGETS, { error: "바꿀 상태를 선택해 주세요." }),
  reason: reasonText,
});

export const MAX_BOM_LINES = 50;

export const bomLineSchema = z.object({
  componentItemId: requiredId("자재를 선택해 주세요."),
  qty: qtyText("소요량"),
});

export const bomLinesSchema = z
  .array(bomLineSchema, { error: "자재를 한 줄 이상 넣어 주세요." })
  .min(1, "자재를 한 줄 이상 넣어 주세요.")
  .max(MAX_BOM_LINES, `자재는 ${MAX_BOM_LINES}줄까지 넣을 수 있습니다.`);

export const bomSchema = z.object({
  itemId: requiredId("품목을 찾을 수 없습니다."),
  baseQty: qtyText("기준 수량"),
  note: optionalText(200),
  lines: jsonLinesField,
});

// ───────────────────────── 재고 운영(M8) ─────────────────────────

/** 패드·사무 화면이 폼에 심어 보내는 요청 번호(서버 발급 uuid). 형식은 withPadRequest 가 다시 본다. */
const requestId = z.string({ error: "요청 번호가 없습니다. 화면을 새로 고친 뒤 다시 시도해 주세요." }).min(1, "요청 번호가 없습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.");

const datesInOrder = (line: { manufacturedOn: string | null; expiresOn: string | null }) => !line.manufacturedOn || !line.expiresOn || line.expiresOn >= line.manufacturedOn;
const DATES_ORDER_ISSUE = { message: "소비기한은 제조일자보다 빠를 수 없습니다.", path: ["expiresOn"] };

/** 패드 구매 입고: 한 번에 품목 1개 */
export const floorReceiveSchema = z
  .object({
    requestId,
    partnerId: requiredId("공급처를 선택해 주세요."),
    itemId: requiredId("품목을 선택해 주세요."),
    warehouseId: requiredId("창고를 선택해 주세요."),
    qty: qtyText("수량"),
    manufacturedOn: optionalDate,
    expiresOn: optionalDate,
    supplierLotNo: optionalText(50),
    /** 구매발주 줄을 골라 받는 입고(M10). 단가는 서버가 그 줄에서 읽는다. */
    purchaseOrderLineId: optionalId,
  })
  .refine(datesInOrder, DATES_ORDER_ISSUE);

export const MAX_RECEIPT_LINES = 50;

export const receiptLineSchema = z
  .object({
    itemId: requiredId("품목을 선택해 주세요."),
    warehouseId: requiredId("창고를 선택해 주세요."),
    qty: qtyText("수량"),
    manufacturedOn: optionalDate,
    expiresOn: optionalDate,
    supplierLotNo: optionalText(50),
    unitPrice: optionalUnitCost,
    purchaseOrderLineId: optionalId,
  })
  .refine(datesInOrder, DATES_ORDER_ISSUE);

export const receiptLinesSchema = z
  .array(receiptLineSchema, { error: "입고할 줄이 없습니다." })
  .min(1, "입고할 줄이 없습니다.")
  .max(MAX_RECEIPT_LINES, `한 번에 ${MAX_RECEIPT_LINES}줄까지 입고할 수 있습니다.`);

/** 사무 구매 입고: 공급처 1곳 + 여러 줄 */
export const purchaseReceiptSchema = z.object({
  requestId,
  partnerId: requiredId("공급처를 선택해 주세요."),
  note: optionalText(200),
  lines: jsonLinesField,
});

export const floorTransferSchema = z
  .object({
    requestId,
    lotId: requiredId("LOT 을 찾을 수 없습니다."),
    fromWarehouseId: requiredId("보내는 창고를 선택해 주세요."),
    toWarehouseId: requiredId("받는 창고를 선택해 주세요."),
    qty: qtyText("수량"),
    reason: reasonText,
  })
  .refine((input) => input.fromWarehouseId !== input.toWarehouseId, { message: "보내는 창고와 받는 창고가 같습니다.", path: ["toWarehouseId"] });

/** 패드 조정은 실사 수량(세어 본 수량)만 받는다. 차이는 서버가 저장 순간의 현재고로 계산한다. */
export const floorAdjustSchema = z.object({
  requestId,
  lotId: requiredId("LOT 을 찾을 수 없습니다."),
  warehouseId: requiredId("창고를 선택해 주세요."),
  countedQty: qtyText("실사 수량", { allowZero: true }),
  reason: reasonText,
});

export const floorScrapSchema = z.object({
  requestId,
  lotId: requiredId("LOT 을 찾을 수 없습니다."),
  warehouseId: requiredId("창고를 선택해 주세요."),
  qty: qtyText("수량"),
  reason: reasonText,
  approverEmployeeId: requiredId("승인할 부서장을 선택해 주세요."),
  approverPin: z.string({ error: "승인자 PIN 4자리를 입력해 주세요." }).regex(/^\d{4}$/, "승인자 PIN 4자리를 입력해 주세요."),
});

export const MAX_STOCKTAKE_LINES = 300;

export const stocktakeLineSchema = z.object({
  lotId: requiredId("LOT 을 찾을 수 없습니다."),
  warehouseId: requiredId("창고를 찾을 수 없습니다."),
  countedQty: qtyText("실사 수량", { allowZero: true }),
});

export const stocktakeLinesSchema = z
  .array(stocktakeLineSchema, { error: "실사 수량을 입력한 줄이 없습니다." })
  .min(1, "실사 수량을 입력한 줄이 없습니다.")
  .max(MAX_STOCKTAKE_LINES, `한 번에 ${MAX_STOCKTAKE_LINES}줄까지 저장할 수 있습니다.`);

export const stocktakeSchema = z.object({ reason: reasonText, lines: jsonLinesField });

const daysField = (label: string) =>
  z.coerce
    .number({ error: `${label}을 숫자로 입력해 주세요.` })
    .int(`${label}은 정수(일)로 입력해 주세요.`)
    .min(1, `${label}은 1일 이상이어야 합니다.`)
    .max(3650, `${label}은 3650일 이하여야 합니다.`);

export const inventorySettingsSchema = z.object({
  expiryWarningDays: daysField("소비기한 임박 기준"),
  longTermDays: daysField("장기재고 기준"),
});

/** 구매 입고 취소(2026-12-04): 그 LOT 에 다른 이동이 없을 때만 — service 가 검사. 사유 필수 */
export const cancelReceiptSchema = z.object({
  receiptId: requiredId("구매 입고를 찾을 수 없습니다."),
  reason: requiredText(200, "사유를 입력해 주세요."),
});
