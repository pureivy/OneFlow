/**
 * 회사소개서 "제품 소개"의 분류별 묶기. import 가 없는 순수 함수다(단위 테스트가 DB 없이 부른다).
 *
 * - 분류 글자는 앞뒤 공백을 떼고 비교한다. 빈 글자·null 은 "분류 없음"이다.
 * - 묶음의 순서 = 받은 순서(품목 코드 순)로 훑을 때 그 분류가 처음 나온 순서. 묶음 안은 받은 순서 그대로.
 *   같은 분류가 코드상 떨어져 있어도 한 묶음으로 모은다.
 * - 분류가 하나도 없으면 묶음 1개 `{ category: null }` — 렌더러가 소제목 없이 찍는다.
 * - 분류 있는 품목과 없는 품목이 섞이면 분류 없는 품목은 맨 뒤의 "기타" 묶음이 된다.
 *   그때 분류를 "기타"라고 적은 품목이 있으면 같은 묶음에 받은 순서대로 섞여 들어간다(소제목 "기타"가 두 번 찍히지 않게).
 */
export const BROCHURE_OTHER_CATEGORY = "기타";

export type BrochureGroup<T> = { category: string | null; items: T[] };

export function groupByBrochureCategory<T extends { category: string | null }>(items: T[]): BrochureGroup<T>[] {
  if (items.length === 0) return [];
  const keyed = items.map((item) => ({ item, category: (item.category ?? "").trim() || null }));
  if (keyed.every((row) => row.category === null)) return [{ category: null, items }];

  const mixed = keyed.some((row) => row.category === null);
  const groups = new Map<string, T[]>();
  for (const row of keyed) {
    const category = row.category ?? BROCHURE_OTHER_CATEGORY;
    const group = groups.get(category);
    if (group) group.push(row.item);
    else groups.set(category, [row.item]);
  }
  const out = [...groups].map(([category, grouped]) => ({ category, items: grouped }));
  if (!mixed) return out;
  // 분류 없는 품목이 든 "기타"는 처음 나온 자리와 무관하게 맨 뒤로 보낸다.
  return [...out.filter((group) => group.category !== BROCHURE_OTHER_CATEGORY), ...out.filter((group) => group.category === BROCHURE_OTHER_CATEGORY)];
}
