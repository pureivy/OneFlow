import { and, asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auditLog, item, lot, partner, periodCostInput, salesInvoice, salesReturnLine, stockLedger, workOrder } from "@/db/schema";
import type { AuthUser } from "@/lib/authz";
import { setTestClock } from "@/lib/clock";
import { CSV_BOM, parseCsv } from "@/lib/csv";
import { dec, toAmount, toQty } from "@/lib/decimal";
import { getFinanceSummary, getPartnerBalances } from "@/modules/finance/queries";
import { setPurchaseReceiptPrice } from "@/modules/inventory/operations";
import { getStockOverview } from "@/modules/inventory/queries";
import { IMPORT_KINDS, importTemplateCsv } from "@/modules/master/import-format";
import { importCsv } from "@/modules/master/import-service";
import { getOrderSummary } from "@/modules/orders/queries";
import { EXPORT_DATASETS, canExport, runExport } from "@/modules/reports/export";
import { getCashFlow, getItemProfitability, getMonthlyPnl, getPartnerProfitability, getPnlTrend, getProductionCosts, getSalesByPeriod, getSalesTrend } from "@/modules/reports/queries";
import { deletePeriodCost, savePeriodCost } from "@/modules/reports/service";
import { createReturn, inspectReturn, receiveReturn } from "@/modules/shipping/service";
import { resetAndSeed, testDb } from "../helpers/db";
import { holdLock, waitForLockWaiters } from "../helpers/locks";
import { FLOW_D9 as D9, FLOW_NOW as NOW, FLOW_NOW9 as NOW9, FLOW_TODAY as TODAY, createFlow, type Flow } from "./flow-fixture";

/**
 * M11 보고: 생산원가·수익성·월 손익·자금 현황·추이, 내보내기(CSV), 가져오기.
 * docs/plan.md 5절의 수치를 service 수준으로 만들어 그대로 검산한다(기본 시드 = 5절 시작 상태, 기준일 2026-12-01).
 */
const AMOUNT = { includeAmount: true };
const HIDDEN = { includeAmount: false };
const DEC = "2026-12-01";
const RANGE = { from: TODAY, to: D9 };

const CEO: AuthUser = { id: 1, role: "ceo", isAdmin: false, departmentFunction: null };
const SALES_STAFF: AuthUser = { id: 2, role: "staff", isAdmin: false, departmentFunction: "sales" };
const PRODUCTION_MANAGER: AuthUser = { id: 3, role: "manager", isAdmin: false, departmentFunction: "production" };
const LOGISTICS_STAFF: AuthUser = { id: 4, role: "staff", isAdmin: false, departmentFunction: "logistics" };
const FLOOR: AuthUser = { id: 5, role: "floor", isAdmin: false, departmentFunction: null };

/** CSV 글 → { 머리글, 행(머리글 이름 → 값) } */
function readCsv(csv: string) {
  const table = parseCsv(csv)!;
  const [header, ...body] = table;
  return { header, rows: body.map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""]))) };
}
const sumColumn = (rows: Record<string, string>[], column: string) => toAmount(rows.reduce((s, r) => s.plus(r[column] === "" ? "0" : r[column]), dec(0)));

