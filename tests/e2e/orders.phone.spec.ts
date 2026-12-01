import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login, logout } from "./helpers";

/** M5 발주(390): 보드·패널·영업 진행·현황판 발주 패널이 화면 폭을 넘지 않는다(표는 표 안에서만 스크롤한다). */
test("/orders 와 현황판 발주 패널이 390 폭에서 넘치지 않는다", async ({ page }) => {
  await login(page, "salesManager");
  await page.goto("/orders?status=all");
  // 시연 시드의 [샘플] 발주(해외 거래처 B × 제품 2)가 표에 있다.
  await expect(page.getByTestId("order-table")).toBeVisible();
  await expect(page.getByTestId("requirement-row-FG-002").getByTestId("requirement-required")).toHaveText("0");
  await expectNoHorizontalOverflow(page);

  // 발주 패널(내용 + 변경 폼), 변경 이력 탭
  await page.getByTestId("order-table").getByRole("button", { name: /^SO-/ }).first().click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByRole("button", { name: "변경 저장" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await panel.getByTestId("order-tab-history").click();
  await expect(panel.getByTestId("order-history-empty").or(panel.getByTestId("order-history"))).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await panel.getByRole("button", { name: "닫기", exact: true }).click();

  // 등록 패널
  await page.getByRole("button", { name: "발주 등록" }).first().click();
  await expect(page.getByRole("dialog").getByLabel("1번째 줄 수량")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "품목 줄 추가" }).click();
  await expect(page.getByRole("dialog").getByLabel("2번째 줄 수량")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.getByRole("dialog").getByRole("button", { name: "닫기", exact: true }).click();

  // 영업 진행
  await page.goto("/orders?tab=leads");
  await expect(page.getByTestId("lead-table")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button", { name: "영업 진행 등록" }).click();
  await expect(page.getByRole("dialog").getByLabel("진행 단계")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // 현황판(대표): 발주 패널에 발주 금액과 영업 진행 단계가 보인다.
  await logout(page);
  await login(page, "ceo");
  await expect(page.getByTestId("panel-orders")).toBeVisible();
  await expect(page.getByTestId("orders-month")).toContainText("발주 금액");
  await expect(page.getByTestId("orders-leads")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // 금액 권한이 없는 물류 직원: 건수만 보이고 영업 진행은 없다.
  await logout(page);
  await login(page, "logisticsStaff");
  await expect(page.getByTestId("panel-orders")).toBeVisible();
  await expect(page.getByTestId("orders-month")).not.toContainText("원");
  await expect(page.getByTestId("orders-leads")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});
