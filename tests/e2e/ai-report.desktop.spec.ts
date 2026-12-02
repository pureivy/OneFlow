import { expect, test } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, expectNoHorizontalOverflow, login, logout, setTestNow } from "./helpers";

/**
 * M12 AI 보고·질의응답·현황판 AI 요약(1440). E2E 서버는 항상 모의 어댑터(AI_MODE=fake)라 구독 CLI 를 부르지 않는다.
 * 실패 흉내는 `app_setting.ai_fake_fail`(보고)와 질문 속 표식(질의응답)으로 만든다. 켠 설정은 finally 에서 지운다
 * (남으면 맨 마지막의 full-flow 11번이 템플릿 보고를 받는다).
 */
const FAIL_KEY = "ai_fake_fail";
const FAKE = "[모의 AI 응답]";
const setFakeFail = (reason: string | null) =>
  reason === null
    ? e2eQuery("delete from app_setting where key = $1", [FAIL_KEY])
    : e2eQuery("insert into app_setting (key, value) values ($1, to_jsonb($2::text)) on conflict (key) do update set value = excluded.value, updated_at = now()", [FAIL_KEY, reason]);
const reportRows = (kind: string, periodStart: string) =>
  e2eQuery<{ id: number; source: string; failure_reason: string | null; model: string | null; snapshot: { monthPnl: { sales: string; operatingProfit: string }; status: { finance: { receivable: string } } } }>(
    "select id, source, failure_reason, model, snapshot from ai_report where kind = $1 and period_start = $2",
    [kind, periodStart],
  );
const auditCount = async () => Number((await e2eQuery<{ n: string }>("select count(*)::text as n from audit_log where entity_table = 'ai_report'"))[0].n);

test.beforeEach(async () => {
  await setTestNow(E2E_START_NOW);
  await setFakeFail(null);
});
test.afterEach(async () => {
  await setFakeFail(null);
});