describe("보고(M11)", () => {
  let flow: Flow;

  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetAndSeed();
    flow = await createFlow();
  });

  /** 5절 1~10번: 발주 320 → 생산 196(단위원가 10,000) → 출고 200(12-01)·116(12-09) → 구매 A 500kg 입고 → 입금 6,600,000 → 기타비용 1,000,000 */
  async function fullFlow() {
    const o = await flow.order("320");
    const made = await flow.produce();
    await flow.ship(o.id, o.lines[0].id, "200");
    await flow.ship(o.id, o.lines[0].id, "116", D9);
    const po = await flow.purchaseOrder([{ itemId: flow.items["RM-001"], qty: "500", unitPrice: "4000" }]);
    const [line] = (await flow.db.execute(sql`select id from purchase_order_line where purchase_order_id = ${po.id}`)).rows as { id: number }[];
    await flow.receive([{ itemId: flow.items["RM-001"], warehouseId: flow.warehouses["WH-C"], qty: "500", manufacturedOn: "2026-12-07", purchaseOrderLineId: line.id }], { day: D9 });
    await flow.pay("in", "C001", "6600000", D9);
    await flow.tx((t) => savePeriodCost(t, { actor: flow.admin, input: { month: DEC, label: "[테스트] 기타비용", amount: "1000000", note: null }, now: NOW9 }));
    return { order: o, made };
  }

  it("docs/plan.md 5절 11번: 단위원가 10,000 · 매출 9,480,000 · 매출원가 3,100,000 · 매출총이익 6,380,000(67.3%) · 기타비용 1,000,000 → 영업이익 5,380,000", async () => {
    const { made } = await fullFlow();

    // ── 생산원가: 자재 410×4,000 + 100×1,000 + 200×500 = 1,840,000, 가공비 2명×4시간×15,000 = 120,000 → 1,960,000 ÷ 196 = 10,000 ──
    const costs = (await getProductionCosts(RANGE, AMOUNT))!;
    expect(costs.rows).toEqual([
      { id: made.workOrderId, woNo: made.woNo, itemCode: "FG-001", itemName: "[샘플] 제품 1", unit: "박스", completedOn: TODAY, plannedQty: "200.000", goodQty: "196.000", achievementPct: "98.0", materialCost: "1840000.00", laborMinutes: 480, laborCost: "120000.00", totalCost: "1960000.00", unitCost: "10000.00", hasUncostedMaterial: false },
    ]);
    expect(costs).toMatchObject({ materialCost: "1840000.00", laborCost: "120000.00", totalCost: "1960000.00", uncostedCount: 0 });
    expect(made.lot.unitCost).toBe("10000.00");
    // 기간 밖(완료일 12-01)
    expect((await getProductionCosts({ from: "2026-12-02", to: D9 }, AMOUNT))!.rows).toEqual([]);

    // ── 월 손익 ──
    const pnl = (await getMonthlyPnl(DEC, D9, AMOUNT))!;
    expect(pnl).toMatchObject({
      month: DEC,
      range: { from: DEC, to: D9 },
      sales: "9480000.00",
      cost: "3100000.00",
      grossProfit: "6380000.00",
      grossPct: "67.3",
      otherCost: "1000000.00",
      operatingProfit: "5380000.00",
      operatingPct: "56.8",
      hasUncosted: false,
    });
    expect(pnl.costs.map((c) => [c.label, c.amount])).toEqual([["[테스트] 기타비용", "1000000.00"]]);
    // 이번 달은 기준일까지만 센다: 12-01 기준이면 1차 출고의 매출만(현황판 "이번 달 매출"과 같은 범위). 기타비용은 달 단위라 그대로다.
    expect((await getMonthlyPnl(DEC, TODAY, AMOUNT))!).toMatchObject({ range: { from: DEC, to: TODAY }, sales: "6000000.00", cost: "1940000.00", grossProfit: "4060000.00", operatingProfit: "3060000.00" });
    // 달은 그 달의 어느 날짜로 줘도 같다(현황판은 기준일을 그대로 넘긴다)
    expect(await getMonthlyPnl(D9, D9, AMOUNT)).toEqual(pnl);
    // 최근 6개월: 오래된 달부터, 끝이 이번 달. 앞의 다섯 달은 0
    const trend = (await getPnlTrend(DEC, 6, D9, AMOUNT))!;
    expect(trend.map((m) => m.month)).toEqual(["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(trend[5]).toEqual(pnl);
    expect(trend.slice(0, 5).every((m) => m.sales === "0.00" && m.operatingProfit === "0.00" && m.grossPct === null)).toBe(true);
    // 아직 오지 않은 달
    expect((await getMonthlyPnl("2027-01-01", D9, AMOUNT))!).toMatchObject({ range: null, sales: "0.00", operatingProfit: "0.00" });

    // ── 수익성: 제품별(줄의 합) = 거래처별(머리의 합) = 월 손익 ──
    const byItem = (await getItemProfitability(RANGE, AMOUNT))!;
    expect(byItem.rows).toEqual([{ itemId: flow.items["FG-001"], itemCode: "FG-001", itemName: "[샘플] 제품 1", unit: "박스", qty: "316.000", sales: "9480000.00", cost: "3100000.00", profit: "6380000.00", marginPct: "67.3", hasUncosted: false }]);
    const byPartner = (await getPartnerProfitability(RANGE, AMOUNT))!;
    expect(byPartner.rows).toEqual([{ partnerId: flow.partners["C001"], partnerCode: "C001", partnerName: "[샘플] 거래처 A", saleCount: 2, returnCount: 0, sales: "9480000.00", cost: "3100000.00", profit: "6380000.00", marginPct: "67.3", hasUncosted: false }]);
    expect(byItem.total).toEqual(byPartner.total);
    expect(byItem.total).toMatchObject({ sales: pnl.sales, cost: pnl.cost, profit: pnl.grossProfit, marginPct: pnl.grossPct });
    // 기간으로 자른다: 12-09 하루만
    expect((await getItemProfitability({ from: D9, to: D9 }, AMOUNT))!.total).toMatchObject({ sales: "3480000.00", cost: "1160000.00" });

    // ── 자금 현황: 입금 6,600,000(12-09), 지급 0. 잔액 = 미수금 3,828,000 · 미지급금 2,200,000 ──
    const cash = (await getCashFlow(RANGE, AMOUNT))!;
    expect(cash).toEqual({
      range: RANGE,
      inAmount: "6600000.00",
      outAmount: "0.00",
      net: "6600000.00",
      daily: [{ period: D9, inAmount: "6600000.00", outAmount: "0.00", net: "6600000.00" }],
      monthly: [{ period: DEC, inAmount: "6600000.00", outAmount: "0.00", net: "6600000.00" }],
      receivable: "3828000.00",
      payable: "2200000.00",
    });
    await flow.pay("out", "V001", "200000", D9);
    expect((await getCashFlow(RANGE, AMOUNT))!).toMatchObject({ outAmount: "200000.00", net: "6400000.00", payable: "2000000.00", daily: [{ period: D9, inAmount: "6600000.00", outAmount: "200000.00", net: "6400000.00" }] });
    expect((await getCashFlow({ from: TODAY, to: "2026-12-08" }, AMOUNT))!).toMatchObject({ inAmount: "0.00", daily: [], receivable: "6600000.00", payable: "0.00" });

    // ── 추이(현황판 v4): 매출은 재무 타일, 발주 금액은 발주 타일과 같은 숫자 ──
    const sales = (await getSalesTrend(D9, AMOUNT))!;
    expect(sales.daily).toHaveLength(14);
    expect(sales.daily[0].period).toBe("2026-11-26");
    expect(sales.daily[13]).toEqual({ period: D9, sales: "3480000.00", orders: "0.00" });
    expect(sales.daily.find((d) => d.period === TODAY)).toEqual({ period: TODAY, sales: "6000000.00", orders: "9600000.00" });
    expect(sales.monthly.map((m) => m.period)).toEqual(trend.map((m) => m.month));
    expect(sales.monthly[5]).toEqual({ period: DEC, sales: "9480000.00", orders: "9600000.00" });
    expect(sales.monthly[5].sales).toBe((await getFinanceSummary(D9, AMOUNT))!.salesMonth);
    expect(sales.monthly[5].orders).toBe((await getOrderSummary(D9, { includeAmount: true, includeLeads: false })).month.amountKrw);

    // ── 매출 추이(보고: 기간 선택): 일별 합 = 월별 합 = 합계 = 같은 기간의 수익성 합계 ──
    const byPeriod = (await getSalesByPeriod(RANGE, AMOUNT))!;
    expect(byPeriod).toMatchObject({ range: RANGE, sales: "9480000.00", orders: "9600000.00", dailySparse: false });
    expect(byPeriod.daily).toHaveLength(9);
    expect(byPeriod.daily[0]).toEqual({ period: D9, sales: "3480000.00", orders: "0.00" });
    expect(byPeriod.daily[8]).toEqual({ period: TODAY, sales: "6000000.00", orders: "9600000.00" });
    expect(byPeriod.daily.slice(1, 8).every((d) => d.sales === "0.00" && d.orders === "0.00")).toBe(true);
    expect(byPeriod.monthly).toEqual([{ period: DEC, sales: "9480000.00", orders: "9600000.00" }]);
    const sumOf = (points: { sales: string }[]) => toAmount(points.reduce((sum, p) => sum.plus(p.sales), dec(0)));
    expect(sumOf(byPeriod.daily)).toBe(byPeriod.sales);
    expect(sumOf(byPeriod.monthly)).toBe(byPeriod.sales);
    expect(byPeriod.sales).toBe(byPartner.total.sales);
    // 달을 걸친 기간: 처음·끝 달은 기간 안의 날만 센다(11-20 ~ 12-05 → 12월에는 12-01 의 매출만)
    const across = (await getSalesByPeriod({ from: "2026-11-20", to: "2026-12-05" }, AMOUNT))!;
    expect(across.monthly).toEqual([{ period: DEC, sales: "6000000.00", orders: "9600000.00" }, { period: "2026-11-01", sales: "0.00", orders: "0.00" }]);
    expect(across.daily).toHaveLength(16);
    expect(across.sales).toBe((await getPartnerProfitability({ from: "2026-11-20", to: "2026-12-05" }, AMOUNT))!.total.sales);
    // 긴 기간(92일 초과)의 일별은 매출이나 발주가 있는 날만
    const year = (await getSalesByPeriod({ from: "2026-01-01", to: D9 }, AMOUNT))!;
    expect(year.dailySparse).toBe(true);
    expect(year.daily.map((d) => d.period)).toEqual([D9, TODAY]);
    expect(year.monthly).toHaveLength(12);
    expect(sumOf(year.daily)).toBe(year.sales);
    expect(sumOf(year.monthly)).toBe("9480000.00");
    // 취소한 발주는 발주 금액에서 빠진다
    await flow.db.execute(sql`update sales_order set status = 'cancelled', cancelled_at = ${NOW9.toISOString()}::timestamptz where id = ${(await flow.order("1")).id}`);
    expect((await getSalesByPeriod(RANGE, AMOUNT))!.orders).toBe("9600000.00");

    // ── 금액 권한이 없으면 통째로 null ──
    expect(await getSalesByPeriod(RANGE, HIDDEN)).toBeNull();
    expect(await getProductionCosts(RANGE, HIDDEN)).toBeNull();
    expect(await getMonthlyPnl(DEC, D9, HIDDEN)).toBeNull();
    expect(await getPnlTrend(DEC, 6, D9, HIDDEN)).toBeNull();
    expect(await getItemProfitability(RANGE, HIDDEN)).toBeNull();
    expect(await getPartnerProfitability(RANGE, HIDDEN)).toBeNull();
    expect(await getCashFlow(RANGE, HIDDEN)).toBeNull();
    expect(await getSalesTrend(D9, HIDDEN)).toBeNull();
  });

  it("내보내기: CSV 는 BOM 으로 시작하고, 합계가 화면(조회 함수)의 합계와 같다", async () => {
    await fullFlow();
    // 쉼표·큰따옴표가 든 이름도 깨지지 않는다
    await flow.db.update(partner).set({ name: '[샘플] 거래처 "A", 본점' }).where(eq(partner.id, flow.partners["C001"]));
    const get = async (dataset: string, params: { from?: string; to?: string; month?: string } = RANGE) => {
      const res = await runExport(CEO, dataset, params, D9);
      if (res.status !== 200) throw new Error(`${dataset}: ${res.status}`);
      expect(res.csv.startsWith(CSV_BOM)).toBe(true);
      expect(res.csv.endsWith("\r\n")).toBe(true);
      return { ...res, ...readCsv(res.csv) };
    };
    const pnl = (await getMonthlyPnl(DEC, D9, AMOUNT))!;

    const sales = await get("sales");
    expect(sales.asciiName).toBe("oneflow-sales-20261201-20261209.csv");
    expect(sales.fileName).toBe("매출 2026-12-01~2026-12-09.csv");
    expect(sales.rows.map((r) => [r["매출일"], r["매출번호"], r["거래처"], r["합계(원)"]])).toEqual([
      [TODAY, "SI-2612-0001", '[샘플] 거래처 "A", 본점', "6600000.00"],
      [D9, "SI-2612-0002", '[샘플] 거래처 "A", 본점', "3828000.00"],
    ]);
    expect(sales.csv).toContain('"[샘플] 거래처 ""A"", 본점"');
    expect(sumColumn(sales.rows, "공급가(원)")).toBe(pnl.sales);
    expect(sumColumn(sales.rows, "매출원가(원)")).toBe(pnl.cost);
    expect(sumColumn(sales.rows, "매출총이익(원)")).toBe(pnl.grossProfit);
    expect(sumColumn(sales.rows, "공급가(원)")).toBe((await getPartnerProfitability(RANGE, AMOUNT))!.total.sales);
    // 기간으로 자른다
    expect((await get("sales", { from: D9, to: D9 })).rows).toHaveLength(1);

    const pnlCsv = await get("pnl", { month: "2026-12" });
    expect(pnlCsv.rows).toHaveLength(6);
    expect(pnlCsv.rows[5]).toEqual({ 월: "2026-12", "매출(공급가)": "9480000.00", 매출원가: "3100000.00", 매출총이익: "6380000.00", "매출총이익률(%)": "67.3", 기타비용: "1000000.00", 영업이익: "5380000.00", "영업이익률(%)": "56.8", "원가 미확정 포함": "N" });

    const purchases = await get("purchases");
    expect(purchases.rows).toHaveLength(1);
    expect(purchases.rows[0]).toMatchObject({ 매입일: D9, 공급처: "[샘플] 공급처 C", 품목: "[샘플] 원재료 A", 수량: "500.000", 구매발주: "PO-2612-0001", 단가: "4000.00", 공급가: "2000000.00", 부가세: "200000.00", 합계: "2200000.00" });

    const payments = await get("payments");
    expect(payments.rows.map((r) => [r["일자"], r["구분"], r["금액"]])).toEqual([[D9, "입금", "6600000.00"]]);
    expect(sumColumn(payments.rows, "금액")).toBe((await getCashFlow(RANGE, AMOUNT))!.inAmount);

    const balances = await get("partner-balances");
    const screen = (await getPartnerBalances(D9, AMOUNT))!;
    expect(sumColumn(balances.rows, "미수금")).toBe(screen.receivable);
    expect(sumColumn(balances.rows, "미지급금")).toBe(screen.payable);
    expect(balances.rows.map((r) => [r["거래처코드"], r["미수금"], r["미지급금"]])).toEqual([["C001", "3828000.00", "0.00"], ["V001", "0.00", "2200000.00"]]);

    const orders = await get("orders");
    expect(orders.rows).toHaveLength(1);
    expect(orders.rows[0]).toMatchObject({ 품목코드: "FG-001", 수량: "320.000", 단가: "30000.00", 상태: "진행", "발주 금액(원)": "9600000.00" });
    expect(sumColumn(orders.rows, "발주 금액(원)")).toBe((await getSalesTrend(D9, AMOUNT))!.monthly[5].orders);

    // 현재고: 품목별 수량 합계 = 재고 화면의 합계(원재료 A 는 90 + 500 = 590)
    const stock = await get("stock", {});
    const overview = await getStockOverview({}, D9, { includeCost: true });
    for (const i of overview) {
      const mine = stock.rows.filter((r) => r["품목코드"] === i.code);
      expect(toQty(mine.reduce((s, r) => s.plus(r["수량"]), dec(0))), i.code).toBe(i.total);
    }
    expect(overview.find((i) => i.code === "RM-001")!.total).toBe("590.000");
    expect(stock.rows.find((r) => r["품목코드"] === "RM-001" && r["수량"] === "500.000")).toMatchObject({ 단가: "4000.00", 금액: "2000000.00" });

    // 입출고 내역: 기간 안의 원장 줄 수와 같다. 금액 열이 없다
    const ledger = await get("ledger");
    const [{ n }] = await flow.db.select({ n: sql<number>`count(*)::int` }).from(stockLedger).where(sql`${stockLedger.movedAt} >= ${NOW.toISOString()}::timestamptz - interval '9 hours' and ${stockLedger.movedAt} < '2026-12-10T00:00:00+09:00'::timestamptz`);
    expect(ledger.rows).toHaveLength(n);
    expect(ledger.header).toEqual(["일시", "품목코드", "품목", "LOT", "창고", "유형", "수량", "단위", "사유", "처리자"]);
    expect(ledger.rows.filter((r) => r["유형"] === "출고").reduce((s, r) => s.plus(r["수량"]), dec(0)).toString()).toBe("-316");
  });

  it("내보내기 권한: 금액 데이터셋은 export.run + view_amount(대표·관리·영업), 입출고 내역만 사무 전원. 현장 단말·비로그인·없는 데이터셋은 거부", async () => {
    for (const dataset of EXPORT_DATASETS) {
      expect((await runExport(null, dataset, {}, TODAY)).status, `anon ${dataset}`).toBe(401);
      expect((await runExport(FLOOR, dataset, {}, TODAY)).status, `floor ${dataset}`).toBe(403);
      expect((await runExport(CEO, dataset, {}, TODAY)).status, `ceo ${dataset}`).toBe(200);
      expect((await runExport(SALES_STAFF, dataset, {}, TODAY)).status, `sales ${dataset}`).toBe(200);
      for (const user of [PRODUCTION_MANAGER, LOGISTICS_STAFF]) {
        expect((await runExport(user, dataset, {}, TODAY)).status, `${user.departmentFunction} ${dataset}`).toBe(dataset === "ledger" ? 200 : 403);
        expect(canExport(user, dataset)).toBe(dataset === "ledger");
      }
      // 비밀번호 변경 대상 계정은 받지 못한다
      expect((await runExport({ ...CEO, mustChangePassword: true }, dataset, {}, TODAY)).status).toBe(403);
    }
    expect((await runExport(CEO, "users", {}, TODAY)).status).toBe(404);
    expect((await runExport(null, "users", {}, TODAY)).status).toBe(401);
    // 자료가 없어도 머리글만 있는 CSV 가 나온다
    const empty = await runExport(CEO, "sales", {}, TODAY);
    expect(empty.status === 200 && parseCsv(empty.csv)).toEqual([["매출일", "매출번호", "구분", "거래처", "출고·반품번호", "품목", "통화", "합계(문서 통화)", "공급가(원)", "부가세(원)", "합계(원)", "매출원가(원)", "매출총이익(원)", "원가 미확정 포함"]]);
  });

  it("단가 없는 LOT 을 투입한 지시: 그 자재는 0원으로 계산하고 '원가 미확정 자재 포함'으로 표시한다. 뒤에 단가가 채워져도 확정 원가·표시는 그대로다", async () => {
    // 패드 입고(단가 없음) → 포장재 LOT 의 unit_cost 가 비어 있다
    const received = await flow.receive([{ itemId: flow.items["PK-001"], warehouseId: flow.warehouses["WH-A"], qty: "10" }]);
    const noCost = received.lines[0];
    const made = await flow.produce({
      plannedQty: "10",
      goodQty: "10.000",
      defectQty: "0.000",
      consumptions: [{ ...(await flow.firstCandidate("RM-001")), qty: "20" }, { ...(await flow.firstCandidate("SM-001")), qty: "5" }, { lotId: noCost.lotId, warehouseId: flow.warehouses["WH-A"], qty: "10" }],
    });
    // 자재비 = 20×4,000 + 5×1,000 + 10×0 = 85,000, 가공비 120,000 → 단위원가 20,500
    const expected = { woNo: made.woNo, materialCost: "85000.00", laborCost: "120000.00", totalCost: "205000.00", unitCost: "20500.00", hasUncostedMaterial: true };
    let costs = (await getProductionCosts(RANGE, AMOUNT))!;
    expect(costs.rows).toHaveLength(1);
    expect(costs.rows[0]).toMatchObject(expected);
    expect(costs.uncostedCount).toBe(1);
    const completion = await flow.db.select().from(auditLog).where(and(eq(auditLog.entityTable, "work_order"), eq(auditLog.entityId, String(made.workOrderId)), eq(auditLog.action, "status"))).orderBy(asc(auditLog.id));
    expect((completion[completion.length - 1].after as { uncostedLotIds: number[] }).uncostedLotIds).toEqual([noCost.lotId]);

    // 금액 권한자가 나중에 단가를 넣는다 → LOT 단가는 채워지지만 지시의 확정 원가는 다시 계산하지 않고 표시도 남는다
    await flow.tx((t) => setPurchaseReceiptPrice(t, { actor: flow.admin, receiptId: noCost.receiptId, unitPrice: "500", now: NOW9 }));
    expect((await flow.db.select().from(lot).where(eq(lot.id, noCost.lotId)))[0].unitCost).toBe("500.00");
    costs = (await getProductionCosts(RANGE, AMOUNT))!;
    expect(costs.rows[0]).toMatchObject(expected);
    const [order] = await flow.db.select().from(workOrder).where(eq(workOrder.id, made.workOrderId));
    expect(order).toMatchObject({ materialCost: "85000.00", unitCost: "20500.00" });
    expect(made.lot.unitCost).toBe("20500.00");

    // 단가가 다 있는 지시는 표시가 없다
    const clean = await flow.produce({ plannedQty: "10", goodQty: "10.000", defectQty: "0.000", consumptions: [{ ...(await flow.firstCandidate("RM-001")), qty: "20" }, { ...(await flow.firstCandidate("SM-001")), qty: "5" }, { ...(await flow.firstCandidate("PK-001")), qty: "10" }] });
    costs = (await getProductionCosts(RANGE, AMOUNT))!;
    expect(costs.rows.map((r) => [r.woNo, r.hasUncostedMaterial, r.materialCost])).toEqual([[clean.woNo, false, "90000.00"], [made.woNo, true, "85000.00"]]);
    expect(costs).toMatchObject({ uncostedCount: 1, materialCost: "175000.00", laborCost: "240000.00", totalCost: "415000.00" });
  });

  it("반품(재입고)은 수익성·월 손익에서 매출과 원가를 함께 줄인다. 제품별·거래처별·월 손익의 합이 같다", async () => {
    const o = await flow.order("10");
    const sh = await flow.ship(o.id, o.lines[0].id, "10");
    const other = await flow.order("4", { item: "FG-002", unitPrice: "10000.00", partner: "C002" });
    await flow.ship(other.id, other.lines[0].id, "4");
    const [pick] = await flow.picksOf(sh.id);
    const ret = await flow.tx((t) => createReturn(t, { actor: flow.logistics, input: { shipmentId: sh.id, kind: "return", reason: "[테스트] 반품", lines: [{ shipmentPickId: pick.id, qty: "2" }] }, today: TODAY, now: NOW }));
    await flow.tx((t) => receiveReturn(t, { actor: flow.logistics, returnId: ret.id, now: NOW }));
    const [line] = await flow.db.select().from(salesReturnLine).where(eq(salesReturnLine.salesReturnId, ret.id));
    await flow.tx((t) => inspectReturn(t, { actor: flow.logistics, input: { returnId: ret.id, lines: [{ lineId: line.id, disposition: "restock", warehouseId: flow.warehouses["WH-F"] }] }, now: NOW }));

    const invoices = await flow.db.select().from(salesInvoice).orderBy(asc(salesInvoice.id));
    const total = { sales: toAmount(invoices.reduce((s, i) => s.plus(i.supplyAmountKrw), dec(0))), cost: toAmount(invoices.reduce((s, i) => s.plus(i.costAmount), dec(0))) };
    const byItem = (await getItemProfitability({ from: TODAY, to: TODAY }, AMOUNT))!;
    // 제품 1: 10 − 2 = 8박스, 8 × 30,000 = 240,000, 원가 8 × 9,500 = 76,000
    expect(byItem.rows.find((r) => r.itemCode === "FG-001")).toMatchObject({ qty: "8.000", sales: "240000.00", cost: "76000.00", profit: "164000.00", marginPct: "68.3" });
    const byPartner = (await getPartnerProfitability({ from: TODAY, to: TODAY }, AMOUNT))!;
    expect(byPartner.rows.find((r) => r.partnerCode === "C001")).toMatchObject({ saleCount: 1, returnCount: 1, sales: "240000.00", cost: "76000.00" });
    // 해외 거래처(USD, 환율 1,400): 4 × 10,000 × 1,400 = 56,000,000 원으로 환산해 센다. 매출이 큰 순으로 놓인다
    expect(byPartner.rows[0]).toMatchObject({ partnerCode: "C002", sales: "56000000.00" });
    expect(byItem.rows[0]).toMatchObject({ itemCode: "FG-002", qty: "4.000", sales: "56000000.00" });
    const pnl = (await getMonthlyPnl(DEC, TODAY, AMOUNT))!;
    expect(byItem.total).toMatchObject(total);
    expect(byPartner.total).toMatchObject(total);
    expect({ sales: pnl.sales, cost: pnl.cost }).toEqual(total);
  });

  it("기타비용: (달, 항목)당 1행 — 다시 저장하면 금액이 바뀌고, 지우면 영업이익이 돌아온다. 감사 기록이 남는다", async () => {
    const save = (input: { month: string; label: string; amount: string; note?: string | null }) => flow.tx((t) => savePeriodCost(t, { actor: flow.admin, input, now: NOW }));
    const first = await save({ month: DEC, label: " 인건비 ", amount: "700000", note: "[테스트]" });
    expect(first.created).toBe(true);
    await save({ month: DEC, label: "임차료", amount: "300000" });
    await save({ month: "2026-11-01", label: "인건비", amount: "50000" });
    expect((await getMonthlyPnl(DEC, TODAY, AMOUNT))!).toMatchObject({ otherCost: "1000000.00", operatingProfit: "-1000000.00", operatingPct: null, costs: [{ label: "인건비", amount: "700000.00", note: "[테스트]" }, { label: "임차료", amount: "300000.00", note: null }] });
    // 같은 달·같은 항목 → 갱신(행이 늘지 않는다)
    const again = await save({ month: DEC, label: "인건비", amount: "800000", note: "[테스트]" });
    expect(again).toEqual({ id: first.id, created: false });
    expect(await flow.db.select().from(periodCostInput)).toHaveLength(3);
    expect((await getMonthlyPnl(DEC, TODAY, AMOUNT))!.otherCost).toBe("1100000.00");
    // 바뀐 것이 없으면 감사 기록을 더 쓰지 않는다
    await save({ month: DEC, label: "인건비", amount: "800000", note: "[테스트]" });
    const audits = await flow.db.select().from(auditLog).where(and(eq(auditLog.entityTable, "period_cost_input"), eq(auditLog.entityId, String(first.id)))).orderBy(asc(auditLog.id));
    expect(audits.map((a) => [a.action, a.userId])).toEqual([["create", flow.admin.id], ["update", flow.admin.id]]);
    expect((audits[1].before as { amount: string }).amount).toBe("700000.00");

    await expect(save({ month: "2026-12-15", label: "x", amount: "1" })).rejects.toThrow("달을 선택해 주세요.");
    await expect(save({ month: DEC, label: "  ", amount: "1" })).rejects.toThrow("항목 이름을 입력해 주세요.");
    await expect(save({ month: DEC, label: "x", amount: "-1" })).rejects.toThrow("금액은 0 이상의 숫자로 입력해 주세요.");
    await expect(save({ month: DEC, label: "x", amount: "1.005" })).rejects.toThrow("소수 둘째 자리");

    await flow.tx((t) => deletePeriodCost(t, { actor: flow.admin, id: first.id }));
    expect((await getMonthlyPnl(DEC, TODAY, AMOUNT))!).toMatchObject({ otherCost: "300000.00", operatingProfit: "-300000.00" });
    await expect(flow.tx((t) => deletePeriodCost(t, { actor: flow.admin, id: first.id }))).rejects.toThrow("기타비용 항목을 찾을 수 없습니다.");
    const [deleted] = await flow.db.select().from(auditLog).where(and(eq(auditLog.entityTable, "period_cost_input"), eq(auditLog.action, "delete")));
    expect((deleted.before as { label: string; amount: string })).toMatchObject({ label: "인건비", amount: "800000.00" });
    // 11월 항목은 12월 손익에 들어가지 않는다
    expect((await getPnlTrend(DEC, 2, TODAY, AMOUNT))!.map((m) => [m.month, m.otherCost])).toEqual([["2026-11-01", "50000.00"], [DEC, "300000.00"]]);
  });

  it("현황판 요약의 거래처별·제품별 매출은 id 로 모은다: 이름이 같은 거래처는 따로, 이름이 바뀐 품목은 한 줄(최근 이름)", async () => {
    const o1 = await flow.order("20");
    await flow.ship(o1.id, o1.lines[0].id, "10");
    // 첫 매출 뒤에 품목 이름이 바뀐다 → 두 매출의 줄 스냅샷은 이름이 다르다
    await flow.db.update(item).set({ name: "[테스트] 이름 바뀐 제품" }).where(eq(item.id, flow.items["FG-001"]));
    await flow.ship(o1.id, o1.lines[0].id, "10");
    // 다른 거래처(해외, 환율 1,400)가 같은 이름을 쓴다
    const o2 = await flow.order("5", { partner: "C002", item: "FG-002" });
    await flow.ship(o2.id, o2.lines[0].id, "5");
    const [a] = await flow.db.select({ name: partner.name }).from(partner).where(eq(partner.id, flow.partners["C001"]));
    await flow.db.update(partner).set({ name: a.name }).where(eq(partner.id, flow.partners["C002"]));

    const summary = (await getFinanceSummary(TODAY, AMOUNT))!;
    expect(summary.byPartner).toEqual([
      { partnerId: flow.partners["C001"], name: a.name, amountKrw: "600000.00" },
      { partnerId: flow.partners["C002"], name: a.name, amountKrw: "210000000.00" },
    ].sort((x, y) => Number(y.amountKrw) - Number(x.amountKrw)));
    const fg1 = summary.byItem.filter((i) => i.itemId === flow.items["FG-001"]);
    expect(fg1).toEqual([{ itemId: flow.items["FG-001"], name: "[테스트] 이름 바뀐 제품", qty: "20.000", unit: "박스", amountKrw: "600000.00" }]);
    expect(summary.byItem).toHaveLength(2);
  });

  describe("가져오기", () => {
    const run = (kind: (typeof IMPORT_KINDS)[number], text: string, options: { commit?: boolean; canCost?: boolean } = {}) =>
      importCsv(testDb(), { kind, text, actor: flow.admin, canCost: options.canCost ?? true, commit: options.commit ?? true, today: TODAY, now: NOW });
    const itemCount = async () => (await flow.db.select({ n: sql<number>`count(*)::int` }).from(item))[0].n;
    const partnerCount = async () => (await flow.db.select({ n: sql<number>`count(*)::int` }).from(partner))[0].n;
    const ledgerCount = async () => (await flow.db.select({ n: sql<number>`count(*)::int` }).from(stockLedger))[0].n;
    const ITEM_HEAD = "품목코드,품목명,유형,분류,단위,규격,보관조건,안전재고,소비기한일수,바코드,비고";

    it("양식 왕복: 내려받은 양식(머리글 + 예시 줄)을 그대로 올리면 품목 → 거래처 → 기초재고가 등록된다. 다시 올리면 중복 오류다", async () => {
      const before = { items: await itemCount(), partners: await partnerCount(), ledger: await ledgerCount() };
      for (const kind of IMPORT_KINDS) expect(importTemplateCsv(kind).startsWith(CSV_BOM)).toBe(true);

      // 미리보기는 아무것도 남기지 않는다
      const preview = await run("item", importTemplateCsv("item"), { commit: false });
      expect(preview).toMatchObject({ kind: "item", total: 1, okCount: 1, errorCount: 0, fileErrors: [], committed: false });
      expect(await itemCount()).toBe(before.items);

      expect(await run("item", importTemplateCsv("item"))).toMatchObject({ total: 1, okCount: 1, errorCount: 0, committed: true });
      const [created] = await flow.db.select().from(item).where(eq(item.code, "IMPORT-001"));
      expect(created).toMatchObject({ name: "[샘플] 가져오기 품목", itemType: "raw", unit: "kg", storageCondition: "chilled", safetyStock: "0.000", isActive: true });
      const [audit] = await flow.db.select().from(auditLog).where(and(eq(auditLog.entityTable, "item"), eq(auditLog.entityId, String(created.id))));
      expect(audit).toMatchObject({ action: "create", userId: flow.admin.id });

      expect(await run("partner", importTemplateCsv("partner"))).toMatchObject({ okCount: 1, committed: true });
      expect((await flow.db.select().from(partner).where(eq(partner.code, "IMPORT-P01")))[0]).toMatchObject({ name: "[샘플] 가져오기 거래처", region: "domestic", isCustomer: true, isSupplier: false, currency: "KRW" });

      // 기초재고: receiveStock(opening) 경유 — LOT 1개, 원장 1줄, 단가는 금액 권한자의 것만
      expect(await run("opening", importTemplateCsv("opening"))).toMatchObject({ okCount: 1, committed: true });
      expect(await ledgerCount()).toBe(before.ledger + 1);
      const [openingLot] = await flow.db.select().from(lot).where(eq(lot.itemId, created.id));
      expect(openingLot).toMatchObject({ origin: "opening", unitCost: "1000.00", status: "released" });
      expect((await getStockOverview({ itemIds: [created.id] }, TODAY))[0].total).toBe("10.000");

      // 같은 파일을 다시 올리면: 코드 중복·이미 있는 기초재고 → 오류, 아무것도 늘지 않는다
      const dupItem = await run("item", importTemplateCsv("item"));
      expect(dupItem).toMatchObject({ okCount: 0, errorCount: 1, committed: false });
      expect(dupItem.rows[0]).toMatchObject({ line: 2, errors: [expect.stringContaining("품목코드 IMPORT-001 는 이미 등록돼 있습니다")] });
      expect((await run("partner", importTemplateCsv("partner"))).rows[0].errors[0]).toContain("거래처코드 IMPORT-P01 는 이미 등록돼 있습니다");
      expect((await run("opening", importTemplateCsv("opening"))).rows[0].errors[0]).toContain("이미 기초재고가 등록돼 있습니다");
      expect({ items: await itemCount(), partners: await partnerCount(), ledger: await ledgerCount() }).toEqual({ items: before.items + 1, partners: before.partners + 1, ledger: before.ledger + 1 });
    });

    it("동시 확정: 같은 기초재고 파일을 두 사람이 함께 확정해도 한 번만 들어간다(품목 잠금 뒤에 '이미 있는 기초재고'를 읽는다)", async () => {
      const text = ["품목코드,창고코드,수량,제조일자,소비기한,단가", "SF-001,WH-C,5,2026-11-30,,"].join("\n");
      const gate = await holdLock(sql`select id from item where id = ${flow.items["SF-001"]} for update`);
      const first = run("opening", text);
      await waitForLockWaiters(1);
      const second = run("opening", text);
      await waitForLockWaiters(2);
      await gate.release();
      const results = await Promise.all([first, second]);
      expect(results.filter((r) => r.committed)).toHaveLength(1);
      const rejected = results.find((r) => !r.committed)!;
      expect(rejected.rows[0].errors[0]).toContain("SF-001 · WH-C 에는 이미 기초재고가 등록돼 있습니다");
      expect((await getStockOverview({ itemIds: [flow.items["SF-001"]] }, TODAY))[0].total).toBe("5.000");
    });

    it("원자성: 한 줄이라도 오류면 한 건도 등록하지 않고, 줄마다 오류를 모두 알려 준다", async () => {
      const before = await itemCount();
      const text = [
        ITEM_HEAD,
        'NEW-001,"[테스트] 쉼표, 있는 품목",원재료,,kg,,냉장,10,30,880123,',
        "NEW-002,[테스트] 유형 오류,원료,,kg,,냉장,0,,,",
        "new-001,[테스트] 파일 안 중복,포장재,,개,,상온,0,,,",
        "RM-001,[테스트] 이미 있는 코드,원재료,,kg,,냉장,0,,,",
        ",[테스트] 코드 없음,원재료,,kg,,차가움,-1,,12ab,",
        "NEW-003,[테스트] 정상,완제품,,박스,,냉동,0,,,",
      ].join("\r\n");
      const result = await run("item", text);
      expect(result).toMatchObject({ total: 6, okCount: 2, errorCount: 4, committed: false, fileErrors: [] });
      const errors = Object.fromEntries(result.rows.map((r) => [r.line, r.errors]));
      expect(errors[2]).toEqual([]);
      expect(errors[3]).toEqual(['유형 "원료" 은(는) 원재료·부재료·포장재·반제품·완제품 중 하나여야 합니다.']);
      expect(errors[4]).toEqual(["파일 안에 같은 품목코드(NEW-001)가 2번째 줄에도 있습니다."]);
      expect(errors[5]).toEqual(["품목코드 RM-001 는 이미 등록돼 있습니다(가져오기는 새 품목만 등록합니다)."]);
      expect(errors[6]).toEqual(expect.arrayContaining(['보관조건 "차가움" 은(는) 상온·냉장·냉동 중 하나여야 합니다.', "품목 코드를 입력해 주세요.", "안전재고는 0 이상이어야 합니다.", "바코드는 숫자만 30자리까지 입력할 수 있습니다."]));
      expect(errors[7]).toEqual([]);
      // 정상인 줄(2·7번째)도 등록되지 않았다
      expect(await itemCount()).toBe(before);
      expect(await flow.db.select().from(item).where(eq(item.code, "NEW-001"))).toEqual([]);
      expect(await flow.db.select().from(auditLog).where(and(eq(auditLog.entityTable, "item"), eq(auditLog.action, "create")))).toEqual([]);

      // 오류 줄을 빼면 전부 등록된다(따옴표 안의 쉼표, 바코드, 소비기한일수)
      const fixed = await run("item", [ITEM_HEAD, 'NEW-001,"[테스트] 쉼표, 있는 품목",원재료,,kg,,냉장,10,30,880123 880124,', "NEW-003,[테스트] 정상,완제품,,박스,,냉동,0,,,"].join("\n"));
      expect(fixed).toMatchObject({ total: 2, okCount: 2, committed: true });
      expect(await itemCount()).toBe(before + 2);
      expect((await flow.db.select().from(item).where(eq(item.code, "NEW-001")))[0]).toMatchObject({ name: "[테스트] 쉼표, 있는 품목", safetyStock: "10.000", shelfLifeDays: 30 });
    });

    it("양식이 다르거나 비어 있으면 받지 않는다. 거래처·기초재고의 줄 검증과 단가 권한", async () => {
      expect((await run("item", "품목코드,품목명\nA,B")).fileErrors[0]).toContain("첫 줄(머리글)이 품목 양식과 다릅니다");
      expect((await run("item", "")).fileErrors).toEqual(["파일이 비어 있습니다."]);
      expect((await run("item", ITEM_HEAD)).fileErrors).toEqual(["머리글 아래에 자료가 한 줄도 없습니다."]);
      expect((await run("item", `${ITEM_HEAD}\n"열리기만 한 따옴표,x`)).fileErrors).toEqual(["CSV 를 읽을 수 없습니다(큰따옴표가 닫히지 않았습니다)."]);
      expect((await run("item", [ITEM_HEAD, ...Array.from({ length: 501 }, (_, i) => `BULK-${i},[테스트] 품목,원재료,,kg,,냉장,0,,,`)].join("\n"))).fileErrors[0]).toContain("한 번에 500줄까지");

      const partners = await run("partner", ["거래처코드,거래처명,국내해외,매출처,매입처,통화,국가,사업자번호,대표자,주소,담당자,전화,이메일,비고", "P-OK,[테스트] 거래처,해외,Y,Y,usd,,,,,,,,", "P-BAD,[테스트] 둘 다 아님,국내,N,N,KRW,,,,,,,not-an-email,"].join("\n"));
      expect(partners).toMatchObject({ okCount: 1, errorCount: 1, committed: false });
      expect(partners.rows[1].errors).toEqual(expect.arrayContaining(["매출처와 매입처 중 하나 이상을 선택해 주세요.", "이메일 형식이 맞지 않습니다."]));
      expect(await flow.db.select().from(partner).where(eq(partner.code, "P-OK"))).toEqual([]);

      const OPEN_HEAD = "품목코드,창고코드,수량,제조일자,소비기한,단가";
      const ledgerBefore = await ledgerCount();
      const bad = await run("opening", [OPEN_HEAD, "SF-001,WH-C,5,2026-11-30,,700", "NOPE,WH-C,5,,,", "SF-001,WH-X,0,2026.13.40,,abc", "RM-001,WH-C,5,,,"].join("\n"));
      expect(bad).toMatchObject({ okCount: 1, errorCount: 3, committed: false });
      expect(bad.rows[1].errors).toEqual(["품목코드 NOPE 를 찾을 수 없습니다."]);
      expect(bad.rows[2].errors).toEqual(expect.arrayContaining(["창고코드 WH-X 를 찾을 수 없습니다.", '제조일자 "2026.13.40" 이(가) 날짜가 아닙니다.', "수량은 0 보다 커야 합니다."]));
      expect(bad.rows[3].errors[0]).toContain("RM-001 · WH-C 에는 이미 기초재고가 등록돼 있습니다");
      expect(await ledgerCount()).toBe(ledgerBefore);

      // 금액 권한이 없는 사람이 올리면 단가 칸은 버린다(읽지 못하는 값을 쓰지 않는다)
      const ok = await run("opening", [OPEN_HEAD, "SF-001,WH-C,5,2026-11-30,,700", "SF-001,WH-F,2.5,,,"].join("\n"), { canCost: false });
      expect(ok).toMatchObject({ total: 2, okCount: 2, committed: true });
      expect(await ledgerCount()).toBe(ledgerBefore + 2);
      const lots = await flow.db.select().from(lot).where(eq(lot.itemId, flow.items["SF-001"]));
      expect(lots.map((l) => l.unitCost)).toEqual([null, null]);
      expect((await getStockOverview({ itemIds: [flow.items["SF-001"]] }, TODAY))[0].total).toBe("7.500");
    });
  });
});
