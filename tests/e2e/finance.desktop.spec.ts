import { expect, test, type Page } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, expectNoHorizontalOverflow, login, logout, setTestNow } from "./helpers";

/**
 * M10 구매·재무(1440): 구매발주 → 발주 줄을 골라 입고 → 매입·미지급금, 단가 없는 입고 → 단가 입력 → 매입,
 * 지급·입금 등록과 삭제 → 거래처 잔액. 금액 권한이 없는 부서는 구매발주만 보고 금액은 보지 못한다.
 *
 * DB 를 다른 스펙과 함께 쓰므로 잔액은 절대값이 아니라 이 스펙이 만든 만큼의 차이로 단언한다. 매입은 지울 수 없어
 * 같은 금액을 지급으로 등록해 미지급금을 원래대로 돌려놓고, 시드 합계를 건드리지 않게 반제품 1(SF-001)만 쓴다.
 */
const NOTE = "[E2E] 재무";
const TODAY = "2026-12-01";
const won = (n: number) => n.toLocaleString("ko-KR");

async function balances(): Promise<{ receivable: number; payableC: number }> {
  const [row] = await e2eQuery<{ receivable: string; payable: string }>(
    `select (coalesce((select sum(total_amount_krw) from sales_invoice where recognized_on <= $1), 0) - coalesce((select sum(amount) from payment where direction = 'in' and paid_on <= $1), 0))::text as receivable,
            (coalesce((select sum(i.total_amount) from purchase_invoice i join partner p on p.id = i.partner_id where p.code = 'V001' and i.invoiced_on <= $1), 0)
              - coalesce((select sum(y.amount) from payment y join partner p on p.id = y.partner_id where p.code = 'V001' and y.direction = 'out' and y.paid_on <= $1), 0))::text as payable`,
    [TODAY],
  );
  return { receivable: Number(row.receivable), payableC: Number(row.payable) };
}

async function addPayment(page: Page, direction: "in" | "out", partner: string, amount: string, note: string): Promise<void> {
  await page.goto("/finance?tab=payments");
  await page.getByTestId("payment-create").click();
  const panel = page.getByRole("dialog");
  await panel.getByLabel("구분").selectOption(direction);
  await panel.getByLabel("거래처").selectOption({ label: partner });
  await panel.getByLabel("금액(원)").fill(amount);
  await panel.getByLabel("메모").fill(note);
  await panel.getByTestId("payment-save").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("payment-row").filter({ hasText: note })).toHaveCount(1);
}

