import { and, asc, desc, eq, gte, inArray, lt, lte, ne, sql } from "drizzle-orm";
import { auditLog, item, partner, payment, periodCostInput, salesInvoice, salesOrder, workOrder } from "@/db/schema";
import { addDays, seoulDate, seoulStartOfDay } from "@/lib/clock";
import { getDb, type DbOrTx } from "@/lib/db";
import { dec, toAmount, toQty } from "@/lib/decimal";
import { getPartnerBalances } from "@/modules/finance/queries";
import { getProducedTotals } from "@/modules/production/result-queries";
import { addMonths, monthRangeThrough, monthStartOf, type DateRange } from "./period";

/**
 * 보고(M11)의 조회: 생산원가, 제품별·거래처별 수익성, 월 손익, 자금 현황, 매출·발주 금액 추이.
 *
 * - **금액이 곧 내용이라 `options.includeAmount`(= can(user, "view_amount"))가 false 면 모두 null 을 돌려준다.**
 * - 날짜가 들어가는 계산은 기간·기준일을 인자로 받는다(DB 의 now()·current_date 를 쓰지 않는다).
 * - 금액 기준(4단계 정본): 손익(매출·매출원가·이익)은 **공급가·원화 환산**(`sales_invoice.supply_amount_krw`·`cost_amount`),
 *   자금(입금·지급)과 잔액은 **부가세 포함 합계**다.
 * - 건수 제한이 없다(화면 목록용 조회와 달리 기간 안의 전부를 읽는다). 그래야 합계가 내보내기 CSV 와 같다.
 * - 같은 숫자는 한 곳에서: 월 손익의 매출·원가는 매출 머리의 합, 제품별은 줄(`lines`)의 합, 거래처별은 머리의 합이다.
 *   세 합이 같은 것은 통합 테스트(tests/integration/reports.test.ts)가 고정한다.
 */
export type AmountOptions = { includeAmount: boolean };
type Big = ReturnType<typeof dec>;

/** 비율(%) 소수 첫째 자리. 분모가 0 이하면 null */
export function percentOf(part: Big | string, whole: Big | string): string | null {
  const w = dec(whole);
  if (w.lte(0)) return null;
  return dec(part).times(100).div(w).toFixed(1);
}

// ───────────────────────── 수익성(제품별·거래처별) ─────────────────────────

async function loadInvoices(range: DateRange, db: DbOrTx) {
  return db
    .select({
      id: salesInvoice.id,
      kind: salesInvoice.kind,
      shipmentId: salesInvoice.shipmentId,
      recognizedOn: salesInvoice.recognizedOn,
      partnerId: salesInvoice.partnerId,
      partnerCode: partner.code,
      partnerName: partner.name,
      supplyAmountKrw: salesInvoice.supplyAmountKrw,
      costAmount: salesInvoice.costAmount,
      hasUncosted: salesInvoice.hasUncosted,
      lines: salesInvoice.lines,
    })
    .from(salesInvoice)
    .innerJoin(partner, eq(partner.id, salesInvoice.partnerId))
    .where(and(gte(salesInvoice.recognizedOn, range.from), lte(salesInvoice.recognizedOn, range.to)))
    .orderBy(asc(salesInvoice.id));
}

export type ProfitTotals = { sales: string; cost: string; profit: string; marginPct: string | null; hasUncosted: boolean };
const profitTotals = (sales: Big, cost: Big, hasUncosted: boolean): ProfitTotals => ({ sales: toAmount(sales), cost: toAmount(cost), profit: toAmount(sales.minus(cost)), marginPct: percentOf(sales.minus(cost), sales), hasUncosted });

export type ItemProfitRow = ProfitTotals & { itemId: number; itemCode: string; itemName: string; unit: string; /** 출고 수량 − 반품 수량 */ qty: string };
export type ItemProfitability = { range: DateRange; rows: ItemProfitRow[]; total: ProfitTotals };

/**
 * 제품별 수익성(기간 = 매출 인식일). 매출의 줄 스냅샷(`lines`)을 품목 id 로 모은다: 매출·원가는 줄의 원화 공급가·원가,
 * 수량은 출고 − 반품(반품 줄은 수량이 양수·금액이 음수로 들어 있다). 매출이 큰 순.
 */
