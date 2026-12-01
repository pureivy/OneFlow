import { expect, test } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, expectFloorTargets, expectNoHorizontalOverflow, FLOOR_WORKERS, login, loginFloorWorker, logout, setTestNow } from "./helpers";

/**
 * M8 패드 구매 입고(1280×853): 품목 바코드를 스캐너로 찍고(키보드 입력 + Enter) 키패드로 수량을 넣어 입고하면
 * 문서·LOT·원장이 생기고, 패드 재고 조회와 사무 재고 화면에 반영된다.
 * 시드 합계를 건드리지 않도록 재고가 없는 "[샘플] 반제품 1"(SF-001, 바코드 20000001)만 쓰고, 자기 LOT 으로만 단언한다.
 */
const ITEM_BARCODE = "20000001";
const ITEM_NAME = "[샘플] 반제품 1";

test("패드 입고: 스캔 → 수량 키패드 → 확정하면 LOT 이 생기고 패드 조회·사무 재고에 반영된다", async ({ page }) => {
  await setTestNow(E2E_START_NOW);
  await loginFloorWorker(page);
  await page.getByRole("link", { name: "입고" }).click();
  await expect(page).toHaveURL(/\/floor\/receive$/);

  // 공급처는 직전 값(또는 하나뿐인 매입처)이 기본이라 바로 품목 단계다.
  const itemStep = page.getByTestId("receive-step-item");
  await expect(itemStep).toBeVisible();
  await expect(page.getByTestId("receive-summary")).toContainText("[샘플] 공급처 C");
  await expectNoHorizontalOverflow(page);
  await expectFloorTargets(page);

  // 등록되지 않은 바코드는 오류만 보여 주고 넘어가지 않는다.
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.type("99999999");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("form-message")).toContainText("등록되지 않은 바코드입니다: 99999999");
  await expect(itemStep).toBeVisible();

  // 품목 바코드 스캔 → 수량 단계
  await page.keyboard.type(ITEM_BARCODE);
  await page.keyboard.press("Enter");
  const qtyStep = page.getByTestId("receive-step-qty");
  await expect(qtyStep).toBeVisible();
  await expect(page.getByTestId("receive-summary")).toContainText(ITEM_NAME);
  await expect(qtyStep.getByRole("button", { name: "다음" })).toBeDisabled();
  for (const key of ["1", "2", "소수점", "5"]) await qtyStep.getByRole("button", { name: key, exact: true }).click();
  await expect(page.getByTestId("receive-qty")).toHaveText("12.5kg");
  await expectNoHorizontalOverflow(page);
  await expectFloorTargets(page);
  await qtyStep.getByRole("button", { name: "다음" }).click();

  // 제조일자 "오늘" → 소비기한은 품목 기준일수(7일)로 자동 제안된다. 창고를 골라야 확정할 수 있다.
  const detail = page.getByTestId("receive-step-detail");
  await expect(detail).toBeVisible();
  await expect(page.getByTestId("receive-confirm")).toBeDisabled();
  await detail.getByRole("button", { name: "오늘" }).click();
  await expect(detail.getByLabel("제조일자")).toHaveValue("2026-12-01");
  await expect(detail.getByLabel("소비기한")).toHaveValue("2026-12-08");
  await detail.getByLabel(/공급처 LOT 번호/).fill("E2E-SUP-1");
  await detail.getByRole("button", { name: "[샘플] 냉장 창고" }).click();
  await expectNoHorizontalOverflow(page);
  await expectFloorTargets(page);
  await page.getByTestId("receive-confirm").click();

  const done = page.getByTestId("receive-step-done");
  await expect(done).toBeVisible();
  await expect(done.getByTestId("form-message")).toContainText(`${ITEM_NAME} 12.5 kg 을 입고했습니다.`);
  const lotNo = (await done.getByTestId("receive-lot-no").innerText()).trim();
  const label = (await done.getByTestId("receive-label").innerText()).trim();
  const receiptNo = (await done.getByTestId("receive-receipt-no").innerText()).trim();
  expect(lotNo).toMatch(/^SF-001-261201-\d{2,}$/);
  expect(label).toMatch(/^[0-9]{10}$/);
  expect(receiptNo).toMatch(/^RC-2612-\d{4}$/);
  await expectFloorTargets(page);

  // DB: 문서 1건 · 원장 1줄(구매 입고, 원천 = 그 문서) · 작업자 기록
  const rows = await e2eQuery<{ receipt_qty: string; ledger_qty: string; move_type: string; ref_table: string; same_ref: boolean; worker: string; supplier_lot: string; expires_on: string; n: string }>(
    `select r.qty::text as receipt_qty, l.qty::text as ledger_qty, l.move_type, l.ref_table, (l.ref_id = r.id) as same_ref, e.name as worker,
            lot.supplier_lot_no as supplier_lot, lot.expires_on::text as expires_on,
            (select count(*) from stock_ledger x where x.lot_id = lot.id)::text as n
       from lot join purchase_receipt r on r.lot_id = lot.id join stock_ledger l on l.lot_id = lot.id
       join employee e on e.id = r.acting_employee_id
      where lot.lot_no = $1`,
    [lotNo],
  );
  expect(rows).toEqual([
    { receipt_qty: "12.500", ledger_qty: "12.500", move_type: "purchase_receipt", ref_table: "purchase_receipt", same_ref: true, worker: FLOOR_WORKERS.first, supplier_lot: "E2E-SUP-1", expires_on: "2026-12-08", n: "1" },
  ]);
  const [{ receipts }] = await e2eQuery<{ receipts: string }>("select count(*)::text as receipts from purchase_receipt where receipt_no = $1", [receiptNo]);
  expect(receipts).toBe("1");

  // 패드 재고 조회: LOT 라벨을 찍으면 그 LOT 이 나온다
  await page.goto("/floor/stock");
  await expect(page.getByTestId("stock-code-entry")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expectFloorTargets(page);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.type(label);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/floor/stock\\?code=${label}$`));
  await expect(page.getByTestId("stock-lot-no")).toHaveText(lotNo);
  await expect(page.getByTestId("stock-lot-qty")).toHaveText("12.5 kg");
  await expect(page.getByTestId("stock-lot-state")).toHaveText("출고 가능");
  await expect(page.getByTestId("stock-lot-warehouses")).toContainText("[샘플] 냉장 창고 12.5 kg");
  await expectNoHorizontalOverflow(page);
  await expectFloorTargets(page);

  // 창고 이동(냉장 → 냉동 2.5kg): 키패드와 사유 버튼만으로 기록한다
  await page.getByRole("button", { name: "창고 이동" }).click();
  const transfer = page.getByTestId("stock-op-transfer");
  await transfer.getByRole("button", { name: "[샘플] 냉동 창고" }).click();
  for (const key of ["2", "소수점", "5"]) await transfer.getByRole("button", { name: key, exact: true }).click();
  await expect(page.getByTestId("stock-op-submit")).toBeDisabled();
  await transfer.getByRole("button", { name: "보관 위치 변경" }).click();
  await expectNoHorizontalOverflow(page);
  await expectFloorTargets(page);
  await page.getByTestId("stock-op-submit").click();
  await expect(page.getByTestId("form-message")).toContainText("창고를 옮겼습니다.");
  await expect(page.getByTestId("stock-lot-warehouses")).toContainText("[샘플] 냉동 창고 2.5 kg");
  await expect(page.getByTestId("stock-lot-warehouses")).toContainText("[샘플] 냉장 창고 10 kg");
  await expect(page.getByTestId("stock-lot-qty")).toHaveText("12.5 kg");

  // 폐기 화면: 승인할 부서장(PIN 등록)이 없으면 확정할 수 없다
  await page.getByRole("button", { name: "폐기", exact: true }).click();
  const scrap = page.getByTestId("stock-op-scrap");
  await expect(scrap.getByTestId("stock-approver")).toBeVisible();
  await expect(page.getByTestId("stock-op-submit")).toBeDisabled();
  await expectNoHorizontalOverflow(page);
  await expectFloorTargets(page);
  await scrap.getByRole("button", { name: "취소" }).click();

  // 품목 바코드를 찍으면 그 품목의 LOT 목록이 나온다
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.type(ITEM_BARCODE);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("stock-item")).toContainText(ITEM_NAME);
  await expect(page.getByTestId("stock-item-lots")).toContainText(lotNo);
  await expectNoHorizontalOverflow(page);
  await expectFloorTargets(page);

  // 사무 화면: 구매 입고 내역과 현재고에 같은 LOT 이 보인다
  await logout(page);
  await login(page, "logisticsManager");
  await page.goto("/inventory?tab=receive");
  const receiptRow = page.getByTestId("receipt-list").locator("tbody tr", { hasText: lotNo });
  await expect(receiptRow).toContainText(receiptNo);
  await expect(receiptRow).toContainText("[샘플] 공급처 C");
  await expect(receiptRow).toContainText("12.5 kg");
  await expect(receiptRow).toContainText(FLOOR_WORKERS.first);
  await expect(page.getByTestId("receipt-list").getByRole("columnheader", { name: "단가(원)" })).toHaveCount(0);

  await page.goto("/inventory");
  const stockRow = page.getByTestId("stock-row-SF-001");
  await stockRow.getByRole("button", { name: ITEM_NAME }).click();
  const lotRow = page.getByTestId("lot-table-SF-001").locator("tbody tr", { hasText: lotNo });
  await expect(lotRow).toContainText("12.5 kg");
  await page.goto("/inventory?tab=warehouses");
  await expect(page.locator('[data-testid="warehouse-stock"][data-warehouse="WH-F"]')).toContainText(ITEM_NAME);
  await expect(page.locator('[data-testid="warehouse-stock"][data-warehouse="WH-F"]')).toContainText("보관 조건 다름");
});