test("구매발주 → 입고 → 매입·미지급금, 단가 미입력 입고의 단가 입력, 입금·지급과 거래처 잔액", async ({ page }) => {
  test.setTimeout(120_000);
  await setTestNow(E2E_START_NOW);
  const before = await balances();
  try {
    // ── 1. 관리 부서장: 구매발주 등록(반제품 1 20kg × 1,500) ──
    await login(page, "adminManager");
    await page.goto("/finance?tab=po");
    await page.getByTestId("po-create").click();
    const panel = page.getByRole("dialog");
    await panel.getByLabel("공급처").selectOption({ label: "V001 · [샘플] 공급처 C" });
    await panel.getByLabel("메모").fill(NOTE);
    await panel.getByLabel("1번째 줄 품목").selectOption({ label: "SF-001 · [샘플] 반제품 1" });
    await panel.getByTestId("po-save").click();
    await expect(panel.getByTestId("form-message")).toContainText("수량");
    await panel.getByLabel("1번째 줄 수량").fill("20");
    await panel.getByLabel("1번째 줄 단가").fill("1500");
    await panel.getByTestId("po-save").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const [po] = await e2eQuery<{ id: number; po_no: string }>("select id, po_no from purchase_order where note = $1 order by id desc limit 1", [NOTE]);
    const poRow = page.getByTestId(`po-row-${po.po_no}`);
    await expect(poRow.getByTestId("po-status")).toHaveText("진행 중");
    await expect(poRow.getByTestId("po-progress")).toHaveText("0 / 20 kg");
    await expect(poRow).toContainText("30,000");
    await expectNoHorizontalOverflow(page);

    // ── 2. 재고 › 구매 입고: 발주 줄을 골라 8kg 입고(품목은 채워지고 단가는 발주 단가) ──
    await page.goto("/inventory?tab=receive");
    await page.locator("#receipt-partner").selectOption({ label: "V001 · [샘플] 공급처 C" });
    await page.getByLabel("1번째 줄 구매발주").selectOption({ label: `${po.po_no} · [샘플] 반제품 1 · 잔량 20kg` });
    await expect(page.getByLabel("1번째 줄 품목")).toBeDisabled();
    await expect(page.getByLabel("1번째 줄 단가")).toBeDisabled();
    await page.getByLabel("1번째 줄 창고").selectOption({ label: "[샘플] 냉장 창고" });
    await page.getByLabel("1번째 줄 수량").fill("8");
    await page.getByLabel("1번째 줄 제조일자").fill(TODAY);
    await page.getByRole("button", { name: "구매 입고 1건 등록" }).click();
    await expect(page.getByLabel("1번째 줄 수량")).toHaveValue("");
    const [linked] = await e2eQuery<{ receipt_no: string; unit_price: string; total: string; lot_cost: string }>(
      `select r.receipt_no, r.unit_price::text as unit_price, i.total_amount::text as total, l.unit_cost::text as lot_cost
         from purchase_receipt r join purchase_order_line pl on pl.id = r.purchase_order_line_id join purchase_invoice i on i.purchase_receipt_id = r.id join lot l on l.id = r.lot_id
        where pl.purchase_order_id = $1`,
      [po.id],
    );
    expect(linked).toMatchObject({ unit_price: "1500.00", total: "13200.00", lot_cost: "1500.00" });

    // 발주 잔량 12, 매입 13,200, 미지급금 +13,200
    await page.goto("/finance?tab=po");
    await expect(poRow.getByTestId("po-progress")).toHaveText("8 / 20 kg");
    await poRow.getByRole("button", { name: po.po_no }).click();
    await expect(page.getByTestId("po-line-received")).toHaveText("8");
    await expect(page.getByTestId("po-line-remaining")).toHaveText("12");
    await expect(page.getByTestId("po-cancel")).toHaveCount(0);
    await page.getByRole("dialog").getByRole("button", { name: "닫기", exact: true }).click();
    await page.goto("/finance?tab=purchases");
    const purchaseRow = page.getByTestId("purchase-invoice-row").filter({ hasText: linked.receipt_no });
    await expect(purchaseRow).toContainText(po.po_no);
    await expect(purchaseRow.getByTestId("purchase-invoice-total")).toHaveText("13,200");
    await expectNoHorizontalOverflow(page);
    await page.goto("/finance?tab=balance");
    await expect(page.getByTestId("balance-row-V001").getByTestId("balance-payable")).toHaveText(won(before.payableC + 13200));
    await page.getByTestId("balance-row-V001").getByRole("link", { name: "[샘플] 공급처 C" }).click();
    await expect(page.getByTestId("partner-ledger").getByTestId("ledger-row").filter({ hasText: linked.receipt_no })).toContainText("13,200");
    await expectNoHorizontalOverflow(page);

    // ── 3. 물류 부서장(금액 권한 없음): 구매발주만 보이고 금액은 없다. 단가 없이 2kg 입고 ──
    await logout(page);
    await login(page, "logisticsManager");
    await page.goto("/finance");
    await expect(page.getByRole("link", { name: "구매발주" })).toBeVisible();
    for (const hidden of ["매출", "매입", "입금·지급", "거래처 잔액", /단가 미입력 입고/]) await expect(page.getByRole("link", { name: hidden, exact: true })).toHaveCount(0);
    await expect(page.getByTestId("po-create")).toBeVisible();
    await expect(page.getByTestId(`po-row-${po.po_no}`)).not.toContainText("30,000");
    await expect(page.getByTestId("po-table")).not.toContainText("발주 금액");
    await page.goto("/finance?tab=balance");
    await expect(page.getByTestId("balance-table")).toHaveCount(0);
    await expect(page.getByTestId("po-table")).toBeVisible();
    await page.goto("/inventory?tab=receive");
    await page.locator("#receipt-partner").selectOption({ label: "V001 · [샘플] 공급처 C" });
    await page.getByLabel("1번째 줄 품목").selectOption({ label: "SF-001 · [샘플] 반제품 1" });
    await page.getByLabel("1번째 줄 창고").selectOption({ label: "[샘플] 냉장 창고" });
    await page.getByLabel("1번째 줄 수량").fill("2");
    await page.getByLabel("1번째 줄 제조일자").fill(TODAY);
    await page.locator("#receipt-note").fill(NOTE);
    await page.getByRole("button", { name: "구매 입고 1건 등록" }).click();
    await expect(page.getByLabel("1번째 줄 수량")).toHaveValue("");
    const [loose] = await e2eQuery<{ id: number; receipt_no: string; invoices: string }>(
      "select r.id, r.receipt_no, (select count(*) from purchase_invoice i where i.purchase_receipt_id = r.id)::text as invoices from purchase_receipt r where r.unit_price is null and r.purchase_order_line_id is null order by r.id desc limit 1",
    );
    expect(loose.invoices).toBe("0");

    // ── 4. 관리 부서장: 단가 미입력 입고에 단가 1,000 → 매입 2,200 ──
    await logout(page);
    await login(page, "adminManager");
    await page.goto("/finance?tab=unpriced");
    const unpricedRow = page.getByTestId("unpriced-row").filter({ hasText: loose.receipt_no });
    await expect(unpricedRow).toContainText("[샘플] 반제품 1");
    await unpricedRow.getByTestId("unpriced-save").click();
    await expect(unpricedRow.getByText("단가는 0 이상의 숫자로 입력해 주세요.")).toBeVisible();
    await unpricedRow.getByLabel("단가(원)").fill("1000");
    await unpricedRow.getByTestId("unpriced-save").click();
    await expect(page.getByTestId("unpriced-row").filter({ hasText: loose.receipt_no })).toHaveCount(0);
    expect(await e2eQuery("select i.total_amount::text as total, r.unit_price::text as price from purchase_invoice i join purchase_receipt r on r.id = i.purchase_receipt_id where r.id = $1", [loose.id])).toEqual([{ total: "2200.00", price: "1000.00" }]);

    // ── 5. 지급 15,400 → 미지급금이 처음으로 돌아온다. 입금 1,000 → 미수금 감소, 사유를 넣어 삭제하면 되돌아온다 ──
    await addPayment(page, "out", "V001 · [샘플] 공급처 C", "15400", `${NOTE} 지급`);
    await page.goto("/finance?tab=balance");
    await expect(page.getByTestId("balance-row-V001").getByTestId("balance-payable")).toHaveText(won(before.payableC));
    await expect(page.getByTestId("balance-receivable-total")).toHaveText(won(before.receivable));
    await addPayment(page, "in", "C001 · [샘플] 거래처 A", "1000", `${NOTE} 입금`);
    await page.goto("/finance?tab=balance");
    await expect(page.getByTestId("balance-receivable-total")).toHaveText(won(before.receivable - 1000));
    await page.goto("/finance?tab=payments");
    await page.getByTestId("payment-row").filter({ hasText: `${NOTE} 입금` }).getByTestId("payment-delete").click();
    await page.getByTestId("payment-delete-submit").click();
    await expect(page.getByRole("dialog").getByText("사유를 입력해 주세요.")).toBeVisible();
    await page.getByLabel("삭제 사유").fill("[E2E] 잘못 입력");
    await page.getByTestId("payment-delete-submit").click();
    await expect(page.getByTestId("payment-row").filter({ hasText: `${NOTE} 입금` })).toHaveCount(0);
    await page.goto("/finance?tab=balance");
    await expect(page.getByTestId("balance-receivable-total")).toHaveText(won(before.receivable));
    // 현황판 타일도 같은 숫자다
    await page.goto("/dashboard");
    await expect(page.getByTestId("panel-shipping").getByTestId("finance-receivable")).toContainText(`${won(before.receivable)}원`);

    // ── 6. 남은 12kg 은 받지 않기로 하고 종결(사유 필수) ──
    await page.goto("/finance?tab=po");
    await page.getByTestId(`po-row-${po.po_no}`).getByRole("button", { name: po.po_no }).click();
    await page.getByTestId("po-close").click();
    await expect(page.getByRole("dialog").getByText("사유를 입력해 주세요.")).toBeVisible();
    await page.getByLabel("종결 사유").fill("[E2E] 잔량 미입고");
    await page.getByTestId("po-close").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId(`po-row-${po.po_no}`)).toHaveCount(0);
    await page.goto("/finance?tab=po&status=all");
    await expect(page.getByTestId(`po-row-${po.po_no}`).getByTestId("po-status")).toHaveText("종결");
    await expectNoHorizontalOverflow(page);
  } finally {
    await e2eQuery("update purchase_order set status = 'closed', closed_at = now() where note = $1 and status = 'open'", [NOTE]);
    await e2eQuery("delete from payment where note = $1", [`${NOTE} 입금`]);
  }
});

test("구매·재무(390): 탭과 표가 화면 폭을 넘지 않는다", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "ceo");
  for (const tab of ["sales", "purchases", "po", "payments", "balance", "unpriced"]) {
    await page.goto(`/finance?tab=${tab}`);
    await expect(page.getByRole("heading", { name: "구매·재무" })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  }
  await page.goto("/finance?tab=po");
  await page.getByTestId("po-create").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
