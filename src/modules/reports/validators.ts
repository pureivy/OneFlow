import { z } from "zod";
import { parseDecimal, toAmount } from "@/lib/decimal";
import { optionalText, requiredId, requiredText } from "@/modules/master/validators";
import { ECOUNT_KINDS } from "./ecount-format";

/** 보고(M11) 폼 검증. 금액은 문자열로 받아 big.js 로 확인한 뒤 DB 형식 문자열로 돌려준다. */

/** 기타비용의 달: "YYYY-MM" 을 받아 그 달의 1일로 바꾼다. */
const monthText = z
  .string({ error: "달을 선택해 주세요." })
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "달을 선택해 주세요.")
  .transform((v) => `${v}-01`);

const amountText = z.string({ error: "금액을 숫자로 입력해 주세요." }).transform((value, ctx) => {
  const parsed = value.trim() === "" ? null : parseDecimal(value);
  if (parsed === null || parsed.lt(0)) {
    ctx.addIssue({ code: "custom", message: "금액은 0 이상의 숫자로 입력해 주세요." });
    return z.NEVER;
  }
  if (!parsed.round(2, 0).eq(parsed)) {
    ctx.addIssue({ code: "custom", message: "금액은 소수 둘째 자리까지 입력할 수 있습니다." });
    return z.NEVER;
  }
  if (parsed.gte("100000000000000")) {
    ctx.addIssue({ code: "custom", message: "금액이 너무 큽니다." });
    return z.NEVER;
  }
  return toAmount(parsed);
});

/** 기타비용 저장: (달, 항목)당 1행. 같은 항목을 다시 저장하면 금액을 바꾼다. */
export const periodCostSchema = z.object({
  month: monthText,
  label: requiredText(50, "항목 이름을 입력해 주세요."),
  amount: amountText,
  note: optionalText(200),
});
export type PeriodCostInput = z.infer<typeof periodCostSchema>;

export const deletePeriodCostSchema = z.object({ id: requiredId("기타비용 항목을 찾을 수 없습니다.") });

// ───────────────────────── 이카운트 올리기 자료 ─────────────────────────

const ecountKind = z.enum(ECOUNT_KINDS, { error: "판매·구매 중 하나를 골라 주세요." });

/** 폼은 열 배열·공통 설정을 JSON 문자열 한 칸으로 보낸다. 내용 검증은 service 가 `sanitizeColumns`·`sanitizeCommon` 으로 한다. */
const jsonField = (message: string) =>
  z.string({ error: message }).transform((value, ctx): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      ctx.addIssue({ code: "custom", message });
      return z.NEVER;
    }
  });

export const ecountColumnsSchema = z.object({ kind: ecountKind, columns: jsonField("서식의 열 구성을 읽을 수 없습니다.") });
export const ecountResetSchema = z.object({ kind: ecountKind });
export const ecountCommonSchema = z.object({ common: jsonField("공통 설정을 읽을 수 없습니다.") });
