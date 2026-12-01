import type { QcCheckType } from "@/db/schema";
import { dec, toQty } from "@/lib/decimal";

/**
 * 생산 실적(M7)의 용어·상수와 순수 계산. import 가 타입과 lib/decimal 뿐이라 패드의 클라이언트 컴포넌트도 가져다 쓴다
 * (서버 조회 파일 `inventory/queries.ts` 의 `planFefo` 는 DB 를 끌어오므로 클라이언트에서 쓸 수 없다).
 */

/** 표준 가공비 단가(원/시간)의 app_setting 키. 값은 금액 문자열. 없으면 0 으로 계산한다. */
export const LABOR_RATE_KEY = "production_labor_rate_per_hour";

/** 패드의 사유 버튼(자유 입력 없이 고른다). 저장은 문구 그대로 한다. */
export const DEFECT_REASONS = ["외관 불량", "중량 미달", "이물", "포장 불량", "기타"] as const;
export const LOSS_REASONS = ["공정 손실", "설비 문제", "시운전", "기타"] as const;
/** BOM 에 없는 자재를 투입할 때의 사유 버튼 */
export const OFF_BOM_REASONS = ["대체 자재", "추가 투입", "기타"] as const;

/** 한 실적에 넣을 수 있는 자재 줄 수 */
export const MAX_CONSUMPTION_LINES = 50;
/** 완료 때 작업자 한 명에게 확정할 수 있는 최대 작업 분(7일) */
export const MAX_WORK_MINUTES = 7 * 24 * 60;
/** 연결 발주의 납기가 오늘부터 이 일수 안이면(지난 것 포함) 패드 카드에 "납기 급함"을 붙인다 */
export const URGENT_DUE_DAYS = 3;

export const QC_CHECK_TYPE_LABELS: Record<QcCheckType, string> = { range: "숫자 범위", yes_no: "예/아니오", text: "기록" };

// ───────────────────────── 투입 LOT 미리 채우기(선입선출) ─────────────────────────

/** 서버가 넘기는 투입 후보: 가용 LOT(출고 가능·미만료)의 (LOT, 창고)별 수량. 소비기한 → 제조일자 → LOT id 순으로 정렬돼 있다. */
export type MaterialCandidate = {
  itemId: number;
  lotId: number;
  lotNo: string;
  labelBarcode: string | null;
  warehouseId: number;
  warehouseName: string;
  expiresOn: string | null;
  qty: string;
};

export type ConsumptionDraft = { itemId: number; lotId: number; lotNo: string; warehouseId: number; warehouseName: string; qty: string };

/**
 * 소요량을 후보 LOT 에 앞에서부터 채운다(순서는 후보의 순서 = 선입선출).
 * 후보가 모자라면 채울 수 있는 만큼만 돌려주고 shortage 에 남은 양을 적는다.
 */
export function fillFromCandidates(candidates: readonly MaterialCandidate[], need: string): { lines: ConsumptionDraft[]; shortage: string } {
  let remaining = dec(need);
  const lines: ConsumptionDraft[] = [];
  for (const c of candidates) {
    if (remaining.lte(0)) break;
    const take = dec(c.qty).lt(remaining) ? dec(c.qty) : remaining;
    if (take.lte(0)) continue;
    lines.push({ itemId: c.itemId, lotId: c.lotId, lotNo: c.lotNo, warehouseId: c.warehouseId, warehouseName: c.warehouseName, qty: toQty(take) });
    remaining = remaining.minus(take);
  }
  return { lines, shortage: toQty(remaining.gt(0) ? remaining : 0) };
}

/** BOM 줄(기준 수량 baseQty 를 만들 때의 소요량)에서 생산 수량만큼의 표준 소요량. `materialNeeds` 와 같은 식·같은 반올림이다. */
export function standardNeed(lineQty: string, baseQty: string, producedQty: string): string {
  return toQty(dec(lineQty).times(producedQty).div(baseQty));
}

// ───────────────────────── 품질 판정 ─────────────────────────

export type QcRule = { checkType: QcCheckType; minValue: string | null; maxValue: string | null };

/**
 * 점검 값의 형식 확인과 적합 판정.
 * - range: 숫자여야 하고 최소·최대(있는 쪽만) 안이면 적합.
 * - yes_no: "yes" | "no". "yes" 가 적합.
 * - text: 빈 글이 아니면 적합(기록만 남긴다).
 * 형식이 맞지 않으면 error 를 돌려준다(저장하지 않는다).
 */
export function judgeQc(rule: QcRule, raw: string): { ok: true; value: string; isPass: boolean } | { ok: false; error: string } {
  const value = raw.trim();
  if (value === "") return { ok: false, error: "값을 입력해 주세요." };
  if (rule.checkType === "yes_no") {
    if (value !== "yes" && value !== "no") return { ok: false, error: "예 또는 아니오를 골라 주세요." };
    return { ok: true, value, isPass: value === "yes" };
  }
  if (rule.checkType === "text") {
    if (value.length > 200) return { ok: false, error: "기록은 200자까지 적을 수 있습니다." };
    return { ok: true, value, isPass: true };
  }
  if (!/^-?\d{1,9}(\.\d{1,3})?$/.test(value)) return { ok: false, error: "숫자로 입력해 주세요(소수 셋째 자리까지)." };
  const n = dec(value);
  const pass = (rule.minValue === null || n.gte(rule.minValue)) && (rule.maxValue === null || n.lte(rule.maxValue));
  return { ok: true, value: n.toString(), isPass: pass };
}

/** 범위 표시: "0 ~ 10 ℃", "5 이상", "10 이하" */
export function qcRangeText(rule: { minValue: string | null; maxValue: string | null; unit: string | null }): string {
  const unit = rule.unit ? ` ${rule.unit}` : "";
  const plain = (v: string) => dec(v).toString();
  if (rule.minValue !== null && rule.maxValue !== null) return `${plain(rule.minValue)} ~ ${plain(rule.maxValue)}${unit}`;
  if (rule.minValue !== null) return `${plain(rule.minValue)}${unit} 이상`;
  if (rule.maxValue !== null) return `${plain(rule.maxValue)}${unit} 이하`;
  return "";
}

export function qcValueText(checkType: QcCheckType, value: string, unit: string | null): string {
  if (checkType === "yes_no") return value === "yes" ? "예" : "아니오";
  return checkType === "range" && unit ? `${value} ${unit}` : value;
}

// ───────────────────────── 비율·시간 표시 ─────────────────────────

/** 비율(%) 문자열, 소수 첫째 자리. 분모가 0 이면 null. 예: 196 / 200 → "98.0" */
export function percentText(numerator: string, denominator: string): string | null {
  const den = dec(denominator);
  if (den.lte(0)) return null;
  return dec(numerator).times(100).div(den).toFixed(1);
}

/** 작업 분 → "4시간", "4시간 30분", "45분" */
export function minutesText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}분`;
  return m === 0 ? `${h}시간` : `${h}시간 ${m}분`;
}
