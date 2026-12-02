import { expect, test } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, expectNoHorizontalOverflow, login, logout, setTestNow } from "./helpers";

/**
 * M11 보고·내보내기·가져오기(1440).
 * DB 를 다른 스펙과 함께 쓰므로 손익은 절대값이 아니라 SQL 로 읽은 "전" 값과의 차이로 단언하고,
 * 이 스펙이 넣은 기타비용·품목은 끝에 지운다.
 */
const COST_LABEL = "[E2E] 기타비용";
const IMPORT_CODE = "E2E-IMP-01";
/** 보고 화면의 금액 표시와 같다: 원 단위로 반올림(formatWon) */
const won = (n: number) => (Math.sign(n) * Math.round(Math.abs(n))).toLocaleString("ko-KR");

/** 2026-12-01 ~ 기준일(12-01)의 매출·원가와 12월 기타비용 */
async function decemberPnl(): Promise<{ sales: number; cost: number; other: number }> {
  const [row] = await e2eQuery<{ sales: string; cost: string; other: string }>(
    `select coalesce((select sum(supply_amount_krw) from sales_invoice where recognized_on = '2026-12-01'), 0)::text as sales,
            coalesce((select sum(cost_amount) from sales_invoice where recognized_on = '2026-12-01'), 0)::text as cost,
            coalesce((select sum(amount) from period_cost_input where period_month = '2026-12-01'), 0)::text as other`,
  );
  return { sales: Number(row.sales), cost: Number(row.cost), other: Number(row.other) };
}

