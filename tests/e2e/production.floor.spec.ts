import { expect, test, type Locator, type Page } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, expectFloorTargets, expectNoHorizontalOverflow, FLOOR_WORKERS, login, loginFloorWorker, logout, setTestNow } from "./helpers";

/**
 * M7 패드 생산(1280×853): 단말 로그인 → 작업자 PIN → 지시 시작 → 실적 입력(투입 LOT 을 라벨 스캔으로 교체) → 품질 점검 → 완료
 * → 사무 화면(실적 분석·LOT 계보·재고)에 반영.
 *
 * E2E DB 는 스펙끼리 공유하고 원장은 지울 수 없다. 다른 스펙이 세는 시드 합계(제품 1 120, 원재료 A 500, 부재료 B 200, 포장재 1,000)를
 * 건드리지 않도록:
 *  - 만드는 품목은 "[샘플] 반제품 1"(SF-001). 이 스펙 동안만 BOM(1kg = 포장재 1개)을 켜고 끝나면 끈다.
 *  - 자재는 패드 입고로 만든 **자기 포장재 LOT**(5개)만 쓴다. 선입선출 기본값(시드 LOT)을 라벨 스캔으로 자기 LOT 으로 바꿔 전량 투입하므로
 *    포장재 합계는 끝나면 다시 1,000 이다.
 */
const WO_NOTE = "[E2E] 패드 생산 지시";
const BOM_NOTE = "[E2E] 패드 생산 BOM";
const PRODUCT = "[샘플] 반제품 1";
const MATERIAL = "[샘플] 포장재 박스";
const MATERIAL_BARCODE = "50000001";
/** 필수 흐름(카드 → 시작 → 수량 → 등록 → 필수 점검 2건 → 완료)의 클릭 수 상한. 기본 시드는 필수 점검 항목이 2개다. */
const MAX_REQUIRED_CLICKS = 12;

async function scan(page: Page, code: string): Promise<void> {
  // 버튼에 포커스가 있으면 Enter 가 그 버튼을 누른다. 빈 곳을 눌러 포커스를 뺀 뒤 스캐너처럼 친다.
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.type(code);
  await page.keyboard.press("Enter");
}

async function ensureBom(): Promise<void> {
  const existing = await e2eQuery<{ id: number }>("select b.id from bom b join item i on i.id = b.item_id where i.code = 'SF-001' and b.note = $1", [BOM_NOTE]);
  if (existing.length > 0) {
    await e2eQuery("update bom set is_active = true where id = $1", [existing[0].id]);
    return;
  }
  const [created] = await e2eQuery<{ id: number }>(
    `insert into bom (item_id, version_no, base_qty, is_active, note)
     select i.id, coalesce((select max(version_no) from bom where item_id = i.id), 0) + 1, 1, true, $1 from item i where i.code = 'SF-001' returning id`,
    [BOM_NOTE],
  );
  await e2eQuery("insert into bom_line (bom_id, component_item_id, qty) select $1, i.id, 1 from item i where i.code = 'PK-001'", [created.id]);
}

async function cleanup(): Promise<void> {
  await e2eQuery("update work_order set status = 'cancelled', cancelled_at = now() where note = $1 and status in ('planned', 'released', 'in_progress')", [WO_NOTE]);
  await e2eQuery("update bom set is_active = false where note = $1", [BOM_NOTE]);
  await setTestNow(E2E_START_NOW);
}

/** 패드 입고로 자기 포장재 LOT(5개)을 만든다. LOT 라벨 번호를 돌려준다. */
async function receiveOwnMaterial(page: Page): Promise<{ lotNo: string; label: string }> {
  await page.goto("/floor/receive");
  await expect(page.getByTestId("receive-step-item")).toBeVisible();
  await scan(page, MATERIAL_BARCODE);
  const qtyStep = page.getByTestId("receive-step-qty");
  await qtyStep.getByRole("button", { name: "5", exact: true }).click();
  await qtyStep.getByRole("button", { name: "다음" }).click();
  await page.getByTestId("receive-step-detail").getByRole("button", { name: "[샘플] 상온 창고" }).click();
  await page.getByTestId("receive-confirm").click();
  const done = page.getByTestId("receive-step-done");
  await expect(done).toBeVisible();
  return { lotNo: (await done.getByTestId("receive-lot-no").innerText()).trim(), label: (await done.getByTestId("receive-label").innerText()).trim() };
}

