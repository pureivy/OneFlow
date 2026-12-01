import { z } from "zod";
import { parseDecimal, toQty } from "@/lib/decimal";
import { optionalId, optionalText, requiredDate, requiredId, requiredText } from "@/modules/master/validators";

/** 생산계획·지시 폼 검증. 수량은 문자열로 받아 big.js 로 확인한 뒤 DB 형식 문자열로 돌려준다. */

const asText = (v: unknown) => (typeof v === "number" ? String(v) : v);

/** 계획 수량 numeric(14,3): 0 보다 크고 소수 셋째 자리까지 */
const plannedQtyText = z.preprocess(asText, z.string({ error: "계획 수량을 숫자로 입력해 주세요." })).transform((value, ctx) => {
  const parsed = value.trim() === "" ? null : parseDecimal(value);
  if (parsed === null) {
    ctx.addIssue({ code: "custom", message: "계획 수량을 숫자로 입력해 주세요." });
    return z.NEVER;
  }
  if (parsed.lte(0)) {
    ctx.addIssue({ code: "custom", message: "계획 수량은 0 보다 커야 합니다." });
    return z.NEVER;
  }
  if (!parsed.round(3, 0).eq(parsed)) {
    ctx.addIssue({ code: "custom", message: "계획 수량은 소수 셋째 자리까지 입력할 수 있습니다." });
    return z.NEVER;
  }
  if (parsed.gte("100000000000")) {
    ctx.addIssue({ code: "custom", message: "계획 수량이 너무 큽니다." });
    return z.NEVER;
  }
  return toQty(parsed);
});

/** 화면이 연 시점의 행 버전(work_order.updated_at 의 epoch ms). 그 사이 바뀌었으면 서버가 거부한다. */
const version = z.coerce.number({ error: "생산지시를 다시 열어 주세요." }).int("생산지시를 다시 열어 주세요.").min(0, "생산지시를 다시 열어 주세요.");

const workOrderBody = {
  plannedQty: plannedQtyText,
  plannedOn: requiredDate("생산 예정일을 입력해 주세요."),
  /** 참고로 연결하는 발주 줄(선택). 필요수량 계산에는 쓰지 않는다 */
  salesOrderLineId: optionalId.transform((v) => v ?? null),
  note: optionalText(500),
};

export const createWorkOrderSchema = z.object({
  itemId: requiredId("생산할 품목을 선택해 주세요."),
  ...workOrderBody,
});
export type CreateWorkOrderInput = z.infer<typeof createWorkOrderSchema>;

export const updateWorkOrderSchema = z.object({
  id: requiredId("생산지시를 찾을 수 없습니다."),
  version,
  ...workOrderBody,
});
export type UpdateWorkOrderInput = z.infer<typeof updateWorkOrderSchema>;

export const releaseWorkOrderSchema = z.object({
  id: requiredId("생산지시를 찾을 수 없습니다."),
  version,
});
export type ReleaseWorkOrderInput = z.infer<typeof releaseWorkOrderSchema>;

export const cancelWorkOrderSchema = z.object({
  id: requiredId("생산지시를 찾을 수 없습니다."),
  version,
  reason: requiredText(200, "취소 사유를 입력해 주세요."),
});
export type CancelWorkOrderInput = z.infer<typeof cancelWorkOrderSchema>;