export async function getItemProfitability(range: DateRange, options: AmountOptions, db: DbOrTx = getDb()): Promise<ItemProfitability | null> {
  if (!options.includeAmount) return null;
  const invoices = await loadInvoices(range, db);
  const groups = new Map<number, { code: string; name: string; unit: string; qty: Big; sales: Big; cost: Big; uncosted: boolean }>();
  for (const inv of invoices) {
    for (const l of inv.lines) {
      const g = groups.get(l.itemId) ?? { code: l.itemCode, name: l.itemName, unit: l.unit, qty: dec(0), sales: dec(0), cost: dec(0), uncosted: false };
      g.qty = inv.kind === "return" ? g.qty.minus(l.qty) : g.qty.plus(l.qty);
      g.sales = g.sales.plus(l.supplyAmountKrw);
      g.cost = g.cost.plus(l.costAmount);
      if (dec(l.uncostedQty).gt(0)) g.uncosted = true;
      groups.set(l.itemId, g);
    }
  }
  const rows = [...groups.entries()]
    .sort((a, b) => b[1].sales.cmp(a[1].sales) || a[1].code.localeCompare(b[1].code))
    .map(([itemId, g]): ItemProfitRow => ({ itemId, itemCode: g.code, itemName: g.name, unit: g.unit, qty: toQty(g.qty), ...profitTotals(g.sales, g.cost, g.uncosted) }));
  const all = [...groups.values()];
  return { range, rows, total: profitTotals(all.reduce((s, g) => s.plus(g.sales), dec(0)), all.reduce((s, g) => s.plus(g.cost), dec(0)), all.some((g) => g.uncosted)) };
}

export type PartnerProfitRow = ProfitTotals & { partnerId: number; partnerCode: string; partnerName: string; /** 매출 건수(반품 매출 제외) */ saleCount: number; returnCount: number };
export type PartnerProfitability = { range: DateRange; rows: PartnerProfitRow[]; total: ProfitTotals };

/** 거래처별 수익성(기간 = 매출 인식일). 매출 머리의 원화 공급가·매출원가를 거래처로 모은다(반품 매출은 음수로 들어 있어 순액이 된다). */
export async function getPartnerProfitability(range: DateRange, options: AmountOptions, db: DbOrTx = getDb()): Promise<PartnerProfitability | null> {
  if (!options.includeAmount) return null;
  const invoices = await loadInvoices(range, db);
  const groups = new Map<number, { code: string; name: string; sales: Big; cost: Big; uncosted: boolean; saleCount: number; returnCount: number }>();
  const cancelledInRange = new Set(invoices.filter((i) => i.kind === "cancel").map((i) => i.shipmentId));
  for (const inv of invoices) {
    const g = groups.get(inv.partnerId) ?? { code: inv.partnerCode, name: inv.partnerName, sales: dec(0), cost: dec(0), uncosted: false, saleCount: 0, returnCount: 0 };
    g.sales = g.sales.plus(inv.supplyAmountKrw);
    g.cost = g.cost.plus(inv.costAmount);
    if (inv.hasUncosted) g.uncosted = true;
    // 매출 취소(2026-12-04): 같은 기간 안에서 취소된 매출은 세지 않고, 취소 행 자체도 세지 않는다(금액은 음수 행이 상쇄한다)
    if (inv.kind === "sale") g.saleCount += cancelledInRange.has(inv.shipmentId) ? 0 : 1;
    else if (inv.kind === "return") g.returnCount += 1;
    groups.set(inv.partnerId, g);
  }
  const rows = [...groups.entries()]
    .sort((a, b) => b[1].sales.cmp(a[1].sales) || a[1].code.localeCompare(b[1].code))
    .map(([partnerId, g]): PartnerProfitRow => ({ partnerId, partnerCode: g.code, partnerName: g.name, saleCount: g.saleCount, returnCount: g.returnCount, ...profitTotals(g.sales, g.cost, g.uncosted) }));
  const all = [...groups.values()];
  return { range, rows, total: profitTotals(all.reduce((s, g) => s.plus(g.sales), dec(0)), all.reduce((s, g) => s.plus(g.cost), dec(0)), all.some((g) => g.uncosted)) };
}

// ───────────────────────── 월 손익 ─────────────────────────

