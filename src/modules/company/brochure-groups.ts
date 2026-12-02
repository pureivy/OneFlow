/**
 * 회사소개서 "제품 소개"의 분류별 묶기. import 가 없는 순수 함수다(단위 테스트가 DB 없이 부른다).
 *
 * - 분류 글자는 앞뒤 공백을 떼고 비교한다. 빈 글자·null 은 "분류 없음"이다.
 * - 묶음의 순서 = 받은 순서(품목 코드 순)로 훑을 때 그 분류가 처음 나온 순서. 묶음 안은 받은 순서 그대로.
 *   같은 분류가 코드상 떨어져 있어도 한 묶음으로 모은다.
 * - 분류가 하나도 없으면 묶음 1개 `{ category: null }` — 렌더러가 소제목 없이 찍는다.
 * - 분류 있는 품목과 없는 품목이 섞이면 분류 없는 품목은 맨 뒤의 "기타" 묶음이 된다.
 *   그때 분류를 "기타"라고 적은 품목이 있으면 같은 묶음에 받은 순서대로 섞여 들어간다(소제목 "기타"가 두 번 찍히지 않게).
 *
 * 묶음의 배치(brochureGroupLayout)도 여기서 정한다. 렌더러는 받은 값대로 찍기만 한다.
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

/** 묶음의 배치. list = 한 줄에 한 건(사진·소개 문구 자리가 있다), compact = 한 줄에 두 건(이름·규격만) */
export type BrochureGroupLayout = "list" | "compact";

/**
 * 묶음의 **모든** 제품에 사진도 소개 문구도 없을 때만 2단(compact)이다. 한 건에라도 사진이나 문구가 있으면 묶음 전체가 1단(list)이다.
 * - 소개 문구는 앞뒤 공백을 뗀 뒤 빈 글자면 없는 것으로 본다.
 * - 사진은 사진 참조(photo)가 있는지만 본다. 그 파일을 실제로 읽을 수 있는지는 보지 않는다(파일이 없어진 사진이 걸린 묶음도 1단이다).
 * - **1건짜리 묶음은 1단이다.** 2단으로 찍으면 전폭 소제목 아래에 반폭 칸 하나(선이 쪽의 절반에서 끊긴다)만 남아
 *   덜 찍힌 것처럼 보였다(렌더해 확인). 1단으로 찍으면 이름·규격뿐인 전폭 한 줄이다.
 * - 빈 묶음도 1단이다(찍을 것이 없다).
 */
export function brochureGroupLayout(products: { text: string | null; photo: unknown }[]): BrochureGroupLayout {
  if (products.length < 2) return "list";
  return products.every((product) => (product.text ?? "").trim() === "" && (product.photo ?? null) === null) ? "compact" : "list";
}
