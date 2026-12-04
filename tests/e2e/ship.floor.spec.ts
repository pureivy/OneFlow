import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, expectFloorTargets, expectNoHorizontalOverflow, FLOOR_WORKERS, login, loginFloorWorker, logout, pdfTextOf, scan, setTestNow } from "./helpers";

/**
 * M9 패드 스캔 출고(1280×853): 출고계획(사무) → 패드에서 LOT 스캔 + 키패드 수량 → 확정 → 사무 화면의 재고·발주 상태·거래명세서.
 * - 다른 품목을 찍으면 전체 화면이 막히고, 더 오래된 LOT 이 남아 있으면 경고 뒤 계속할 수 있고, 덜 담은 채 확정하려면 "부분출고"를 골라야 한다.
 * - 출고 완료 흐름(현장 홈 → 확정)의 클릭 수 상한을 고정한다.
 * 시드 합계를 건드리지 않도록 "[샘플] 반제품 1"(SF-001)에 자기 LOT 2개(5 + 5kg, 다른 스펙의 LOT 보다 소비기한이 빠르다)를 만들어
 * 발주 10kg 을 두 번(8 + 2)에 모두 내보낸다. 이어서 1kg 을 교환으로 돌려받아(재입고) 교환 출고로 다시 내보낸다.
 * 마지막에 두 LOT 에서 1kg 씩 반품(재입고)을 받아 끝나면 두 LOT 에 1kg 씩 남고 발주는 종결이다.
 */
const NOTE = "[E2E] 스캔 출고";
const ITEM = "[샘플] 반제품 1";
/** 현장 홈에서 출고 확정까지(LOT 1개): 출고 타일 · 출고 카드 · 담기 · 출고 확정 */
const MAX_CLICKS_TO_SHIP = 4;

type LotRef = { id: number; lot_no: string; label: string };

async function myLot(manufacturedOn: string): Promise<LotRef> {
  const rows = await e2eQuery<LotRef>(
    `select lot.id, lot.lot_no, lot.label_barcode as label from lot join item i on i.id = lot.item_id
      where i.code = 'SF-001' and lot.manufactured_on = $1 order by lot.id desc limit 1`,
    [manufacturedOn],
  );
  if (rows.length === 0) throw new Error(`LOT 이 만들어지지 않았습니다: ${manufacturedOn}`);
  return rows[0];
}

const lotBalance = async (lotId: number) => (await e2eQuery<{ qty: string }>("select coalesce(sum(qty), 0)::text as qty from stock_ledger where lot_id = $1", [lotId]))[0].qty;
const itemTotal = async () =>
  Number((await e2eQuery<{ qty: string }>("select coalesce(sum(l.qty), 0)::text as qty from stock_ledger l join item i on i.id = l.item_id where i.code = 'SF-001'"))[0].qty);

/** 물류 부서장: 발주에서 출고계획을 만든다(수량은 계획 가능 수량이 미리 들어 있다). 출고 번호를 돌려준다. */
async function planShipment(page: Page, orderNo: string, expectedQty: string): Promise<{ id: number; shipment_no: string }> {
  await page.goto("/shipments");
  await page.getByTestId("shipment-create").click();
  const panel = page.getByRole("dialog");
  await panel.getByLabel("발주").selectOption({ label: `${orderNo} · [샘플] 거래처 A · 납기 2026-12-08` });
  await expect(panel.getByTestId("ship-line-qty")).toHaveValue(expectedQty);
  await panel.getByLabel("메모").fill(NOTE);
  await panel.getByTestId("ship-create-submit").click();
  await expect(page).toHaveURL(/tab=plan&sh=\d+/);
  await expect(page.getByTestId("shipment-detail")).toBeVisible();
  const [created] = await e2eQuery<{ id: number; shipment_no: string }>("select id, shipment_no from shipment where note = $1 order by id desc limit 1", [NOTE]);
  await expect(page.getByRole("dialog").getByRole("heading", { name: `출고 ${created.shipment_no}` })).toBeVisible();
  return created;
}

