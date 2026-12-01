import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login, logout } from "./helpers";

test("사무 화면이 폭을 넘지 않고, 폭에 맞는 내비게이션을 보여 준다", async ({ page }) => {
  await page.goto("/login");
  await expectNoHorizontalOverflow(page);

  await login(page, "ceo");
  const width = page.viewportSize()!.width;
  for (const route of ["/dashboard", "/master", "/master?tab=items", "/master?tab=partners", "/settings"]) {
    await page.goto(route);
    await expectNoHorizontalOverflow(page);
  }

  await page.goto("/dashboard");
  const sidebar = page.getByRole("navigation", { name: "주 메뉴" });
  const bottomTabs = page.getByRole("navigation", { name: "하단 메뉴" });
  if (width >= 1024) {
    await expect(sidebar).toBeVisible();
    await expect(bottomTabs).toBeHidden();
    await sidebar.getByRole("link", { name: "기준정보" }).click();
  } else {
    await expect(sidebar).toBeHidden();
    await expect(bottomTabs).toBeVisible();
    // 하단 탭의 "전체" → 전체 메뉴(햄버거)에서 이동
    await bottomTabs.getByRole("button", { name: "전체" }).click();
    const fullMenu = page.getByRole("dialog", { name: "전체 메뉴" });
    await expect(fullMenu).toBeVisible();
    await fullMenu.getByRole("link", { name: "기준정보" }).click();
    await expect(fullMenu).toBeHidden();
  }
  await expect(page).toHaveURL(/\/master$/);
  await expect(page.getByRole("heading", { name: "기준정보" })).toBeVisible();
});

test("현장 셸이 폭을 넘지 않고 누르는 요소가 모두 64px 이상이다", async ({ page }) => {
  await logout(page);
  await login(page, "floorTerminal");
  await expect(page).toHaveURL(/\/floor$/);
  await expectNoHorizontalOverflow(page);

  const targets = page.locator("a, button");
  const count = await targets.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const box = await targets.nth(i).boundingBox();
    if (!box) continue;
    expect(box.height, `요소 ${i} 높이`).toBeGreaterThanOrEqual(64);
    expect(box.width, `요소 ${i} 너비`).toBeGreaterThanOrEqual(64);
  }
});
