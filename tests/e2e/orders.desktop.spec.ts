import { expect, test, type Page } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, login, logout, setTestNow } from "./helpers";

/**
 * M5 발주(1440). docs/plan.md 5절 1~2단계를 화면에서 확인한다:
 * 발주 300 등록 → 필요 180(시드 기초재고 120 기준) → 320 으로 변경 → 변경 이력 1건·필요 200.
 *
 * E2E DB 는 스펙끼리 공유한다. 제품 1(FG-001)의 필요수량은 진행 중인 모든 발주의 합이라, 이 스펙이 만든 발주는
 * 끝에 취소하고(화면에서 취소가 안 되면 finally 가 DB 로 취소한다) 건수 단언은 자기 발주로만 한다.
 */
const FG = "requirement-row-FG-001";

type OrderRef = { id: number; order_no: string };

async function latestOrder(note: string): Promise<OrderRef> {
  const rows = await e2eQuery<OrderRef>("select id, order_no from sales_order where note = $1 order by id desc limit 1", [note]);
  if (rows.length === 0) throw new Error(`발주가 만들어지지 않았습니다: ${note}`);
  return rows[0];
}

/** 화면에서 취소하지 못한 발주를 DB 로 취소한다(다른 스펙의 필요수량을 흐리지 않게). */
async function forceCancel(note: string): Promise<void> {
  await e2eQuery("update sales_order set status = 'cancelled', cancelled_at = now() where note = $1 and status = 'confirmed'", [note]);
}

async function openCreatePanel(page: Page) {
  await page.getByRole("button", { name: "발주 등록" }).first().click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByRole("heading", { name: "발주 등록" })).toBeVisible();
  return panel;
}