test("패드 스캔 출고: 다른 품목 차단 → 오래된 LOT 경고 → 부분출고 확정 → 사무 화면 재고·발주·명세서, 잔량 출고는 클릭 4번 안에 끝난다", async ({ page }) => {
  test.setTimeout(180_000);
  try {
    await setTestNow(E2E_START_NOW);

    // ── 0. 재고: 물류 부서장이 반제품 1 에 LOT 2개(5 + 5kg)를 기초재고로 넣는다 ──
    await login(page, "logisticsManager");
    await page.goto("/inventory?tab=opening");
    for (const [n, manufacturedOn] of [[1, "2026-11-26"], [2, "2026-11-27"]] as const) {
      if (n === 2) await page.getByRole("button", { name: "줄 추가" }).click();
      await page.getByLabel(`${n}번째 줄 품목`).selectOption({ label: "SF-001 · [샘플] 반제품 1" });
      await page.getByLabel(`${n}번째 줄 창고`).selectOption({ label: "[샘플] 냉장 창고" });
      await page.getByLabel(`${n}번째 줄 수량`).fill("5");
      await page.getByLabel(`${n}번째 줄 제조일자`).fill(manufacturedOn);
    }
    await page.getByRole("button", { name: "기초재고 2건 등록" }).click();
    await expect(page).toHaveURL(/tab=stock/);
    const [older, newer] = [await myLot("2026-11-26"), await myLot("2026-11-27")];
    const totalBefore = await itemTotal();

    // ── 1. 영업 부서장: 반제품 1 10kg 발주(단가 1,000) ──
    await logout(page);
    await login(page, "salesManager");
    await page.goto("/orders");
    await page.getByRole("button", { name: "발주 등록" }).first().click();
    const create = page.getByRole("dialog");
    await create.locator("#order-partner").selectOption({ label: "[샘플] 거래처 A (국내)" });
    await create.getByLabel("납기일").fill("2026-12-08");
    await create.getByLabel("1번째 줄 품목").selectOption({ label: "[샘플] 반제품 1 (SF-001)" });
    await create.getByLabel("1번째 줄 수량").fill("10");
    await create.getByLabel("1번째 줄 단가").fill("1000");
    await create.getByLabel("메모").fill(NOTE);
    await create.getByRole("button", { name: "발주 등록" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const [order] = await e2eQuery<{ id: number; order_no: string }>("select id, order_no from sales_order where note = $1 order by id desc limit 1", [NOTE]);
    // 영업 부서장에게는 출고계획 만들기 버튼이 없다(조회만).
    await page.goto("/shipments");
    await expect(page.getByRole("heading", { name: "출고", exact: true })).toBeVisible();
    await expect(page.getByTestId("shipment-create")).toHaveCount(0);

    // ── 2. 물류 부서장: 출고계획 10kg → 소비기한 빠른 순으로 5 + 5 할당 ──
    await logout(page);
    await login(page, "logisticsManager");
    const first = await planShipment(page, order.order_no, "10");
    const picks = page.getByTestId("shipment-detail").getByTestId("shipment-pick");
    await expect(picks).toHaveCount(2);
    await expect(picks.nth(0)).toContainText(older.lot_no);
    await expect(picks.nth(0)).toContainText("할당 5 · 담음 0");
    await expect(picks.nth(1)).toContainText(newer.lot_no);
    // 물류 부서장에게는 금액·명세서가 없다.
    await expect(page.getByTestId("statement-link")).toHaveCount(0);

    // ── 3. 패드: 출고 목록 → 출고 선택 ──
    await logout(page);
    await loginFloorWorker(page);
    await page.getByRole("link", { name: "출고" }).click();
    await expect(page).toHaveURL(/\/floor\/ship$/);
    const card = page.getByTestId("ship-card").filter({ hasText: first.shipment_no });
    await expect(card).toContainText("[샘플] 거래처 A");
    await expect(card).toContainText("0 / 10 kg");
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
    await card.click();
    await expect(page.getByTestId("ship-list")).toBeVisible();
    await expect(page.getByTestId("ship-confirm")).toBeDisabled();
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);

    // 이 출고에 없는 품목(제품 1 의 LOT)을 찍으면 전체 화면이 막힌다.
    const [{ label: wrongLabel }] = await e2eQuery<{ label: string }>("select lot.label_barcode as label from lot join item i on i.id = lot.item_id where i.code = 'FG-001' order by lot.id limit 1");
    await scan(page, wrongLabel);
    const blocked = page.getByTestId("ship-blocked");
    await expect(blocked).toBeVisible();
    await expect(blocked).toContainText("이 출고에 없는 품목입니다.");
    await expect(blocked).toContainText("[샘플] 제품 1");
    const box = (await blocked.boundingBox())!;
    expect(box.width).toBe(1280);
    expect(box.height).toBe(853);
    await expectFloorTargets(page);
    await blocked.getByRole("button", { name: "확인" }).click();
    await expect(page.getByTestId("ship-list")).toBeVisible();

    // 더 최신 LOT 을 먼저 찍으면 경고. "계속"을 눌러야 수량을 넣을 수 있다.
    await scan(page, newer.label);
    const warning = page.getByTestId("ship-fefo-warning");
    await expect(warning).toContainText("더 오래된 LOT 있음");
    await expect(warning).toContainText(older.lot_no);
    await expect(page.getByTestId("ship-pick-submit")).toHaveCount(0);
    await expectFloorTargets(page);
    await warning.getByRole("button", { name: "계속" }).click();
    await expect(page.getByTestId("ship-qty-value")).toHaveText("5kg");
    await page.getByRole("button", { name: "수량 지우기" }).click();
    await page.getByRole("button", { name: "3", exact: true }).click();
    await expect(page.getByTestId("ship-qty-value")).toHaveText("3kg");
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
    await page.getByTestId("ship-pick-submit").click();
    await expect(page.getByTestId("form-message")).toContainText(`${ITEM} 3 을 담았습니다`);
    await expect(page.getByTestId("ship-line-progress")).toContainText("3 / 10 kg");

    // 오래된 LOT 은 경고 없이 권장 수량(5)이 들어온다.
    await scan(page, older.label);
    await expect(page.getByTestId("ship-qty-value")).toHaveText("5kg");
    await expect(page.getByTestId("ship-fefo-warning")).toHaveCount(0);
    await page.getByTestId("ship-pick-submit").click();
    await expect(page.getByTestId("ship-line-progress")).toContainText("8 / 10 kg");

    // 남은 수량(2)을 넘겨 담을 수 없다.
    await scan(page, newer.label);
    await expect(page.getByTestId("ship-qty-value")).toHaveText("2kg");
    await page.getByRole("button", { name: "수량 지우기" }).click();
    await page.getByRole("button", { name: "9", exact: true }).click();
    await page.getByTestId("ship-pick-submit").click();
    await expect(page.getByTestId("form-message")).toContainText("남은 수량을 넘습니다");
    await page.getByRole("button", { name: "취소", exact: true }).click();
    await expect(page.getByTestId("ship-line-progress")).toContainText("8 / 10 kg");

    // 덜 담은 채 확정 → "부분출고"를 따로 골라야 한다. 그 전에는 원장이 그대로다.
    await page.getByTestId("ship-confirm").click();
    const partial = page.getByTestId("ship-partial");
    await expect(partial).toContainText("아직 다 담지 않았습니다");
    await expect(partial).toContainText("8 / 10 kg");
    expect(await itemTotal()).toBe(totalBefore);
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
    await page.getByTestId("ship-partial-confirm").click();
    await expect(page.getByTestId("ship-done")).toContainText(`${first.shipment_no} 을 부분출고로 확정했습니다.`);
    await expectFloorTargets(page);

    // DB: 원장 2줄(출고, 원천 = 스캔 실적), 작업자, 명세서 합계 8 × 1,000 × 1.1
    const ledger = await e2eQuery<{ lot_id: number; qty: string; worker: string; same_ref: boolean }>(
      `select l.lot_id, l.qty::text as qty, e.name as worker, (l.ref_table = 'shipment_pick' and l.ref_id = p.id) as same_ref
         from shipment_pick p join shipment_line sl on sl.id = p.shipment_line_id
         join stock_ledger l on l.move_type = 'shipment_issue' and l.ref_id = p.id
         join employee e on e.id = l.acting_employee_id
        where sl.shipment_id = $1 order by l.lot_id`,
      [first.id],
    );
    expect(ledger).toEqual([
      { lot_id: older.id, qty: "-5.000", worker: FLOOR_WORKERS.first, same_ref: true },
      { lot_id: newer.id, qty: "-3.000", worker: FLOOR_WORKERS.first, same_ref: true },
    ]);
    expect(await itemTotal()).toBe(totalBefore - 8);
    const [statement] = await e2eQuery<{ total: string; is_partial: boolean; status: string }>(
      "select t.snapshot->>'totalAmount' as total, s.is_partial, s.status from shipment s join transaction_statement t on t.shipment_id = s.id where s.id = $1",
      [first.id],
    );
    expect(statement).toEqual({ total: "8800.00", is_partial: true, status: "confirmed" });

    // ── 4. 사무 화면: 물류 부서장은 명세서(금액)를 보지 못한다 ──
    await logout(page);
    await login(page, "logisticsManager");
    expect((await page.request.get(`/api/shipments/${first.id}/statement.pdf`)).status()).toBe(403);
    await page.goto(`/shipments?tab=done&sh=${first.id}`);
    const doneRow = page.getByTestId("shipment-row").filter({ hasText: first.shipment_no });
    await expect(doneRow.getByTestId("shipment-status")).toHaveText("출고 확정");
    await expect(doneRow.getByTestId("shipment-partial")).toBeVisible();
    await expect(page.getByTestId("shipment-detail").getByTestId("shipment-confirmed-on")).toHaveText("2026-12-01");
    await expect(page.getByTestId("statement-link")).toHaveCount(0);
    await expect(page.getByTestId("shipment-total")).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    // 재고 화면: 반제품 1 합계가 8 줄었다.
    await page.goto("/inventory");
    await expect(page.getByTestId("stock-row-SF-001").getByTestId("stock-total")).toHaveText(`${(totalBefore - 8).toLocaleString("ko-KR")} kg`);
    // 남은 2kg 출고계획(계획 가능 수량이 2 로 들어온다)
    const second = await planShipment(page, order.order_no, "2");
    await expect(page.getByTestId("shipment-detail").getByTestId("shipment-pick")).toContainText(newer.lot_no);

    // 대표: 발주 보드의 부분출고·잔량, 명세서 PDF 200
    await logout(page);
    await login(page, "ceo");
    await page.goto("/orders");
    const orderRow = page.getByTestId(`order-row-${order.order_no}`);
    await expect(orderRow.getByTestId("line-shipped")).toHaveText("8");
    await expect(orderRow.getByTestId("line-remaining")).toHaveText("2");
    await expect(orderRow.getByTestId("line-status")).toHaveText("부분출고");
    await page.goto(`/shipments?tab=done&sh=${first.id}`);
    await expect(page.getByTestId("shipment-total")).toHaveText("8,800 KRW");
    await expect(page.getByTestId("statement-link")).toHaveAttribute("href", `/api/shipments/${first.id}/statement.pdf`);
    const pdf = await page.request.get(`/api/shipments/${first.id}/statement.pdf`);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");
    const text = await pdfTextOf(pdf);
    for (const expected of ["거래명세서", first.shipment_no, order.order_no, "[샘플]거래처A", "[샘플]반제품1", "8,000", "800", "8,800"]) expect(text, expected).toContain(expected);
    // 출고 확정과 함께 매출이 1건 생긴다(M10): 금액은 명세서와 같다. /finance 의 매출 탭에 나온다.
    expect(await e2eQuery<{ kind: string; supply: string; total: string }>("select kind, supply_amount_krw::text as supply, total_amount_krw::text as total from sales_invoice where shipment_id = $1", [first.id])).toEqual([{ kind: "sale", supply: "8000.00", total: "8800.00" }]);
    await page.goto("/finance");
    await expect(page.getByTestId("sales-invoice-row").filter({ hasText: first.shipment_no })).toContainText("8,800");
    // 현황판: 출고·매출 패널에 이번 달 매출(sales_invoice 기준. 이 스펙의 8,000 이상)과 제품별 매출이 있다.
    await page.goto("/dashboard");
    await expect(page.getByTestId("panel-shipping")).toContainText("출고·매출");
    await expect(page.getByTestId("panel-shipping").getByTestId("sales-month")).toContainText("이번 달 매출");
    await expect(page.getByTestId("panel-shipping").getByTestId("finance-receivable")).toContainText("미수금");
    await expect(page.getByTestId("sales-by-item")).toContainText(ITEM);

    // ── 5. 패드: 잔량 2kg 출고는 현장 홈에서 클릭 4번(출고 타일 · 카드 · 담기 · 확정) 안에 끝난다 ──
    await logout(page);
    await loginFloorWorker(page);
    let clicks = 0;
    const tap = async (target: Locator) => {
      clicks += 1;
      await target.click();
    };
    await tap(page.getByRole("link", { name: "출고" }));
    await tap(page.getByTestId("ship-card").filter({ hasText: second.shipment_no }));
    await expect(page.getByTestId("ship-list")).toBeVisible();
    await page.keyboard.type(newer.label);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("ship-qty-value")).toHaveText("2kg");
    await tap(page.getByTestId("ship-pick-submit"));
    await expect(page.getByTestId("ship-line-progress")).toContainText("2 / 2 kg");
    await tap(page.getByTestId("ship-confirm"));
    await expect(page.getByTestId("ship-done")).toContainText(`${second.shipment_no} 출고를 확정했습니다.`);
    expect(clicks).toBeLessThanOrEqual(MAX_CLICKS_TO_SHIP);
    // 확정한 출고는 목록에서 빠진다.
    await page.getByRole("link", { name: "출고 목록" }).click();
    await expect(page.getByTestId("ship-card").filter({ hasText: second.shipment_no })).toHaveCount(0);

    // ── 6. 반품·교환(사무): 1차 출고의 오래된 LOT 1kg 을 교환으로 접수 → 입고 확인 → 검수(재입고) → 교환 출고 ──
    await logout(page);
    await login(page, "logisticsManager");
    await page.goto(`/shipments?tab=done&sh=${first.id}`);
    // 배송 정보: 운송사·송장·배송 완료를 저장하면 조회 링크와 완료일이 나온다. 확정된 출고의 납품처는 바뀌지 않는다.
    const [{ ship_to: shipToBefore }] = await e2eQuery<{ ship_to: string | null }>("select ship_to from shipment where id = $1", [first.id]);
    await page.locator("#info-method").selectOption("courier");
    await page.locator("#info-carrier").fill("CJ대한통운");
    await page.locator("#info-tracking").fill("1234-5678-9012");
    await page.locator("#info-delivery").selectOption("delivered");
    await page.getByTestId("shipment-info-submit").click();
    await expect(page.getByTestId("tracking-link")).toHaveAttribute("href", "https://trace.cjlogistics.com/next/tracking.html?wblNo=123456789012");
    await expect(page.getByTestId("shipment-detail")).toContainText("배송 완료일");
    const [info] = await e2eQuery<{ ship_to: string | null; carrier: string; delivery_status: string; delivered_on: string }>(
      "select ship_to, carrier, delivery_status, delivered_on::text as delivered_on from shipment where id = $1",
      [first.id],
    );
    expect(info).toEqual({ ship_to: shipToBefore, carrier: "CJ대한통운", delivery_status: "delivered", delivered_on: "2026-12-01" });

    const returnQty = page.getByTestId("shipment-detail").getByLabel(new RegExp(`LOT ${older.lot_no}`));
    await returnQty.fill("6");
    await page.locator("#return-kind").selectOption("exchange");
    await page.locator("#return-reason").fill("[E2E] 포장 파손");
    await page.getByTestId("return-submit").click();
    await expect(page.getByRole("dialog").getByTestId("form-message")).toContainText("반품할 수 있는 수량은 5");
    await returnQty.fill("1");
    await page.getByTestId("return-submit").click();
    await expect(page.getByTestId("shipment-detail").getByTestId("shipment-pick").filter({ hasText: older.lot_no })).toContainText("반품 1");
    // 확정한 발주 출고는 매출이 만들어져 취소할 수 없다(M10). 취소 폼 대신 안내가 나온다.
    await expect(page.getByTestId("shipment-cancel-blocked")).toContainText("매출이 만들어져 여기서 취소할 수 없습니다");
    await expect(page.getByTestId("shipment-cancel-submit")).toHaveCount(0);

    await page.goto("/shipments?tab=returns");
    const returnCard = page.getByTestId("return-card").filter({ hasText: first.shipment_no });
    await expect(returnCard.getByTestId("return-status")).toHaveText("접수");
    await expectNoHorizontalOverflow(page);
    await returnCard.getByTestId("return-receive").click();
    await expect(returnCard.getByTestId("return-status")).toHaveText("입고 확인");
    await expect(returnCard.getByTestId("return-inspect")).toBeDisabled();
    await returnCard.getByTestId("return-disposition").selectOption("restock");
    await returnCard.getByTestId("return-warehouse").selectOption({ label: "[샘플] 냉장 창고" });
    await returnCard.getByTestId("return-inspect").click();
    await expect(returnCard.getByTestId("return-status")).toHaveText("검수 완료");
    await expect(returnCard).toContainText("재입고([샘플] 냉장 창고)");
    // 재입고는 원래 LOT 으로 돌아온다(원장 +1, 원천 = 반품 줄).
    expect(await lotBalance(older.id)).toBe("1.000");
    const [restock] = await e2eQuery<{ move_type: string; ref_table: string; qty: string }>("select move_type, ref_table, qty::text as qty from stock_ledger where lot_id = $1 order by id desc limit 1", [older.id]);
    expect(restock).toEqual({ move_type: "sales_return", ref_table: "sales_return_line", qty: "1.000" });

    // 교환 출고 만들기: 반품 수량(1kg)이 미리 들어 있고, 돌아온 LOT 이 잡힌다.
    await returnCard.getByTestId("return-exchange").click();
    const exchangeForm = page.getByRole("dialog");
    await expect(exchangeForm.getByRole("heading", { name: "교환 출고 만들기" })).toBeVisible();
    await expect(exchangeForm.getByLabel("수량 1")).toHaveValue("1");
    await exchangeForm.getByLabel("메모").fill(NOTE);
    await exchangeForm.getByTestId("ship-create-submit").click();
    await expect(page).toHaveURL(/tab=plan&sh=\d+/);
    const [exchange] = await e2eQuery<{ id: number; shipment_no: string; kind: string }>("select id, shipment_no, kind from shipment where note = $1 order by id desc limit 1", [NOTE]);
    expect(exchange.kind).toBe("exchange");
    await expect(page.getByTestId("shipment-detail").getByTestId("shipment-pick")).toContainText(older.lot_no);

    // 패드에서 교환 출고 확정 → 명세서 금액 0, 매출에 잡히지 않는다
    await logout(page);
    await loginFloorWorker(page);
    await page.getByRole("link", { name: "출고" }).click();
    const exchangeCard = page.getByTestId("ship-card").filter({ hasText: exchange.shipment_no });
    await expect(exchangeCard).toContainText("교환 출고");
    await exchangeCard.click();
    await scan(page, older.label);
    await expect(page.getByTestId("ship-qty-value")).toHaveText("1kg");
    await page.getByTestId("ship-pick-submit").click();
    await page.getByTestId("ship-confirm").click();
    await expect(page.getByTestId("ship-done")).toContainText(`${exchange.shipment_no} 출고를 확정했습니다.`);
    const [exchangeStatement] = await e2eQuery<{ total: string }>("select snapshot->>'totalAmount' as total from transaction_statement where shipment_id = $1", [exchange.id]);
    expect(exchangeStatement.total).toBe("0.00");
    const [{ sales }] = await e2eQuery<{ sales: string }>(
      `select coalesce(sum(p.picked_qty * ol.unit_price), 0)::text as sales
         from shipment s join shipment_line sl on sl.shipment_id = s.id join shipment_pick p on p.shipment_line_id = sl.id
         join sales_order_line ol on ol.id = sl.sales_order_line_id
        where s.status = 'confirmed' and s.note = $1`,
      [NOTE],
    );
    expect(Number(sales)).toBe(10_000);

    expect([await lotBalance(older.id), await lotBalance(newer.id)]).toEqual(["0.000", "0.000"]);

    // ── 7. 반품(재입고): 두 LOT 에서 1kg 씩 돌려받는다. 재고 화면은 잔고가 0 인 LOT 을 세지 않으므로,
    //       뒤에 도는 재고 스펙(원장의 LOT 수와 화면의 LOT 수를 맞춰 본다)을 위해 두 LOT 에 재고를 남기고 끝낸다. ──
    await logout(page);
    await login(page, "logisticsManager");
    await page.goto(`/shipments?tab=done&sh=${first.id}`);
    for (const l of [older, newer]) await page.getByTestId("shipment-detail").getByLabel(new RegExp(`LOT ${l.lot_no}`)).fill("1");
    await page.locator("#return-kind").selectOption("return");
    await page.locator("#return-reason").fill("[E2E] 거래처 반품");
    await page.getByTestId("return-submit").click();
    await expect(page.getByTestId("shipment-detail").getByTestId("shipment-pick").filter({ hasText: newer.lot_no })).toContainText("반품 1");
    await page.goto("/shipments?tab=returns");
    const plainReturn = page.getByTestId("return-card").filter({ hasText: "[E2E] 거래처 반품" });
    await plainReturn.getByTestId("return-receive").click();
    await expect(plainReturn.getByTestId("return-status")).toHaveText("입고 확인");
    for (const i of [0, 1]) {
      await plainReturn.getByTestId("return-disposition").nth(i).selectOption("restock");
      await plainReturn.getByTestId("return-warehouse").nth(i).selectOption({ label: "[샘플] 냉장 창고" });
    }
    await plainReturn.getByTestId("return-inspect").click();
    await expect(plainReturn.getByTestId("return-status")).toHaveText("검수 완료");
    // 반품(교환 아님)에는 교환 출고 버튼이 없다.
    await expect(plainReturn.getByTestId("return-exchange")).toHaveCount(0);

    // 끝: 두 LOT 에 1kg 씩, 발주는 종결 그대로(반품은 발주의 출고 수량을 줄이지 않는다)
    expect([await lotBalance(older.id), await lotBalance(newer.id)]).toEqual(["1.000", "1.000"]);
    const [closed] = await e2eQuery<{ status: string }>("select status from sales_order where id = $1", [order.id]);
    expect(closed.status).toBe("closed");
  } finally {
    // 중간에 실패해도 다른 스펙의 재고·필요수량을 흐리지 않게 정리한다.
    await e2eQuery("update shipment set status = 'cancelled', cancelled_at = now() where note = $1 and status in ('planned', 'picking')", [NOTE]);
    await e2eQuery("update sales_order set status = 'cancelled', cancelled_at = now() where note = $1 and status = 'confirmed'", [NOTE]);
    await setTestNow(E2E_START_NOW);
  }
});
