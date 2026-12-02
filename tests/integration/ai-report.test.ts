import { spawn } from "node:child_process";
import { and, asc, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aiReport, appSetting, auditLog } from "@/db/schema";
import { AI_FAKE_FAIL_MARKER, AI_FAKE_FAIL_SETTING, AI_FAKE_PREFIX, DEFAULT_AI_MODEL } from "@/lib/ai";
import type { AuthUser } from "@/lib/authz";
import { setTestClock } from "@/lib/clock";
import { setSetting } from "@/lib/settings";
import { canUseAi } from "@/modules/ai/access";
import { CHAT_BUSY_MESSAGE, REPORT_IN_PROGRESS_MESSAGE } from "@/modules/ai/labels";
import { reportPeriod } from "@/modules/ai/period";
import { getLatestDashboardSummary, getReport } from "@/modules/ai/queries";
import { answerQuestion, generateReport, saveReport } from "@/modules/ai/service";
import { buildReportSnapshot, readSnapshot, type ReportSnapshot } from "@/modules/ai/snapshot";
import { TEMPLATE_PREFIX, templateNarrative } from "@/modules/ai/template";
import { listCertificationsNeedingAttention } from "@/modules/company/queries";
import { getTaskProgress, listVacantPositions } from "@/modules/dashboard/queries";
import { countUnpricedReceipts, getFinanceSummary } from "@/modules/finance/queries";
import { listBelowSafetyStock, listScrapDue } from "@/modules/inventory/queries";
import { getOrderSummary } from "@/modules/orders/queries";
import { getProductionSummary } from "@/modules/production/plan-queries";
import { countOpenNonconformances } from "@/modules/production/result-queries";
import { getCashFlow, getItemProfitability, getMonthlyPnl, getPartnerProfitability, getProductionCosts, getSalesByPeriod } from "@/modules/reports/queries";
import { savePeriodCost } from "@/modules/reports/service";
import { getShippingSummary } from "@/modules/shipping/ship-queries";
import { resetAndSeed, testDb } from "../helpers/db";
import { FLOW_D9 as D9, FLOW_NOW9 as NOW9, FLOW_TODAY as TODAY, createFlow, type Flow } from "./flow-fixture";

// 이 파일의 어떤 길도 실제 CLI 를 띄우지 않는다(vitest 의 기본 모드는 fake). 띄우려 하면 바로 드러나게 spawn 을 감시한다.
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: vi.fn(() => {
    throw new Error("테스트에서 실제 AI 실행 파일을 띄우려 했습니다.");
  }),
}));

/**
 * M12 AI 보고: 스냅샷 = 화면 조회 함수의 값, docs/plan.md 5절 11번 수치, fake 성공·실패(템플릿), 다시 생성 = 같은 행 갱신,
 * 권한 없는 조회는 null, 동시 생성은 행 1개, 질의응답.
 */
const AMOUNT = { includeAmount: true };
const ALLOWED = { includeAmount: true };
const DENIED = { includeAmount: false };
const DEC = "2026-12-01";
const RANGE = { from: TODAY, to: D9 };

const CEO: AuthUser = { id: 1, role: "ceo", isAdmin: false, departmentFunction: null };
const SALES_STAFF: AuthUser = { id: 2, role: "staff", isAdmin: false, departmentFunction: "sales" };
const ADMIN_STAFF: AuthUser = { id: 6, role: "staff", isAdmin: false, departmentFunction: "admin" };
const PRODUCTION_MANAGER: AuthUser = { id: 3, role: "manager", isAdmin: false, departmentFunction: "production" };
const LOGISTICS_STAFF: AuthUser = { id: 4, role: "staff", isAdmin: false, departmentFunction: "logistics" };
const FLOOR: AuthUser = { id: 5, role: "floor", isAdmin: false, departmentFunction: null };

const rows = () => testDb().select().from(aiReport).orderBy(asc(aiReport.id));
const audits = () => testDb().select().from(auditLog).where(eq(auditLog.entityTable, "ai_report")).orderBy(asc(auditLog.id));
const setFakeFail = (reason: string | null) => (reason === null ? testDb().delete(appSetting).where(eq(appSetting.key, AI_FAKE_FAIL_SETTING)) : setSetting(testDb(), AI_FAKE_FAIL_SETTING, reason));

