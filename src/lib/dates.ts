/**
 * 날짜 문자열("YYYY-MM-DD") 계산. 순수 함수이고 import 가 없다 — 클라이언트 컴포넌트가 쓰는 파일(work/recurrence.ts 등)도
 * 가져다 쓸 수 있다. 서버 코드는 lib/clock.ts 가 다시 내보내는 같은 함수를 쓴다(오늘·지금은 clock.ts 에만 있다).
 * 달력 날짜를 UTC 자정으로 놓고 계산하므로 process.env.TZ 와 무관하다.
 */
export function parseDate(dateStr: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) throw new Error(`날짜 형식이 아닙니다: "${dateStr}"`);
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== dateStr) {
    throw new Error(`없는 날짜입니다: "${dateStr}"`);
  }
  return d;
}

export function isDateString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    parseDate(value);
    return true;
  } catch {
    return false;
  }
}

/** 날짜 문자열에 일수를 더한다(음수 가능). */
export function addDays(dateStr: string, days: number): string {
  const d = parseDate(dateStr);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** b − a (일) */
export function diffDays(a: string, b: string): number {
  return Math.round((parseDate(b).getTime() - parseDate(a).getTime()) / 86_400_000);
}

/** 요일. 0=일 … 6=토 */
export function dayOfWeek(dateStr: string): number {
  return parseDate(dateStr).getUTCDay();
}
