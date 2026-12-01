import { expect, test, type Page } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, login, logout, setTestNow } from "./helpers";

/**
 * M6 생산계획·지시(1440). docs/plan.md 5절 3단계를 화면에서 확인한다:
 * 발주 320(필요 200) → 생산 화면의 필요수량 표에서 "지시 만들기" → 소요 A 400 · B 100 · 포장재 200,
 * 필요 0 · 생산예정 200, 발주 보드의 줄 상태 "생산예정". 이어서 지시 확정·취소(원복)·과잉 생산예정 경고.
 *
 * E2E DB 는 스펙끼리 공유한다. 제품 1(FG-001)의 필요수량·생산예정은 진행 중인 모든 발주·지시의 합이라,
 * 이 스펙이 만든 발주와 생산지시는 끝에 취소한다(화면에서 못 했으면 finally 가 DB 로 취소한다).
 */
const ORDER_NOTE = "[E2E] 생산 흐름 발주";
const WO_NOTE = "[E2E] 생산 흐름 지시";
const FG_ROW = "plan-row-FG-001";

type WorkOrderRef = { id: number; wo_no: string; status: string };

async function latestWorkOrder(): Promise<WorkOrderRef> {
  const rows = await e2eQuery<WorkOrderRef>("select id, wo_no, status from work_order where note = $1 order by id desc limit 1", [WO_NOTE]);
  if (rows.length === 0) throw new Error("생산지시가 만들어지지 않았습니다.");
  return rows[0];
}

async function forceCancelAll(): Promise<void> {
  await e2eQuery("update work_order set status = 'cancelled', cancelled_at = now() where note = $1 and status in ('planned', 'released')", [WO_NOTE]);
  await e2eQuery("update sales_order set status = 'cancelled', cancelled_at = now() where note = $1 and status = 'confirmed'", [ORDER_NOTE]);
}