test("발주 300 등록 → 필요 180 → 320 변경 → 이력 1건·필요 200, 납기 다음 날 지연, 취소하면 집계에서 빠진다", async ({ page }) => {
  const note = "[E2E] 발주 흐름";
  try {
    await login(page, "salesManager");
    await page.goto("/orders");
    await expect(page.getByRole("heading", { name: "발주", exact: true })).toBeVisible();
    // 시작: 제품 1 을 기다리는 발주가 없다(시연 발주는 제품 2 다).
    await expect(page.getByTestId(FG)).toHaveCount(0);

    // ── 1. 발주 300 등록 ──
    const create = await openCreatePanel(page);
    await create.locator("#order-partner").selectOption({ label: "[샘플] 거래처 A (국내)" });
    await expect(create.getByText("국내 · 통화 KRW")).toBeVisible();
    await expect(create.getByLabel(/환율/)).toHaveCount(0);
    await create.getByLabel("납기일").fill("2026-12-08");
    await create.getByLabel("1번째 줄 품목").selectOption({ label: "[샘플] 제품 1 (FG-001)" });
    // 거래처별 판매 단가가 기본값으로 들어온다.
    await expect(create.getByLabel("1번째 줄 단가")).toHaveValue("30000");
    await create.getByLabel("1번째 줄 수량").fill("300");
    await create.getByLabel("메모").fill(note);
    await create.getByRole("button", { name: "발주 등록" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    const order = await latestOrder(note);
    const row = page.getByTestId(`order-row-${order.order_no}`);
    await expect(row).toBeVisible();
    await expect(row.getByTestId("line-qty")).toHaveText("300 박스");
    await expect(row.getByTestId("line-remaining")).toHaveText("300");
    await expect(row.getByTestId("line-status")).toHaveText("생산필요");
    await expect(row.getByTestId("order-amount")).toHaveText("9,000,000 원");
    await expect(row.getByTestId("order-changed")).toHaveCount(0);

    // 가용 120, 필요 180
    const need = page.getByTestId(FG);
    await expect(need.getByTestId("requirement-remaining")).toHaveText("300 박스");
    await expect(need.getByTestId("requirement-available")).toHaveText("120");
    await expect(need.getByTestId("requirement-scheduled")).toHaveText("0");
    await expect(need.getByTestId("requirement-required")).toHaveText("180");

    // ── 2. 300 → 320 변경(사유 필수) ──
    await row.getByRole("button", { name: order.order_no }).click();
    const panel = page.getByRole("dialog");
    await expect(panel.getByTestId("order-tab-history")).toHaveText("변경 이력 0");
    await panel.getByLabel("1번째 줄 수량").fill("320");
    await panel.getByRole("button", { name: "변경 저장" }).click();
    await expect(panel.getByText("사유를 입력해 주세요.")).toBeVisible();
    expect((await e2eQuery<{ n: number }>("select count(*)::int as n from sales_order_change where sales_order_id = $1", [order.id]))[0].n).toBe(0);
    await panel.getByLabel("변경 사유").fill("[E2E] 거래처 증량 요청");
    await panel.getByRole("button", { name: "변경 저장" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await expect(row.getByTestId("line-qty")).toHaveText("320 박스");
    await expect(row.getByTestId("order-changed")).toHaveText("변경됨");
    await expect(need.getByTestId("requirement-required")).toHaveText("200");
    await expect(need.getByTestId("requirement-remaining")).toHaveText("320 박스");

    // 변경 이력 1건
    await row.getByRole("button", { name: order.order_no }).click();
    await page.getByRole("dialog").getByTestId("order-tab-history").click();
    const history = page.getByRole("dialog").getByTestId("order-history-item");
    await expect(history).toHaveCount(1);
    await expect(history).toContainText("300 박스 → 320 박스");
    await expect(history).toContainText("[E2E] 거래처 증량 요청");
    const changes = await e2eQuery<{ n: number; revision: number }>(
      "select count(*)::int as n, max(revision)::int as revision from sales_order_change where sales_order_id = $1",
      [order.id],
    );
    expect(changes[0]).toEqual({ n: 1, revision: 1 });
    // 물류 부서장에게 변경 알림이 갔다(금액 없이).
    const notes = await e2eQuery<{ login_id: string; body: string }>(
      "select u.login_id, n.body from notification n join app_user u on u.id = n.recipient_user_id where n.kind = 'order_change' and n.link = $1",
      [`/orders?order=${order.id}`],
    );
    expect(notes.map((n) => n.login_id)).toEqual(["S3001"]);
    expect(notes[0].body).toContain("수량 300 → 320 박스");
    expect(notes[0].body).not.toMatch(/30,?000/);
    await page.getByRole("dialog").getByRole("button", { name: "닫기", exact: true }).click();

    // ── 3. 다른 부서(생산 직원): 같은 표를 보지만 금액·등록 버튼·영업 진행 탭이 없다 ──
    await logout(page);
    await login(page, "productionStaff");
    await page.goto("/orders");
    await expect(page.getByTestId(`order-row-${order.order_no}`).getByTestId("line-qty")).toHaveText("320 박스");
    await expect(page.getByTestId(FG).getByTestId("requirement-required")).toHaveText("200");
    await expect(page.getByRole("button", { name: "발주 등록" })).toHaveCount(0);
    await expect(page.getByRole("columnheader", { name: "발주 금액" })).toHaveCount(0);
    await expect(page.getByTestId("order-amount")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "영업 진행" })).toHaveCount(0);
    await page.getByTestId(`order-row-${order.order_no}`).getByRole("button", { name: order.order_no }).click();
    const readOnly = page.getByRole("dialog");
    await expect(readOnly.getByText("조회만 할 수 있습니다.")).toBeVisible();
    await expect(readOnly.getByRole("button", { name: "변경 저장" })).toHaveCount(0);
    await expect(readOnly.getByRole("button", { name: "발주 취소" })).toHaveCount(0);
    await expect(readOnly).not.toContainText("30,000");
    await readOnly.getByTestId("order-tab-history").click();
    await expect(readOnly.getByTestId("order-history-item")).toContainText("300 박스 → 320 박스");
    // 영업 진행 탭 주소로 직접 들어가도 발주 현황이 나온다.
    await page.goto("/orders?tab=leads");
    await expect(page.getByTestId("lead-count")).toHaveCount(0);
    await expect(page.getByTestId("requirement-section")).toBeVisible();

    // ── 4. 납기(12-08) 다음 날: 지연 1건 ──
    await setTestNow("2026-12-08T09:00:00+09:00");
    await page.goto("/orders?status=delayed");
    await expect(page.getByTestId(`order-row-${order.order_no}`)).toHaveCount(0);
    await setTestNow("2026-12-09T09:00:00+09:00");
    await page.goto("/orders?status=delayed");
    await expect(page.getByTestId(`order-row-${order.order_no}`).getByTestId("line-delayed")).toHaveText("지연 1일");
    await expect(page.getByTestId("order-count")).toHaveText("발주 1건");
    await logout(page);
    await login(page, "ceo");
    await expect(page.getByTestId("panel-orders").getByTestId("orders-delayed")).toContainText("1건");
    await expect(page.getByTestId("panel-attention")).toContainText("납기가 지난 미출고 발주");
    // 2단계 현황판에는 "매출"이라는 말을 쓰지 않는다(발주 금액만).
    await expect(page.getByTestId("panel-orders")).toContainText("발주 금액");
    await expect(page.getByTestId("panel-orders")).not.toContainText("매출");
    await setTestNow(E2E_START_NOW);

    // ── 5. 취소(사유 필수): 이력 2건, 필요수량에서 빠진다 ──
    await logout(page);
    await login(page, "salesManager");
    await page.goto("/orders");
    await page.getByTestId(`order-row-${order.order_no}`).getByRole("button", { name: order.order_no }).click();
    const cancel = page.getByRole("dialog");
    await cancel.getByLabel("취소 사유").fill("[E2E] 정리");
    await cancel.getByRole("button", { name: "발주 취소" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId(`order-row-${order.order_no}`)).toHaveCount(0);
    await expect(page.getByTestId(FG)).toHaveCount(0);
    await page.goto("/orders?status=cancelled");
    const cancelledRow = page.getByTestId(`order-row-${order.order_no}`);
    await expect(cancelledRow.getByTestId("order-status")).toHaveText("취소");
    await cancelledRow.getByRole("button", { name: order.order_no }).click();
    await expect(page.getByRole("dialog").getByTestId("order-tab-history")).toHaveText("변경 이력 2");
    await expect(page.getByRole("dialog").getByRole("button", { name: "변경 저장" })).toHaveCount(0);
  } finally {
    await setTestNow(E2E_START_NOW);
    await forceCancel(note);
  }
});

test("해외 발주: 통화·환율을 받아 등록하고, 취소하면 이력 1건이 남고 집계에서 빠진다", async ({ page }) => {
  const note = "[E2E] 해외 발주";
  try {
    await login(page, "salesStaff");
    await page.goto("/orders");
    const create = await openCreatePanel(page);
    await create.locator("#order-partner").selectOption({ label: "[샘플] 해외 거래처 B (해외)" });
    await expect(create.getByText("해외 · 통화 USD")).toBeVisible();
    await create.getByLabel("납기일").fill("2026-12-20");
    await create.getByLabel("1번째 줄 품목").selectOption({ label: "[샘플] 제품 1 (FG-001)" });
    await create.getByLabel("1번째 줄 수량").fill("10");
    await create.getByLabel("1번째 줄 단가").fill("25.5");
    await create.getByLabel("메모").fill(note);
    // 환율 없이는 등록되지 않는다.
    await create.getByRole("button", { name: "발주 등록" }).click();
    await expect(create.getByTestId("form-message")).toContainText("환율을 입력해 주세요");
    await create.getByLabel(/환율/).fill("1350");
    await create.getByRole("button", { name: "발주 등록" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    const order = await latestOrder(note);
    const stored = await e2eQuery<{ currency: string; exchange_rate: string }>("select currency, exchange_rate::text from sales_order where id = $1", [order.id]);
    expect(stored[0]).toEqual({ currency: "USD", exchange_rate: "1350.000000" });

    await page.goto("/orders?region=overseas");
    const row = page.getByTestId(`order-row-${order.order_no}`);
    await expect(row.getByTestId("order-amount")).toHaveText("255 USD");
    await expect(row.getByTestId("line-status")).toHaveText("출고대기");
    await page.goto("/orders?region=domestic");
    await expect(page.getByTestId(`order-row-${order.order_no}`)).toHaveCount(0);

    await page.goto(`/orders?order=${order.id}`);
    // 알림 링크(?order=)로 들어오면 그 발주의 패널이 열려 있다.
    const panel = page.getByRole("dialog");
    await expect(panel.getByRole("heading", { name: `발주 ${order.order_no}` })).toBeVisible();
    await expect(panel.getByTestId("order-panel-amount")).toContainText("255 USD");
    await expect(panel.getByTestId("order-panel-amount")).toContainText("약 344,250원");
    await panel.getByRole("button", { name: "발주 취소" }).click();
    await expect(panel.getByText("사유를 입력해 주세요.")).toBeVisible();

    // 패널을 열어 둔 사이 다른 사람이 발주를 바꿨다(revision +1). 자동 갱신으로 화면이 새 내용을 받아도
    // 폼은 연 시점의 revision 을 보내므로 서버가 거부하고 이력이 생기지 않는다.
    await e2eQuery("update sales_order set revision = revision + 1 where id = $1", [order.id]);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(panel.getByText("변경됨 1회")).toBeVisible();
    await panel.getByLabel("취소 사유").fill("[E2E] 옛 화면에서 취소");
    await panel.getByRole("button", { name: "발주 취소" }).click();
    await expect(panel.getByTestId("form-message")).toContainText("먼저 바꿨습니다");
    await panel.getByLabel("1번째 줄 수량").fill("12");
    await panel.getByLabel("변경 사유").fill("[E2E] 옛 화면에서 변경");
    await panel.getByRole("button", { name: "변경 저장" }).click();
    await expect(panel.getByTestId("form-message").filter({ hasText: "먼저 바꿨습니다" })).toHaveCount(2);
    expect((await e2eQuery<{ status: string; n: number }>(
      "select o.status, (select count(*)::int from sales_order_change c where c.sales_order_id = o.id) as n from sales_order o where o.id = $1",
      [order.id],
    ))[0]).toEqual({ status: "confirmed", n: 0 });
    await e2eQuery("update sales_order set revision = 0 where id = $1", [order.id]);
    await page.goto(`/orders?order=${order.id}`);
    await expect(panel.getByRole("heading", { name: `발주 ${order.order_no}` })).toBeVisible();
    await panel.getByLabel("취소 사유").fill("[E2E] 거래처 사정");
    await panel.getByRole("button", { name: "발주 취소" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    const after = await e2eQuery<{ status: string; n: number }>(
      "select o.status, (select count(*)::int from sales_order_change c where c.sales_order_id = o.id) as n from sales_order o where o.id = $1",
      [order.id],
    );
    expect(after[0]).toEqual({ status: "cancelled", n: 1 });
    await page.goto("/orders");
    await expect(page.getByTestId(`order-row-${order.order_no}`)).toHaveCount(0);
    await expect(page.getByTestId(FG)).toHaveCount(0);
  } finally {
    await forceCancel(note);
  }
});

test("영업 진행: 영업이 등록하고 단계를 바꾸면 진행 중 목록에서 빠진다. 관리 직원은 보기만 한다", async ({ page }) => {
  const name = `[E2E] 잠재 거래처 ${Date.now()}`;
  await login(page, "salesManager");
  await page.goto("/orders?tab=leads");
  await expect(page.getByTestId("lead-table")).toBeVisible();
  const before = Number((await page.getByTestId("lead-count").innerText()).replace("건", ""));

  await page.getByRole("button", { name: "영업 진행 등록" }).click();
  const panel = page.getByRole("dialog");
  // 거래처도 이름도 없으면 저장되지 않는다.
  await panel.getByRole("button", { name: "등록", exact: true }).click();
  await expect(panel.getByText("거래처를 고르거나 잠재 거래처 이름을 입력해 주세요.")).toBeVisible();
  await panel.getByLabel("잠재 거래처 이름").fill(name);
  await panel.getByLabel("진행 단계").selectOption({ label: "견적" });
  await panel.getByLabel("예상 금액").fill("5000000");
  await panel.getByLabel("메모").fill("[E2E] 견적 발송");
  await panel.getByRole("button", { name: "등록", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("lead-count")).toHaveText(`${before + 1}건`);
  const row = page.getByTestId("lead-row").filter({ hasText: name });
  await expect(row).toContainText("견적");
  await expect(row).toContainText("5,000,000 원");

  // 관리 직원: 목록·금액은 보이지만 등록 버튼이 없고 패널은 읽기 전용이다.
  await logout(page);
  await login(page, "adminStaff");
  await page.goto("/orders?tab=leads");
  await expect(page.getByTestId("lead-row").filter({ hasText: name })).toContainText("5,000,000 원");
  await expect(page.getByRole("button", { name: "영업 진행 등록" })).toHaveCount(0);
  await page.getByRole("button", { name }).click();
  await expect(page.getByRole("dialog").getByTestId("lead-summary")).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("button", { name: "저장" })).toHaveCount(0);

  // 영업: 단계를 성사로 바꾸면 "진행 중"에서 빠지고 "성사"에서 보인다.
  await logout(page);
  await login(page, "salesManager");
  await page.goto("/orders?tab=leads");
  await page.getByRole("button", { name }).click();
  await page.getByRole("dialog").getByLabel("진행 단계").selectOption({ label: "성사" });
  await page.getByRole("dialog").getByRole("button", { name: "저장" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("lead-row").filter({ hasText: name })).toHaveCount(0);
  await expect(page.getByTestId("lead-count")).toHaveText(`${before}건`);
  await page.goto("/orders?tab=leads&stage=won");
  await expect(page.getByTestId("lead-row").filter({ hasText: name })).toContainText("성사");
});
