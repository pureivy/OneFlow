import Big from "big.js";

/**
 * numeric 값은 DB 에서 문자열로 오고 문자열로 저장한다. JS number 로 계산하지 않는다.
 * - 수량 numeric(14,3) → toQty, 금액 numeric(16,2) → toAmount
 * - 계산은 dec(...) 로 Big 을 만들어 plus/minus/times/div 후 toQty/toAmount 로 되돌린다.
 */
export type DecimalInput = string | number | Big;

export const QTY_SCALE = 3;
export const AMOUNT_SCALE = 2;

Big.RM = Big.roundHalfUp;

export function dec(value: DecimalInput): Big {
  if (value instanceof Big) return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`숫자가 아닙니다: ${value}`);
    return new Big(value);
  }
  const s = value.replace(/,/g, "").trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) throw new Error(`숫자가 아닙니다: "${value}"`);
  return new Big(s);
}

/** 사용자 입력처럼 믿을 수 없는 값을 해석한다. 숫자가 아니면 null. */
export function parseDecimal(value: unknown): Big | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  try {
    return dec(value);
  } catch {
    return null;
  }
}

/** DB numeric(14,3) 에 넣을 문자열(반올림: 사사오입) */
export function toQty(value: DecimalInput): string {
  return dec(value).toFixed(QTY_SCALE);
}

/** DB numeric(16,2) 에 넣을 문자열(반올림: 사사오입) */
export function toAmount(value: DecimalInput): string {
  return dec(value).toFixed(AMOUNT_SCALE);
}

export function sum(values: Iterable<DecimalInput>): Big {
  let total = new Big(0);
  for (const v of values) total = total.plus(dec(v));
  return total;
}

export function cmp(a: DecimalInput, b: DecimalInput): -1 | 0 | 1 {
  return dec(a).cmp(dec(b)) as -1 | 0 | 1;
}

export function isZero(value: DecimalInput): boolean {
  return dec(value).eq(0);
}

export function maxDec(a: DecimalInput, b: DecimalInput): Big {
  return dec(a).gte(dec(b)) ? dec(a) : dec(b);
}

function group(fixed: string): string {
  const negative = fixed.startsWith("-");
  const [int, frac] = (negative ? fixed.slice(1) : fixed).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (negative ? "-" : "") + grouped + (frac ? `.${frac}` : "");
}

/** 화면 표시용 수량: 천 단위 구분, 끝자리 0 은 버린다(최대 3자리). 예: "1200.500" → "1,200.5" */
export function formatQty(value: DecimalInput | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const fixed = dec(value).toFixed(QTY_SCALE).replace(/\.?0+$/, "");
  return group(fixed === "-0" ? "0" : fixed);
}

/** 화면 표시용 금액: 천 단위 구분. 소수부가 0 이면 정수로. 예: "6600000.00" → "6,600,000" */
export function formatAmount(value: DecimalInput | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const fixed = dec(value).toFixed(AMOUNT_SCALE).replace(/\.00$/, "");
  return group(fixed === "-0" ? "0" : fixed);
}

/**
 * 화면 표시용 원화 금액(원 단위): 소수 첫째 자리에서 반올림해 천 단위로 끊는다. 예: "287755.20" → "287,755"
 * 보고 화면의 합계처럼 원 미만이 의미 없는 곳에만 쓴다(저장·계산·내보내기는 소수 둘째 자리 그대로다).
 * 줄마다 반올림하므로 표의 줄을 더한 값이 합계 줄과 1원 안팎 다를 수 있다.
 */
export function formatWon(value: DecimalInput | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const fixed = dec(value).round(0, 1).toFixed(0);
  return group(fixed === "-0" ? "0" : fixed);
}
