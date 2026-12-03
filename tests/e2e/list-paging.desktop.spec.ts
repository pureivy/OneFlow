import { expect, test } from "@playwright/test";
import { e2eQuery, login } from "./helpers";

/**
 * 목록 쪽 나누기(2026-12-04): 한 쪽 100건, 조건(기간·거래처)은 주소에 실리고 쪽 링크가 조건을 잃지 않는다.
 * 조건을 바꾸면 1쪽으로 간다. 이 스펙이 넣은 입금은 표식(note)으로 찾아 finally 에서 지운다.
 */
const MARK = "[E2E] 쪽 나누기";

test("입금·지급 목록: 105건이면 두 쪽, 조건을 유지한 채 넘기고 조건을 바꾸면 1쪽", async ({ page }) => {
  const [customer] = await e2eQuery<{ id: number; name: string }>("select id, name from partner where is_customer and is_active order by code limit 1");
  await e2eQuery("delete from payment where note = $1", [MARK]);
  try {
    await e2eQuery(
      "insert into payment (partner_id, direction, amount, paid_on, method, note) select $1, 'in', 1000, date '2026-11-01' + (g % 20), '계좌이체', $2 from generate_series(1, 105) g",
      [customer.id, MARK],
    );
    const [{ n }] = await e2eQuery<{ n: number }>("select count(*)::int as n from payment where partner_id = $1", [customer.id]);

    await login(page, "ceo");
    await page.goto(`/finance?tab=payments&partner=${customer.id}`);
    await expect(page.getByTestId("pager-range")).toHaveText(`총 ${n.toLocaleString("ko-KR")}건 중 1–100`);
    await expect(page.getByTestId("payment-row")).toHaveCount(100);
    await expect(page.getByTestId("list-summary")).toContainText(`조회 ${n.toLocaleString("ko-KR")}건`);

    await page.getByTestId("pager").getByRole("link", { name: "다음 ›" }).click();
    await expect(page).toHaveURL(new RegExp(`partner=${customer.id}.*page=2`));
    await expect(page.getByTestId("pager-range")).toHaveText(`총 ${n.toLocaleString("ko-KR")}건 중 101–${n}`);
    await expect(page.getByTestId("payment-row")).toHaveCount(n - 100);

    // 2쪽에서 기간을 넣고 조회하면 1쪽부터 다시
    const filter = page.getByTestId("list-filter");
    await filter.getByLabel("시작일").fill("2026-11-01");
    await filter.getByLabel("끝일").fill("2026-11-05");
    await filter.getByRole("button", { name: "조회" }).click();
    await expect(page).not.toHaveURL(/page=/);
    const [{ m }] = await e2eQuery<{ m: number }>("select count(*)::int as m from payment where partner_id = $1 and paid_on between '2026-11-01' and '2026-11-05'", [customer.id]);
    await expect(page.getByTestId("pager-range")).toHaveText(`총 ${m}건`);
    await expect(page.getByTestId("export-payments")).toContainText("2026-11-01~2026-11-05");
    await expect(page.getByTestId("export-payments")).toHaveAttribute("href", "/api/export/payments?from=2026-11-01&to=2026-11-05");

    await filter.getByRole("link", { name: "조건 지우기" }).click();
    await expect(page).toHaveURL(/\/finance\?tab=payments$/);
  } finally {
    await e2eQuery("delete from payment where note = $1", [MARK]);
  }
});

test("매출·매입 목록에 조건 폼·조회 합계·쪽 이동이 있다", async ({ page }) => {
  await login(page, "ceo");
  await page.goto("/finance?tab=sales");
  await expect(page.getByTestId("list-filter").getByLabel("매출처")).toBeVisible();
  await expect(page.getByTestId("list-summary")).toContainText("조회");
  await expect(page.getByTestId("pager")).toBeVisible();
  await page.goto("/finance?tab=purchases");
  await expect(page.getByTestId("list-filter").getByLabel("매입처")).toBeVisible();
  await expect(page.getByTestId("list-summary")).toBeVisible();
});

test("출고 완료 탭: 확정일 기간·거래처 조건과 쪽 이동, 조건이 주소에 남는다", async ({ page }) => {
  await login(page, "logisticsStaff");
  await page.goto("/shipments?tab=done");
  const filter = page.getByTestId("list-filter");
  await expect(filter.getByLabel("거래처")).toBeVisible();
  await filter.getByLabel("시작일").fill("2026-01-01");
  await filter.getByLabel("끝일").fill("2026-01-02");
  await filter.getByRole("button", { name: "조회" }).click();
  await expect(page).toHaveURL(/tab=done.*from=2026-01-01.*to=2026-01-02/);
  await expect(page.getByTestId("pager-range")).toHaveText("총 0건");
});

test("입출고 내역: 품목 검색·기간 조건이 주소에 실리고 건수가 나온다", async ({ page }) => {
  await login(page, "logisticsManager");
  await page.goto("/inventory?tab=moves");
  const filter = page.getByTestId("stock-filter");
  await filter.getByLabel("품목 코드·이름").fill("FG-001");
  await filter.getByRole("button", { name: "조회" }).click();
  await expect(page).toHaveURL(/tab=moves.*q=FG-001/);
  const [{ n }] = await e2eQuery<{ n: number }>("select count(*)::int as n from stock_ledger l join item i on i.id = l.item_id where i.code ilike '%FG-001%'");
  await expect(page.getByTestId("pager-range")).toContainText(`총 ${n.toLocaleString("ko-KR")}건`);
});
