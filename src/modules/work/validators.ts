import { z } from "zod";
import { optionalId, optionalText, requiredId, requiredText } from "@/modules/master/validators";

/**
 * 업무분장·매뉴얼 폼 검증(M2). 클라이언트 컴포넌트도 가져다 쓴다(서버 전용 import 금지).
 */
const sortOrder = z.preprocess(
  (v) => (v === undefined || (typeof v === "string" && v.trim() === "") ? 0 : v),
  z.coerce
    .number({ error: "정렬 순서는 숫자로 입력해 주세요." })
    .int("정렬 순서는 정수로 입력해 주세요.")
    .min(0, "정렬 순서는 0 이상이어야 합니다.")
    .max(9999, "정렬 순서는 9999 이하여야 합니다."),
);

export const positionDutySchema = z.object({
  id: optionalId,
  positionId: requiredId("직무를 찾을 수 없습니다."),
  title: requiredText(100, "업무분장 항목을 입력해 주세요."),
  description: optionalText(1000),
  sortOrder,
});
export type PositionDutyInput = z.infer<typeof positionDutySchema>;

export const MANUAL_CONTENT_MAX = 20_000;

/** 매뉴얼 작성·개정. 새로 만들 때는 직무(positionId) 또는 부서(departmentId) 중 정확히 하나를 준다. */
export const manualSchema = z
  .object({
    id: optionalId,
    positionId: optionalId,
    departmentId: optionalId,
    title: requiredText(100, "매뉴얼 제목을 입력해 주세요."),
    category: optionalText(50),
    content: z
      .string({ error: "매뉴얼 내용을 입력해 주세요." })
      .max(MANUAL_CONTENT_MAX, `${MANUAL_CONTENT_MAX.toLocaleString("ko-KR")}자 이하로 입력해 주세요.`)
      .refine((v) => v.trim() !== "", "매뉴얼 내용을 입력해 주세요."),
    changeNote: optionalText(200),
  })
  .superRefine((value, ctx) => {
    if (value.id === undefined && (value.positionId === undefined) === (value.departmentId === undefined)) {
      ctx.addIssue({ code: "custom", path: ["title"], message: "매뉴얼을 붙일 직무 또는 부서가 올바르지 않습니다." });
    }
  });
export type ManualInput = z.infer<typeof manualSchema>;