/** 영업 부서장으로 제품 1 발주 320 을 등록한다(납기 12-08). */
async function createOrder(page: Page): Promise<{ id: number; order_no: string }> {
  await login(page, "salesManager");
  await page.goto("/orders");
  await page.getByRole("button", { name: "발주 등록" }).first().click();
  const create = page.getByRole("dialog");
  await create.locator("#order-partner").selectOption({ label: "[샘플] 거래처 A (국내)" });
  await create.getByLabel("납기일").fill("2026-12-08");
  await create.getByLabel("1번째 줄 품목").selectOption({ label: "[샘플] 제품 1 (FG-001)" });
  await create.getByLabel("1번째 줄 수량").fill("320");
  await create.getByLabel("메모").fill(ORDER_NOTE);
  await create.getByRole("button", { name: "발주 등록" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const rows = await e2eQuery<{ id: number; order_no: string }>("select id, order_no from sales_order where note = $1 order by id desc limit 1", [ORDER_NOTE]);
  if (rows.length === 0) throw new Error("발주가 만들어지지 않았습니다.");
  await logout(page);
  return rows[0];
}

/** 필요수량 표의 "지시 만들기"로 등록 패널을 열고 그대로 등록한다. */
async function createFromRequirement(page: Page) {
  await page.getByTestId(FG_ROW).getByRole("button", { name: "지시 만들기" }).click();
  const panel = page.getByRole("dialog");
  await expect(panel.getByRole("heading", { name: "생산계획 등록" })).toBeVisible();
  return panel;
}

test("필요수량 표에서 지시 만들기 → 소요량·과부족, 필요 0·생산예정 200, 발주 보드에 생산예정. 취소하면 원복, 발주가 취소되면 과잉 경고", async ({ page }) => {
  try {
    await setTestNow(E2E_START_NOW);
    const order = await createOrder(page);

    // ── 1. 생산 부서장: 필요수량 표(가용재고·생산예정·필요) ──
    await login(page, "productionManager");
    await page.goto("/production");
    await expect(page.getByRole("heading", { name: "생산", exact: true })).toBeVisible();
    const row = page.getByTestId(FG_ROW);
    await expect(row.getByTestId("plan-remaining")).toHaveText("320 박스");
    await expect(row.getByTestId("plan-available")).toHaveText("120");
    await expect(row.getByTestId("plan-scheduled")).toHaveText("0");
    await expect(row.getByTestId("plan-required")).toHaveText("200");
    await expect(row.getByTestId("plan-over")).toHaveCount(0);

    // ── 2. 지시 만들기: 품목·수량·연결 발주가 채워져 있고 BOM 소요량이 보인다 ──
    const create = await createFromRequirement(page);
    await expect(create.getByLabel("품목")).toHaveValue(/\d+/);
    await expect(create.getByLabel(/계획 수량/)).toHaveValue("200");
    await expect(create.getByLabel("생산 예정일")).toHaveValue("2026-12-01");
    await expect(create.locator("#wo-line option:checked")).toContainText(order.order_no);
    const materials = create.getByTestId("wo-form-materials");
    await expect(materials.getByTestId("material-row-RM-001").getByTestId("material-need")).toHaveText("400 kg");
    await expect(materials.getByTestId("material-row-SM-001").getByTestId("material-need")).toHaveText("100 kg");
    await expect(materials.getByTestId("material-row-PK-001").getByTestId("material-need")).toHaveText("200 개");
    await expect(materials.getByTestId("material-shortage")).toHaveCount(0);
    await expect(create.getByTestId("material-shortage-notice")).toHaveCount(0);

    // 수량을 300 으로 올리면 원재료 A 가 100 부족하다(600 > 500).
    await create.getByLabel(/계획 수량/).fill("300");
    await expect(materials.getByTestId("material-row-RM-001").getByTestId("material-need")).toHaveText("600 kg");
    await expect(materials.getByTestId("material-row-RM-001").getByTestId("material-shortage")).toHaveText("부족 100");
    await expect(materials.getByTestId("material-row-SM-001").getByTestId("material-ok")).toBeVisible();
    await expect(create.getByTestId("material-shortage-notice")).toContainText("[샘플] 원재료 A 100 kg");

    // 수량이 비면 등록되지 않는다.
    await create.getByLabel(/계획 수량/).fill("");
    await create.getByRole("button", { name: "계획 등록" }).click();
    await expect(create.getByText("계획 수량을 숫자로 입력해 주세요.")).toBeVisible();
    expect((await e2eQuery<{ n: number }>("select count(*)::int as n from work_order where note = $1", [WO_NOTE]))[0].n).toBe(0);

    await create.getByLabel(/계획 수량/).fill("200");
    await create.getByLabel("메모").fill(WO_NOTE);
    await create.getByRole("button", { name: "계획 등록" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // ── 3. 필요 0 · 생산예정 200, 주 보기에 지시가 보인다 ──
    const wo = await latestWorkOrder();
    await expect(row.getByTestId("plan-required")).toHaveText("0");
    await expect(row.getByTestId("plan-scheduled")).toHaveText("200");
    await expect(row.getByTestId("plan-over")).toHaveCount(0);
    await expect(row.getByRole("button", { name: "지시 만들기" })).toHaveCount(0);
    const outlook = page.getByTestId("outlook-table");
    await expect(outlook.getByTestId("outlook-row-RM-001").getByTestId("outlook-need")).toHaveText("400 kg");
    await expect(outlook.getByTestId("outlook-shortage")).toHaveCount(0);
    const card = page.getByTestId("schedule-cell-2026-12-01").getByTestId(`wo-card-${wo.wo_no}`);
    await expect(card).toContainText("200 박스");
    await expect(card).toContainText("계획");

    // 지시 상세: 자재 소요, 연결 발주 줄, 지시 확정
    await card.click();
    const detail = page.getByRole("dialog");
    await expect(detail.getByTestId("wo-panel-status")).toHaveText("계획");
    await expect(detail.getByTestId("wo-materials").getByTestId("material-row-RM-001").getByTestId("material-need")).toHaveText("400 kg");
    await expect(detail.getByTestId("wo-materials").getByTestId("material-row-PK-001").getByTestId("material-available")).toHaveText("1,000");
    await expect(detail.getByTestId("wo-linked-line")).toContainText(order.order_no);
    await expect(detail.getByTestId("wo-linked-line")).toContainText("생산예정");
    await detail.getByRole("button", { name: "지시 확정" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(card).toContainText("지시 확정");
    expect((await latestWorkOrder()).status).toBe("released");
    await expect(row.getByTestId("plan-scheduled")).toHaveText("200");

    // 일 보기·월 보기·지시 목록에도 같은 지시가 나온다.
    await page.getByTestId("view-day").click();
    await expect(page.getByTestId("schedule-day").getByTestId(`wo-card-${wo.wo_no}`)).toBeVisible();
    await page.getByTestId("view-month").click();
    await expect(page.getByTestId("range-title")).toHaveText("2026년 12월");
    await expect(page.getByTestId("schedule-cell-2026-12-01")).toContainText("[샘플] 제품 1 200");
    await page.getByRole("link", { name: "지시 목록" }).click();
    await expect(page.getByTestId(`wo-row-${wo.wo_no}`).getByTestId("wo-status")).toHaveText("지시 확정");
    await expect(page.getByTestId(`wo-row-${wo.wo_no}`)).toContainText(order.order_no);

    // 현황판: 생산계획 패널
    await page.goto("/dashboard");
    await expect(page.getByTestId("production-today")).toContainText("200 박스");
    await expect(page.getByTestId("production-week")).toContainText("200 박스");
    await expect(page.getByTestId("production-required-FG-001")).toHaveCount(0);

    // ── 4. 발주 보드: 줄 상태가 "생산예정" ──
    await page.goto("/orders");
    const orderRow = page.getByTestId(`order-row-${order.order_no}`);
    await expect(orderRow.getByTestId("line-status")).toHaveText("생산예정");
    const need = page.getByTestId("requirement-row-FG-001");
    await expect(need.getByTestId("requirement-scheduled")).toHaveText("200");
    await expect(need.getByTestId("requirement-required")).toHaveText("0");

    // ── 5. 다른 부서(물류 직원): 조회만 한다 ──
    await logout(page);
    await login(page, "logisticsStaff");
    await page.goto("/production");
    await expect(page.getByTestId(FG_ROW).getByTestId("plan-scheduled")).toHaveText("200");
    await expect(page.getByRole("button", { name: "생산계획 등록" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "지시 만들기" })).toHaveCount(0);
    await page.getByTestId(`wo-card-${wo.wo_no}`).click();
    const readOnly = page.getByRole("dialog");
    await expect(readOnly.getByText("조회만 할 수 있습니다.")).toBeVisible();
    await expect(readOnly.getByRole("button", { name: "수정 저장" })).toHaveCount(0);
    await expect(readOnly.getByRole("button", { name: "생산지시 취소" })).toHaveCount(0);
    await expect(readOnly.getByTestId("wo-materials")).toBeVisible();

    // ── 6. 생산 부서장: 취소(사유 필수) → 필요수량 원복, 발주 줄은 다시 생산필요 ──
    await logout(page);
    await login(page, "productionManager");
    await page.goto(`/production?wo=${wo.id}`);
    const cancel = page.getByRole("dialog");
    await expect(cancel.getByTestId("wo-panel-status")).toHaveText("지시 확정");
    await cancel.getByRole("button", { name: "생산지시 취소" }).click();
    await expect(cancel.getByText("취소 사유를 입력해 주세요.")).toBeVisible();
    await cancel.getByLabel("취소 사유").fill("[E2E] 계획 변경");
    await cancel.getByRole("button", { name: "생산지시 취소" }).click();
    await expect(page.getByTestId(`wo-card-${wo.wo_no}`)).toHaveCount(0);
    await page.goto("/production");
    await expect(row.getByTestId("plan-scheduled")).toHaveText("0");
    await expect(row.getByTestId("plan-required")).toHaveText("200");
    await expect(page.getByTestId("outlook-section")).toHaveCount(0);
    await page.goto("/orders");
    await expect(orderRow.getByTestId("line-status")).toHaveText("생산필요");
    const audit = await e2eQuery<{ reason: string }>("select reason from audit_log where entity_table = 'work_order' and entity_id = $1 and reason is not null", [String(wo.id)]);
    expect(audit.map((a) => a.reason)).toEqual(["[E2E] 계획 변경"]);
    // 취소한 지시의 패널에는 취소 사유가 나온다(work_order.cancel_reason)
    await page.goto(`/production?tab=list&status=all&wo=${wo.id}`);
    await expect(page.getByRole("dialog").getByTestId("wo-panel-status")).toHaveText("취소");
    await expect(page.getByRole("dialog").getByTestId("wo-cancel-reason-text")).toHaveText("[E2E] 계획 변경");

    // ── 7. 과잉 생산예정: 지시를 다시 만든 뒤 발주가 취소되면 표에 남아 경고한다 ──
    await page.goto("/production");
    const again = await createFromRequirement(page);
    await again.getByLabel("메모").fill(WO_NOTE);
    await again.getByRole("button", { name: "계획 등록" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row.getByTestId("plan-over")).toHaveCount(0);
    await e2eQuery("update sales_order set status = 'cancelled', cancelled_at = now() where id = $1", [order.id]);
    await page.goto("/production");
    await expect(row.getByTestId("plan-remaining")).toHaveText("0 박스");
    await expect(row.getByTestId("plan-scheduled")).toHaveText("200");
    await expect(row.getByTestId("plan-over")).toHaveText("과잉 200");
    await expect(page.getByTestId("plan-over-notice")).toBeVisible();
    await page.goto("/dashboard");
    await expect(page.getByTestId("panel-attention")).toContainText("수요보다 생산예정이 많은 품목");
  } finally {
    await forceCancelAll();
    await setTestNow(E2E_START_NOW);
    await logout(page);
  }
  // 정리 뒤에는 제품 1 이 표에서 사라진다(발주도 진행 중인 지시도 없다).
  await login(page, "productionManager");
  await page.goto("/production");
  await expect(page.getByTestId(FG_ROW)).toHaveCount(0);
});