describe("AI 보고(M12)", () => {
  let flow: Flow;

  beforeEach(async () => {
    setTestClock("2026-12-09T09:00:00+09:00");
    await resetAndSeed();
    flow = await createFlow();
  });
  afterEach(() => {
    delete process.env.AI_MODE;
    expect(vi.mocked(spawn)).not.toHaveBeenCalled();
  });

  /** 5절 1~10번(reports.test.ts 와 같은 순서): 발주 320 → 생산 196 → 출고 200(12-01)·116(12-09) → 구매 A 500kg 입고 → 입금 6,600,000 → 기타비용 1,000,000 */
  async function fullFlow() {
    const o = await flow.order("320");
    await flow.produce();
    await flow.ship(o.id, o.lines[0].id, "200");
    await flow.ship(o.id, o.lines[0].id, "116", D9);
    const po = await flow.purchaseOrder([{ itemId: flow.items["RM-001"], qty: "500", unitPrice: "4000" }]);
    const [line] = (await flow.db.execute(sql`select id from purchase_order_line where purchase_order_id = ${po.id}`)).rows as { id: number }[];
    await flow.receive([{ itemId: flow.items["RM-001"], warehouseId: flow.warehouses["WH-C"], qty: "500", manufacturedOn: "2026-12-07", purchaseOrderLineId: line.id }], { day: D9 });
    await flow.pay("in", "C001", "6600000", D9);
    await flow.tx((t) => savePeriodCost(t, { actor: flow.admin, input: { month: DEC, label: "[테스트] 기타비용", amount: "1000000", note: null }, now: NOW9 }));
  }

  const generate = (kind: "daily" | "weekly" | "monthly" | "dashboard", date = D9) => generateReport({ actor: flow.ceo, kind, date, today: D9, now: NOW9 }, testDb());

  it("스냅샷의 숫자는 화면이 쓰는 조회 함수의 값 그대로다", async () => {
    await fullFlow();
    const snapshot = await buildReportSnapshot(reportPeriod("monthly", D9)!, D9, testDb());

    expect(snapshot).toMatchObject({ version: 1, kind: "monthly", periodStart: DEC, range: RANGE, asOf: D9, generatedOn: D9 });
    // 기간 실적 = /reports 의 탭들
    const items = (await getItemProfitability(RANGE, AMOUNT))!;
    const partners = (await getPartnerProfitability(RANGE, AMOUNT))!;
    const costs = (await getProductionCosts(RANGE, AMOUNT))!;
    const cash = (await getCashFlow(RANGE, AMOUNT))!;
    expect(snapshot.period.profit).toEqual(items.total);
    expect(snapshot.period.profit).toEqual(partners.total);
    expect(snapshot.period.items).toEqual(items.rows);
    expect(snapshot.period.partners).toEqual(partners.rows);
    expect(snapshot.period.orderAmount).toBe((await getSalesByPeriod(RANGE, AMOUNT))!.orders);
    expect(snapshot.period.cash).toEqual({ inAmount: cash.inAmount, outAmount: cash.outAmount, net: cash.net });
    expect(snapshot.period.production).toMatchObject({ count: costs.rows.length, materialCost: costs.materialCost, laborCost: costs.laborCost, totalCost: costs.totalCost, uncostedCount: costs.uncostedCount });
    expect(snapshot.period.production.rows.map((r) => [r.woNo, r.unitCost, r.totalCost])).toEqual(costs.rows.map((r) => [r.woNo, r.unitCost, r.totalCost]));
    // 월 손익 = /reports 월 손익, 현황판 손익·추이 패널
    expect(snapshot.monthPnl).toEqual(await getMonthlyPnl(DEC, D9, AMOUNT));
    // 현재 현황 = 현황판 패널·"주의 필요"가 쓰는 조회
    const finance = (await getFinanceSummary(D9, AMOUNT))!;
    const orders = await getOrderSummary(D9, { includeAmount: true, includeLeads: false });
    const production = await getProductionSummary(D9);
    const belowSafety = await listBelowSafetyStock(D9);
    expect(snapshot.status.finance).toEqual({ salesToday: finance.salesToday, salesMonth: finance.salesMonth, salesMonthCount: finance.salesMonthCount, receivable: finance.receivable, payable: finance.payable });
    expect(snapshot.status.orders).toEqual({ today: orders.today, month: orders.month, delayed: orders.attention.delayed, unshipped: orders.attention.unshipped, dueSoon: orders.attention.dueSoon });
    expect(snapshot.status.shipping).toEqual(await getShippingSummary(D9));
    expect(snapshot.status.production).toMatchObject({ todayWorkOrders: production.today.workOrders, weekWorkOrders: production.week.workOrders, overScheduledItems: production.overScheduledItems, overdueWorkOrders: production.overdueWorkOrders });
    expect(snapshot.status.production.topRequired.map((r) => [r.itemCode, r.required])).toEqual(production.topRequired.map((r) => [r.itemCode, r.required]));
    expect(snapshot.status.stock).toEqual({ belowSafety, belowSafetyCount: belowSafety.length, scrapDueCount: (await listScrapDue(D9)).length });
    expect(snapshot.status.tasks).toEqual((await getTaskProgress(D9, { kind: "all" })).totals);
    expect(snapshot.status.unpricedReceipts).toBe(await countUnpricedReceipts());
    expect(snapshot.status.openNonconformances).toBe(await countOpenNonconformances());
    expect(snapshot.status.vacantPositions).toBe((await listVacantPositions(D9, { kind: "all" })).length);
    expect(snapshot.status.certificationsExpiring).toBe((await listCertificationsNeedingAttention(D9)).length);
    // 월 보고에서는 기간 매출과 월 손익의 매출이 같은 숫자다(매출 머리 합 = 줄 합)
    expect(snapshot.period.profit.sales).toBe(snapshot.monthPnl.sales);
    expect(snapshot.status.finance.salesMonth).toBe(snapshot.monthPnl.sales);
  });

  it("docs/plan.md 5절 11번: 저장된 보고의 스냅샷이 매출 9,480,000 · 매출원가 3,100,000 · 매출총이익 6,380,000(67.3%) · 영업이익 5,380,000 이다", async () => {
    await fullFlow();
    const result = await generate("monthly");
    expect(result).toMatchObject({ created: true, kind: "monthly", periodStart: DEC, source: "ai", failureReason: null });

    const stored = (await getReport("monthly", DEC, ALLOWED))!;
    const snapshot = stored.snapshot!;
    expect(snapshot.monthPnl).toMatchObject({ month: DEC, range: RANGE, sales: "9480000.00", cost: "3100000.00", grossProfit: "6380000.00", grossPct: "67.3", otherCost: "1000000.00", operatingProfit: "5380000.00", operatingPct: "56.8", hasUncosted: false });
    expect(snapshot.period.profit).toEqual({ sales: "9480000.00", cost: "3100000.00", profit: "6380000.00", marginPct: "67.3", hasUncosted: false });
    expect(snapshot.period.items).toEqual([{ itemId: flow.items["FG-001"], itemCode: "FG-001", itemName: "[샘플] 제품 1", unit: "박스", qty: "316.000", sales: "9480000.00", cost: "3100000.00", profit: "6380000.00", marginPct: "67.3", hasUncosted: false }]);
    expect(snapshot.period.cash).toEqual({ inAmount: "6600000.00", outAmount: "0.00", net: "6600000.00" });
    expect(snapshot.period.production).toMatchObject({ count: 1, totalCost: "1960000.00" });
    expect(snapshot.period.production.rows[0]).toMatchObject({ goodQty: "196.000", achievementPct: "98.0", unitCost: "10000.00" });
    expect(snapshot.status.finance).toMatchObject({ salesMonth: "9480000.00", receivable: "3828000.00", payable: "2200000.00" });
    expect(snapshot.status.orders.delayed).toEqual({ orders: 1, lines: 1 });
    // 저장된 jsonb 는 만든 스냅샷과 같다(표는 이 값에서만 그린다)
    const [row] = await rows();
    expect(readSnapshot(row.snapshot)).toEqual(await buildReportSnapshot(reportPeriod("monthly", D9)!, D9, testDb()));
    // 템플릿 문장도 같은 숫자를 쓴다
    const text = templateNarrative(snapshot);
    for (const figure of ["9,480,000원", "3,100,000원", "6,380,000원", "67.3%", "5,380,000원", "3,828,000원", "2,200,000원"]) expect(text).toContain(figure);
  });

  it("fake 성공 → source = ai, 모델·생성자·생성 시각이 저장되고 감사 기록이 남는다", async () => {
    const result = await generate("daily");
    expect(result).toMatchObject({ created: true, kind: "daily", periodStart: D9, source: "ai", failureReason: null });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ kind: "daily", periodStart: D9, source: "ai", failureReason: null, model: DEFAULT_AI_MODEL, generatedBy: flow.ceo.id });
    expect(all[0].generatedAt.toISOString()).toBe(NOW9.toISOString());
    expect(all[0].narrative.startsWith(AI_FAKE_PREFIX)).toBe(true);
    const log = await audits();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: "create", entityId: String(all[0].id), userId: flow.ceo.id });
    const stored = (await getReport("daily", D9, ALLOWED))!;
    expect(stored).toMatchObject({ id: all[0].id, source: "ai", narrative: all[0].narrative });
    expect(stored.snapshot).toMatchObject({ kind: "daily", range: { from: D9, to: D9 } });
  });

  it("fake 실패 → 템플릿 보고가 source = template 과 실패 사유와 함께 저장된다", async () => {
    await fullFlow();
    await setFakeFail("구독 한도 초과(시험)");
    const result = await generate("monthly");
    expect(result).toMatchObject({ created: true, source: "template", failureReason: "모의 실패: 구독 한도 초과(시험)" });
    const [row] = await rows();
    expect(row).toMatchObject({ source: "template", failureReason: "모의 실패: 구독 한도 초과(시험)" });
    expect(row.narrative.startsWith(TEMPLATE_PREFIX)).toBe(true);
    expect(row.narrative).not.toContain(AI_FAKE_PREFIX);
    expect(row.narrative).toBe(templateNarrative(readSnapshot(row.snapshot)!));
    expect(row.narrative).toContain("영업이익 5,380,000원");
  });

  it("AI_MODE=off 나 잘못된 값이어도 던지지 않고 템플릿 보고를 사유와 함께 저장한다", async () => {
    process.env.AI_MODE = "off";
    expect(await generate("daily")).toMatchObject({ source: "template", failureReason: "AI 기능이 꺼져 있습니다(AI_MODE=off)." });
    process.env.AI_MODE = "claude";
    const result = await generate("weekly");
    expect(result.source).toBe("template");
    expect(result.failureReason).toContain("AI_MODE");
    expect((await rows()).map((r) => [r.kind, r.source])).toEqual([["daily", "template"], ["weekly", "template"]]);
  });

  it("다시 생성하면 같은 행을 갱신한다(template → ai 는 실패 사유를 지운다). 이력은 감사 기록에 남는다", async () => {
    await setFakeFail("로그인 없음(시험)");
    const first = await generate("monthly");
    await setFakeFail(null);
    const later = new Date("2026-12-09T10:00:00+09:00");
    const second = await generateReport({ actor: flow.admin, kind: "monthly", date: "2026-12-25", today: D9, now: later }, testDb());
    expect(second).toMatchObject({ id: first.id, created: false, periodStart: DEC, source: "ai", failureReason: null });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: first.id, source: "ai", failureReason: null, model: DEFAULT_AI_MODEL, generatedBy: flow.admin.id });
    expect(all[0].generatedAt.toISOString()).toBe(later.toISOString());
    const log = await audits();
    expect(log.map((l) => l.action)).toEqual(["create", "update"]);
    expect(log[1].before).toMatchObject({ source: "template", failureReason: "모의 실패: 로그인 없음(시험)" });
    expect(log[1].after).toMatchObject({ source: "ai", failureReason: null });
    // ai → template 으로 다시 바뀌어도 같은 행이다
    await setFakeFail("다시 실패(시험)");
    expect(await generate("monthly")).toMatchObject({ id: first.id, created: false, source: "template" });
    expect(await rows()).toHaveLength(1);
  });

  it("기간: 주 보고는 그 주 월요일, 월 보고는 그 달 1일로 저장되고 아직 오지 않은 기간·오늘이 아닌 현황판 요약은 거부한다", async () => {
    expect(await generate("weekly", "2026-12-09")).toMatchObject({ periodStart: "2026-12-07" });
    expect(await generate("weekly", "2026-12-06")).toMatchObject({ periodStart: "2026-11-30" });
    expect(await generate("monthly", "2026-11-17")).toMatchObject({ periodStart: "2026-11-01" });
    // 이번 주는 오늘까지만, 지난 달은 말일까지 센다
    expect((await getReport("weekly", "2026-12-07", ALLOWED))!.snapshot).toMatchObject({ range: { from: "2026-12-07", to: D9 }, asOf: D9, generatedOn: D9 });
    expect((await getReport("monthly", "2026-11-01", ALLOWED))!.snapshot).toMatchObject({ range: { from: "2026-11-01", to: "2026-11-30" }, asOf: "2026-11-30", generatedOn: D9, monthPnl: { month: "2026-11-01" } });
    await expect(generate("daily", "2026-12-10")).rejects.toThrow("아직 시작하지 않은 기간");
    await expect(generate("weekly", "2026-12-14")).rejects.toThrow("아직 시작하지 않은 기간");
    await expect(generate("monthly", "2027-01-01")).rejects.toThrow("아직 시작하지 않은 기간");
    await expect(generate("dashboard", "2026-12-08")).rejects.toThrow("오늘 기준으로만");
    await expect(generate("daily", "2026-13-01")).rejects.toThrow("날짜를 선택");
    expect(await rows()).toHaveLength(3);
  });

  it("권한: report.view + view_amount 가 없으면 저장된 보고를 읽는 조회가 null 을 돌려준다", async () => {
    await generate("monthly");
    await generate("dashboard");
    expect(await getReport("monthly", DEC, DENIED)).toBeNull();
    expect(await getLatestDashboardSummary(D9, DENIED)).toBeNull();
    expect(await getReport("monthly", DEC, ALLOWED)).not.toBeNull();
    expect(await getLatestDashboardSummary(D9, ALLOWED)).not.toBeNull();
    expect([CEO, SALES_STAFF, ADMIN_STAFF].map(canUseAi)).toEqual([true, true, true]);
    expect([PRODUCTION_MANAGER, LOGISTICS_STAFF, FLOOR, null].map(canUseAi)).toEqual([false, false, false, false]);
    for (const user of [PRODUCTION_MANAGER, LOGISTICS_STAFF, FLOOR]) {
      expect(await getReport("monthly", DEC, { includeAmount: canUseAi(user) })).toBeNull();
      expect(await getLatestDashboardSummary(D9, { includeAmount: canUseAi(user) })).toBeNull();
    }
  });

  it("현황판 요약: 기준일 이하에서 가장 최근 것을 읽는다", async () => {
    expect(await getLatestDashboardSummary(D9, ALLOWED)).toBeNull();
    await generateReport({ actor: flow.ceo, kind: "dashboard", date: "2026-12-08", today: "2026-12-08", now: new Date("2026-12-08T09:00:00+09:00") }, testDb());
    await generate("dashboard");
    expect((await getLatestDashboardSummary(D9, ALLOWED))!.periodStart).toBe(D9);
    expect((await getLatestDashboardSummary("2026-12-08", ALLOWED))!.periodStart).toBe("2026-12-08");
    expect(await getLatestDashboardSummary("2026-12-07", ALLOWED)).toBeNull();
    expect((await getLatestDashboardSummary("2026-12-20", ALLOWED))!).toMatchObject({ periodStart: D9, source: "ai" });
  });

  it("같은 (종류, 기간)의 동시 생성 2건 → 한 건은 '만드는 중'으로 거부되고 행은 1개다", async () => {
    const settled = await Promise.allSettled([generate("monthly"), generate("monthly")]);
    expect(settled.map((s) => s.status).sort()).toEqual(["fulfilled", "rejected"]);
    const rejected = settled.find((s) => s.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason.message).toBe(REPORT_IN_PROGRESS_MESSAGE);
    expect(await rows()).toHaveLength(1);
    // 끝난 뒤에는 다시 만들 수 있다(진행 중 표시가 남지 않는다). 실패로 끝나도 마찬가지다
    expect(await generate("monthly")).toMatchObject({ created: false });
    await expect(generate("daily", "bad")).rejects.toThrow();
    // 다른 (종류, 기간)은 서로 막지 않는다
    const others = await Promise.all([generate("daily"), generate("weekly"), generate("dashboard")]);
    expect(others.map((o) => o.created)).toEqual([true, true, true]);
    expect(await rows()).toHaveLength(4);
  });

  it("프로세스 밖에서 겹친 저장(진행 중 표시를 거치지 않음)도 잠금과 유니크 키로 행 1개가 된다", async () => {
    const snapshot: ReportSnapshot = await buildReportSnapshot(reportPeriod("daily", D9)!, D9, testDb());
    const save = (narrative: string, actor: { id: number }) => testDb().transaction((tx) => saveReport(tx, { actor, kind: "daily", periodStart: D9, snapshot, narrative, source: "ai", failureReason: null, model: "sonnet", now: NOW9 }));
    const results = await Promise.all([save("첫째", flow.ceo), save("둘째", flow.admin), save("셋째", flow.sales)]);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await rows()).toHaveLength(1);
    expect((await audits()).map((l) => l.action).sort()).toEqual(["create", "update", "update"]);
    // 빈 서술은 저장하지 않는다
    await expect(save("   ", flow.ceo)).rejects.toThrow("비어 있습니다");
    // template 인데 사유가 비면 DB 제약에 걸리지 않게 채운다
    await testDb().transaction((tx) => saveReport(tx, { actor: flow.ceo, kind: "daily", periodStart: D9, snapshot, narrative: "기본", source: "template", failureReason: "  ", model: null, now: NOW9 }));
    expect((await rows())[0]).toMatchObject({ source: "template", failureReason: "사유 없음", model: null });
  });

  it("질의응답: 단일 호출로 답하고 저장하지 않는다. 실패하면 사유와 스냅샷을 돌려준다", async () => {
    await fullFlow();
    const ok = await answerQuestion({ userId: flow.ceo.id, question: "  이번 달 영업이익은?  ", history: [{ question: "미수금은?", answer: "3,828,000원입니다." }], today: D9 }, testDb());
    expect(ok.ok).toBe(true);
    if (!ok.ok) throw new Error("unreachable");
    expect(ok.answer.startsWith(AI_FAKE_PREFIX)).toBe(true);
    expect(ok.snapshot).toMatchObject({ kind: "dashboard", periodStart: D9, monthPnl: { operatingProfit: "5380000.00" } });
    // 같은 질문·같은 데이터면 fake 응답이 같다(결정적)
    const again = await answerQuestion({ userId: flow.ceo.id, question: "이번 달 영업이익은?", history: [{ question: "미수금은?", answer: "3,828,000원입니다." }], today: D9 }, testDb());
    expect(again).toMatchObject({ ok: true, answer: ok.answer });

    const failed = await answerQuestion({ userId: flow.ceo.id, question: `재고 위험은? ${AI_FAKE_FAIL_MARKER}`, today: D9 }, testDb());
    expect(failed).toMatchObject({ ok: false, reason: "모의 실패: 실패 표식" });
    expect(failed.snapshot).toMatchObject({ status: { finance: { receivable: "3828000.00" } } });
    await setFakeFail("한도(시험)");
    expect(await answerQuestion({ userId: flow.ceo.id, question: "매출은?", today: D9 }, testDb())).toMatchObject({ ok: false, reason: "모의 실패: 한도(시험)" });
    await setFakeFail(null);

    expect(await answerQuestion({ userId: flow.ceo.id, question: "   ", today: D9 }, testDb())).toEqual({ ok: false, reason: "질문을 입력해 주세요.", snapshot: null });
    // 한 사람의 질문은 한 번에 하나
    const [a, b] = await Promise.all([answerQuestion({ userId: flow.ceo.id, question: "첫째", today: D9 }, testDb()), answerQuestion({ userId: flow.ceo.id, question: "둘째", today: D9 }, testDb())]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect([a, b].find((r) => !r.ok)).toMatchObject({ reason: CHAT_BUSY_MESSAGE });
    // 다른 사람은 막지 않는다
    const [c, d] = await Promise.all([answerQuestion({ userId: flow.ceo.id, question: "셋째", today: D9 }, testDb()), answerQuestion({ userId: flow.admin.id, question: "넷째", today: D9 }, testDb())]);
    expect([c.ok, d.ok]).toEqual([true, true]);

    expect(await rows()).toHaveLength(0);
    expect(await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "ai_report")))).toHaveLength(0);
  });
});
