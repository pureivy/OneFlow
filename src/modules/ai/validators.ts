import { z } from "zod";
import { isDateString } from "@/lib/dates";
import { MAX_CHAT_HISTORY, MAX_HISTORY_ANSWER_LENGTH, MAX_QUESTION_LENGTH } from "./labels";
import { AI_REPORT_KIND_LIST } from "./period";

/** AI 보고(M12) 입력 검증. */
export const generateReportSchema = z.object({
  kind: z.enum(AI_REPORT_KIND_LIST, { error: "보고 종류를 선택해 주세요." }),
  /** 기간 안의 날짜(YYYY-MM-DD). 주 보고는 그 주, 월 보고는 그 달로 맞춘다 */
  date: z.string({ error: "날짜를 선택해 주세요." }).refine(isDateString, "날짜를 선택해 주세요."),
});

/** 질의응답 요청 본문. 이전 문답은 최근 몇 개만 받고 길이를 넘는 것은 거부한다(service 가 한 번 더 자른다). */
export const chatRequestSchema = z.object({
  question: z.string({ error: "질문을 입력해 주세요." }).trim().min(1, "질문을 입력해 주세요.").max(MAX_QUESTION_LENGTH, `질문은 ${MAX_QUESTION_LENGTH}자까지 입력할 수 있습니다.`),
  history: z
    .array(z.object({ question: z.string().max(MAX_QUESTION_LENGTH), answer: z.string().max(MAX_HISTORY_ANSWER_LENGTH * 8) }))
    .max(MAX_CHAT_HISTORY * 4)
    .optional(),
});
