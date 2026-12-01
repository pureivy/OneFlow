import { ilike, or, type AnyColumn, type SQL } from "drizzle-orm";

/** 목록 필터 공통: 상태(전체 / 사용 / 사용 안 함) */
export const ACTIVE_FILTERS = ["all", "active", "inactive"] as const;
export type ActiveFilter = (typeof ACTIVE_FILTERS)[number];

type RawParam = string | string[] | undefined;

export function firstParam(value: RawParam): string {
  return ((Array.isArray(value) ? value[0] : value) ?? "").trim();
}

/** searchParams 값이 허용 목록에 없으면 fallback */
export function pickParam<T extends string>(value: RawParam, allowed: readonly T[], fallback: T): T {
  const v = firstParam(value);
  return (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

export function idParam(value: RawParam): number | null {
  const v = firstParam(value);
  return /^\d{1,9}$/.test(v) && Number(v) > 0 ? Number(v) : null;
}

/** 검색어를 여러 컬럼의 부분 일치(대소문자 무시)로 바꾼다. 검색어가 없으면 undefined. */
export function searchCondition(q: string | undefined, columns: AnyColumn[]): SQL | undefined {
  const term = (q ?? "").trim().slice(0, 100);
  if (term === "") return undefined;
  const pattern = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return or(...columns.map((c) => ilike(c, pattern)));
}