test("AI 보고: 생성 → 숫자 표 = 스냅샷 = 보고 화면, 호출 실패 → 기본 양식과 사유, 다시 생성은 같은 행", async ({ page }) => {
  await e2eQuery("delete from ai_report where kind in ('daily', 'weekly', 'monthly')");
  await login(page, "ceo");
  await page.goto("/reports?tab=ai&kind=monthly&date=2026-12-01");
  await expect(page.getByTestId("ai-report-title")).toHaveText("월 보고 · 2026년 12월");
  await expect(page.getByText("아직 만든 보고서가 없습니다")).toBeVisible();
  await expect(page.getByTestId("ai-narrative")).toHaveCount(0);

  // ── 생성(모의 어댑터 성공) ──
  await page.getByTestId("ai-generate").click();
  await expect(page.getByTestId("ai-narrative")).toContainText(FAKE);
  await expect(page.getByTestId("ai-source")).toHaveText("AI 작성");
  await expect(page.getByTestId("ai-fallback")).toHaveCount(0);
  await expect(page.getByTestId("ai-generated-at")).toContainText("2026. 12. 01. 09:00");
  await expect(page.getByTestId("ai-generate")).toHaveText("다시 생성");
  const [first] = await reportRows("monthly", "2026-12-01");
  expect(first).toMatchObject({ source: "ai", failure_reason: null, model: "sonnet" });

  // 숫자 표 = 저장된 스냅샷
  const shown = { sales: await page.getByTestId("ai-pnl-sales").innerText(), cost: await page.getByTestId("ai-pnl-cost").innerText(), gross: await page.getByTestId("ai-pnl-gross").innerText(), other: await page.getByTestId("ai-pnl-other").innerText(), operating: await page.getByTestId("ai-pnl-operating").innerText(), receivable: await page.getByTestId("ai-receivable").locator("p").nth(1).innerText(), payable: await page.getByTestId("ai-payable").locator("p").nth(1).innerText() };
  const wonText = (value: string) => `${Math.round(Number(value)).toLocaleString("ko-KR")}원`;
  expect(shown.sales).toBe(wonText(first.snapshot.monthPnl.sales));
  expect(shown.operating).toBe(wonText(first.snapshot.monthPnl.operatingProfit));
  expect(shown.receivable).toBe(wonText(first.snapshot.status.finance.receivable));
  await expect(page.getByTestId("ai-period-sales")).toContainText(shown.sales);
  await expectNoHorizontalOverflow(page);

  // 숫자 표 = 보고 화면의 월 손익·거래처 잔액(같은 조회 함수)
  await page.goto("/reports?tab=pnl&month=2026-12");
  await expect(page.getByTestId("pnl-sales")).toHaveText(shown.sales);
  await expect(page.getByTestId("pnl-cost")).toHaveText(shown.cost);
  await expect(page.getByTestId("pnl-gross")).toHaveText(shown.gross);
  await expect(page.getByTestId("pnl-other")).toHaveText(shown.other);
  await expect(page.getByTestId("pnl-operating")).toHaveText(shown.operating);
  await page.goto("/finance?tab=balance");
  expect(`${await page.getByTestId("balance-receivable-total").innerText()}원`).toBe(shown.receivable);
  expect(`${await page.getByTestId("balance-payable-total").innerText()}원`).toBe(shown.payable);

  // ── 호출 실패 → 템플릿 보고 + 사유. 같은 행을 갱신한다 ──
  await setFakeFail("구독 한도 초과(E2E)");
  await page.goto("/reports?tab=ai&kind=monthly&date=2026-12-15");
  await expect(page.getByTestId("ai-narrative")).toContainText(FAKE);
  await page.getByTestId("ai-generate").click();
  const fallback = page.getByTestId("ai-fallback");
  await expect(fallback).toContainText("AI 호출에 실패해 기본 양식으로 만들었습니다.");
  await expect(page.getByTestId("ai-failure-reason")).toHaveText("사유: 모의 실패: 구독 한도 초과(E2E)");
  await expect(page.getByTestId("ai-source")).toHaveText("기본 양식");
  await expect(page.getByTestId("ai-narrative")).toContainText("[기본 양식] 월 보고 · 2026년 12월");
  await expect(page.getByTestId("ai-narrative")).not.toContainText(FAKE);
  // 숫자 표는 그대로 나온다
  await expect(page.getByTestId("ai-pnl-sales")).toHaveText(shown.sales);
  const afterFail = await reportRows("monthly", "2026-12-01");
  expect(afterFail).toHaveLength(1);
  expect(afterFail[0]).toMatchObject({ id: first.id, source: "template", failure_reason: "모의 실패: 구독 한도 초과(E2E)" });

  // ── 다시 생성(성공) → 같은 행이 AI 작성으로 돌아온다 ──
  await setFakeFail(null);
  await page.getByTestId("ai-generate").click();
  await expect(page.getByTestId("ai-source")).toHaveText("AI 작성");
  await expect(page.getByTestId("ai-fallback")).toHaveCount(0);
  const afterRetry = await reportRows("monthly", "2026-12-01");
  expect(afterRetry).toHaveLength(1);
  expect(afterRetry[0]).toMatchObject({ id: first.id, source: "ai", failure_reason: null });

  // ── 종류·날짜 선택: 주 보고는 그 주(월~일), 아직 오지 않은 기간은 만들 수 없다 ──
  const form = page.getByTestId("ai-period-form");
  await form.getByLabel("보고 종류").selectOption("weekly");
  await form.getByLabel("기준 날짜").fill("2026-12-01");
  await form.getByRole("button", { name: "조회" }).click();
  await expect(page.getByTestId("ai-report-title")).toHaveText("주 보고 · 2026-11-30 ~ 2026-12-06");
  await page.getByTestId("ai-generate").click();
  await expect(page.getByTestId("ai-narrative")).toContainText(FAKE);
  expect(await reportRows("weekly", "2026-11-30")).toHaveLength(1);
  await page.goto("/reports?tab=ai&kind=daily&date=2026-12-02");
  await expect(page.getByText("아직 시작하지 않은 기간입니다")).toBeVisible();
  await expect(page.getByTestId("ai-generate")).toHaveCount(0);
});

test("현황판 AI 요약: 버튼으로만 만들고, 화면을 다시 그려도 모델을 부르지 않는다", async ({ page }) => {
  await e2eQuery("delete from ai_report where kind = 'dashboard'");
  await login(page, "ceo");
  await page.goto("/dashboard");
  const panel = page.getByTestId("panel-ai-summary");
  await expect(panel.getByTestId("ai-summary-empty")).toBeVisible();
  // 화면을 여는 것만으로는 아무것도 만들지 않는다
  await page.reload();
  expect(await reportRows("dashboard", "2026-12-01")).toHaveLength(0);

  await panel.getByTestId("ai-summary-generate").click();
  await expect(panel.getByTestId("ai-narrative")).toContainText(FAKE);
  await expect(panel.getByTestId("ai-source")).toHaveText("AI 작성");
  await expect(panel.getByTestId("ai-summary-generate")).toHaveText("오늘 요약 다시 만들기");
  const audits = await auditCount();
  await page.reload();
  await page.reload();
  await expect(panel.getByTestId("ai-narrative")).toContainText(FAKE);
  expect(await auditCount()).toBe(audits);
  expect(await reportRows("dashboard", "2026-12-01")).toHaveLength(1);
  await expectNoHorizontalOverflow(page);

  // 오늘 요약이 없으면 지난 요약이 날짜와 함께 보인다(자동으로 다시 쓰지 않는다). 시계를 옮기지 않고 저장된 날짜를 하루 앞으로 당겨 본다.
  await e2eQuery("update ai_report set period_start = '2026-11-30' where kind = 'dashboard' and period_start = '2026-12-01'");
  await page.reload();
  await expect(panel.getByTestId("ai-summary-stale")).toContainText("2026-11-30");
  await expect(panel.getByTestId("ai-narrative")).toContainText(FAKE);
  await expect(panel.getByTestId("ai-summary-generate")).toHaveText("오늘 요약 만들기");
  expect(await reportRows("dashboard", "2026-12-01")).toHaveLength(0);
});

