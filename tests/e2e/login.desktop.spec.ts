import { expect, test } from "@playwright/test";
import { OFFICE_NAV } from "../../src/lib/nav";
import { ACCOUNTS, login, seedPassword } from "./helpers";

test("로그인하지 않으면 /login 으로 보낸다", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "로그인" })).toBeVisible();
});

test("대표 계정으로 로그인하면 현황판이 보인다", async ({ page }) => {
  await login(page, "ceo");
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "현황판" })).toBeVisible();
  await expect(page.getByTestId("dashboard-user-name")).toHaveText("[샘플] 대표");
  await expect(page.getByTestId("dashboard-user-role")).toHaveText("대표");
  // 서버가 E2E=1 이므로 오늘은 app_setting.test_now(2026-12-01) 기준이다.
  await expect(page.getByTestId("dashboard-today")).toHaveText("2026년 12월 1일 (화)");
  // 구현된(enabled) 메뉴만, 정의한 순서대로 보인다. 대표는 모든 사무 메뉴 권한이 있다.
  const menu = page.getByRole("navigation", { name: "주 메뉴" });
  await expect(menu.getByRole("link")).toHaveText(OFFICE_NAV.filter((item) => item.enabled).map((item) => item.label));
});

test("틀린 비밀번호는 안내 문구를 보여 주고 로그인되지 않는다", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("사번").fill(ACCOUNTS.salesStaff);
  await page.getByLabel("비밀번호").fill(`${seedPassword()}-wrong`);
  await page.getByRole("button", { name: "로그인" }).click();
  await expect(page.getByTestId("form-message")).toContainText("사번 또는 비밀번호가 맞지 않습니다.");
  await expect(page).toHaveURL(/\/login$/);
});

test("로그아웃하면 세션이 끊긴다", async ({ page }) => {
  await login(page, "adminManager");
  await page.getByRole("button", { name: "로그아웃" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/master");
  await expect(page).toHaveURL(/\/login$/);
});
