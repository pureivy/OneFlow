import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login, logout } from "./helpers";
import { cleanupHr, insertHrSettings, insertWorkTerm } from "./hr-helpers";

/**
 * M13 근태·휴가(390): 직원의 출근·내 근태·반차 신청, 대표의 부서 근태·집계표·설정·현황판이 좁은 화면에서 넘치지 않는다.
 */
test("390 폭: 출근, 내 근태, 반차 신청, 대표의 집계표·설정·현황판", async ({ page }) => {
  await cleanupHr();
  try {
    await insertHrSettings();
    await insertWorkTerm("S1002");

    await login(page, "salesStaff");
    await page.goto("/today");
    await expect(page.getByTestId("punch-card")).toBeVisible();
    await page.getByTestId("punch-in").click();
    await expect(page.getByTestId("punch-message")).toContainText("09:00 · 출근");
    await expectNoHorizontalOverflow(page);

    await page.goto("/hr");
    // 영업 직원에게는 부서 근태·월 집계표·설정 탭이 없고, 주소로 와도 내 근태가 나온다
    await expect(page.getByRole("link", { name: "월 집계표" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "부서 근태" })).toHaveCount(0);
    await page.goto("/hr?tab=setup");
    await expect(page.getByTestId("hr-setup-notice")).toHaveCount(0);
    await expect(page.getByTestId("hr-day-2026-12-01")).toHaveAttribute("data-status", "working");
    await expectNoHorizontalOverflow(page);

    await page.goto("/hr?tab=leave");
    // 연차 부여가 없으므로 유급 휴가로 신청한다(연차는 잔여가 모자라면 거부된다)
    await page.getByLabel("휴가 유형").selectOption("paid");
    await page.getByLabel("종일·반차").selectOption("pm");
    await page.getByLabel("날짜").fill("2026-12-03");
    await page.getByTestId("leave-request-submit").click();
    await expect(page.getByRole("status").filter({ hasText: "휴가 0.5일을 신청했습니다" })).toBeVisible();
    await expect(page.getByTestId("leave-my-table").locator("tbody tr")).toHaveCount(1);
    await expectNoHorizontalOverflow(page);

    await logout(page);
    await login(page, "ceo");
    for (const tab of ["my", "leave", "team", "summary", "setup"]) {
      await page.goto(`/hr?tab=${tab}`);
      await expect(page.getByRole("heading", { name: "근태·휴가", level: 1 })).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }
    await page.goto("/hr?tab=team");
    await expect(page.getByTestId("hr-team-S1002")).toHaveAttribute("data-status", "working");
    await page.goto("/dashboard");
    await expect(page.getByTestId("panel-attendance")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  } finally {
    await cleanupHr();
  }
});