export type PeriodCostRow = { id: number; label: string; amount: string; note: string | null };
export type MonthlyPnl = {
  /** 그 달의 1일 */
  month: string;
  /** 실제로 센 범위(이번 달은 1일 ~ 기준일). 아직 오지 않은 달은 null */
  range: DateRange | null;
  /** 매출(공급가·원화, 반품을 뺀 순액) */
  sales: string;
  /** 매출원가(반품 재입고분 환입 포함) */
  cost: string;
  /** 매출총이익 = 매출 − 매출원가 */
  grossProfit: string;
  grossPct: string | null;
  /** 기타비용 항목(사람이 넣은 값)과 합계 */
  costs: PeriodCostRow[];
  otherCost: string;
  /** 영업이익 = 매출총이익 − 기타비용 */
  operatingProfit: string;
  operatingPct: string | null;
  /** 단가 없는 LOT 이 섞여 매출원가가 덜 잡힌 매출이 있다 */
  hasUncosted: boolean;
};

async function monthBuckets(months: readonly string[], asOf: string, db: DbOrTx): Promise<MonthlyPnl[]> {
  const first = months[0];
  const last = months[months.length - 1];
  const lastRange = monthRangeThrough(last, asOf);
  const to = lastRange?.to ?? asOf;
  // 차례로 읽는다: 트랜잭션(커넥션 하나)을 받아도 한 커넥션에 질의를 겹쳐 보내지 않는다.
  const invoices =
    first > to
      ? []
      : await db
          .select({ recognizedOn: salesInvoice.recognizedOn, supplyAmountKrw: salesInvoice.supplyAmountKrw, costAmount: salesInvoice.costAmount, hasUncosted: salesInvoice.hasUncosted })
          .from(salesInvoice)
          .where(and(gte(salesInvoice.recognizedOn, first), lte(salesInvoice.recognizedOn, to)));
  const costs = await db
    .select({ id: periodCostInput.id, month: periodCostInput.periodMonth, label: periodCostInput.label, amount: periodCostInput.amount, note: periodCostInput.note })
    .from(periodCostInput)
    .where(and(gte(periodCostInput.periodMonth, first), lte(periodCostInput.periodMonth, last)))
    .orderBy(asc(periodCostInput.id));
  return months.map((month): MonthlyPnl => {
    const range = monthRangeThrough(month, asOf);
    const mine = range ? invoices.filter((i) => i.recognizedOn >= range.from && i.recognizedOn <= range.to) : [];
    const sales = mine.reduce((s, i) => s.plus(i.supplyAmountKrw), dec(0));
    const cost = mine.reduce((s, i) => s.plus(i.costAmount), dec(0));
    const gross = sales.minus(cost);
    const monthCosts = costs.filter((c) => c.month === month).map((c): PeriodCostRow => ({ id: c.id, label: c.label, amount: c.amount, note: c.note }));
    const other = monthCosts.reduce((s, c) => s.plus(c.amount), dec(0));
    const operating = gross.minus(other);
    return {
      month,
      range,
      sales: toAmount(sales),
      cost: toAmount(cost),
      grossProfit: toAmount(gross),
      grossPct: percentOf(gross, sales),
      costs: monthCosts,
      otherCost: toAmount(other),
      operatingProfit: toAmount(operating),
      operatingPct: percentOf(operating, sales),
      hasUncosted: mine.some((i) => i.hasUncosted),
    };
  });
}

/**
 * 월 손익: 매출(공급가) − 매출원가 = 매출총이익, − 기타비용(period_cost_input) = 영업이익.
 * 매출·원가는 그 달의 매출 인식일 기준이고, 이번 달은 기준일까지만 센다(현황판 "이번 달 매출"과 같은 범위).
 */
export async function getMonthlyPnl(month: string, asOf: string, options: AmountOptions, db: DbOrTx = getDb()): Promise<MonthlyPnl | null> {
  if (!options.includeAmount) return null;
  return (await monthBuckets([monthStartOf(month)], asOf, db))[0];
}

/** 최근 n 개월(끝 달 포함, 오래된 달부터)의 월 손익. */
export async function getPnlTrend(endMonth: string, months: number, asOf: string, options: AmountOptions, db: DbOrTx = getDb()): Promise<MonthlyPnl[] | null> {
  if (!options.includeAmount) return null;
  const end = monthStartOf(endMonth);
  const list = Array.from({ length: months }, (_, i) => addMonths(end, i - (months - 1)));
  return monthBuckets(list, asOf, db);
}

// ───────────────────────── 생산원가(지시별) ─────────────────────────

