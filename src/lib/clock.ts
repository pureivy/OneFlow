import { eq } from "drizzle-orm";
import { appSetting } from "@/db/schema";
import { getDb } from "./db";

/**
 * "지금"과 "오늘"은 이 파일 하나로만 계산한다(Asia/Seoul).
 * - 서버 코드에서 `new Date()` 나 `Date.now()` 로 업무 날짜를 계산하지 않는다.
 * - 예외는 인증뿐이다: 세션·쿠키 만료와 로그인 잠금은 systemNow()(실제 시각)로 계산한다.
 * - 서버가 E2E=1 로 떠 있을 때만 app_setting.test_now(ISO 문자열)를 읽는다. 그 외에는 무시한다.
 * - 단위·통합 테스트는 setTestClock(...) 으로 주입한다.
 * - 날짜가 들어가는 쿼리 함수는 `asOf: string`("YYYY-MM-DD")을 인자로 받고, 호출하는 쪽이 `await today()` 를 넘긴다.
 */
export const TIME_ZONE = "Asia/Seoul";
export const TEST_NOW_KEY = "test_now";

let injected: (() => Date) | null = null;

/** 테스트 전용 시계 주입. null 이면 해제. */
export function setTestClock(value: Date | string | (() => Date) | null): void {
  if (value === null) injected = null;
  else if (typeof value === "function") injected = value;
  else {
    const fixed = new Date(value);
    if (Number.isNaN(fixed.getTime())) throw new Error(`시각을 해석할 수 없습니다: ${String(value)}`);
    injected = () => new Date(fixed);
  }
}

async function readE2eNow(): Promise<Date | null> {
  const rows = await getDb()
    .select({ value: appSetting.value })
    .from(appSetting)
    .where(eq(appSetting.key, TEST_NOW_KEY))
    .limit(1);
  const raw = rows[0]?.value;
  if (typeof raw !== "string") return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export async function now(): Promise<Date> {
  if (injected) return injected();
  if (process.env.E2E === "1") {
    const testNow = await readE2eNow();
    if (testNow) return testNow;
  }
  return new Date();
}

/**
 * 주입 시계를 타지 않는 실제 시각. 인증 전용이다(세션 만료, 쿠키 만료, 로그인 잠금).
 * 세션이 업무 시계를 따르면 E2E 가 날짜를 옮길 때 세션이 만료되고, 브라우저는 쿠키 만료를 실제 시각으로 판단한다.
 * 업무 로직(납기, 소비기한, 정기업무 등)에는 쓰지 않는다.
 */
export function systemNow(): Date {
  return new Date();
}

/** 서울 기준 오늘 날짜 "YYYY-MM-DD" */
export async function today(): Promise<string> {
  return seoulDate(await now());
}

const dateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** 시각 → 서울 기준 날짜 "YYYY-MM-DD" (process.env.TZ 와 무관) */
export function seoulDate(at: Date): string {
  return dateFormat.format(at);
}

function parseDate(dateStr: string): Date {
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

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

/** 화면 표시용: "2026년 12월 1일 (화)" */
export function formatKoreanDate(dateStr: string): string {
  const d = parseDate(dateStr);
  return `${d.getUTCFullYear()}년 ${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${WEEKDAYS[d.getUTCDay()]})`;
}

/** 서울 날짜의 0시에 해당하는 시각(timestamptz 범위 조건용) */
export function seoulStartOfDay(dateStr: string): Date {
  parseDate(dateStr);
  return new Date(`${dateStr}T00:00:00+09:00`);
}

const dateTimeFormat = new Intl.DateTimeFormat("ko-KR", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** 화면 표시용 시각: "2026. 12. 01. 14:05" (서울) */
export function formatDateTime(at: Date): string {
  return dateTimeFormat.format(at);
}
