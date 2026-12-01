import { expect, test, type Page } from "@playwright/test";
import { HANDLER_MATRIX, PAGE_MATRIX, ACTOR_KEYS, ACTORS, type Actor, type ActorDef } from "../permissions/matrix";
import { enterWorkerPin, FLOOR_WORKERS, resetWorkerPinState, seedPassword, seedPin } from "./helpers";

/**
 * 권한 매트릭스(페이지·Route Handler): tests/permissions/matrix.ts 의 기대표를 샘플 계정으로 실제 요청해 대조한다.
 * 표에 없는 라우트가 생기면 tests/unit/permission-matrix.test.ts 가 먼저 실패한다.
 */
/** 비로그인과 시드 계정이 있는 배우만 실제 요청으로 확인한다(시드에 없는 배우는 Server Action 통합 테스트가 다룬다). */
const E2E_ACTORS = ACTOR_KEYS.filter((actor) => {
  const def: ActorDef | null = ACTORS[actor];
  return def === null || def.seedLoginId !== undefined;
});

async function signIn(page: Page, actor: Actor): Promise<void> {
  const def: ActorDef | null = ACTORS[actor];
  await page.context().clearCookies();
  if (!def?.seedLoginId) return;
  await page.goto("/login");
  await page.getByLabel("사번").fill(def.seedLoginId);
  await page.getByLabel("비밀번호").fill(seedPassword());
  await page.getByRole("button", { name: "로그인" }).click();
  await page.waitForURL((url) => url.pathname !== "/login");
  if (def.withWorker) {
    await enterWorkerPin(page, FLOOR_WORKERS.first, seedPin());
    await expect(page.getByTestId("floor-worker-name")).toHaveText(FLOOR_WORKERS.first);
  }
}

test.afterAll(async () => {
  await resetWorkerPinState();
});

for (const actor of E2E_ACTORS) {
  test(`권한 매트릭스 — ${actor}: 페이지 ${Object.keys(PAGE_MATRIX).length}개, Route Handler ${Object.keys(HANDLER_MATRIX).length}개`, async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, actor);

    for (const [route, rule] of Object.entries(PAGE_MATRIX)) {
      const expected = rule.expect[actor];
      const response = await page.goto(rule.sample ?? route);
      const landed = new URL(page.url()).pathname;
      const label = `${actor} ${route} → ${expected}`;
      if (expected === "ok" || expected === "forbidden") {
        expect(landed, label).toBe(new URL(rule.sample ?? route, page.url()).pathname);
        expect(response?.status(), label).toBeLessThan(400);
        await expect(page.getByTestId("forbidden"), label).toHaveCount(expected === "forbidden" ? 1 : 0);
      } else {
        expect(landed, label).toBe(expected.slice(1));
      }
    }

    for (const [key, rule] of Object.entries(HANDLER_MATRIX)) {
      const [method, route] = key.split(" ");
      const response = await page.request.fetch(rule.sample ?? route, { method, maxRedirects: 0 });
      expect(response.status(), `${actor} ${key}`).toBe(rule.expect[actor]);
    }
  });
}
