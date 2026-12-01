import { expect, test } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, expectNoHorizontalOverflow, login, logout, setTestNow } from "./helpers";

/**
 * M4 재고(1440): 현재고에 시드의 시작 상태가 보이고, 기초재고를 등록하면 현재고에 나타나며, 조정하면 수량이 바뀐다.
 * 원장은 지울 수 없으므로 이 스펙은 시드에 재고가 없는 "[샘플] 반제품 1"(SF-001)에만 재고를 만든다
 * (제품 1 120 · 원재료 A 500 · 부재료 B 200 · 포장재 1,000 은 그대로 둔다).
 */
const ITEM_CODE = "SF-001";

async function ledgerState(): Promise<{ total: number; lots: number; rows: number }> {
  const [row] = await e2eQuery<{ total: string; lots: string; rows: string }>(
    `select coalesce(sum(l.qty), 0)::text as total, count(distinct l.lot_id)::text as lots, count(*)::text as rows
       from stock_ledger l join item i on i.id = l.item_id where i.code = $1`,
    [ITEM_CODE],
  );
  return { total: Number(row.total), lots: Number(row.lots), rows: Number(row.rows) };
}

const qtyText = (value: number) => value.toLocaleString("ko-KR");

test("현재고에 시드의 시작 상태가 보인다: [샘플] 제품 1 120박스, LOT 2개", async ({ page }) => {
  await login(page, "logisticsManager");
  await page.goto("/inventory");
  await expect(page.getByRole("heading", { name: "재고", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "재고", exact: true }).first()).toBeVisible();

  const product = page.getByTestId("stock-row-FG-001");
  await expect(product).toContainText("[샘플] 제품 1");
  await expect(product.getByTestId("stock-total")).toHaveText("120 박스");
  await expect(product.getByTestId("stock-available")).toHaveText("120");
  await expect(product.getByTestId("stock-lot-count")).toHaveText("LOT 2개");
  await expect(page.getByTestId("stock-row-RM-001").getByTestId("stock-total")).toHaveText("500 kg");
  await expect(page.getByTestId("stock-row-SM-001").getByTestId("stock-total")).toHaveText("200 kg");
  await expect(page.getByTestId("stock-row-PK-001").getByTestId("stock-total")).toHaveText("1,000 개");

  // LOT 펼침: 80 + 40. 물류 부서장은 금액 권한이 없어 단가 열이 없다.
  await product.getByRole("button", { name: "[샘플] 제품 1" }).click();
  const lots = page.getByTestId("lot-table-FG-001");
  await expect(lots.locator("tbody tr")).toHaveCount(2);
  await expect(lots).toContainText("FG-001-261110-01");
  await expect(lots).toContainText("80 박스");
  await expect(lots).toContainText("40 박스");
  await expect(lots.getByRole("columnheader", { name: "단가" })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);

  // 스캐너(키보드 입력 + Enter)로 LOT 라벨을 찍으면 그 LOT 의 패널이 열린다. 화면에 스캔 전용 입력란은 없다.
  const [{ label }] = await e2eQuery<{ label: string }>("select label_barcode as label from lot where lot_no = 'FG-001-261120-01'");
  expect(label).toMatch(/^[0-9]{10}$/);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.type(label);
  await page.keyboard.press("Enter");
  const scanned = page.getByRole("dialog");
  await expect(scanned.getByRole("heading", { name: "LOT FG-001-261120-01" })).toBeVisible();
  await expect(scanned.getByTestId("lot-qty")).toHaveText("40 박스");
  await scanned.getByRole("button", { name: "닫기", exact: true }).click();
  await expect(scanned).toBeHidden();

  await page.getByLabel("품목 유형").selectOption("raw");
  await page.getByRole("button", { name: "조회" }).click();
  await expect(page).toHaveURL(/type=raw/);
  await expect(page.getByTestId("stock-table").locator("tbody > tr")).toHaveCount(1);
  await expect(page.getByTestId("stock-row-RM-001")).toBeVisible();

  // 수량을 직접 고치는 입력란이 없다
  await expect(page.getByTestId("stock-table").locator("input")).toHaveCount(0);
});