export type ProductionCostRow = {
  id: number;
  woNo: string;
  itemCode: string;
  itemName: string;
  unit: string;
  /** 완료일(서울 날짜) */
  completedOn: string;
  plannedQty: string;
  goodQty: string;
  /** 계획 대비(%) = 양품 ÷ 계획 */
  achievementPct: string | null;
  materialCost: string;
  laborMinutes: number;
  laborCost: string;
  /** 자재비 + 가공비 */
  totalCost: string;
  /** 단위원가 = 총원가 ÷ 양품. 양품이 0 이면 null */
  unitCost: string | null;
  /** 단가 없는 자재 LOT 을 0 원으로 계산한 지시(완료 때의 감사 기록에서 읽는다. 그 뒤 LOT 단가가 채워져도 그대로다) */
  hasUncostedMaterial: boolean;
};
export type ProductionCosts = { range: DateRange; rows: ProductionCostRow[]; materialCost: string; laborCost: string; totalCost: string; uncostedCount: number };

/**
 * 생산원가(완료한 지시, 기간 = 완료일). 원가는 지시 완료 때 한 번 확정해 `work_order` 에 적어 둔 값이고 다시 계산하지 않는다.
 * "원가 미확정 자재 포함"은 저장하는 컬럼이 없어 완료 감사 기록의 `uncostedLotIds` 로 판정한다.
 */
export async function getProductionCosts(range: DateRange, options: AmountOptions, db: DbOrTx = getDb()): Promise<ProductionCosts | null> {
  if (!options.includeAmount) return null;
  const orders = await db
    .select({ id: workOrder.id, woNo: workOrder.woNo, itemCode: item.code, itemName: item.name, unit: item.unit, completedAt: workOrder.completedAt, plannedQty: workOrder.plannedQty, materialCost: workOrder.materialCost, laborMinutes: workOrder.laborMinutes, laborCost: workOrder.laborCost, unitCost: workOrder.unitCost })
    .from(workOrder)
    .innerJoin(item, eq(item.id, workOrder.itemId))
    .where(and(eq(workOrder.status, "completed"), gte(workOrder.completedAt, seoulStartOfDay(range.from)), lt(workOrder.completedAt, seoulStartOfDay(addDays(range.to, 1)))))
    .orderBy(desc(workOrder.completedAt), desc(workOrder.id));
  if (orders.length === 0) return { range, rows: [], materialCost: toAmount(0), laborCost: toAmount(0), totalCost: toAmount(0), uncostedCount: 0 };
  const ids = orders.map((o) => o.id);
  const totals = await getProducedTotals(ids, db);
  const completions = await db
    .select({ entityId: auditLog.entityId, after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.entityTable, "work_order"), inArray(auditLog.entityId, ids.map(String)), eq(auditLog.action, "status"), sql`${auditLog.after}->>'status' = 'completed'`));
  const uncosted = new Set<number>();
  for (const c of completions) {
    const raw = (c.after as { uncostedLotIds?: unknown } | null)?.uncostedLotIds;
    if (Array.isArray(raw) && raw.length > 0) uncosted.add(Number(c.entityId));
  }
  const rows = orders.map((o): ProductionCostRow => {
    const good = totals.get(o.id)?.good ?? toQty(0);
    const material = dec(o.materialCost ?? "0");
    const labor = dec(o.laborCost ?? "0");
    return {
      id: o.id,
      woNo: o.woNo,
      itemCode: o.itemCode,
      itemName: o.itemName,
      unit: o.unit,
      completedOn: seoulDate(o.completedAt!),
      plannedQty: o.plannedQty,
      goodQty: good,
      achievementPct: percentOf(good, o.plannedQty),
      materialCost: toAmount(material),
      laborMinutes: o.laborMinutes ?? 0,
      laborCost: toAmount(labor),
      totalCost: toAmount(material.plus(labor)),
      unitCost: o.unitCost,
      hasUncostedMaterial: uncosted.has(o.id),
    };
  });
  const sumOf = (key: "materialCost" | "laborCost" | "totalCost") => toAmount(rows.reduce((s, r) => s.plus(r[key]), dec(0)));
  return { range, rows, materialCost: sumOf("materialCost"), laborCost: sumOf("laborCost"), totalCost: sumOf("totalCost"), uncostedCount: rows.filter((r) => r.hasUncostedMaterial).length };
}

// ───────────────────────── 자금 현황(거래처 입출금 기준) ─────────────────────────

export type CashRow = { /** 일별이면 날짜, 월별이면 그 달의 1일 */ period: string; inAmount: string; outAmount: string; net: string };
export type CashFlow = {
  range: DateRange;
  inAmount: string;
  outAmount: string;
  /** 순유입 = 입금 − 지급 */
  net: string;
  daily: CashRow[];
  monthly: CashRow[];
  /** 기간 끝(range.to)까지의 미수금·미지급금 잔액(부가세 포함) */
  receivable: string;
  payable: string;
};

