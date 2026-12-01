import { expect, test, type Page } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, expectNoHorizontalOverflow, FLOOR_WORKERS, login, loginFloorWorker, logout, pdfTextOf, scan, setTestNow } from "./helpers";

/**
 * 종단 시나리오(docs/plan.md 5절) 1~8번을 화면으로 끝까지 따라간다. 날짜는 app_setting.test_now 로 옮긴다.
 *   1 발주 300(납기 12-08) → 가용 120·필요 180      2 300 → 320 → 이력 1건·필요 200
 *   3 생산지시 200 → 소요 A 400/B 100/포장재 200·필요 0·생산예정 200
 *   4 패드 실적(양품 196·불량 4·A 410·B 100·포장재 200·2명 × 4시간) → 제품 316·A 90(부족)·B 100·포장재 800·달성률 98.0%·자재 차이 A +10·단위원가 10,000
 *   5 1차 출고 200(최신 LOT 을 먼저 스캔) → 선입선출 경고·80 + 40 + 80·제품 116·잔량 120·명세서 6,600,000
 *   6 시계 12-09 → 납기 지연(잔량 120)              7 2차 출고 116(다른 품목 스캔 거부) → 제품 0·잔량 4·명세서 3,828,000
 *   8 320 → 316 → 이력 2건·발주 종결·지연 해소
 * 9~11(구매 입고·입금·재무·AI 보고)은 M10~M12 에서 이어 붙인다.
 *
 * 이 스펙은 시드 재고(제품 1·원재료 A·부재료 B·포장재)를 실제로 쓴다. 원장은 되돌릴 수 없으므로
 * Playwright 프로젝트 "full-flow"(다른 프로젝트가 모두 끝난 뒤 실행)에서 맨 마지막에 한 번만 돈다.
 */
const NOTE = "[E2E] 종단 시나리오";
const FG = "requirement-row-FG-001";
const PAD = { width: 1280, height: 853 };
const DESK = { width: 1440, height: 900 };

type LotRef = { id: number; lot_no: string; label: string };
const available = (page: Page, code: string) => page.getByTestId(`stock-row-${code}`).getByTestId("stock-available");

async function padLogin(page: Page): Promise<void> {
  await logout(page);
  await page.setViewportSize(PAD);
  await loginFloorWorker(page);
}
async function officeLogin(page: Page, account: Parameters<typeof login>[1]): Promise<void> {
  await logout(page);
  await page.setViewportSize(DESK);
  await login(page, account);
}

/** 물류 부서장: 발주에서 출고계획을 만든다. */
async function planShipment(page: Page, orderNo: string, qty: string): Promise<{ id: number; shipment_no: string }> {
  await page.goto("/shipments");
  await page.getByTestId("shipment-create").click();
  const panel = page.getByRole("dialog");
  await panel.getByLabel("발주").selectOption({ label: `${orderNo} · [샘플] 거래처 A · 납기 2026-12-08` });
  await panel.getByTestId("ship-line-qty").fill(qty);
  await panel.getByLabel("메모").fill(NOTE);
  await panel.getByTestId("ship-create-submit").click();
  await expect(page).toHaveURL(/tab=plan&sh=\d+/);
  await expect(page.getByTestId("shipment-detail")).toBeVisible();
  const [created] = await e2eQuery<{ id: number; shipment_no: string }>("select id, shipment_no from shipment where note = $1 order by id desc limit 1", [NOTE]);
  return created;
}

/** 패드: LOT 라벨을 찍고 권장 수량 그대로 담는다. */
async function pickSuggested(page: Page, label: string, expectedQty: string): Promise<void> {
  await scan(page, label);
  await expect(page.getByTestId("ship-qty-value")).toHaveText(`${expectedQty}박스`);
  await page.getByTestId("ship-pick-submit").click();
  await expect(page.getByTestId("ship-list")).toBeVisible();
}

