import type { SalesLeadStage, SalesOrderChangeType } from "@/db/schema";

/**
 * 발주 화면 용어(import 가 타입뿐이라 클라이언트 컴포넌트도 가져다 쓴다).
 *
 * 줄 상태는 저장하지 않고 조회 때 파생한다(CLAUDE.md 보충 정의). 앞에서부터 "진행이 많이 된" 순서다:
 * 출고 완료 → 부분출고 → 출고대기(잔량을 가용재고로 채울 수 있음) → 생산예정(생산예정으로 채울 수 있음) → 생산필요.
 * 발주 상태 = 살아 있는 줄 가운데 가장 뒤처진 줄의 상태. 취소·종결은 별도 상태, 납기 지연은 덧붙는 표시.
 */
export const LINE_STATUSES = ["shipped", "partial", "ready", "scheduled", "needed"] as const;
export type LineStatus = (typeof LINE_STATUSES)[number];

/** 보드에 보이는 상태(줄·발주 공통). cancelled = 취소, closed = 종결 */
export type BoardStatus = LineStatus | "cancelled" | "closed";

export const BOARD_STATUS_LABELS: Record<BoardStatus, string> = {
  shipped: "출고 완료",
  partial: "부분출고",
  ready: "출고대기",
  scheduled: "생산예정",
  needed: "생산필요",
  cancelled: "취소",
  closed: "종결",
};

export const BOARD_STATUS_TONES: Record<BoardStatus, "neutral" | "primary" | "success" | "warning" | "danger"> = {
  shipped: "success",
  partial: "primary",
  ready: "primary",
  scheduled: "warning",
  needed: "danger",
  cancelled: "neutral",
  closed: "success",
};

/** 보드의 상태 필터. active = 진행 중(확정 상태 전체), delayed = 납기 지연 */
export const BOARD_STATUS_FILTERS = ["active", "delayed", "needed", "scheduled", "ready", "partial", "closed", "cancelled", "all"] as const;
export type BoardStatusFilter = (typeof BOARD_STATUS_FILTERS)[number];

export const BOARD_STATUS_FILTER_LABELS: Record<BoardStatusFilter, string> = {
  active: "진행 중",
  delayed: "납기 지연",
  needed: "생산필요",
  scheduled: "생산예정",
  ready: "출고대기",
  partial: "부분출고",
  closed: "종결",
  cancelled: "취소",
  all: "전체",
};

export const CHANGE_TYPE_LABELS: Record<SalesOrderChangeType, string> = {
  update: "변경",
  line_add: "줄 추가",
  line_cancel: "줄 취소",
  order_cancel: "발주 취소",
  close: "종결",
  reopen: "종결 해제",
};

export const LEAD_STAGE_LABELS: Record<SalesLeadStage, string> = {
  lead: "발굴",
  contact: "접촉",
  quote: "견적",
  negotiation: "협상",
  won: "성사",
  lost: "중단",
};

export const LEAD_STAGE_TONES: Record<SalesLeadStage, "neutral" | "primary" | "success" | "warning" | "danger"> = {
  lead: "neutral",
  contact: "primary",
  quote: "primary",
  negotiation: "warning",
  won: "success",
  lost: "neutral",
};

/** 진행 중인 단계(성사·중단이 아닌 것) */
export const OPEN_LEAD_STAGES: readonly SalesLeadStage[] = ["lead", "contact", "quote", "negotiation"];

/** 발주 한 건의 최대 줄 수(폼과 서버 검증이 같이 쓴다) */
export const MAX_ORDER_LINES = 50;
