import { expect, test } from "@playwright/test";
import { e2eQuery, login, seedPassword, type AccountKey } from "./helpers";

const OFFICE_ROUTES = ["/dashboard", "/master", "/settings"];
const OFFICE_ACCOUNTS: AccountKey[] = ["ceo", "productionManager", "logisticsStaff"];

for (const account of OFFICE_ACCOUNTS) {
  test(`사무 계정(${account})은 사무 화면에 들어가고 /floor 에는 못 들어간다`, async ({ page }) => {
    await login(page, account);
    for (const route of OFFICE_ROUTES) {
      await page.goto(route);
      await expect(page).toHaveURL(new RegExp(`${route}$`));
      await expect(page.getByTestId("forbidden")).toHaveCount(0);
    }
    await page.goto("/floor");
    await expect(page).toHaveURL(/\/dashboard$/);
  });
}

test("현장 단말 계정은 /floor 로 들어가고 사무 화면에는 못 들어간다", async ({ page }) => {
  await login(page, "floorTerminal");
  await expect(page).toHaveURL(/\/floor$/);
  await expect(page.getByTestId("floor-terminal-name")).toHaveText("[샘플] 현장 단말 1");
  for (const route of [...OFFICE_ROUTES, "/"]) {
    await page.goto(route);
    await expect(page).toHaveURL(/\/floor$/);
  }
});

test("기준정보 탭이 시드 마스터를 보여 준다", async ({ page }) => {
  await login(page, "salesStaff");
  await page.goto("/master");
  await expect(page.getByRole("cell", { name: "[샘플] 영업팀" })).toBeVisible();
  await page.getByRole("link", { name: "품목" }).click();
  await expect(page).toHaveURL(/tab=items/);
  await expect(page.getByRole("cell", { name: "[샘플] 제품 1" })).toBeVisible();
  await expect(page.getByRole("row", { name: /\[샘플\] 원재료 A/ })).toContainText("100 kg");
  await page.getByRole("link", { name: "창고" }).click();
  await expect(page.getByRole("cell", { name: "[샘플] 냉동 창고" })).toBeVisible();
});

test("계정이 비활성이 되면 쿠키가 남아 있어도 로그인 화면으로 돌아간다(왕복 없음)", async ({ page }) => {
  await login(page, "adminStaff");
  await expect(page).toHaveURL(/\/dashboard$/);
  await e2eQuery("update app_user set is_active = false where login_id = 'S4002'");
  try {
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("heading", { name: "로그인" })).toBeVisible();
    // 비활성 계정은 맞는 비밀번호로도 로그인되지 않는다.
    await page.getByLabel("사번").fill("S4002");
    await page.getByLabel("비밀번호").fill(seedPassword());
    await page.getByRole("button", { name: "로그인" }).click();
    await expect(page.getByTestId("form-message")).toContainText("사번 또는 비밀번호가 맞지 않습니다.");
  } finally {
    await e2eQuery("update app_user set is_active = true where login_id = 'S4002'");
  }
});

test("첫 로그인 계정은 비밀번호를 바꿔야 들어갈 수 있고, 설정에서 다시 바꿀 수 있다", async ({ page }) => {
  const original = seedPassword();
  const first = `${original}-first1`;
  await e2eQuery("update app_user set must_change_password = true where login_id = 'S3001'");
  try {
    await login(page, "logisticsManager");
    await expect(page).toHaveURL(/\/change-password$/);
    // 바꾸기 전에는 다른 화면으로 갈 수 없다.
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/change-password$/);

    await page.getByLabel("현재 비밀번호").fill(original);
    await page.getByLabel("새 비밀번호", { exact: true }).fill(first);
    await page.getByLabel("새 비밀번호 확인").fill(`${first}x`);
    await page.getByRole("button", { name: "비밀번호 바꾸고 시작" }).click();
    await expect(page.getByText("새 비밀번호가 서로 다릅니다.")).toBeVisible();

    await page.getByLabel("현재 비밀번호").fill(original);
    await page.getByLabel("새 비밀번호", { exact: true }).fill(first);
    await page.getByLabel("새 비밀번호 확인").fill(first);
    await page.getByRole("button", { name: "비밀번호 바꾸고 시작" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);

    // 설정 화면에서 원래 비밀번호로 되돌린다.
    await page.goto("/settings");
    await page.getByLabel("현재 비밀번호").fill(first);
    await page.getByLabel("새 비밀번호", { exact: true }).fill(original);
    await page.getByLabel("새 비밀번호 확인").fill(original);
    await page.getByRole("button", { name: "비밀번호 변경" }).click();
    await expect(page.getByTestId("form-message")).toHaveText("비밀번호를 바꿨습니다.");
  } finally {
    await e2eQuery("update app_user set must_change_password = false where login_id = 'S3001'");
  }
});

test("세션이 서버에서 지워진 뒤(만료·강제 로그아웃) 다시 로그인하면 정상으로 들어간다", async ({ page }) => {
  await login(page, "salesManager");
  await expect(page).toHaveURL(/\/dashboard$/);
  await e2eQuery("delete from session where user_id = (select id from app_user where login_id = 'S1001')");

  // 쿠키는 남아 있지만 세션이 없으므로 로그인 화면으로 간다.
  await page.goto("/master");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("사번").fill("S1001");
  await page.getByLabel("비밀번호").fill(seedPassword());
  await page.getByRole("button", { name: "로그인" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId("dashboard-user-name")).toHaveText("[샘플] 영업팀장");
});
