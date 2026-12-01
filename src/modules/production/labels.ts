import type { WorkOrderStatus } from "@/db/schema";
import { dec, toQty } from "@/lib/decimal";

/**
 * 생산 화면 용어와 순수 계산(import 가 타입과 lib/decimal 뿐이라 클라이언트 컴포넌트도 가져다 쓴다).
 * 계획과 지시는 한 테이블이다: planned = 계획(아직 현장에 내려가지 않음), released = 지시 확정.
 */
export const WORK_ORDER_STATUS_LABELS: Record<WorkOrderStatus, string> = {
  planned: "계획",
  released: "지시 확정",
  in_progress: "작업 중",
  completed: "완료",
  cancelled: "취소",
};

export const WORK_ORDER_STATUS_TONES: Record<WorkOrderStatus, "neutral" | "primary" | "success" | "warning" | "danger"> = {
  planned: "neutral",
  released: "primary",
  in_progress: "warning",
  completed: "success",
  cancelled: "neutral",
};

/** 수량·예정일을 고치거나 취소할 수 있는 상태(작업을 시작하기 전) */
export const EDITABLE_WORK_ORDER_STATUSES: readonly WorkOrderStatus[] = ["planned", "released"];

export const PLAN_VIEWS = ["day", "week", "month"] as const;
export type PlanView = (typeof PLAN_VIEWS)[number];
export const PLAN_VIEW_LABELS: Record<PlanView, string> = { day: "일", week: "주", month: "월" };

/** 지시 목록 탭의 상태 필터. open = 완료되지 않은 것(계획·지시 확정·작업 중) */
export const WORK_ORDER_FILTERS = ["open", "planned", "released", "in_progress", "completed", "cancelled", "all"] as const;
export type WorkOrderFilter = (typeof WORK_ORDER_FILTERS)[number];
export const WORK_ORDER_FILTER_LABELS: Record<WorkOrderFilter, string> = {
  open: "진행 중",
  planned: "계획",
  released: "지시 확정",
  in_progress: "작업 중",
  completed: "완료",
  cancelled: "취소",
  all: "전체",
};

/** 지시 목록 탭이 한 번에 보여 주는 최대 건수 */
export const WORK_ORDER_LIST_LIMIT = 200;

// ───────────────────────── BOM 소요량(순수 계산) ─────────────────────────

/** BOM 한 버전의 자재 줄과 그 자재의 가용재고. qty 는 기준 수량(baseQty)만큼 만들 때 드는 양이다. */
export type BomBasis = {
  bomId: number;
  versionNo: number;
  baseQty: string;
  lines: { itemId: number; code: string; name: string; unit: string; qty: string; available: string }[];
};

export type MaterialNeed = {
  itemId: number;
  code: string;
  name: string;
  unit: string;
  /** 소요량 = 줄 수량 × 생산 수량 ÷ 기준 수량(소수 셋째 자리 반올림) */
  need: string;
  /** 가용재고(출고 가능 상태이고 만료되지 않은 LOT) */
  available: string;
  /** 부족 = max(0, 소요량 − 가용재고) */
  shortage: string;
};

/**
 * BOM 1단계 소요량과 가용재고 대비 과부족. 화면의 미리보기(클라이언트)와 조회(서버)가 같은 함수를 쓴다.
 * 반올림은 inventory 의 explodeBom 과 같다(줄 수량 × 수량 ÷ 기준 수량 → 소수 셋째 자리).
 * 수량이 숫자가 아니거나 0 이하면 소요량 0 으로 돌려준다(입력 중인 폼).
 */
export function materialNeeds(basis: BomBasis, plannedQty: string): MaterialNeed[] {
  let want = dec(0);
  try {
    const parsed = dec(plannedQty.trim() === "" ? "0" : plannedQty.trim());
    if (parsed.gt(0)) want = parsed;
  } catch {
    want = dec(0);
  }
  return basis.lines.map((l) => {
    const need = dec(toQty(dec(l.qty).times(want).div(basis.baseQty)));
    const short = need.minus(l.available);
    return { itemId: l.itemId, code: l.code, name: l.name, unit: l.unit, need: toQty(need), available: toQty(l.available), shortage: toQty(short.gt(0) ? short : 0) };
  });
}