test("패드 생산: 시작 → 실적(스캔으로 투입 LOT 교체) → 품질 점검 → 완료하면 자재가 빠지고 생산 LOT 이 출고 가능해지며 사무 화면에 반영된다", async ({ page }) => {
  try {
    await cleanup();
    await ensureBom();
    const [{ pk_before }] = await e2eQuery<{ pk_before: string }>("select coalesce(sum(l.qty), 0)::text as pk_before from stock_ledger l join item i on i.id = l.item_id where i.code = 'PK-001'");

    // ── 1. 생산 부서장: 반제품 1 5kg 지시를 만들고 확정한다 ──
    await login(page, "productionManager");
    await page.goto("/production");
    await page.getByRole("button", { name: "생산계획 등록" }).first().click();
    const create = page.getByRole("dialog");
    const [{ item_id }] = await e2eQuery<{ item_id: number }>("select id as item_id from item where code = 'SF-001'");
    await create.locator("#wo-item").selectOption(String(item_id));
    await create.locator("#wo-qty").fill("5");
    await create.locator("#wo-note").fill(WO_NOTE);
    await create.getByRole("button", { name: "계획 등록" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const [wo] = await e2eQuery<{ id: number; wo_no: string }>("select id, wo_no from work_order where note = $1 order by id desc limit 1", [WO_NOTE]);
    await page.goto(`/production?wo=${wo.id}`);
    await page.getByRole("dialog").getByRole("button", { name: "지시 확정" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await logout(page);

    // ── 2. 현장 단말 + 작업자 PIN, 자기 포장재 LOT 입고 ──
    await loginFloorWorker(page);
    const own = await receiveOwnMaterial(page);

    // ── 3. 생산 타일 → 지시 카드 ──
    let clicks = 0;
    const tap = async (target: Locator) => {
      await target.click();
      clicks += 1;
    };
    await page.goto("/floor");
    await page.getByRole("link", { name: "생산", exact: true }).click();
    await expect(page).toHaveURL(/\/floor\/production$/);
    const card = page.getByTestId("floor-wo-card").filter({ hasText: wo.wo_no });
    await expect(card).toContainText(PRODUCT);
    await expect(card).toContainText("시작 전");
    await expect(card).toContainText("0 / 5 kg");
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
    await tap(card);

    // ── 4. 시작(함께 일하는 작업자 선택은 건너뛴다) ──
    await expect(page).toHaveURL(new RegExp(`/floor/production\\?wo=${wo.id}$`));
    await expect(page.getByTestId("floor-coworkers")).toContainText(FLOOR_WORKERS.second);
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
    await tap(page.getByTestId("floor-wo-start"));

    // ── 5. 실적 입력: 양품 5 → 포장재 5개가 선입선출 LOT 으로 채워진다 ──
    await expect(page.getByTestId("floor-result-qty")).toBeVisible();
    await expect(page.getByTestId("floor-result-submit")).toBeDisabled();
    await tap(page.getByTestId("floor-keypad").getByRole("button", { name: "5", exact: true }));
    await expect(page.getByTestId("floor-qty-good")).toContainText("5");
    const lines = page.getByTestId("floor-material-line");
    await expect(lines).toHaveCount(1);
    await expect(lines.first()).toContainText(MATERIAL);
    await expect(lines.first()).toContainText("5 개");
    await expect(lines.first()).not.toContainText(own.lotNo);
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
    // 배율이 다른 단말(1024 폭)에서도 넘치지 않는다.
    await page.setViewportSize({ width: 1024, height: 768 });
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
    await page.setViewportSize({ width: 1280, height: 853 });

    // 등록되지 않은 라벨은 오류만 보여 준다. 자기 LOT 라벨을 찍으면 투입 LOT 이 바뀐다.
    await scan(page, "0000000000");
    await expect(page.getByTestId("form-message")).toContainText("등록되지 않은 라벨입니다");
    await scan(page, own.label);
    await expect(page.getByTestId("form-message")).toContainText(`투입 LOT 을 ${own.lotNo} 로 바꿨습니다`);
    await expect(lines).toHaveCount(1);
    await expect(lines.first()).toContainText(own.lotNo);
    await expect(lines.first()).toContainText("5 개");
    await expectFloorTargets(page);
    await tap(page.getByTestId("floor-result-submit"));
    await expect(page.getByTestId("form-message")).toContainText("실적을 등록했습니다. 생산 LOT SF-001-261201-");
    await expect(page.getByTestId("floor-wo-progress")).toHaveText("양품 5 / 5 kg");

    // ── 6. 필수 품질 점검을 기록하기 전에는 완료할 수 없다 ──
    await expect(page.getByTestId("floor-wo-complete")).toBeDisabled();
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
    await tap(page.getByTestId("floor-wo-qc"));
    const qc = page.getByTestId("floor-qc-list");
    await tap(qc.locator("li", { hasText: "[샘플] 점검항목 1" }).getByRole("button", { name: /값 입력/ }));
    await tap(page.getByTestId("floor-keypad").getByRole("button", { name: "5", exact: true }));
    await tap(qc.locator("li", { hasText: "[샘플] 점검항목 2" }).getByRole("button", { name: "예", exact: true }));
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
    await tap(page.getByTestId("floor-qc-submit"));
    await expect(page.getByTestId("form-message")).toContainText("점검을 기록했습니다.");

    // ── 7. 완료: 시작 뒤 2시간이 지났다 → 작업시간 2시간 ──
    await setTestNow("2026-12-01T11:00:00+09:00");
    await page.reload();
    await expect(page.getByTestId("floor-wo-complete")).toBeEnabled();
    await tap(page.getByTestId("floor-wo-complete"));
    await expect(page.getByTestId("floor-work-minutes")).toContainText(FLOOR_WORKERS.first);
    await expect(page.getByTestId("floor-work-minutes")).toContainText("2시간");
    await expectNoHorizontalOverflow(page);
    await expectFloorTargets(page);
    await tap(page.getByTestId("floor-wo-complete-confirm"));
    await expect(page.getByTestId("form-message")).toContainText(`${wo.wo_no} 을 완료했습니다.`);
    await expectFloorTargets(page);
    expect(clicks).toBeLessThanOrEqual(MAX_REQUIRED_CLICKS);

    // 완료한 지시는 목록에서 빠진다.
    await page.getByRole("link", { name: "지시 목록" }).click();
    await expect(page.getByTestId("floor-wo-card").filter({ hasText: wo.wo_no })).toHaveCount(0);

    // ── 8. DB: 원장 2줄(투입 −5, 입고 +5), 지시 완료·작업 120분, LOT 출고 가능, 포장재 합계 원복 ──
    const ledger = await e2eQuery<{ move_type: string; qty: string; ref_table: string; lot_no: string }>(
      `select l.move_type, l.qty::text as qty, l.ref_table, lot.lot_no
         from stock_ledger l join lot on lot.id = l.lot_id
        where (l.ref_table = 'production_result' and l.ref_id in (select id from production_result where work_order_id = $1))
           or (l.ref_table = 'material_consumption' and l.ref_id in (select c.id from material_consumption c join production_result r on r.id = c.production_result_id where r.work_order_id = $1))
        order by l.id`,
      [wo.id],
    );
    expect(ledger.map((l) => [l.move_type, l.qty, l.ref_table])).toEqual([
      ["production_issue", "-5.000", "material_consumption"],
      ["production_receipt", "5.000", "production_result"],
    ]);
    expect(ledger[0].lot_no).toBe(own.lotNo);
    const outLotNo = ledger[1].lot_no;
    const [state] = await e2eQuery<{ status: string; labor_minutes: number; lot_status: string; worker: string; qc: string; pk_after: string }>(
      `select w.status, w.labor_minutes, (select status from lot where work_order_id = w.id) as lot_status,
              (select e.name from production_result r join employee e on e.id = r.recorded_by_employee_id where r.work_order_id = w.id) as worker,
              (select count(*) from qc_record where work_order_id = w.id)::text as qc,
              (select coalesce(sum(l.qty), 0)::text from stock_ledger l join item i on i.id = l.item_id where i.code = 'PK-001') as pk_after
         from work_order w where w.id = $1`,
      [wo.id],
    );
    expect(state).toEqual({ status: "completed", labor_minutes: 120, lot_status: "released", worker: FLOOR_WORKERS.first, qc: "2", pk_after: pk_before });

    // ── 9. 사무 화면: 실적 분석·LOT 계보·품질기록·재고·현황판 ──
    await logout(page);
    await login(page, "productionManager");
    await page.goto("/production?tab=results");
    const row = page.getByTestId(`result-row-${wo.wo_no}`);
    await expect(row.getByTestId("result-good")).toHaveText("5");
    await expect(row.getByTestId("result-achievement")).toHaveText("100.0%");
    await expect(row.getByTestId("result-variance")).toHaveText("표준과 같음");
    await expect(row).toContainText("2시간");
    await row.getByRole("link", { name: wo.wo_no }).click();
    const execution = page.getByTestId("wo-execution");
    await expect(execution.getByTestId("wo-input-lots")).toContainText(own.lotNo);
    await expect(execution.getByTestId("wo-output-lots")).toContainText(outLotNo);
    await expect(execution.getByTestId("wo-output-lots")).toContainText("출고 가능");
    await expect(execution.getByTestId("wo-workers")).toContainText(FLOOR_WORKERS.first);
    // 생산 부서장은 금액 권한이 없어 원가가 보이지 않는다.
    await expect(execution.getByTestId("wo-unit-cost")).toHaveCount(0);

    await page.goto("/production?tab=qc");
    await expect(page.getByTestId("qc-record-row").filter({ hasText: wo.wo_no })).toHaveCount(2);
    await page.getByTestId("qc-filter-open").click();
    await expect(page.getByTestId("qc-record-row").filter({ hasText: wo.wo_no })).toHaveCount(0);

    await page.goto("/inventory");
    await page.getByTestId("stock-row-SF-001").getByRole("button", { name: PRODUCT }).click();
    await expect(page.getByTestId("lot-table-SF-001").locator("tbody tr", { hasText: outLotNo })).toContainText("5 kg");

    await page.goto("/dashboard");
    await expect(page.getByTestId("production-progress-today-SF-001")).toContainText("양품 5 / 계획 5 kg");
    await expect(page.getByTestId("production-progress-today-SF-001")).toContainText("100.0%");

    // ── 10. 대표: 확정 원가가 보이고, 설정의 M7 카드가 나온다. 390 폭에서도 넘치지 않는다 ──
    await logout(page);
    await login(page, "ceo");
    await page.goto(`/production?tab=results&wo=${wo.id}`);
    await expect(page.getByTestId("wo-execution").getByTestId("wo-unit-cost")).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expectNoHorizontalOverflow(page);
    await page.goto("/production?tab=qc");
    await expect(page.getByTestId("qc-records")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.goto("/settings");
    await expect(page.getByTestId("labor-rate-settings")).toBeVisible();
    await expect(page.getByTestId("qc-check-settings").getByTestId("qc-check-row")).toHaveCount(3);
    await expect(page.getByTestId("terminal-settings").getByTestId("terminal-PAD01")).toContainText("사용 중");
    await expectNoHorizontalOverflow(page);
    await page.goto("/dashboard");
    await expect(page.getByTestId("panel-production-results")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.setViewportSize({ width: 1280, height: 853 });
  } finally {
    await cleanup();
  }
});
