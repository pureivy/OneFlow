// 이 파일은 클라이언트 컴포넌트(정기업무 탭)도 가져다 쓰므로 DB 를 끌어오는 @/lib/clock 대신 순수 함수만 있는 @/lib/dates 를 쓴다.
import { addDays, dayOfWeek } from "@/lib/dates";

/**
 * 정기업무 반복 규칙(순수 함수. DB·Next 를 쓰지 않는다).
 *
 * - daily: 매일. skipWeekends 가 true 면 토·일을 건너뛴다.
 * - weekly: weekday 요일마다(0=일 … 6=토, lib/clock 의 dayOfWeek 와 같다).
 * - monthly: 매월 monthDay 일. **그 달에 그 날이 없으면 그 달의 말일**에 생긴다
 *   (예: 31일 → 4월 30일, 2월 28일 또는 윤년 29일). 그래서 매달 정확히 1건이다.
 * - startOn 이전과 endOn 이후에는 생기지 않는다(양 끝 포함).
 */
export type RecurrenceRule = {
  frequency: "daily" | "weekly" | "monthly";
  weekday: number | null;
  monthDay: number | null;
  skipWeekends: boolean;
  startOn: string;
  endOn: string | null;
};

/** 그 달의 말일(28~31). month 는 1~12 */
export function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 그 날짜("YYYY-MM-DD")에 이 규칙의 업무가 생기는가 */
export function occursOn(rule: RecurrenceRule, date: string): boolean {
  if (date < rule.startOn) return false;
  if (rule.endOn !== null && date > rule.endOn) return false;
  const dow = dayOfWeek(date);
  if (rule.frequency === "daily") return !(rule.skipWeekends && (dow === 0 || dow === 6));
  if (rule.frequency === "weekly") return rule.weekday === dow;
  if (rule.monthDay === null) return false;
  const [year, month, day] = date.split("-").map(Number);
  return day === Math.min(rule.monthDay, lastDayOfMonth(year, month));
}

/** from ~ to(양 끝 포함) 사이에 업무가 생기는 날짜 목록(오름차순). from > to 면 빈 배열. */
export function occurrenceDates(rule: RecurrenceRule, from: string, to: string): string[] {
  const start = from < rule.startOn ? rule.startOn : from;
  const end = rule.endOn !== null && rule.endOn < to ? rule.endOn : to;
  const out: string[] = [];
  for (let date = start; date <= end; date = addDays(date, 1)) {
    if (occursOn(rule, date)) out.push(date);
  }
  return out;
}

const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"] as const;

/** 화면 표시용: "매일(주말 제외)", "매주 화요일", "매월 31일(없는 달은 말일)" */
export function describeRecurrence(rule: Pick<RecurrenceRule, "frequency" | "weekday" | "monthDay" | "skipWeekends">): string {
  if (rule.frequency === "daily") return rule.skipWeekends ? "매일(주말 제외)" : "매일";
  if (rule.frequency === "weekly") return `매주 ${WEEKDAY_LABELS[rule.weekday ?? 0]}요일`;
  const day = rule.monthDay ?? 1;
  return day > 28 ? `매월 ${day}일(없는 달은 말일)` : `매월 ${day}일`;
}

/** 그 날짜가 속한 주의 월요일 */
export function weekStartOf(date: string): string {
  const dow = dayOfWeek(date);
  return addDays(date, dow === 0 ? -6 : 1 - dow);
}

/** 그 날짜가 속한 달의 1일 */
export function monthStartOf(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** 그 날짜가 속한 달의 말일 */
export function monthEndOf(date: string): string {
  const [year, month] = date.split("-").map(Number);
  return `${date.slice(0, 7)}-${String(lastDayOfMonth(year, month)).padStart(2, "0")}`;
}

/** 다음 달(delta=1)·이전 달(delta=-1)의 1일 */
export function shiftMonth(date: string, delta: number): string {
  const [year, month] = date.split("-").map(Number);
  const d = new Date(Date.UTC(year, month - 1 + delta, 1));
  return d.toISOString().slice(0, 10);
}
