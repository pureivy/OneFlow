import { expect, test } from "@playwright/test";
import { e2eQuery, expectNoHorizontalOverflow, login } from "./helpers";

/** M2 조직·직무(390): 조직도, 직원별 담당업무, 직무 상세, 매뉴얼, 인계 패널이 화면 폭을 넘지 않는다. */
test("조직·직무 화면이 390 폭에서 넘치지 않는다", async ({ page }) => {
  const [position] = await e2eQuery<{ id: number }>("select id from position where code = 'P20-01'");
  const [manual] = await e2eQuery<{ id: number }>("select id from manual where position_id = $1 order by id limit 1", [position.id]);

  await login(page, "productionManager");
  await page.goto("/duties");
  await expect(page.getByTestId("org-chart")).toBeVisible();
  await expect(page.getByTestId("department-D20")).toContainText("[샘플] 생산 담당");
  await expectNoHorizontalOverflow(page);

  await page.goto("/duties?tab=people");
  await expect(page.getByTestId("employee-duties-S2002")).toContainText("[샘플] 생산 담당");
  await expectNoHorizontalOverflow(page);

  await page.goto(`/duties/${position.id}`);
  await expect(page.getByTestId("holder-name")).toHaveText("[샘플] 생산 직원");
  await expect(page.getByTestId("duty-list").getByRole("listitem")).toHaveCount(2);
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button", { name: "담당자 변경" }).click();
  const panel = page.getByRole("dialog", { name: "담당자 변경(인수인계)" });
  await expect(panel.getByRole("button", { name: "인계 확정" })).toBeVisible();
  await panel.getByLabel("공석으로 두기").check();
  await expect(panel.getByText("공석인 동안 이 직무의 일은 부서장(없으면 대표)에게 넘어갑니다.")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await panel.getByRole("button", { name: "닫기", exact: true }).click();

  await page.goto(`/duties/manuals/${manual.id}`);
  await expect(page.getByTestId("manual-content")).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
