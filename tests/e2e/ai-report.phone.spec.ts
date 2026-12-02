import { expect, test } from "@playwright/test";
import { E2E_START_NOW, expectNoHorizontalOverflow, login, setTestNow } from "./helpers";

/** M12(390): AI 보고(숫자 표 + 서술)·질의응답·현황판 AI 요약 패널이 화면 폭을 넘지 않는다. 모의 어댑터로 만든다. */
test("AI 보고·질의응답·현황판 AI 요약이 390 폭을 넘지 않는다", async ({ page }) => {
  await setTestNow(E2E_START_NOW);
  await login(page, "ceo");

  await page.goto("/reports?tab=ai&kind=daily&date=2026-12-01");
  await expect(page.getByTestId("ai-report-title")).toHaveText("일 보고 · 2026-12-01");
  await expectNoHorizontalOverflow(page);
  await page.getByTestId("ai-generate").click();
  await expect(page.getByTestId("ai-narrative")).toContainText("[모의 AI 응답]");
  await expect(page.getByTestId("ai-tables")).toBeVisible();
  await expect(page.getByTestId("ai-pnl-operating")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.goto("/reports?tab=ask");
  await page.getByTestId("chat-input").fill("띄어쓰기없이아주길게이어지는질문도화면폭을넘기지않아야합니다".repeat(4));
  await page.getByTestId("chat-send").click();
  await expect(page.getByTestId("chat-answer")).toContainText("[모의 AI 응답]");
  await expectNoHorizontalOverflow(page);

  await page.goto("/dashboard");
  const panel = page.getByTestId("panel-ai-summary");
  await expect(panel).toBeVisible();
  await panel.getByTestId("ai-summary-generate").click();
  await expect(panel.getByTestId("ai-narrative")).toContainText("[모의 AI 응답]");
  // 첫 화면(주의 필요·숫자)은 그대로 위에 있다
  const attention = await page.getByTestId("panel-attention").boundingBox();
  const summary = await panel.boundingBox();
  expect(attention!.y).toBeLessThan(summary!.y);
  await expectNoHorizontalOverflow(page);
});
