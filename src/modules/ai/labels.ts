import type { AiReportKind, AiReportSource } from "@/db/schema";

/** AI 보고(M12) 화면 용어와 한도. import 가 타입뿐이라 클라이언트 컴포넌트도 쓴다(`lib/ai.ts`는 클라이언트에서 쓸 수 없다). */
export const REPORT_KIND_LABELS: Record<AiReportKind, string> = { daily: "일 보고", weekly: "주 보고", monthly: "월 보고", dashboard: "현황판 요약" };
export const REPORT_SOURCE_LABELS: Record<AiReportSource, string> = { ai: "AI 작성", template: "기본 양식" };

/** 호출 실패로 템플릿 보고가 저장됐을 때 화면에 보여 주는 문구 */
export const TEMPLATE_FALLBACK_MESSAGE = "AI 호출에 실패해 기본 양식으로 만들었습니다.";
/** 질의응답이 실패했을 때의 답 */
export const CHAT_UNAVAILABLE_MESSAGE = "지금은 답할 수 없습니다.";
export const REPORT_IN_PROGRESS_MESSAGE = "같은 보고서를 만드는 중입니다. 잠시 뒤 화면을 새로 고쳐 주세요.";
export const CHAT_BUSY_MESSAGE = "앞의 질문에 답하는 중입니다. 답이 온 뒤 다시 보내 주세요.";

/** 질문 한 건의 글자 수 한도 */
export const MAX_QUESTION_LENGTH = 500;
/** 프롬프트에 함께 넣는 이전 문답 수(대화는 저장하지 않고 브라우저 상태로만 갖는다) */
export const MAX_CHAT_HISTORY = 3;
/** 이전 답 한 건을 프롬프트에 넣을 때의 글자 수 한도 */
export const MAX_HISTORY_ANSWER_LENGTH = 1000;
/** 저장·표시하는 서술의 글자 수 한도(넘으면 자른다) */
export const MAX_NARRATIVE_LENGTH = 4000;
