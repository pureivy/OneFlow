import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login } from "./helpers";

/** M4 재고(390): 탭마다 페이지가 화면 폭을 넘지 않는다(표는 표 안에서만 스크롤한다). */
test("/inventory 의 모든 탭이 390 폭에서 넘치지 않는다", async ({ page }) => {
  await login(page, "productionManager");
  for (const [tab, testId] of [
    ["stock", "stock-table"],
    ["opening", "opening-lines"],
    ["alerts", "alert-expiry"],
    ["bom", "bom-table"],
    ["moves", "movement-table"],
  ] as const) {
    await page.goto(`/inventory?tab=${tab}`);
    await expect(page.getByTestId(testId)).toBeVisible();
    await expectNoHorizontalOverflow(page);
  }

  // LOT 패널과 BOM 패널을 연 상태에서도 넘치지 않는다
  await page.goto("/inventory?tab=stock");
  await page.getByTestId("stock-row-FG-001").getByRole("button", { name: "[샘플] 제품 1" }).click();
  await page.getByTestId("lot-table-FG-001").getByRole("button", { name: "FG-001-261110-01" }).click();
  await expect(page.getByRole("dialog").getByTestId("lot-qty")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.goto("/inventory?tab=bom");
  await page.getByTestId("bom-row-FG-001").getByRole("button", { name: "[샘플] 제품 1" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "새 버전으로 저장" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
