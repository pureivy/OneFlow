import { z } from "zod";
import { ITEM_TYPES, STORAGE_CONDITIONS } from "@/db/schema";
import { parseDecimal, toQty } from "@/lib/decimal";
import { checkbox, codeText, optionalId, optionalText, requiredText } from "@/modules/master/validators";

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
