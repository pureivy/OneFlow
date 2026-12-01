import { expect, test } from "@playwright/test";
import { E2E_START_NOW, login, setTestNow } from "./helpers";

test.afterEach(async () => {
  await setTestNow(E2E_START_NOW);
});

test("시계를 옮기면 화면의 오늘이 바뀌고 로그인은 유지된다", async ({ page }) => {
  await login(page, "ceo");
  await expect(page.getByTestId("dashboard-today")).toHaveText("2026년 12월 1일 (화)");

  // 사무 세션 수명(7일)보다 멀리 옮겨도 세션은 실제 시각으로 판단하므로 끊기지 않는다.
  await setTestNow("2026-12-09T09:00:00+09:00");
  await page.reload();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId("dashboard-today")).toHaveText("2026년 12월 9일 (수)");

  await setTestNow("2027-03-02T00:30:00+09:00");
  await page.reload();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId("dashboard-today")).toHaveText("2027년 3월 2일 (화)");
});

test("업무 시계가 과거여도 로그인된다(쿠키 만료는 실제 시각 기준)", async ({ page }) => {
  await setTestNow("2026-01-05T09:00:00+09:00");
  await login(page, "adminManager");
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId("dashboard-today")).toHaveText("2026년 1월 5일 (월)");
  await page.reload();
  await expect(page).toHaveURL(/\/dashboard$/);
});
