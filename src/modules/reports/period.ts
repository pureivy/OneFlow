import { addDays, isDateString } from "@/lib/dates";

/**
 * 보고(M11)의 기간 계산. 순수 함수(import 는 lib/dates 뿐)라 클라이언트 컴포넌트도 쓴다.
 * 월은 "그 달의 1일"("YYYY-MM-01") 문자열로 다룬다(period_cost_input.period_month 와 같은 모양).
 */
export type DateRange = { from: string; to: string };

/** 날짜가 속한 달의 1일 */
export function monthStartOf(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

/** 달(1일)에 n 개월을 더한다(음수 가능). */
export function addMonths(monthStart: string, months: number): string {
  const year = Number(monthStart.slice(0, 4));
  const month = Number(monthStart.slice(5, 7)) - 1 + months;
  const y = year + Math.floor(month / 12);
  const m = ((month % 12) + 12) % 12;
  return `${String(y).padStart(4, "0")}-${String(m + 1).padStart(2, "0")}-01`;
}

/** 그 달의 말일 */
export function monthEndOf(monthStart: string): string {
  return addDays(addMonths(monthStart, 1), -1);
}

/** "YYYY-MM" → 그 달의 1일. 모양이 아니면 null */
export function parseMonth(value: string | undefined | null): string | null {
  if (!value || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  return `${value}-01`;
}

/** 화면 표시: "2026년 12월" */
export function formatMonth(monthStart: string): string {
  return `${Number(monthStart.slice(0, 4))}년 ${Number(monthStart.slice(5, 7))}월`;
}

/**
 * 그 달 안에서 기준일(asOf)까지의 범위. 지난 달은 한 달 전체, 이번 달은 1일 ~ 기준일, 아직 오지 않은 달은 null.
 * 현황판의 "이번 달 매출"(1일 ~ 오늘)과 같은 범위가 되게 하려는 것이다.
 */
export function monthRangeThrough(monthStart: string, asOf: string): DateRange | null {
  if (monthStart > asOf) return null;
  const end = monthEndOf(monthStart);
  return { from: monthStart, to: end < asOf ? end : asOf };
}

/** 주소의 from·to 를 읽는다. 없거나 잘못되면 기본값(이번 달 1일 ~ 기준일). from > to 면 서로 바꾼다. 가장 긴 범위는 5년. */
export function parseRange(rawFrom: string | undefined | null, rawTo: string | undefined | null, asOf: string): DateRange {
  let from = isDateString(rawFrom) ? rawFrom : monthStartOf(asOf);
  let to = isDateString(rawTo) ? rawTo : asOf;
  if (from > to) [from, to] = [to, from];
  const floor = addDays(to, -366 * 5);
  if (from < floor) from = floor;
  return { from, to };
}
