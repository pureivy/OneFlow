import { expect, test } from "@playwright/test";
import { e2eQuery, login, logout } from "./helpers";

/** 현장 단말 계정 만들기: 대표가 /settings 에서 만들고, 화면에 한 번 보인 임시 비밀번호로 단말이 로그인하면 비밀번호 변경을 거친다. */
const LOGIN_ID = "PADE2E";

/** 이 스펙이 만든 단말 계정과 그 계정이 남긴 감사 기록(로그인 등)·세션을 지운다. 만든 사람(대표)의 "create" 기록도 함께 지운다. */
async function removeTerminal() {
  await e2eQuery("delete from audit_log where user_id in (select id from app_user where login_id = $1) or (entity_table = 'app_user' and entity_id in (select id::text from app_user where login_id = $1))", [LOGIN_ID]);
  await e2eQuery("delete from session where user_id in (select id from app_user where login_id = $1)", [LOGIN_ID]);
  await e2eQuery("delete from app_user where login_id = $1", [LOGIN_ID]);
}

test("대표가 새 현장 단말 계정을 만들고, 그 단말이 임시 비밀번호로 로그인한다", async ({ page }) => {
  await removeTerminal();
  try {
    await login(page, "ceo");
    await page.goto("/settings");
    const card = page.getByTestId("terminal-settings");
    const form = card.getByTestId("terminal-create");

    // 다른 계정(직원 S1002)의 로그인 ID 와 겹치면 거부한다
    await form.getByLabel("로그인 ID").fill("S1002");
    await form.getByLabel("단말 이름").fill("E2E 태블릿");
    await form.getByRole("button", { name: "단말 계정 만들기" }).click();
    await expect(card.getByTestId("form-message")).toContainText("이미 쓰고 있습니다");

    await form.getByLabel("로그인 ID").fill(LOGIN_ID.toLowerCase());
    await form.getByRole("button", { name: "단말 계정 만들기" }).click();
    const issued = card.getByTestId("terminal-issued");
    await expect(issued).toContainText(LOGIN_ID);
    const password = (await issued.locator("strong").textContent())?.trim() ?? "";
    expect(password).toHaveLength(12);
    await expect(card.getByTestId(`terminal-${LOGIN_ID}`)).toContainText("E2E 태블릿");
    await expect(card.getByTestId(`terminal-${LOGIN_ID}`)).toContainText("다음 로그인 때 비밀번호 변경");
    await expect(form.getByLabel("로그인 ID")).toHaveValue("");

    await logout(page);
    await page.goto("/login");
    await page.getByLabel("사번").fill(LOGIN_ID);
    await page.getByLabel("비밀번호").fill(password);
    await page.getByRole("button", { name: "로그인" }).click();
    await expect(page).toHaveURL(/\/change-password$/);
  } finally {
    await removeTerminal();
  }
});
