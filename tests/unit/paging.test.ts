import { describe, expect, it } from "vitest";
import { buildPageHref, PAGE_SIZE, pageNumbers, parseDateParam, parsePageParam, parseTextParam, resolvePage } from "@/lib/paging";

describe("목록 쪽 나누기", () => {
  it("쪽 번호: 1 이상 정수만, 아니면 1쪽", () => {
    expect(PAGE_SIZE).toBe(100);
    expect(parsePageParam("3")).toBe(3);
    expect(parsePageParam("0")).toBe(1);
    expect(parsePageParam("x")).toBe(1);
    expect(parsePageParam("2.5")).toBe(1);
    expect(parsePageParam(undefined)).toBe(1);
    expect(parsePageParam(["2", "3"])).toBe(2);
  });

  it("범위를 넘는 쪽은 마지막 쪽, 건수가 0 이면 1쪽", () => {
    expect(resolvePage(5, 250)).toEqual({ page: 3, offset: 200, lastPage: 3 });
    expect(resolvePage(2, 250)).toEqual({ page: 2, offset: 100, lastPage: 3 });
    expect(resolvePage(2, 0)).toEqual({ page: 1, offset: 0, lastPage: 1 });
    expect(resolvePage(1, 100)).toEqual({ page: 1, offset: 0, lastPage: 1 });
  });

  it("쪽 링크는 다른 조건을 그대로 두고, 빈 조건과 1쪽 표시는 뺀다", () => {
    expect(buildPageHref("/finance", { tab: "sales", partner: "7", from: null, q: "" }, 2)).toBe("/finance?tab=sales&partner=7&page=2");
    expect(buildPageHref("/finance", { tab: "sales" }, 1)).toBe("/finance?tab=sales");
    expect(buildPageHref("/orders", {}, 1)).toBe("/orders");
    expect(buildPageHref("/inventory", { q: "원재료 A&B" }, 3)).toBe("/inventory?q=%EC%9B%90%EC%9E%AC%EB%A3%8C+A%26B&page=3");
  });

  it("쪽 번호 목록: 처음·끝과 현재 ±2, 사이는 null(…)", () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageNumbers(7, 20)).toEqual([1, null, 5, 6, 7, 8, 9, null, 20]);
    expect(pageNumbers(2, 20)).toEqual([1, 2, 3, 4, null, 20]);
  });

  it("날짜·검색어 조건", () => {
    expect(parseDateParam("2026-12-01")).toBe("2026-12-01");
    expect(parseDateParam("2026-02-30")).toBeNull();
    expect(parseDateParam(undefined)).toBeNull();
    expect(parseTextParam("  원재료 ")).toBe("원재료");
    expect(parseTextParam("   ")).toBeNull();
    expect(parseTextParam("가".repeat(80))).toHaveLength(50);
  });
});
