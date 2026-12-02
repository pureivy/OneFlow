import type { AiReportKind } from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";
import { listCertificationsNeedingAttention } from "@/modules/company/queries";
import { getTaskProgress, listVacantPositions, type ProgressCounts } from "@/modules/dashboard/queries";
import { countUnpricedReceipts, getFinanceSummary } from "@/modules/finance/queries";
import { listBelowSafetyStock, listScrapDue, type SafetyShortageRow } from "@/modules/inventory/queries";
import { getOrderSummary, type AmountCount, type AttentionCount } from "@/modules/orders/queries";
import { getProductionSummary } from "@/modules/production/plan-queries";
import { countOpenNonconformances } from "@/modules/production/result-queries";
import { monthStartOf, type DateRange } from "@/modules/reports/period";
import { getCashFlow, getItemProfitability, getMonthlyPnl, getPartnerProfitability, getProductionCosts, getSalesByPeriod, type ItemProfitRow, type MonthlyPnl, type PartnerProfitRow, type ProfitTotals } from "@/modules/reports/queries";
import { getShippingSummary, type ShippingSummary } from "@/modules/shipping/ship-queries";
import type { ReportPeriod } from "./period";

/**
 * AI 보고(M12)의 스냅샷 = 보고서 숫자의 원본. `ai_report.snapshot`(jsonb)에 그대로 저장되고,
 * 화면의 숫자 표는 저장된 이 값에서만 그린다(모델은 서술만 쓴다. 표를 그릴 때 다시 조회하지 않는다).
 *
 * **집계를 새로 쓰지 않는다.** 아래 값은 모두 화면이 쓰는 조회 함수(`reports/queries`, `finance/queries`,
 * 발주·출고·생산·재고·업무의 요약)의 반환값을 그대로 옮긴 것이다 — `tests/integration/ai-report.test.ts`가 대조한다.
 * 현황판 "주의 필요"의 출처 함수(각 모듈의 `dashboard.ts`, `dashboard/attention.ts`)는 보는 사람의 범위·권한으로 걸러진 값이라
 * 쓰지 않고, 그 출처들이 부르는 조회 함수를 회사 전체 기준으로 직접 부른다(저장된 보고는 권한자 모두가 같이 본다).
 *
 * 금액이 들어 있으므로 스냅샷을 만들거나 읽는 길은 모두 `report.view` + `view_amount`를 먼저 확인한다(`access.ts`).
 * 금액·수량은 조회 함수가 주는 문자열 그대로다(JS number 로 바꾸지 않는다).
 */
export const SNAPSHOT_VERSION = 1;
/** 스냅샷에 담는 제품·거래처·생산지시·필요수량 줄 수(위에서부터) */
export const SNAPSHOT_TOP_ROWS = 10;

export type SnapshotProductionRow = { woNo: string; itemCode: string; itemName: string; unit: string; completedOn: string; plannedQty: string; goodQty: string; achievementPct: string | null; totalCost: string; unitCost: string | null; hasUncostedMaterial: boolean };
export type SnapshotRequiredRow = { itemCode: string; itemName: string; unit: string; remaining: string; available: string; scheduled: string; required: string };

export type ReportSnapshot = {
  version: typeof SNAPSHOT_VERSION;
  kind: AiReportKind;
  periodStart: string;
  /** 집계 기간. 끝은 기준일까지다(이번 달·이번 주는 오늘까지) */
  range: DateRange;
  /** 기간 숫자의 기준일 = min(기간의 끝, 생성일) */
  asOf: string;
  /** 생성일. `status`(현재 현황)의 기준일이다 */
  generatedOn: string;
  /** 기간 실적(매출 인식일·입금일·완료일 기준) */
  period: {
    /** 매출(공급가)·매출원가·이익 — `getItemProfitability(range).total` */
    profit: ProfitTotals;
    /** 제품별 — `getItemProfitability(range).rows` 위에서부터 */
    items: ItemProfitRow[];
    /** 거래처별 — `getPartnerProfitability(range).rows` 위에서부터 */
    partners: PartnerProfitRow[];
    /** 발주 금액(발주일 기준, 취소 제외) — `getSalesByPeriod(range).orders` */
    orderAmount: string;
    /** 입금·지급(부가세 포함) — `getCashFlow(range)` */
    cash: { inAmount: string; outAmount: string; net: string };
    /** 완료한 생산지시의 원가 — `getProductionCosts(range)` */
    production: { count: number; materialCost: string; laborCost: string; totalCost: string; uncostedCount: number; rows: SnapshotProductionRow[] };
  };
  /** 기준일이 속한 달의 손익(1일 ~ 기준일) — `getMonthlyPnl(asOf, asOf)`. 기타비용·영업이익은 달 단위로만 있다 */
  monthPnl: MonthlyPnl;
  /** 생성일 기준 현재 현황 */
  status: {
    asOf: string;
    /** `getFinanceSummary(asOf)` */
    finance: { salesToday: string; salesMonth: string; salesMonthCount: number; receivable: string; payable: string };
    /** `getOrderSummary(asOf)` — 발주 건수·금액과 납기 지연·미출고·납기 임박(발주 수·줄 수) */
    orders: { today: AmountCount; month: AmountCount; delayed: AttentionCount; unshipped: AttentionCount; dueSoon: AttentionCount };
    /** `getShippingSummary(asOf)` */
    shipping: ShippingSummary;
    /** `getProductionSummary(asOf)` */
    production: { todayWorkOrders: number; weekWorkOrders: number; overScheduledItems: number; overdueWorkOrders: number; topRequired: SnapshotRequiredRow[] };
    /** `listBelowSafetyStock(asOf)`, `listScrapDue(asOf)` */
    stock: { belowSafety: SafetyShortageRow[]; belowSafetyCount: number; scrapDueCount: number };
    /** `getTaskProgress(asOf, 전체)`의 합계 */
    tasks: ProgressCounts;
    /** `countUnpricedReceipts()` */
    unpricedReceipts: number;
    /** 확인하지 않은 품질 부적합 — `countOpenNonconformances()` */
    openNonconformances: number;
    /** 담당자 없는 직무 — `listVacantPositions(asOf, 전체)`의 수 */
    vacantPositions: number;
    /** 만료됐거나 곧 만료되는 인증 — `listCertificationsNeedingAttention(asOf)`의 수 */
    certificationsExpiring: number;
  };
};

