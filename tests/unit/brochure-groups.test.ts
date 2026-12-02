import { describe, expect, it } from "vitest";
import { BROCHURE_OTHER_CATEGORY, groupByBrochureCategory } from "@/modules/company/brochure-groups";

/** 회사소개서 "제품 소개"의 분류별 묶기(순수 함수). 받은 순서 = 품목 코드 순이라고 본다. */
const row = (code: string, category: string | null) => ({ code, category });
const shape = (rows: { code: string; category: string | null }[]) => groupByBrochureCategory(rows).map((g) => [g.category, g.items.map((i) => i.code)]);

describe("groupByBrochureCategory", () => {
  it("품목이 없으면 묶음도 없다", () => {
    expect(groupByBrochureCategory([])).toEqual([]);
  });

  it("묶음의 순서는 분류가 처음 나온 순서이고, 묶음 안은 받은 순서 그대로다", () => {
    expect(shape([row("A-1", "가"), row("A-2", "가"), row("B-1", "나"), row("C-1", "다"), row("C-2", "다")])).toEqual([
      ["가", ["A-1", "A-2"]],
      ["나", ["B-1"]],
      ["다", ["C-1", "C-2"]],
    ]);
  });

  it("같은 분류가 코드상 떨어져 있어도 한 묶음으로 모으고, 자리는 가장 앞선 품목의 자리다", () => {
    expect(shape([row("1", "나"), row("2", "가"), row("3", "나"), row("4", "다"), row("5", "가")])).toEqual([
      ["나", ["1", "3"]],
      ["가", ["2", "5"]],
      ["다", ["4"]],
    ]);
  });

  it("분류 글자는 앞뒤 공백을 떼고 비교하고, 돌려주는 분류에도 공백이 없다", () => {
    expect(shape([row("1", " 가 "), row("2", "가"), row("3", "가\t")])).toEqual([["가", ["1", "2", "3"]]]);
    // 글자 사이의 공백·대소문자는 다른 분류다
    expect(shape([row("1", "가 나"), row("2", "가나")])).toEqual([
      ["가 나", ["1"]],
      ["가나", ["2"]],
    ]);
  });

  it("분류가 하나도 없으면(null·빈 글자·공백뿐) 분류 없는 묶음 1개다", () => {
    const rows = [row("1", null), row("2", ""), row("3", "   ")];
    expect(shape(rows)).toEqual([[null, ["1", "2", "3"]]]);
    expect(groupByBrochureCategory(rows)[0].items).toEqual(rows);
  });

  it("분류 있는 품목과 없는 품목이 섞이면 분류 없는 품목은 맨 뒤의 '기타' 묶음이 된다(코드가 가장 앞서도)", () => {
    expect(BROCHURE_OTHER_CATEGORY).toBe("기타");
    expect(shape([row("1", null), row("2", "가"), row("3", " "), row("4", "나")])).toEqual([
      ["가", ["2"]],
      ["나", ["4"]],
      ["기타", ["1", "3"]],
    ]);
  });

  it("섞였을 때 분류를 '기타'라고 적은 품목은 분류 없는 품목과 같은 묶음에 받은 순서대로 들어간다(소제목이 두 번 생기지 않는다)", () => {
    expect(shape([row("1", "기타"), row("2", "가"), row("3", null)])).toEqual([
      ["가", ["2"]],
      ["기타", ["1", "3"]],
    ]);
    // 분류 없는 품목이 없으면 '기타'도 보통 분류다(처음 나온 자리 그대로)
    expect(shape([row("1", "기타"), row("2", "가")])).toEqual([
      ["기타", ["1"]],
      ["가", ["2"]],
    ]);
  });

  it("받은 배열과 품목 객체를 바꾸지 않는다", () => {
    const rows = [row("1", " 가 "), row("2", null)];
    const copy = structuredClone(rows);
    const groups = groupByBrochureCategory(rows);
    expect(rows).toEqual(copy);
    expect(groups[0].items[0]).toBe(rows[0]);
  });
});
