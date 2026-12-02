import { expect, test } from "@playwright/test";
import { E2E_START_NOW, expectNoHorizontalOverflow, login, setTestNow } from "./helpers";

/** M11(390): 현황판 v4 의 손익·추이 패널과 보고 화면의 일곱 탭(이카운트 올리기 포함)이 화면 폭을 넘지 않는다. */
test("현황판의 손익·추이 패널과 /reports 가 390 폭을 넘지 않는다", async ({ page }) => {
  await setTestNow(E2E_START_NOW);
  await login(page, "ceo");
  await page.goto("/dashboard");
  const panel = page.getByTestId("panel-finance-trend");
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId("trend-gross")).toBeVisible();
  await expect(panel.getByTestId("trend-operating")).toBeVisible();
  await expect(panel.getByTestId("trend-daily").locator("tbody tr")).toHaveCount(14);
  // top 구역(주의 필요·숫자)은 그대로 첫 화면에 있고, 손익·추이는 그 아래 main 구역이다
  const attention = await page.getByTestId("panel-attention").boundingBox();
  const trend = await panel.boundingBox();
  expect(attention!.y).toBeLessThan(trend!.y);
  await expectNoHorizontalOverflow(page);

  for (const tab of ["pnl", "sales", "items", "partners", "cost", "cash", "ecount"]) {
    await page.goto(`/reports?tab=${tab}&from=2026-11-01&to=2026-12-01`);
    await expect(page.getByRole("heading", { name: "보고", level: 1 })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  }
});
