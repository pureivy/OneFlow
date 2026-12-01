import type { LotStatus, MoveType } from "@/db/schema";
import type { BadgeTone } from "@/components/ui/badge";
import type { LotState } from "./queries";

/** 화면에서 고를 수 있는 LOT 상태(격리 quarantine 는 생산이 정한다) */
export const LOT_STATUS_TARGETS = ["released", "hold", "rejected"] as const satisfies readonly LotStatus[];

/** 코드값 → 화면 용어(재고). 이 파일은 타입만 import 한다(클라이언트 컴포넌트가 쓴다). */
export const LOT_STATUS_LABELS: Record<LotStatus, string> = {
  quarantine: "격리",
  released: "출고 가능",
  hold: "보류",
  rejected: "부적합",
};

export const LOT_STATE_LABELS: Record<LotState, string> = { ...LOT_STATUS_LABELS, expired: "기한 지남" };

export const LOT_STATE_TONES: Record<LotState, BadgeTone> = {
  released: "success",
  quarantine: "neutral",
  hold: "warning",
  rejected: "danger",
  expired: "danger",
};

export const MOVE_TYPE_LABELS: Record<MoveType, string> = {
  opening: "기초재고",
  purchase_receipt: "구매 입고",
  production_receipt: "생산 입고",
  sales_return: "반품 입고",
  transfer_in: "이동 입고",
  production_issue: "생산 투입",
  shipment_issue: "출고",
  transfer_out: "이동 출고",
  scrap: "폐기",
  adjust: "조정",
};

/** 라벨 인쇄에서 LOT 하나당 찍을 수 있는 최대 장수(서버 페이지와 클라이언트 선택 화면이 함께 쓴다) */
export const MAX_LABEL_COPIES = 10;