test("월 손익: 기타비용을 넣으면 영업이익에 반영되고, 지우면 돌아온다. 영업은 보기만 하고 생산은 들어오지 못한다", async ({ page }) => {
  await setTestNow(E2E_START_NOW);
  const before = await decemberPnl();
  const gross = before.sales - before.cost;
  try {
    await login(page, "adminManager");
    await page.goto("/reports");
    await expect(page.getByRole("heading", { name: "보고", level: 1 })).toBeVisible();
    await expect(page.getByTestId("pnl-sales")).toHaveText(`${won(before.sales)}원`);
    await expect(page.getByTestId("pnl-gross")).toHaveText(`${won(gross)}원`);
    await expect(page.getByTestId("pnl-other")).toHaveText(`${won(before.other)}원`);
    await expect(page.getByTestId("pnl-operating")).toHaveText(`${won(gross - before.other)}원`);
    await expect(page.getByTestId("pnl-trend").locator("tbody tr")).toHaveCount(6);
    await expect(page.getByTestId("pnl-trend-2026-12")).toBeVisible();

    // 금액 없이 저장 → 오류, 넣으면 영업이익이 그만큼 준다
    await page.getByLabel("기타비용 항목").fill(COST_LABEL);
    await page.getByTestId("cost-save").click();
    await expect(page.getByTestId("form-message")).toBeVisible();
    await page.getByLabel("금액(원)").fill("1000000");
    await page.getByTestId("cost-save").click();
    await expect(page.getByTestId("cost-row").filter({ hasText: COST_LABEL })).toContainText("1,000,000원");
    await expect(page.getByTestId("pnl-other")).toHaveText(`${won(before.other + 1_000_000)}원`);
    await expect(page.getByTestId("pnl-operating")).toHaveText(`${won(gross - before.other - 1_000_000)}원`);
    await expect(page.getByLabel("기타비용 항목")).toHaveValue("");
    await expectNoHorizontalOverflow(page);

    // 현황판의 이번 달 영업이익도 같은 숫자다
    await page.goto("/dashboard");
    await expect(page.getByTestId("trend-operating")).toContainText(`${won(gross - before.other - 1_000_000)}원`);
    await expect(page.getByTestId("trend-monthly").locator("tbody tr")).toHaveCount(6);
    await expect(page.getByTestId("trend-daily").locator("tbody tr")).toHaveCount(14);

    // 영업 부서장: 손익은 보지만 기타비용 입력·삭제는 없다
    await logout(page);
    await login(page, "salesManager");
    await page.goto("/reports?tab=pnl&month=2026-12");
    await expect(page.getByTestId("pnl-other")).toHaveText(`${won(before.other + 1_000_000)}원`);
    await expect(page.getByTestId("cost-save")).toHaveCount(0);
    await expect(page.getByTestId("cost-delete")).toHaveCount(0);
    for (const tab of ["sales", "items", "partners", "cost", "cash"]) {
      await page.goto(`/reports?tab=${tab}&from=2026-11-01&to=2026-12-01`);
      await expect(page.getByTestId("report-range")).toBeVisible();
      await expect(page.getByTestId("forbidden")).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
    }

    // 관리 부서장이 지우면 원래대로
    await logout(page);
    await login(page, "adminManager");
    await page.goto("/reports?tab=pnl&month=2026-12");
    // 삭제는 한 번 더 확인한다: 취소하면 그대로, 확인하면 지운다
    await page.getByTestId("cost-row").filter({ hasText: COST_LABEL }).getByTestId("cost-delete").click();
    const confirm = page.getByRole("dialog", { name: "기타비용 항목 삭제" });
    await expect(confirm).toContainText(`${COST_LABEL} · 1,000,000원`);
    await confirm.getByRole("button", { name: "취소" }).click();
    await expect(confirm).toBeHidden();
    await expect(page.getByTestId("cost-row").filter({ hasText: COST_LABEL })).toHaveCount(1);
    expect((await e2eQuery("select 1 from period_cost_input where label = $1", [COST_LABEL])).length).toBe(1);
    await page.getByTestId("cost-row").filter({ hasText: COST_LABEL }).getByTestId("cost-delete").click();
    await page.getByTestId("cost-delete-confirm").click();
    await expect(page.getByTestId("cost-row").filter({ hasText: COST_LABEL })).toHaveCount(0);
    await expect(page.getByTestId("pnl-operating")).toHaveText(`${won(gross - before.other)}원`);

    // 생산 부서장: 메뉴에 없고 주소로 와도 권한 없음
    await logout(page);
    await login(page, "productionManager");
    await expect(page.getByRole("navigation").getByRole("link", { name: "보고" })).toHaveCount(0);
    await page.goto("/reports");
    await expect(page.getByTestId("forbidden")).toBeVisible();
    await page.goto("/dashboard");
    await expect(page.getByTestId("panel-finance-trend")).toHaveCount(0);
  } finally {
    await e2eQuery("delete from period_cost_input where label = $1", [COST_LABEL]);
  }
});