const AMOUNT = { includeAmount: true } as const;

/**
 * 스냅샷을 만든다. `today`는 생성일(주입 시계)이고 기간의 끝이 미래면 오늘까지만 센다.
 * 기간의 시작이 미래면 부르지 않는다(service 가 먼저 거부한다).
 * 조회는 차례로 한다(한 커넥션에 질의를 겹쳐 보내지 않는다 — 트랜잭션을 받아도 된다).
 */
export async function buildReportSnapshot(period: ReportPeriod, today: string, db: DbOrTx = getDb()): Promise<ReportSnapshot> {
  const asOf = period.range.to < today ? period.range.to : today;
  const range: DateRange = { from: period.range.from, to: asOf };

  const items = (await getItemProfitability(range, AMOUNT, db))!;
  const partners = (await getPartnerProfitability(range, AMOUNT, db))!;
  const sales = (await getSalesByPeriod(range, AMOUNT, db))!;
  const cash = (await getCashFlow(range, AMOUNT, db))!;
  const costs = (await getProductionCosts(range, AMOUNT, db))!;
  const monthPnl = (await getMonthlyPnl(monthStartOf(asOf), asOf, AMOUNT, db))!;

  const finance = (await getFinanceSummary(today, AMOUNT, db))!;
  const orders = await getOrderSummary(today, { includeAmount: true, includeLeads: false }, db);
  const shipping = await getShippingSummary(today, db);
  const production = await getProductionSummary(today, db);
  const belowSafety = await listBelowSafetyStock(today, db);
  const scrapDue = await listScrapDue(today, db);
  const tasks = await getTaskProgress(today, { kind: "all" }, db);
  const unpricedReceipts = await countUnpricedReceipts(db);
  const openNonconformances = await countOpenNonconformances(db);
  const vacantPositions = (await listVacantPositions(today, { kind: "all" }, db)).length;
  const certificationsExpiring = (await listCertificationsNeedingAttention(today, db)).length;

  return {
    version: SNAPSHOT_VERSION,
    kind: period.kind,
    periodStart: period.periodStart,
    range,
    asOf,
    generatedOn: today,
    period: {
      profit: items.total,
      items: items.rows.slice(0, SNAPSHOT_TOP_ROWS),
      partners: partners.rows.slice(0, SNAPSHOT_TOP_ROWS),
      orderAmount: sales.orders,
      cash: { inAmount: cash.inAmount, outAmount: cash.outAmount, net: cash.net },
      production: {
        count: costs.rows.length,
        materialCost: costs.materialCost,
        laborCost: costs.laborCost,
        totalCost: costs.totalCost,
        uncostedCount: costs.uncostedCount,
        rows: costs.rows.slice(0, SNAPSHOT_TOP_ROWS).map((r) => ({ woNo: r.woNo, itemCode: r.itemCode, itemName: r.itemName, unit: r.unit, completedOn: r.completedOn, plannedQty: r.plannedQty, goodQty: r.goodQty, achievementPct: r.achievementPct, totalCost: r.totalCost, unitCost: r.unitCost, hasUncostedMaterial: r.hasUncostedMaterial })),
      },
    },
    monthPnl,
    status: {
      asOf: today,
      finance: { salesToday: finance.salesToday, salesMonth: finance.salesMonth, salesMonthCount: finance.salesMonthCount, receivable: finance.receivable, payable: finance.payable },
      orders: { today: orders.today, month: orders.month, delayed: orders.attention.delayed, unshipped: orders.attention.unshipped, dueSoon: orders.attention.dueSoon },
      shipping,
      production: {
        todayWorkOrders: production.today.workOrders,
        weekWorkOrders: production.week.workOrders,
        overScheduledItems: production.overScheduledItems,
        overdueWorkOrders: production.overdueWorkOrders,
        topRequired: production.topRequired.slice(0, SNAPSHOT_TOP_ROWS).map((r) => ({ itemCode: r.itemCode, itemName: r.itemName, unit: r.unit, remaining: r.remaining, available: r.available, scheduled: r.scheduled, required: r.required })),
      },
      stock: { belowSafety: belowSafety.slice(0, SNAPSHOT_TOP_ROWS), belowSafetyCount: belowSafety.length, scrapDueCount: scrapDue.length },
      tasks: tasks.totals,
      unpricedReceipts,
      openNonconformances,
      vacantPositions,
      certificationsExpiring,
    },
  };
}

/** 저장된 jsonb 를 스냅샷으로 읽는다. 모양(버전)이 다르면 null — 화면은 표 대신 안내를 보여 준다. */
export function readSnapshot(value: unknown): ReportSnapshot | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Partial<ReportSnapshot>;
  if (v.version !== SNAPSHOT_VERSION || !v.period || !v.monthPnl || !v.status || !v.range) return null;
  return v as ReportSnapshot;
}