test("질의응답: 답은 모의 어댑터, 실패하면 '지금은 답할 수 없습니다'와 사유. 숫자 표는 그대로 있고 대화는 저장하지 않는다", async ({ page }) => {
  await login(page, "ceo");
  const before = await auditCount();
  await page.goto("/reports?tab=ask");
  await expect(page.getByTestId("ai-pnl-sales")).toBeVisible();
  await expect(page.getByTestId("ai-receivable")).toBeVisible();
  await expect(page.getByTestId("chat-send")).toBeDisabled();

  await page.getByTestId("chat-input").fill("이번 달 영업이익과 미수금은 어떤가요?");
  await page.getByTestId("chat-send").click();
  const turns = page.getByTestId("chat-turn");
  await expect(turns).toHaveCount(1);
  await expect(turns.nth(0).getByTestId("chat-question")).toHaveText("이번 달 영업이익과 미수금은 어떤가요?");
  await expect(turns.nth(0).getByTestId("chat-answer")).toContainText(FAKE);
  await expect(page.getByTestId("chat-input")).toHaveValue("");

  await page.getByTestId("chat-input").fill("재고 위험을 알려 주세요 [[AI_FAKE_FAIL]]");
  await page.getByTestId("chat-send").click();
  await expect(turns).toHaveCount(2);
  await expect(turns.nth(1).getByTestId("chat-error")).toContainText("지금은 답할 수 없습니다.");
  await expect(turns.nth(1).getByTestId("chat-error")).toContainText("사유: 모의 실패");
  await expect(page.getByTestId("ai-pnl-sales")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // 핸들러: JSON 응답, 본문 오류는 400, 긴 질문은 거부
  const ok = await page.request.post("/api/ai/chat", { data: { question: "매출은?" } });
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toMatchObject({ ok: true, source: "ai" });
  const failed = await page.request.post("/api/ai/chat", { data: { question: "[[AI_FAKE_FAIL]]" } });
  expect(failed.status()).toBe(200);
  expect(await failed.json()).toMatchObject({ ok: false, answer: "지금은 답할 수 없습니다.", source: "none" });
  expect((await page.request.post("/api/ai/chat", { data: { question: "가".repeat(501) } })).status()).toBe(400);
  expect((await page.request.post("/api/ai/chat", { data: "not json", headers: { "Content-Type": "text/plain" } })).status()).toBe(400);
  expect((await page.request.get("/api/ai/chat")).status()).toBe(405);
  // 아무것도 저장하지 않았다
  expect(await auditCount()).toBe(before);
});

test("권한: 금액을 보지 못하는 사람(생산 부서장)은 AI 보고·질의응답·AI 요약 어디에도 닿지 못한다", async ({ page }) => {
  await login(page, "ceo");
  await page.goto("/reports?tab=ai&kind=daily&date=2026-12-01");
  if ((await page.getByTestId("ai-narrative").count()) === 0) await page.getByTestId("ai-generate").click();
  await expect(page.getByTestId("ai-narrative")).toBeVisible();

  await logout(page);
  await login(page, "productionManager");
  for (const url of ["/reports?tab=ai&kind=daily&date=2026-12-01", "/reports?tab=ask"]) {
    await page.goto(url);
    await expect(page.getByTestId("forbidden")).toBeVisible();
    await expect(page.getByTestId("ai-narrative")).toHaveCount(0);
    await expect(page.getByTestId("ai-tables")).toHaveCount(0);
  }
  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: "현황판" })).toBeVisible();
  await expect(page.getByTestId("panel-ai-summary")).toHaveCount(0);
  const denied = await page.request.post("/api/ai/chat", { data: { question: "이번 달 매출은?" } });
  expect(denied.status()).toBe(403);
  expect(JSON.stringify(await denied.json())).not.toContain("answer");

  // 영업 직원은 볼 수 있다(report.view + view_amount)
  await logout(page);
  await login(page, "salesStaff");
  await page.goto("/reports?tab=ai&kind=daily&date=2026-12-01");
  await expect(page.getByTestId("ai-narrative")).toBeVisible();
  await page.goto("/dashboard");
  await expect(page.getByTestId("panel-ai-summary")).toBeVisible();
});