test("매출 추이: 기간을 골라 일별·월별 매출과 발주 금액을 본다. 합계는 같은 기간의 수익성 합계와 같다", async ({ page }) => {
  await setTestNow(E2E_START_NOW);
  const sum = async (from: string, to: string) => {
    const [row] = await e2eQuery<{ sales: string; orders: string }>(
      `select coalesce((select sum(supply_amount_krw) from sales_invoice where recognized_on between $1 and $2), 0)::text as sales,
              coalesce((select sum(l.qty * l.unit_price * o.exchange_rate) from sales_order o join sales_order_line l on l.sales_order_id = o.id
                         where o.status <> 'cancelled' and not l.is_cancelled and o.ordered_on between $1 and $2), 0)::text as orders`,
      [from, to],
    );
    return { sales: Number(row.sales), orders: Number(row.orders) };
  };
  await login(page, "salesManager");
  await page.goto("/reports");
  await page.getByRole("link", { name: "매출 추이" }).click();
  await expect(page).toHaveURL(/tab=sales/);
  // 기본 기간: 이번 달 1일 ~ 오늘(12-01) → 일별 1줄, 월별 1줄
  const today = await sum("2026-12-01", "2026-12-01");
  await expect(page.getByTestId("sales-total")).toContainText(`${won(today.sales)}원`);
  await expect(page.getByTestId("orders-total")).toContainText(`${won(today.orders)}원`);
  await expect(page.getByTestId("sales-daily").locator("tbody tr")).toHaveCount(1);
  await expect(page.getByTestId("sales-daily-2026-12-01").getByTestId("sales-amount")).toHaveText(won(today.sales));
  await expect(page.getByTestId("sales-monthly").locator("tbody tr")).toHaveCount(1);

  // 기간을 바꾼다: 11-01 ~ 12-01 → 일별 31줄(모든 날), 월별 2줄(최근 달부터)
  await page.getByLabel("시작일").fill("2026-11-01");
  await page.getByRole("button", { name: "조회" }).click();
  await expect(page).toHaveURL(/from=2026-11-01/);
  const range = await sum("2026-11-01", "2026-12-01");
  await expect(page.getByTestId("sales-total")).toContainText(`${won(range.sales)}원`);
  await expect(page.getByTestId("orders-total")).toContainText(`${won(range.orders)}원`);
  await expect(page.getByTestId("sales-daily").locator("tbody tr")).toHaveCount(31);
  await expect(page.getByTestId("sales-monthly").locator("tbody tr")).toHaveCount(2);
  await expect(page.getByTestId("sales-monthly").locator("tbody tr").first()).toHaveAttribute("data-testid", "sales-monthly-2026-12");
  await expect(page.getByTestId("export-sales")).toHaveAttribute("href", "/api/export/sales?from=2026-11-01&to=2026-12-01");
  await expectNoHorizontalOverflow(page);
  // 같은 기간의 거래처별 수익성 합계와 같은 매출이다
  await page.goto("/reports?tab=partners&from=2026-11-01&to=2026-12-01");
  if (range.sales !== 0) await expect(page.getByTestId("partner-profit-total")).toContainText(won(range.sales));

  // 긴 기간(92일 초과)은 매출이나 발주가 있는 날만
  await page.goto("/reports?tab=sales&from=2026-01-01&to=2026-12-01");
  await expect(page.getByRole("heading", { name: "월별" })).toBeVisible();
  await expect(page.getByTestId("sales-monthly").locator("tbody tr")).toHaveCount(12);
  await expect(page.getByText(/매출이나 발주가 있는 날/).first()).toBeVisible();
  expect(await page.getByTestId("sales-daily").locator("tbody tr").count()).toBeLessThan(335);
  await expectNoHorizontalOverflow(page);

  // 현황판의 손익·추이 패널에서 이 화면으로 온다
  await page.goto("/dashboard");
  await page.getByTestId("panel-finance-trend").getByRole("link", { name: "기간을 골라 보기" }).click();
  await expect(page).toHaveURL(/\/reports\?tab=sales/);
});