test("기초재고를 등록하면 현재고에 나타나고, 조정을 등록하면 수량이 바뀐다", async ({ page }) => {
  const before = await ledgerState();
  await login(page, "productionManager");
  await page.goto("/inventory");
  await page.getByRole("link", { name: "기초재고 등록" }).click();
  await expect(page).toHaveURL(/tab=opening/);

  // 첫 줄은 손으로, 둘째 줄은 엑셀 붙여넣기로 넣는다.
  await page.getByLabel("1번째 줄 품목").selectOption({ label: "SF-001 · [샘플] 반제품 1" });
  await page.getByLabel("1번째 줄 창고").selectOption({ label: "[샘플] 냉장 창고" });
  await page.getByLabel("1번째 줄 수량").fill("30");
  await page.getByLabel("1번째 줄 제조일자").fill("2026-11-28");
  // 소비기한은 제조일자 + 품목 기준일수로 자동 제안된다
  const [{ days }] = await e2eQuery<{ days: number | null }>("select shelf_life_days as days from item where code = $1", [ITEM_CODE]);
  if (days !== null) {
    const expected = new Date(Date.UTC(2026, 10, 28 + days)).toISOString().slice(0, 10);
    await expect(page.getByLabel("1번째 줄 소비기한")).toHaveValue(expected);
  }

  // 생산 부서장은 금액 권한이 없어 단가 칸이 없다
  await expect(page.getByLabel("1번째 줄 단가")).toHaveCount(0);

  await page.getByLabel("엑셀에서 붙여넣기").fill("없는품목\tWH-C\t5\nSF-001\tWH-C\t12.5\t2026-11-29");
  await page.getByRole("button", { name: "붙여넣은 내용 넣기" }).click();
  await expect(page.getByTestId("paste-errors")).toContainText('1번째 줄: 품목 "없는품목"');
  await expect(page.getByLabel("2번째 줄 수량")).toHaveValue("12.5");
  await expect(page.getByLabel("2번째 줄 제조일자")).toHaveValue("2026-11-29");

  await page.getByRole("button", { name: "기초재고 2건 등록" }).click();
  await expect(page).toHaveURL(/tab=stock/);

  const afterOpening = await ledgerState();
  expect(afterOpening).toEqual({ total: before.total + 42.5, lots: before.lots + 2, rows: before.rows + 2 });

  const row = page.getByTestId(`stock-row-${ITEM_CODE}`);
  await expect(row.getByTestId("stock-total")).toHaveText(`${qtyText(afterOpening.total)} kg`);
  await expect(row.getByTestId("stock-lot-count")).toHaveText(`LOT ${afterOpening.lots}개`);
  // 시드 재고는 그대로다
  await expect(page.getByTestId("stock-row-FG-001").getByTestId("stock-total")).toHaveText("120 박스");

  // 방금 만든 LOT(30kg)을 열어 실사 수량 25로 조정한다 → 5 줄어든다
  const [created] = await e2eQuery<{ lot_no: string }>(
    `select lot.lot_no from lot join item i on i.id = lot.item_id
      where i.code = $1 and lot.manufactured_on = '2026-11-28' order by lot.id desc limit 1`,
    [ITEM_CODE],
  );
  await row.getByRole("button", { name: "[샘플] 반제품 1" }).click();
  await page.getByTestId(`lot-table-${ITEM_CODE}`).getByRole("button", { name: created.lot_no }).click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByTestId("lot-qty")).toHaveText("30 kg");

  // 사유 없이는 등록되지 않는다
  await panel.getByLabel("조정 수량").fill("25");
  await panel.getByRole("button", { name: "조정 등록" }).click();
  await expect(panel.getByText("사유를 입력해 주세요.")).toBeVisible();
  expect((await ledgerState()).rows).toBe(afterOpening.rows);

  await panel.getByLabel("조정 수량").fill("25");
  await panel.getByLabel("조정 사유").fill("[샘플] E2E 실사 차이");
  await panel.getByRole("button", { name: "조정 등록" }).click();
  await expect(panel.getByTestId("lot-qty")).toHaveText("25 kg");
  await expect(row.getByTestId("stock-total")).toHaveText(`${qtyText(afterOpening.total - 5)} kg`);
  expect(await ledgerState()).toEqual({ total: afterOpening.total - 5, lots: afterOpening.lots, rows: afterOpening.rows + 1 });

  // 보류하면 가용에서 빠진다
  await panel.getByLabel("바꿀 상태").selectOption({ label: "보류" });
  await panel.getByLabel("상태 변경 사유").fill("[샘플] E2E 검사 대기");
  await panel.getByRole("button", { name: "상태 변경" }).click();
  await expect(panel.getByTestId("lot-state")).toHaveText("보류");
  await expect(row.getByTestId("stock-unavailable")).toHaveText("25");

  // 입출고 내역에 조정이 남는다
  await panel.getByRole("button", { name: "닫기" }).first().click();
  await page.getByRole("link", { name: "입출고 내역" }).click();
  const firstMove = page.getByTestId("movement-table").locator("tbody tr").first();
  await expect(firstMove).toContainText("조정");
  await expect(firstMove).toContainText("-5 kg");
  await expect(firstMove).toContainText("[샘플] E2E 실사 차이");
});

