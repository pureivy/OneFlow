import { expect, test } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, expectNoHorizontalOverflow, login, logout, setTestNow } from "./helpers";

/** M6 생산(390): 계획 탭의 일·주·월 보기, 등록·상세 패널, 지시 목록, 현황판 생산계획 패널이 화면 폭을 넘지 않는다. */
const WO_NOTE = "[E2E] 390 폭 지시";

test("/production 과 현황판 생산계획 패널이 390 폭에서 넘치지 않는다", async ({ page }) => {
  try {
    await setTestNow(E2E_START_NOW);
    await login(page, "productionManager");
    await page.goto("/production");
    await expect(page.getByTestId("schedule-week")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // 등록 패널: 품목을 고르면 자재 소요 표가 나온다(표는 표 안에서만 스크롤).
    await page.getByRole("button", { name: "생산계획 등록" }).first().click();
    const create = page.getByRole("dialog");
    await create.getByLabel("품목").selectOption({ label: "[샘플] 제품 1 (FG-001)" });
    await create.getByLabel(/계획 수량/).fill("300");
    await expect(create.getByTestId("material-shortage-notice")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await create.getByLabel(/계획 수량/).fill("1");
    await create.getByLabel("메모").fill(WO_NOTE);
    await create.getByRole("button", { name: "계획 등록" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // 발주 없이 만든 지시라 과잉 경고가 뜬다. 주 보기(세로로 쌓임)·자재 과부족 표
    await expect(page.getByTestId("plan-row-FG-001").getByTestId("plan-over")).toHaveText("과잉 1");
    await expect(page.getByTestId("outlook-table")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // 상세 패널
    await page.getByTestId("schedule-cell-2026-12-01").getByRole("button").first().click();
    await expect(page.getByRole("dialog").getByTestId("wo-materials")).toBeVisible();
    await expect(page.getByRole("dialog").getByRole("button", { name: "지시 확정" })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.getByRole("dialog").getByRole("button", { name: "닫기", exact: true }).click();

    // 월 보기(좁은 화면에서는 건수만), 날짜를 누르면 일 보기
    await page.getByTestId("view-month").click();
    await expect(page.getByTestId("schedule-month")).toBeVisible();
    await expect(page.getByTestId("schedule-cell-2026-12-01")).toContainText("1건");
    await expectNoHorizontalOverflow(page);
    await page.getByRole("link", { name: "12/1 (화) 일 보기" }).click();
    await expect(page.getByTestId("schedule-day")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    // 예정이 없는 날
    await page.getByRole("link", { name: "다음 기간" }).click();
    await expect(page.getByText("12/2 (수) 에 예정된 생산지시가 없습니다")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // 지시 목록
    await page.getByRole("link", { name: "지시 목록" }).click();
    await expect(page.getByTestId("wo-table")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // 현황판
    await page.goto("/dashboard");
    await expect(page.getByTestId("panel-production")).toBeVisible();
    await expect(page.getByTestId("production-today")).toContainText("1 박스");
    await expectNoHorizontalOverflow(page);
  } finally {
    await e2eQuery("update work_order set status = 'cancelled', cancelled_at = now() where note = $1 and status in ('planned', 'released')", [WO_NOTE]);
    await logout(page);
  }
});
