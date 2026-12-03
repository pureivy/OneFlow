import { isDateString } from "./dates";

/**
 * 목록 쪽 나누기(2026-12-04). 화면은 URL 의 `page`·조건을 읽어 조회 함수에 offset/limit 을 넘기고,
 * 같은 조건의 건수로 쪽 이동(`<Pager>`)을 그린다. import 가 lib/dates 뿐이라 클라이언트도 쓸 수 있다.
 */
export const PAGE_SIZE = 100;

type RawParam = string | string[] | undefined;

function first(value: RawParam): string {
  return ((Array.isArray(value) ? value[0] : value) ?? "").trim();
}

/** 1 이상 정수만. 아니면 1쪽. */
export function parsePageParam(value: RawParam): number {
  const v = first(value);
  return /^\d{1,6}$/.test(v) && Number(v) >= 1 ? Number(v) : 1;
}

/** 범위를 넘는 쪽은 마지막 쪽으로. 건수가 0 이면 1쪽. */
export function resolvePage(requested: number, total: number, size: number = PAGE_SIZE): { page: number; offset: number; lastPage: number } {
  const lastPage = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(1, requested), lastPage);
  return { page, offset: (page - 1) * size, lastPage };
}

/** 실제 있는 날짜(YYYY-MM-DD)만. 아니면 조건 없음. */
export function parseDateParam(value: RawParam): string | null {
  const v = first(value);
  return isDateString(v) ? v : null;
}

/** 검색어: 앞뒤 공백을 지우고 max 자까지. 비면 null. */
export function parseTextParam(value: RawParam, max = 50): string | null {
  const v = first(value).slice(0, max);
  return v === "" ? null : v;
}

/** 조건을 그대로 둔 쪽 링크. 빈 조건과 1쪽 표시는 뺀다. */
export function buildPageHref(basePath: string, params: Record<string, string | null | undefined>, page: number): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== null && value !== undefined && value !== "") search.set(key, value);
  if (page > 1) search.set("page", String(page));
  const qs = search.toString();
  return qs === "" ? basePath : `${basePath}?${qs}`;
}

/** 쪽 번호 목록: 처음·끝과 현재 ±2. 건너뛴 자리는 null(…). 한 쪽만 건너뛰게 되면 … 대신 그 쪽 번호를 쓴다. */
export function pageNumbers(page: number, lastPage: number): (number | null)[] {
  const keep = new Set([1, lastPage]);
  for (let p = page - 2; p <= page + 2; p++) if (p >= 1 && p <= lastPage) keep.add(p);
  const sorted = [...keep].sort((a, b) => a - b);
  const out: (number | null)[] = [];
  for (const p of sorted) {
    const prev = out[out.length - 1];
    if (typeof prev === "number" && p - prev === 2) out.push(prev + 1);
    else if (typeof prev === "number" && p - prev > 2) out.push(null);
    out.push(p);
  }
  return out;
}