/**
 * 자금 현황: 거래처 입금·지급(payment, 부가세 포함)을 기간으로 모은다. 은행 잔고가 아니라 "거래처와 주고받은 돈"이다.
 * 움직임이 있는 날·달만 나온다(최근 것부터).
 */
export async function getCashFlow(range: DateRange, options: AmountOptions, db: DbOrTx = getDb()): Promise<CashFlow | null> {
  if (!options.includeAmount) return null;
  const rows = await db
    .select({ paidOn: payment.paidOn, direction: payment.direction, total: sql<string>`sum(${payment.amount})::text` })
    .from(payment)
    .where(and(gte(payment.paidOn, range.from), lte(payment.paidOn, range.to)))
    .groupBy(payment.paidOn, payment.direction);
  const balances = await getPartnerBalances(range.to, options, db);
  const bucket = (keyOf: (day: string) => string): CashRow[] => {
    const map = new Map<string, { in: Big; out: Big }>();
    for (const r of rows) {
      const g = map.get(keyOf(r.paidOn)) ?? { in: dec(0), out: dec(0) };
      if (r.direction === "in") g.in = g.in.plus(r.total);
      else g.out = g.out.plus(r.total);
      map.set(keyOf(r.paidOn), g);
    }
    return [...map.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([period, g]) => ({ period, inAmount: toAmount(g.in), outAmount: toAmount(g.out), net: toAmount(g.in.minus(g.out)) }));
  };
  const totalIn = rows.filter((r) => r.direction === "in").reduce((s, r) => s.plus(r.total), dec(0));
  const totalOut = rows.filter((r) => r.direction === "out").reduce((s, r) => s.plus(r.total), dec(0));
  return {
    range,
    inAmount: toAmount(totalIn),
    outAmount: toAmount(totalOut),
    net: toAmount(totalIn.minus(totalOut)),
    daily: bucket((d) => d),
    monthly: bucket(monthStartOf),
    receivable: balances?.receivable ?? toAmount(0),
    payable: balances?.payable ?? toAmount(0),
  };
}

// ───────────────────────── 매출·발주 금액 추이(현황판 v4) ─────────────────────────

type DayAmount = { day: string; amount: string };

/**
 * 날짜별 매출(매출 인식일, 공급가·원화, 반품을 뺀 순액)과 발주 금액(발주일, Σ 수량 × 단가 × 환율, 취소 발주·취소 줄 제외).
 * 현황판 추이(`getSalesTrend`)와 보고의 매출 추이(`getSalesByPeriod`)가 같이 쓴다 — 두 화면의 정의가 갈리지 않게.
 */
async function loadDailyAmounts(span: { from: string; salesTo: string; ordersTo: string }, db: DbOrTx): Promise<{ invoices: DayAmount[]; orders: DayAmount[] }> {
  const invoices = await db
    .select({ day: salesInvoice.recognizedOn, amount: sql<string>`sum(${salesInvoice.supplyAmountKrw})::text` })
    .from(salesInvoice)
    .where(and(gte(salesInvoice.recognizedOn, span.from), lte(salesInvoice.recognizedOn, span.salesTo)))
    .groupBy(salesInvoice.recognizedOn);
  const orders = await db
    .select({
      day: salesOrder.orderedOn,
      amount: sql<string>`(coalesce((
        select sum(l.qty * l.unit_price) from sales_order_line l where l.sales_order_id = "sales_order"."id" and not l.is_cancelled
      ), 0) * ${salesOrder.exchangeRate})::text`,
    })
    .from(salesOrder)
    .where(and(ne(salesOrder.status, "cancelled"), gte(salesOrder.orderedOn, span.from), lte(salesOrder.orderedOn, span.ordersTo)));
  return { invoices, orders };
}
const sumIn = (rows: readonly DayAmount[], a: string, b: string) => toAmount(rows.filter((r) => r.day >= a && r.day <= b).reduce((s, r) => s.plus(r.amount), dec(0)));

export const TREND_DAYS = 14;
export const TREND_MONTHS = 6;

export type TrendPoint = { /** 일별이면 날짜, 월별이면 그 달의 1일 */ period: string; sales: string; orders: string };
export type SalesTrend = { asOf: string; daily: TrendPoint[]; monthly: TrendPoint[] };

