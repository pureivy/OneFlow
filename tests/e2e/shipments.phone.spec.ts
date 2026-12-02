import { expect, test } from "@playwright/test";
import { e2eQuery, expectNoHorizontalOverflow, login, logout } from "./helpers";

/**
 * M9 출고(390): 출고 화면의 표·등록 패널·상세 패널·반품 탭과 현황판의 출고·매출, 납기 지연·재고 부족 패널이 화면 폭을 넘지 않는다.
 * 재고가 없는 "[샘플] 반제품 1" 샘플 출고계획을 만들어 본다(잡을 재고가 없어 아무 재고도 묶지 않는다). 끝나면 취소한다.
 */
const NOTE = "[E2E] 390 출고";

test("/shipments 와 현황판 출고 패널이 390 폭에서 넘치지 않는다", async ({ page }) => {
  try {
    await login(page, "logisticsManager");
    await page.goto("/shipments");
    await expect(page.getByRole("heading", { name: "출고", exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // 등록 패널: 샘플 출고(거래처 + 품목·수량)
    await page.getByTestId("shipment-create").click();
    const create = page.getByRole("dialog");
    await expect(create.getByRole("heading", { name: "출고계획 만들기" })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await create.getByLabel("출고 구분").selectOption({ label: "샘플 출고" });
    await create.getByLabel("거래처").selectOption({ label: "[샘플] 거래처 A" });
    await create.getByLabel("품목 1").selectOption({ label: "[샘플] 반제품 1 (kg)" });
    await create.getByLabel("수량 1").fill("1");
    await create.getByLabel("메모").fill(NOTE);
    await expectNoHorizontalOverflow(page);
    await create.getByTestId("ship-create-submit").click();

    // 상세 패널: 재고가 없어 잡지 못했다는 안내가 나온다
    await expect(page).toHaveURL(/tab=plan&sh=\d+/);
    const detail = page.getByTestId("shipment-detail");
    await expect(detail.getByTestId("shipment-shortage")).toBeVisible();
    await expect(detail.getByTestId("shipment-line")).toContainText("미할당 1 kg");
    await expect(detail.getByTestId("shipment-reallocate")).toBeVisible();
    await expect(detail.getByTestId("shipment-cancel-submit")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.getByRole("dialog").getByRole("button", { name: "닫기", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // 표는 표 안에서만 가로로 스크롤한다
    await expect(page.getByTestId("shipment-table")).toContainText("샘플 출고");
    await expectNoHorizontalOverflow(page);
    await page.getByRole("link", { name: /출고 완료/ }).click();
    await expect(page).toHaveURL(/tab=done/);
    await expectNoHorizontalOverflow(page);
    await page.getByRole("link", { name: /반품·교환/ }).click();
    await expect(page).toHaveURL(/tab=returns/);
    await expectNoHorizontalOverflow(page);

    // 화면에서 사유를 넣어 취소한다 → 계획 목록에서 빠진다
    const [created] = await e2eQuery<{ id: number; shipment_no: string }>("select id, shipment_no from shipment where note = $1 order by id desc limit 1", [NOTE]);
    await page.goto(`/shipments?sh=${created.id}`);
    await page.getByTestId("shipment-cancel-submit").click();
    await expect(page.getByRole("dialog").getByText("사유를 입력해 주세요.")).toBeVisible();
    await page.getByLabel("취소 사유").fill("[E2E] 정리");
    await page.getByTestId("shipment-cancel-submit").click();
    await expect(page.getByTestId("shipment-detail").getByTestId("shipment-status")).toHaveText("취소");
    await expect(page.getByTestId("shipment-row").filter({ hasText: created.shipment_no })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    // 현황판: 출고 패널(물류 부서장은 금액 없이 건수만), 납기 지연·재고 부족 패널
    await page.goto("/dashboard");
    await expect(page.getByTestId("panel-shipping")).toBeVisible();
    // 금액 권한이 없는 물류 부서장에게는 매출·미수금이 나오지 않고 확정 출고 건수만 나온다.
    await expect(page.getByTestId("panel-shipping")).not.toContainText("매출");
    await expect(page.getByTestId("panel-shipping")).not.toContainText("미수금");
    await expect(page.getByTestId("sales-month")).toHaveText(/^이번 달 확정 출고\d+건$/);
    await expect(page.getByTestId("sales-by-partner")).toHaveCount(0);
    await expect(page.getByTestId("panel-risks")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // 대표에게는 매출(M10: sales_invoice 기준)·미수금·미지급금과 거래처별·제품별 매출 표가 나온다.
    await logout(page);
    await login(page, "ceo");
    await expect(page.getByTestId("panel-shipping")).toContainText("출고·매출");
    await expect(page.getByTestId("panel-shipping").getByTestId("sales-month")).toHaveText(/^이번 달 매출[\d,-]+원매출 \d+건$/);
    await expect(page.getByTestId("panel-shipping").getByTestId("finance-receivable")).toContainText("미수금");
    await expect(page.getByTestId("panel-shipping").getByTestId("finance-payable")).toContainText("미지급금");
    await expect(page.getByTestId("sales-by-partner")).toContainText("이번 달 거래처별 매출");
    await expect(page.getByTestId("sales-by-partner")).toBeVisible();
    await expect(page.getByTestId("sales-by-item")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  } finally {
    await e2eQuery("update shipment set status = 'cancelled', cancelled_at = now() where note = $1 and status in ('planned', 'picking')", [NOTE]);
  }
});