test("권한이 없으면 등록·조정 버튼이 보이지 않고, BOM·주의 재고는 볼 수 있다", async ({ page }) => {
  await login(page, "salesStaff");
  await page.goto("/inventory");
  await expect(page.getByRole("link", { name: "기초재고 등록" })).toHaveCount(0);
  // 주소로 직접 들어와도 등록 폼이 아니라 현재고가 나온다
  await page.goto("/inventory?tab=opening");
  await expect(page.getByTestId("stock-table")).toBeVisible();
  await expect(page.getByTestId("opening-lines")).toHaveCount(0);

  const product = page.getByTestId("stock-row-FG-001");
  await product.getByRole("button", { name: "[샘플] 제품 1" }).click();
  // 영업은 금액 권한이 있어 단가가 보인다
  await expect(page.getByTestId("lot-table-FG-001").getByRole("columnheader", { name: "단가" })).toBeVisible();
  await expect(page.getByTestId("lot-table-FG-001")).toContainText("9,500");
  await page.getByTestId("lot-table-FG-001").getByRole("button", { name: "FG-001-261110-01" }).click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByTestId("lot-qty")).toHaveText("80 박스");
  await expect(panel.getByText("조회만 할 수 있습니다.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "조정 등록" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "폐기 등록" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "이동 등록" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "상태 변경" })).toHaveCount(0);

  await page.goto("/inventory?tab=bom");
  const bomRow = page.getByTestId("bom-row-FG-001");
  await expect(bomRow).toContainText("1번째 버전");
  await expect(bomRow).toContainText("[샘플] 원재료 A 2kg");
  await bomRow.getByRole("button", { name: "[샘플] 제품 1" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "새 버전으로 저장" })).toHaveCount(0);

  await page.goto("/inventory?tab=alerts");
  await expect(page.getByTestId("alert-safety")).toBeVisible();
  // 제품 2 의 LOT 하나는 소비기한이 20일 남았다(기준 30일)
  await expect(page.getByTestId("alert-expiry")).toContainText("FG-002-261126-01");
  await expect(page.getByTestId("alert-expiry")).toContainText("20일 남음");
  await expect(page.getByTestId("alert-long-term")).toContainText("오래 묵은 LOT 이 없습니다.");
  await logout(page);
});

test("기초재고 입력: 소비기한이 이미 지난 줄은 등록하기 전에 경고한다", async ({ page }) => {
  // 원장은 지울 수 없으므로 등록 버튼은 누르지 않는다(경고만 확인한다). 오늘은 2026-12-01.
  await setTestNow(E2E_START_NOW);
  await login(page, "productionManager");
  await page.goto("/inventory?tab=opening");
  await page.getByLabel("1번째 줄 품목").selectOption({ label: "SF-001 · [샘플] 반제품 1" });
  await page.getByLabel("1번째 줄 창고").selectOption({ label: "[샘플] 냉장 창고" });
  await page.getByLabel("1번째 줄 수량").fill("3");
  await expect(page.getByTestId("opening-expired-warning")).toHaveCount(0);

  // 기한을 어제로 넣으면 그 줄과 등록 버튼 위에 경고가 뜬다.
  await page.getByLabel("1번째 줄 소비기한").fill("2026-11-30");
  await expect(page.getByTestId("opening-line-expired")).toHaveText("이미 지난 소비기한");
  await expect(page.getByTestId("opening-expired-warning")).toContainText("소비기한이 이미 지난 줄이 1건 있습니다");
  await expect(page.getByTestId("opening-expired-warning")).toContainText("가용재고에는 들어가지 않습니다");
  await expectNoHorizontalOverflow(page);

  // 소비기한 당일은 아직 쓸 수 있다.
  await page.getByLabel("1번째 줄 소비기한").fill("2026-12-01");
  await expect(page.getByTestId("opening-line-expired")).toHaveCount(0);
  await expect(page.getByTestId("opening-expired-warning")).toHaveCount(0);

  // 제조일자만 넣어 자동 제안된 기한이 지난 경우에도 같다(품목에 기준일수가 있을 때).
  const [{ days }] = await e2eQuery<{ days: number | null }>("select shelf_life_days as days from item where code = $1", [ITEM_CODE]);
  if (days !== null) {
    await page.getByLabel("1번째 줄 소비기한").fill("");
    const longAgo = new Date(Date.UTC(2026, 11, 1 - days - 5)).toISOString().slice(0, 10);
    await page.getByLabel("1번째 줄 제조일자").fill(longAgo);
    await expect(page.getByTestId("opening-expired-warning")).toBeVisible();
  }
});