/**
 * 일별(기준일 포함 최근 14일)·월별(이번 달 포함 최근 6개월) 매출과 발주 금액. 오래된 것부터.
 * - 매출: 매출 인식일 기준 공급가·원화(반품을 뺀 순액). 이번 달은 기준일까지 — `getFinanceSummary().salesMonth` 와 같다.
 * - 발주 금액: 발주일 기준 Σ 수량 × 단가 × 환율, 취소 발주·취소 줄 제외 — `orders/queries.ts` 의 `getOrderSummary` 와 같은 정의다.
 *   월별의 이번 달은 그 타일처럼 달 전체(말일까지)를 센다.
 */
export async function getSalesTrend(asOf: string, options: AmountOptions, db: DbOrTx = getDb()): Promise<SalesTrend | null> {
  if (!options.includeAmount) return null;
  const thisMonth = monthStartOf(asOf);
  const firstMonth = addMonths(thisMonth, -(TREND_MONTHS - 1));
  const firstDay = addDays(asOf, -(TREND_DAYS - 1));
  const from = firstMonth < firstDay ? firstMonth : firstDay;
  const { invoices, orders } = await loadDailyAmounts({ from, salesTo: asOf, ordersTo: addDays(addMonths(thisMonth, 1), -1) }, db);
  const daily = Array.from({ length: TREND_DAYS }, (_, i): TrendPoint => {
    const day = addDays(firstDay, i);
    return { period: day, sales: sumIn(invoices, day, day), orders: sumIn(orders, day, day) };
  });
  const monthly = Array.from({ length: TREND_MONTHS }, (_, i): TrendPoint => {
    const month = addMonths(firstMonth, i);
    const end = addDays(addMonths(month, 1), -1);
    return { period: month, sales: sumIn(invoices, month, end), orders: sumIn(orders, month, end) };
  });
  return { asOf, daily, monthly };
}

// ───────────────────────── 매출 추이(보고: 기간을 골라 일별·월별) ─────────────────────────

/** 일별 표가 기간의 모든 날을 보여 주는 가장 긴 기간(일). 이보다 길면 매출이나 발주가 있는 날만 나온다 */
export const SALES_DAILY_FULL_DAYS = 92;

export type SalesByPeriod = {
  range: DateRange;
  /** 기간 합계: 매출(공급가·원화, 반품을 뺀 순액)과 발주 금액 */
  sales: string;
  orders: string;
  /** 최근 날짜부터. 기간이 `SALES_DAILY_FULL_DAYS` 일 이하면 모든 날, 더 길면 매출이나 발주가 있는 날만(`dailySparse`) */
  daily: TrendPoint[];
  dailySparse: boolean;
  /** 최근 달부터. 기간에 걸친 모든 달(처음·끝 달은 기간 안의 날만 센다) */
  monthly: TrendPoint[];
};

/**
 * 고른 기간의 일별·월별 매출과 발주 금액. 정의는 현황판 추이와 같다(`loadDailyAmounts`).
 * 매출의 합은 같은 기간의 수익성 합계(`getPartnerProfitability(range).total.sales`)와 같다 — 통합 테스트가 고정한다.
 */
export async function getSalesByPeriod(range: DateRange, options: AmountOptions, db: DbOrTx = getDb()): Promise<SalesByPeriod | null> {
  if (!options.includeAmount) return null;
  const { invoices, orders } = await loadDailyAmounts({ from: range.from, salesTo: range.to, ordersTo: range.to }, db);
  const days: string[] = [];
  for (let day = range.to; day >= range.from; day = addDays(day, -1)) days.push(day);
  const dailySparse = days.length > SALES_DAILY_FULL_DAYS;
  const active = new Set([...invoices, ...orders].filter((r) => !dec(r.amount).eq(0)).map((r) => r.day));
  const daily = days.filter((day) => !dailySparse || active.has(day)).map((day): TrendPoint => ({ period: day, sales: sumIn(invoices, day, day), orders: sumIn(orders, day, day) }));
  const monthly: TrendPoint[] = [];
  for (let month = monthStartOf(range.to); month >= monthStartOf(range.from); month = addMonths(month, -1)) {
    const end = addDays(addMonths(month, 1), -1);
    const from = month < range.from ? range.from : month;
    const to = end > range.to ? range.to : end;
    monthly.push({ period: month, sales: sumIn(invoices, from, to), orders: sumIn(orders, from, to) });
  }
  return { range, sales: sumIn(invoices, range.from, range.to), orders: sumIn(orders, range.from, range.to), daily, dailySparse, monthly };
}
