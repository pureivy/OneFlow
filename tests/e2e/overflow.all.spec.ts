import { expect, test } from "@playwright/test";
import {
  enterWorkerPin,
  expectFloorTargets,
  expectNoHorizontalOverflow,
  FLOOR_WORKERS,
  login,
  resetWorkerPinState,
  seedPin,
} from "./helpers";

/** 넘침 스모크: 390 / 1024 / 1280×853(현장 기준) / 1440 폭에서 가로 스크롤이 생기지 않는다. */
test("/login 과 /dashboard 가 화면 폭을 넘지 않는다", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "로그인" })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await login(page, "ceo");
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "현황판" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test("/floor 의 작업자 선택·PIN 키패드·현장 홈이 폭을 넘지 않고 버튼이 모두 64px 이상이다", async ({ page }) => {
  try {
    await login(page, "floorTerminal");
    await expect(page).toHaveURL(/\/floor$/);

    await expect(page.getByTestId("floor-worker-select")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);

    await page.getByRole("button", { name: FLOOR_WORKERS.first, exact: true }).click();
    await expect(page.getByTestId("floor-pin-pad")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
    // FloorButton(data-floor-button) 의 높이를 따로 잰다: 키패드 12개 + 셸의 로그아웃.
    const heights = await page.locator("[data-floor-button]").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
    expect(heights.length).toBeGreaterThanOrEqual(13);
    for (const height of heights) expect(height).toBeGreaterThanOrEqual(64);

    await enterWorkerPin(page, FLOOR_WORKERS.first, seedPin());
    await expect(page.getByTestId("floor-worker-name")).toHaveText(FLOOR_WORKERS.first);
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
  } finally {
    await resetWorkerPinState();
  }
});