test("내보내기: 화면의 내려받기 링크가 BOM 있는 CSV 를 주고, 금액 자료는 금액 권한자만 받는다", async ({ page }) => {
  await setTestNow(E2E_START_NOW);
  await login(page, "ceo");
  await page.goto("/finance?tab=sales");
  const href = await page.getByTestId("export-sales").getAttribute("href");
  expect(href).toBe("/api/export/sales");
  const res = await page.request.get(`${href}?from=2026-11-01&to=2026-12-01`);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("text/csv; charset=utf-8");
  expect(res.headers()["content-disposition"]).toContain('attachment; filename="oneflow-sales-20261101-20261201.csv"');
  const body = await res.body();
  expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  expect(body.toString("utf8").split("\r\n")[0].slice(1)).toBe("매출일,매출번호,구분,거래처,출고·반품번호,품목,통화,합계(문서 통화),공급가(원),부가세(원),합계(원),매출원가(원),매출총이익(원),원가 미확정 포함");
  // 각 화면에 링크가 있다
  for (const [path, testId] of [["/finance?tab=purchases", "export-purchases"], ["/finance?tab=payments", "export-payments"], ["/finance?tab=balance", "export-partner-balances"], ["/inventory", "export-stock"], ["/inventory?tab=moves", "export-ledger"], ["/orders", "export-orders"], ["/reports", "export-pnl"]] as const) {
    await page.goto(path);
    const link = page.getByTestId(testId);
    await expect(link, path).toBeVisible();
    expect((await page.request.get((await link.getAttribute("href"))!)).status(), path).toBe(200);
  }
  expect((await page.request.get("/api/export/users")).status()).toBe(404);

  // 생산 부서장: 금액 자료는 403, 링크도 없다. 금액이 없는 입출고 내역만 받는다
  await logout(page);
  await login(page, "productionManager");
  for (const dataset of ["sales", "purchases", "payments", "partner-balances", "stock", "orders", "pnl"]) expect((await page.request.get(`/api/export/${dataset}`)).status(), dataset).toBe(403);
  await page.goto("/inventory");
  await expect(page.getByTestId("export-stock")).toHaveCount(0);
  await page.goto("/orders");
  await expect(page.getByTestId("export-orders")).toHaveCount(0);
  await page.goto("/inventory?tab=moves");
  const ledger = await page.request.get((await page.getByTestId("export-ledger").getAttribute("href"))!);
  expect(ledger.status()).toBe(200);
  expect((await ledger.text()).split("\r\n")[0]).toContain("일시,품목코드,품목,LOT,창고,유형,수량,단위,사유,처리자");
});

test("가져오기: 오류가 있는 파일은 줄별 오류만 보이고 등록되지 않는다. 고친 파일은 미리보기 뒤 한꺼번에 등록된다", async ({ page }) => {
  const HEAD = "품목코드,품목명,유형,분류,단위,규격,보관조건,안전재고,소비기한일수,바코드,비고";
  const upload = (name: string, lines: string[]) => page.getByLabel("채운 CSV 파일").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(`﻿${[HEAD, ...lines].join("\r\n")}\r\n`, "utf8") });
  const count = async () => (await e2eQuery<{ n: number }>("select count(*)::int as n from item"))[0].n;
  const before = await count();
  try {
    await login(page, "adminManager");
    await page.goto("/master?tab=import");
    await expect(page.getByTestId("import-panel")).toBeVisible();
    await expect(page.getByTestId("import-template")).toHaveAttribute("download", /\.csv$/);

    await upload("items-bad.csv", [`${IMPORT_CODE},[E2E] 가져오기 품목,원재료,,kg,,냉장,0,,,`, "RM-001,[E2E] 이미 있는 코드,원재료,,kg,,냉장,0,,,"]);
    await expect(page.getByTestId("import-summary")).toContainText("전체 2줄 중 1줄에 오류가 있습니다");
    await expect(page.getByTestId("import-error-row")).toHaveCount(1);
    await expect(page.getByTestId("import-error-row")).toContainText("RM-001 는 이미 등록돼 있습니다");
    await expect(page.getByTestId("import-commit")).toHaveCount(0);
    expect(await count()).toBe(before);

    await upload("items-ok.csv", [`${IMPORT_CODE},[E2E] 가져오기 품목,원재료,,kg,,냉장,0,,,`]);
    await expect(page.getByTestId("import-summary")).toContainText("전체 1줄에 오류가 없습니다");
    expect(await count()).toBe(before);
    await page.getByTestId("import-commit").click();
    await expect(page.getByTestId("import-summary")).toContainText("품목 1건을 등록했습니다");
    expect(await count()).toBe(before + 1);
    await expectNoHorizontalOverflow(page);

    // 영업 부서장에게는 가져오기 탭이 없다
    await logout(page);
    await login(page, "salesManager");
    await page.goto("/master?tab=import");
    await expect(page.getByTestId("import-panel")).toHaveCount(0);
  } finally {
    await e2eQuery("delete from item where code = $1", [IMPORT_CODE]);
  }
});