test("종단 시나리오 1~8: 발주 → 변경 → 생산지시 → 패드 실적 → 스캔 출고 2회 → 납기 지연 → 잔량 정리로 종결", async ({ page }) => {
  test.setTimeout(240_000);
  try {
    await setTestNow(E2E_START_NOW);
    // 표준 가공비 단가 시간당 15,000(5절의 전제)
    await login(page, "ceo");
    await page.goto("/settings");
    await page.locator("#laborRate").fill("15000");
    await page.locator("form", { has: page.locator("#laborRate") }).getByRole("button", { name: "저장" }).click();
    await expect.poll(async () => (await e2eQuery<{ v: string }>("select value #>> '{}' as v from app_setting where key = 'production_labor_rate_per_hour'"))[0]?.v).toMatch(/^15000(\.0+)?$/);
    // 시작 상태: 제품 1 120, 원재료 A 500, 부재료 B 200, 포장재 1,000
    await page.goto("/inventory");
    for (const [code, qty] of [["FG-001", "120"], ["RM-001", "500"], ["SM-001", "200"], ["PK-001", "1,000"]] as const) await expect(available(page, code)).toHaveText(qty);

    // ── 1. 발주 300, 납기 12-08 → 가용 120, 필요 180 ──
    await officeLogin(page, "salesManager");
    await page.goto("/orders");
    await expect(page.getByTestId(FG)).toHaveCount(0);
    await page.getByRole("button", { name: "발주 등록" }).first().click();
    const create = page.getByRole("dialog");
    await create.locator("#order-partner").selectOption({ label: "[샘플] 거래처 A (국내)" });
    await create.getByLabel("납기일").fill("2026-12-08");
    await create.getByLabel("1번째 줄 품목").selectOption({ label: "[샘플] 제품 1 (FG-001)" });
    await expect(create.getByLabel("1번째 줄 단가")).toHaveValue("30000");
    await create.getByLabel("1번째 줄 수량").fill("300");
    await create.getByLabel("메모").fill(NOTE);
    await create.getByRole("button", { name: "발주 등록" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const [order] = await e2eQuery<{ id: number; order_no: string }>("select id, order_no from sales_order where note = $1 order by id desc limit 1", [NOTE]);
    const orderRow = page.getByTestId(`order-row-${order.order_no}`);
    const need = page.getByTestId(FG);
    await expect(need.getByTestId("requirement-available")).toHaveText("120");
    await expect(need.getByTestId("requirement-required")).toHaveText("180");

    // ── 2. 300 → 320 → 변경 이력 1건, 필요 200 ──
    await orderRow.getByRole("button", { name: order.order_no }).click();
    await page.getByRole("dialog").getByLabel("1번째 줄 수량").fill("320");
    await page.getByRole("dialog").getByLabel("변경 사유").fill("[E2E] 거래처 증량 요청");
    await page.getByRole("dialog").getByRole("button", { name: "변경 저장" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(orderRow.getByTestId("line-qty")).toHaveText("320 박스");
    await expect(need.getByTestId("requirement-required")).toHaveText("200");
    await orderRow.getByRole("button", { name: order.order_no }).click();
    await expect(page.getByRole("dialog").getByTestId("order-tab-history")).toHaveText("변경 이력 1");
    await page.getByRole("dialog").getByRole("button", { name: "닫기", exact: true }).click();

    // ── 3. 생산지시 200 → 소요 A 400 / B 100 / 포장재 200, 필요 0, 생산예정 200 ──
    await officeLogin(page, "productionManager");
    await page.goto("/production");
    await page.getByRole("button", { name: "생산계획 등록" }).first().click();
    const woForm = page.getByRole("dialog");
    const [{ item_id }] = await e2eQuery<{ item_id: number }>("select id as item_id from item where code = 'FG-001'");
    await woForm.locator("#wo-item").selectOption(String(item_id));
    await woForm.locator("#wo-qty").fill("200");
    await woForm.locator("#wo-note").fill(NOTE);
    const preview = woForm.getByTestId("wo-form-materials");
    await expect(preview.getByTestId("material-row-RM-001").getByTestId("material-need")).toHaveText("400 kg");
    await expect(preview.getByTestId("material-row-SM-001").getByTestId("material-need")).toHaveText("100 kg");
    await expect(preview.getByTestId("material-row-PK-001").getByTestId("material-need")).toHaveText("200 개");
    await woForm.getByRole("button", { name: "계획 등록" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const [wo] = await e2eQuery<{ id: number; wo_no: string }>("select id, wo_no from work_order where note = $1 order by id desc limit 1", [NOTE]);
    await page.goto(`/production?wo=${wo.id}`);
    await page.getByRole("dialog").getByRole("button", { name: "지시 확정" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const planRow = page.getByTestId("plan-row-FG-001");
    await expect(planRow.getByTestId("plan-scheduled")).toHaveText("200");
    await expect(planRow.getByTestId("plan-required")).toHaveText("0");

    // ── 4. 패드 실적: 양품 196, 불량 4, A 410, B 100, 포장재 200, 2명 × 4시간 ──
    await padLogin(page);
    await page.getByRole("link", { name: "생산", exact: true }).click();
    await page.getByTestId("floor-wo-card").filter({ hasText: wo.wo_no }).click();
    await page.getByTestId("floor-coworkers").getByRole("button", { name: FLOOR_WORKERS.second }).click();
    await page.getByTestId("floor-wo-start").click();
    const keypad = page.getByTestId("floor-keypad");
    const press = async (keys: string[]) => {
      for (const key of keys) await keypad.getByRole("button", { name: key, exact: true }).click();
    };
    await expect(page.getByTestId("floor-result-qty")).toBeVisible();
    await press(["1", "9", "6"]);
    await page.getByTestId("floor-qty-defect").click();
    await press(["4"]);
    await page.getByTestId("floor-defect-reasons").getByRole("button", { name: "외관 불량" }).click();
    await page.getByTestId("floor-result-warehouses").getByRole("button", { name: "[샘플] 냉동 창고" }).click();
    const materials = page.getByTestId("floor-material-line");
    await expect(materials).toHaveCount(3);
    await expect(materials.filter({ hasText: "[샘플] 원재료 A" })).toContainText("400 kg");
    await expect(materials.filter({ hasText: "[샘플] 부재료 B" })).toContainText("100 kg");
    await expect(materials.filter({ hasText: "[샘플] 포장재 박스" })).toContainText("200 개");
    // 원재료 A 를 410 으로 고친다(초과 사용 10kg)
    await materials.filter({ hasText: "[샘플] 원재료 A" }).click();
    const backspace = keypad.getByRole("button", { name: "한 자리 지우기" });
    while (await backspace.isEnabled()) await backspace.click();
    await press(["4", "1", "0"]);
    await expect(materials.filter({ hasText: "[샘플] 원재료 A" })).toContainText("410 kg");
    await expectNoHorizontalOverflow(page);
    await page.getByTestId("floor-result-submit").click();
    await expect(page.getByTestId("form-message")).toContainText("실적을 등록했습니다. 생산 LOT FG-001-261201-");
    await expect(page.getByTestId("floor-wo-progress")).toHaveText("양품 196 / 200 박스");
    await page.getByTestId("floor-wo-qc").click();
    const qc = page.getByTestId("floor-qc-list");
    await qc.locator("li", { hasText: "[샘플] 점검항목 1" }).getByRole("button", { name: /값 입력/ }).click();
    await press(["5"]);
    await qc.locator("li", { hasText: "[샘플] 점검항목 2" }).getByRole("button", { name: "예", exact: true }).click();
    await page.getByTestId("floor-qc-submit").click();
    await expect(page.getByTestId("form-message")).toContainText("점검을 기록했습니다.");
    await setTestNow("2026-12-01T13:00:00+09:00");
    await page.reload();
    await page.getByTestId("floor-wo-complete").click();
    await expect(page.getByTestId("floor-work-minutes").getByRole("button", { name: /4시간/ })).toHaveCount(2);
    await page.getByTestId("floor-wo-complete-confirm").click();
    await expect(page.getByTestId("form-message")).toContainText(`${wo.wo_no} 을 완료했습니다.`);

    const [cost] = await e2eQuery<{ status: string; unit_cost: string; labor_minutes: number; lot_status: string }>(
      "select w.status, w.unit_cost::text as unit_cost, w.labor_minutes, (select status from lot where work_order_id = w.id) as lot_status from work_order w where w.id = $1",
      [wo.id],
    );
    expect(cost).toEqual({ status: "completed", unit_cost: "10000.00", labor_minutes: 480, lot_status: "released" });
    const [made] = await e2eQuery<LotRef>("select id, lot_no, label_barcode as label from lot where work_order_id = $1", [wo.id]);
    const [old1, old2] = await e2eQuery<LotRef>(
      `select lot.id, lot.lot_no, lot.label_barcode as label from lot join item i on i.id = lot.item_id
        where i.code = 'FG-001' and lot.work_order_id is null order by lot.expires_on, lot.manufactured_on, lot.id limit 2`,
    );

    // 사무 화면: 제품 316, A 90(부족), B 100, 포장재 800, 달성률 98.0%, 자재 차이 A +10, 단위원가 10,000
    await officeLogin(page, "ceo");
    await page.goto("/inventory");
    await expect(available(page, "FG-001")).toHaveText("316");
    await expect(available(page, "RM-001")).toHaveText("90");
    await expect(page.getByTestId("stock-row-RM-001")).toContainText("부족");
    await expect(available(page, "SM-001")).toHaveText("100");
    await expect(available(page, "PK-001")).toHaveText("800");
    await page.goto("/production?tab=results");
    const result = page.getByTestId(`result-row-${wo.wo_no}`);
    await expect(result.getByTestId("result-good")).toHaveText("196");
    await expect(result.getByTestId("result-achievement")).toHaveText("98.0%");
    await expect(result.getByTestId("result-variance")).toContainText("[샘플] 원재료 A +10 kg");
    await result.getByRole("link", { name: wo.wo_no }).click();
    await expect(page.getByTestId("wo-unit-cost")).toHaveText("10,000");

    // ── 5. 1차 출고 200: 할당 80 + 40 + 80, 최신 LOT 을 먼저 찍으면 선입선출 경고 ──
    await officeLogin(page, "logisticsManager");
    const first = await planShipment(page, order.order_no, "200");
    const picks = page.getByTestId("shipment-detail").getByTestId("shipment-pick");
    await expect(picks).toHaveCount(3);
    await expect(picks.nth(0)).toContainText(`${old1.lot_no}`);
    await expect(picks.nth(0)).toContainText("할당 80");
    await expect(picks.nth(1)).toContainText("할당 40");
    await expect(picks.nth(2)).toContainText(made.lot_no);
    await expect(picks.nth(2)).toContainText("할당 80");

    await padLogin(page);
    await page.getByRole("link", { name: "출고" }).click();
    await page.getByTestId("ship-card").filter({ hasText: first.shipment_no }).click();
    await scan(page, made.label);
    const warning = page.getByTestId("ship-fefo-warning");
    await expect(warning).toContainText("더 오래된 LOT 있음");
    await expect(warning).toContainText(old1.lot_no);
    await expect(warning).toContainText(old2.lot_no);
    await warning.getByRole("button", { name: "계속" }).click();
    await expect(page.getByTestId("ship-qty-value")).toHaveText("80박스");
    await page.getByTestId("ship-pick-submit").click();
    await expect(page.getByTestId("ship-line-progress")).toContainText("80 / 200 박스");
    await pickSuggested(page, old1.label, "80");
    await pickSuggested(page, old2.label, "40");
    await expect(page.getByTestId("ship-line-progress")).toContainText("200 / 200 박스");
    await expectNoHorizontalOverflow(page);
    await page.getByTestId("ship-confirm").click();
    await expect(page.getByTestId("ship-done")).toContainText(`${first.shipment_no} 출고를 확정했습니다.`);
    const issued = await e2eQuery<{ lot_id: number; qty: string }>(
      `select l.lot_id, l.qty::text as qty from stock_ledger l join shipment_pick p on p.id = l.ref_id and l.ref_table = 'shipment_pick'
         join shipment_line sl on sl.id = p.shipment_line_id where sl.shipment_id = $1 order by l.lot_id`,
      [first.id],
    );
    expect(issued).toEqual([{ lot_id: old1.id, qty: "-80.000" }, { lot_id: old2.id, qty: "-40.000" }, { lot_id: made.id, qty: "-80.000" }].sort((a, b) => a.lot_id - b.lot_id));

    // 제품 116, 잔량 120, 명세서 6,600,000 자동 생성
    await officeLogin(page, "ceo");
    await page.goto("/inventory");
    await expect(available(page, "FG-001")).toHaveText("116");
    await page.goto("/orders");
    await expect(orderRow.getByTestId("line-shipped")).toHaveText("200");
    await expect(orderRow.getByTestId("line-remaining")).toHaveText("120");
    await expect(orderRow.getByTestId("line-status")).toHaveText("부분출고");
    await page.goto(`/shipments?tab=done&sh=${first.id}`);
    await expect(page.getByTestId("shipment-total")).toHaveText("6,600,000 KRW");
    const pdf1 = await page.request.get(`/api/shipments/${first.id}/statement.pdf`);
    expect(pdf1.status()).toBe(200);
    expect(await pdfTextOf(pdf1)).toContain("6,600,000");

    // ── 6. 12-09: 납기(12-08) 지연, 잔량 120 ──
    await setTestNow("2026-12-09T09:00:00+09:00");
    await page.goto("/orders?status=delayed");
    await expect(orderRow.getByTestId("line-delayed")).toHaveText("지연 1일");
    await expect(orderRow.getByTestId("line-remaining")).toHaveText("120");
    await page.goto("/dashboard");
    const delayedPanel = page.getByTestId("risks-delayed");
    await expect(delayedPanel).toContainText("[샘플] 거래처 A · [샘플] 제품 1");
    await expect(delayedPanel).toContainText("1일 지남 · 잔량 120 박스");
    const delayedBefore = Number(await delayedPanel.getAttribute("data-count"));
    expect(delayedBefore).toBeGreaterThanOrEqual(1);
    // 재고 부족: 제품 1(116 ≥ 50)은 아니고 원재료 A(90 < 100)가 나온다
    await expect(page.getByTestId("risks-shortage")).toContainText("[샘플] 원재료 A");

    // ── 7. 2차 출고 116: 다른 품목 스캔은 거부 ──
    await officeLogin(page, "logisticsManager");
    const second = await planShipment(page, order.order_no, "116");
    await expect(page.getByTestId("shipment-detail").getByTestId("shipment-pick")).toHaveCount(1);
    await padLogin(page);
    await page.getByRole("link", { name: "출고" }).click();
    await page.getByTestId("ship-card").filter({ hasText: second.shipment_no }).click();
    const [{ label: rawLabel }] = await e2eQuery<{ label: string }>("select lot.label_barcode as label from lot join item i on i.id = lot.item_id where i.code = 'RM-001' order by lot.id limit 1");
    await scan(page, rawLabel);
    await expect(page.getByTestId("ship-blocked")).toContainText("이 출고에 없는 품목입니다.");
    await expect(page.getByTestId("ship-blocked")).toContainText("[샘플] 원재료 A");
    await page.getByTestId("ship-blocked").getByRole("button", { name: "확인" }).click();
    await pickSuggested(page, made.label, "116");
    await page.getByTestId("ship-confirm").click();
    await expect(page.getByTestId("ship-done")).toContainText(`${second.shipment_no} 출고를 확정했습니다.`);

    // 제품 0, 잔량 4, 명세서 3,828,000
    await officeLogin(page, "ceo");
    await page.goto("/inventory");
    await expect(available(page, "FG-001")).toHaveText("0");
    await page.goto("/orders");
    await expect(orderRow.getByTestId("line-shipped")).toHaveText("316");
    await expect(orderRow.getByTestId("line-remaining")).toHaveText("4");
    await page.goto(`/shipments?tab=done&sh=${second.id}`);
    await expect(page.getByTestId("shipment-total")).toHaveText("3,828,000 KRW");
    await expect(page.getByTestId("shipment-confirmed-on")).toHaveText("2026-12-09");
    expect(await pdfTextOf(await page.request.get(`/api/shipments/${second.id}/statement.pdf`))).toContain("3,828,000");
    // 현황판 매출(출고 확정일 기준): 제품 1 이 316 박스 · 9,480,000, 12-09 하루 3,480,000
    await page.goto("/dashboard");
    await expect(page.getByTestId("sales-by-item")).toContainText("316 박스 · 9,480,000원");
    await expect(page.getByTestId("sales-today")).toContainText("3,480,000원");

    // ── 8. 320 → 316: 이력 2건, 발주 종결, 지연 해소 ──
    await officeLogin(page, "salesManager");
    await page.goto("/orders");
    await orderRow.getByRole("button", { name: order.order_no }).click();
    await page.getByRole("dialog").getByLabel("1번째 줄 수량").fill("316");
    await page.getByRole("dialog").getByLabel("변경 사유").fill("[E2E] 잔량 정리");
    await page.getByRole("dialog").getByRole("button", { name: "변경 저장" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const [closed] = await e2eQuery<{ status: string; changes: string }>(
      "select o.status, (select count(*) from sales_order_change c where c.sales_order_id = o.id)::text as changes from sales_order o where o.id = $1",
      [order.id],
    );
    expect(closed).toEqual({ status: "closed", changes: "2" });
    await expect(page.getByTestId(FG)).toHaveCount(0);
    await page.goto("/orders?status=delayed");
    await expect(page.getByTestId(`order-row-${order.order_no}`)).toHaveCount(0);
    await page.goto("/orders?status=all");
    await expect(orderRow.getByTestId("order-status")).toBeVisible();
    await orderRow.getByRole("button", { name: order.order_no }).click();
    await expect(page.getByRole("dialog").getByTestId("order-tab-history")).toHaveText("변경 이력 2");
    await page.getByRole("dialog").getByRole("button", { name: "닫기", exact: true }).click();
    await page.goto("/dashboard");
    await expect(page.getByTestId("risks-delayed")).toHaveAttribute("data-count", String(delayedBefore - 1));
    await expect(page.getByTestId("risks-delayed")).not.toContainText("[샘플] 제품 1");
  } finally {
    await e2eQuery("update shipment set status = 'cancelled', cancelled_at = now() where note = $1 and status in ('planned', 'picking')", [NOTE]);
    await e2eQuery("update sales_order set status = 'cancelled', cancelled_at = now() where note = $1 and status = 'confirmed'", [NOTE]);
    await e2eQuery("update work_order set status = 'cancelled', cancelled_at = now() where note = $1 and status in ('planned', 'released')", [NOTE]);
    await setTestNow(E2E_START_NOW);
  }
});
