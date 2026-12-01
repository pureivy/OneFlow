import { expect, test } from "@playwright/test";
import { e2eQuery, expectNoHorizontalOverflow, login } from "./helpers";

/**
 * M8 라벨(1440): 최근 LOT 을 골라 라벨을 만들면 바코드(Code 128) SVG 가 그려지고, 인쇄할 때는 라벨 용지만 남는다.
 * 390 폭에서도 재고 운영 화면들이 화면을 넘지 않는다.
 */
test("라벨: LOT 을 고르면 바코드 SVG 가 그려지고 인쇄 화면에는 라벨만 남는다", async ({ page }) => {
  await login(page, "logisticsStaff");
  await page.getByRole("link", { name: "라벨", exact: true }).first().click();
  await expect(page).toHaveURL(/\/labels$/);
  await expect(page.getByRole("heading", { name: "라벨", level: 1 })).toBeVisible();

  const table = page.getByTestId("label-lots");
  await expect(table).toContainText("FG-001-261110-01");
  const submit = page.getByRole("button", { name: /라벨 만들기/ });
  await expect(submit).toBeDisabled();
  await page.getByLabel("FG-001-261110-01 선택").check();
  await page.getByLabel("FG-001-261120-01 선택").check();
  await page.getByLabel("LOT 마다").selectOption("2");
  await expect(submit).toHaveText("고른 2건 라벨 만들기");
  await submit.click();

  const sheet = page.getByTestId("label-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute("data-labels", "4");
  const cells = page.getByTestId("label-cell");
  await expect(cells).toHaveCount(4);
  await expect(page.getByTestId("label-page")).toHaveCount(1);

  // 라벨 한 칸: 품목명 · LOT 번호 · 제조일 · 소비기한 + 바코드 SVG(막대가 실제로 그려져 있다)
  const lots = await e2eQuery<{ lot_no: string; label: string; manufactured_on: string; expires_on: string }>(
    "select lot_no, label_barcode as label, manufactured_on::text, expires_on::text from lot where lot_no in ('FG-001-261110-01', 'FG-001-261120-01')",
  );
  expect(lots).toHaveLength(2);
  for (const lot of lots) {
    expect(lot.label).toMatch(/^[0-9]{10}$/);
    const cell = cells.filter({ hasText: lot.lot_no }).first();
    await expect(cell).toContainText("[샘플] 제품 1");
    await expect(cell).toContainText(`제조 ${lot.manufactured_on}`);
    await expect(cell).toContainText(`소비기한 ${lot.expires_on}`);
    const code = cell.getByRole("img", { name: `바코드 ${lot.label}` });
    const svg = code.locator("svg");
    await expect(svg).toBeVisible();
    expect(await svg.locator("path, rect").count()).toBeGreaterThan(0);
    const box = await svg.boundingBox();
    expect(box!.width).toBeGreaterThan(100);
    expect(box!.height).toBeGreaterThan(30);
  }
  await expect(cells.filter({ hasText: "FG-001-261110-01" })).toHaveCount(2);
  await expectNoHorizontalOverflow(page);

  // 인쇄 매체: 라벨 용지만 보이고 메뉴·버튼은 찍히지 않는다. 한 칸은 70 × 37mm.
  await page.emulateMedia({ media: "print" });
  await expect(cells.first()).toBeVisible();
  await expect(page.getByRole("button", { name: "인쇄" })).toBeHidden();
  await expect(page.getByRole("heading", { name: "라벨", level: 1 })).toBeHidden();
  const mm = 96 / 25.4;
  const cellBox = await cells.first().boundingBox();
  expect(Math.abs(cellBox!.width - 70 * mm)).toBeLessThan(1.5);
  expect(Math.abs(cellBox!.height - 37 * mm)).toBeLessThan(1.5);
  const sheetBox = await sheet.boundingBox();
  expect(Math.abs(sheetBox!.x)).toBeLessThan(0.5);
  expect(Math.abs(sheetBox!.y)).toBeLessThan(0.5);
  await page.emulateMedia({ media: "screen" });
  await expect(page.getByRole("button", { name: "인쇄" })).toBeVisible();

  // 다시 고르기 → 구분 탭으로 좁힌다(기초재고 LOT 은 생산 탭에 나오지 않는다. 다른 스펙이 만든 생산 LOT 이 있을 수 있어 "없다"를 단언하지 않는다)
  await page.getByRole("link", { name: "다시 고르기" }).click();
  await expect(table).toBeVisible();
  await page.getByRole("navigation", { name: "탭" }).getByRole("link", { name: "생산", exact: true }).click();
  await expect(page).toHaveURL(/\/labels\?origin=production$/);
  await expect(page.getByRole("heading", { name: "라벨", level: 1 })).toBeVisible();
  await expect(page.getByText("FG-001-261110-01")).toHaveCount(0);
});

test("390 폭: 라벨·창고별·구매 입고·실사·설정 화면이 화면을 넘지 않는다", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "logisticsManager");
  const [{ id }] = await e2eQuery<{ id: number }>("select id from lot where lot_no = 'FG-001-261110-01'");

  await page.goto("/labels");
  await expect(page.getByTestId("label-lots")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.goto(`/labels?ids=${id}&copies=3`);
  await expect(page.getByTestId("label-cell")).toHaveCount(3);
  await expectNoHorizontalOverflow(page);

  await page.goto("/inventory?tab=warehouses");
  await expect(page.locator('[data-testid="warehouse-stock"][data-warehouse="WH-F"]')).toContainText("[샘플] 제품 1");
  await expect(page.locator('[data-testid="warehouse-stock"][data-warehouse="WH-F"]')).toContainText("냉동");
  await expectNoHorizontalOverflow(page);

  await page.goto("/inventory?tab=receive");
  await expect(page.getByTestId("receipt-lines")).toBeVisible();
  await expect(page.locator("#receipt-partner")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.goto("/inventory?tab=stocktake");
  await expect(page.getByTestId("stocktake-lines")).toContainText("FG-001-261110-01");
  await expectNoHorizontalOverflow(page);

  await page.goto("/inventory?tab=alerts");
  await expect(page.getByTestId("alert-scrap-due")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // 재고 기준 일수는 조정 권한자(물류 부서장)에게만 보인다
  await page.goto("/settings");
  await expect(page.getByTestId("inventory-settings")).toBeVisible();
  await expect(page.getByLabel("소비기한 임박 기준(일)")).toHaveValue("30");
  await expectNoHorizontalOverflow(page);

  await page.goto("/dashboard");
  await expect(page.getByTestId("panel-stock")).toBeVisible();
  await expect(page.getByTestId("panel-stock-materials")).toContainText("원부자재");
  await expect(page.getByTestId("panel-stock-products")).toContainText("안전재고보다 적은 품목이 없습니다.");
  await expectNoHorizontalOverflow(page);
});
