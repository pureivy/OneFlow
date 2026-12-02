import { and, asc, eq, gte, lte, ne } from "drizzle-orm";
import { item, partner, salesOrder, salesOrderLine } from "@/db/schema";
import { can, type Action, type AuthUser } from "@/lib/authz";
import { formatDateTime } from "@/lib/clock";
import { toCsv, type CsvCell } from "@/lib/csv";
import { getDb, type DbOrTx } from "@/lib/db";
import { dec, toAmount } from "@/lib/decimal";
import { PAYMENT_DIRECTION_LABELS, SALES_INVOICE_KIND_LABELS } from "@/modules/finance/labels";
import { EXPORT_ROW_LIMIT, getPartnerBalances, listPayments, listPurchaseInvoices, listSalesInvoices } from "@/modules/finance/queries";
import { LOT_STATE_LABELS, MOVE_TYPE_LABELS } from "@/modules/inventory/labels";
import { getStockOverview, listMovements, MOVEMENT_EXPORT_LIMIT } from "@/modules/inventory/queries";
import { ITEM_TYPE_LABELS, PARTNER_REGION_LABELS } from "@/modules/master/labels";
import { monthStartOf, parseMonth, parseRange, type DateRange } from "./period";
import { getPnlTrend, TREND_MONTHS } from "./queries";

/**
 * 내보내기(M11): `GET /api/export/[dataset]` 이 부르는 본체. Next API 를 쓰지 않는다(통합 테스트가 직접 부른다).
 *
 * - 형식은 일반 CSV(UTF-8 BOM, CRLF, 숫자는 천 단위 구분 없음). 이카운트(ECOUNT ERP)의 웹자료올리기에 붙여넣을 자료는
 *   여기가 아니라 `ecount-format.ts`·`ecount-queries.ts`(보고 > 이카운트 올리기)가 만든다.
 *   열 구성은 `docs/export-formats.md` 에 적는다(여기의 `header` 와 같아야 한다).
 * - 권한: 금액이 담기는 데이터셋은 `export.run` **과** `view_amount` 둘 다 있어야 한다. `ledger`(입출고 내역)는 금액이 없어
 *   `inventory.view`(사무 전원)로 받는다. 현장 단말은 어느 것도 받지 못한다.
 * - 화면과 같은 조회 함수를 쓴다(매출·매입·입금·지급·잔액·현재고·월 손익). 그래서 CSV 의 합계가 화면 합계와 같다
 *   (tests/integration/reports.test.ts).
 */
export const EXPORT_DATASETS = ["sales", "purchases", "payments", "partner-balances", "stock", "ledger", "orders", "pnl"] as const;
export type ExportDataset = (typeof EXPORT_DATASETS)[number];

export const EXPORT_LABELS: Record<ExportDataset, string> = {
  sales: "매출",
  purchases: "매입",
  payments: "입금·지급",
  "partner-balances": "거래처 잔액",
  stock: "현재고",
  ledger: "입출고 내역",
  orders: "발주",
  pnl: "월 손익",
};

export function isExportDataset(value: string): value is ExportDataset {
  return (EXPORT_DATASETS as readonly string[]).includes(value);
}

/** 그 데이터셋을 받는 데 필요한 권한. 금액이 없는 입출고 내역만 inventory.view 다. */
export function exportPermission(dataset: ExportDataset): Action {
  return dataset === "ledger" ? "inventory.view" : "export.run";
}

export function canExport(user: AuthUser | null | undefined, dataset: ExportDataset): boolean {
  if (!user || user.role === "floor") return false;
  if (dataset === "ledger") return can(user, "inventory.view");
  return can(user, "export.run") && can(user, "view_amount");
}

export type ExportParams = { from?: string | null; to?: string | null; month?: string | null };
export type ExportTable = { dataset: ExportDataset; header: string[]; rows: CsvCell[][]; /** 파일 이름에 붙는 기간 표시 */ period: string };

const yn = (value: boolean) => (value ? "Y" : "N");

/** 데이터셋의 머리글과 행. 금액이 담기는 데이터셋은 호출하는 쪽이 권한을 확인한 뒤 부른다(`runExport`). */
export async function buildExport(dataset: ExportDataset, params: ExportParams, asOf: string, db: DbOrTx = getDb()): Promise<ExportTable> {
  const amount = { includeAmount: true };
  const range: DateRange = parseRange(params.from, params.to, asOf);
  const period = `${range.from}~${range.to}`;
  switch (dataset) {
    case "sales": {
      const rows = await listSalesInvoices({ from: range.from, to: range.to, limit: EXPORT_ROW_LIMIT }, amount, db);
      return {
        dataset,
        period,
        header: ["매출일", "매출번호", "구분", "거래처", "출고·반품번호", "품목", "통화", "합계(문서 통화)", "공급가(원)", "부가세(원)", "합계(원)", "매출원가(원)", "매출총이익(원)", "원가 미확정 포함"],
        rows: [...rows].reverse().map((r) => [
          r.recognizedOn,
          r.invoiceNo,
          SALES_INVOICE_KIND_LABELS[r.kind],
          r.partnerName,
          r.sourceNo,
          r.lines.map((l) => `${l.itemName} ${dec(l.qty).toString()}${l.unit}`).join(" / "),
          r.currency,
          r.totalAmount,
          r.supplyAmountKrw,
          r.vatAmountKrw,
          r.totalAmountKrw,
          r.costAmount,
          toAmount(dec(r.supplyAmountKrw ?? "0").minus(r.costAmount ?? "0")),
          yn(r.hasUncosted),
        ]),
      };
    }
    case "purchases": {
      const rows = await listPurchaseInvoices({ from: range.from, to: range.to, limit: EXPORT_ROW_LIMIT }, amount, db);
      return {
        dataset,
        period,
        header: ["매입일", "입고번호", "공급처", "품목", "수량", "단위", "구매발주", "단가", "공급가", "부가세", "합계"],
        rows: [...rows].reverse().map((r) => [r.invoicedOn, r.receiptNo, r.partnerName, r.itemName, r.qty, r.unit, r.poNo, r.unitPrice, r.supplyAmount, r.vatAmount, r.totalAmount]),
      };
    }
    case "payments": {
      const rows = await listPayments({ from: range.from, to: range.to, limit: EXPORT_ROW_LIMIT }, amount, db);
      return {
        dataset,
        period,
        header: ["일자", "구분", "거래처", "금액", "수단", "메모", "등록자"],
        rows: [...rows].reverse().map((r) => [r.paidOn, PAYMENT_DIRECTION_LABELS[r.direction], r.partnerName, r.amount, r.method, r.note, r.createdByName]),
      };
    }
    case "partner-balances": {
      const balances = (await getPartnerBalances(range.to, amount, db))!;
      return {
        dataset,
        period: range.to,
        header: ["거래처코드", "거래처", "매출 합계", "입금", "미수금", "매입 합계", "지급", "미지급금"],
        rows: balances.rows.map((r) => [r.code, r.name, r.salesTotal, r.received, r.receivable, r.purchaseTotal, r.paid, r.payable]),
      };
    }
    case "stock": {
      const overview = await getStockOverview({}, asOf, { includeCost: true }, db);
      const rows: CsvCell[][] = [];
      for (const i of overview) {
        for (const l of i.lots) {
          for (const w of l.warehouses) {
            rows.push([i.code, i.name, ITEM_TYPE_LABELS[i.itemType], i.unit, l.lotNo, w.warehouseName, w.qty, l.manufacturedOn, l.expiresOn, LOT_STATE_LABELS[l.state], l.unitCost, l.unitCost === null ? null : toAmount(dec(w.qty).times(l.unitCost))]);
          }
        }
      }
      return { dataset, period: asOf, header: ["품목코드", "품목", "유형", "단위", "LOT", "창고", "수량", "제조일자", "소비기한", "상태", "단가", "금액"], rows };
    }
    case "ledger": {
      const rows = await listMovements({ from: range.from, to: range.to, limit: MOVEMENT_EXPORT_LIMIT }, db);
      return {
        dataset,
        period,
        header: ["일시", "품목코드", "품목", "LOT", "창고", "유형", "수량", "단위", "사유", "처리자"],
        rows: [...rows].reverse().map((r) => [formatDateTime(r.movedAt), r.itemCode, r.itemName, r.lotNo, r.warehouseName, MOVE_TYPE_LABELS[r.moveType], r.qty, r.unit, r.reason, r.actorName]),
      };
    }
    case "orders": {
      const lines = await db
        .select({
          orderNo: salesOrder.orderNo,
          orderedOn: salesOrder.orderedOn,
          dueOn: salesOrder.dueOn,
          status: salesOrder.status,
          currency: salesOrder.currency,
          exchangeRate: salesOrder.exchangeRate,
          partnerCode: partner.code,
          partnerName: partner.name,
          region: partner.region,
          lineNo: salesOrderLine.lineNo,
          lineDueOn: salesOrderLine.dueOn,
          itemCode: item.code,
          itemName: item.name,
          unit: item.unit,
          qty: salesOrderLine.qty,
          unitPrice: salesOrderLine.unitPrice,
        })
        .from(salesOrderLine)
        .innerJoin(salesOrder, eq(salesOrder.id, salesOrderLine.salesOrderId))
        .innerJoin(partner, eq(partner.id, salesOrder.partnerId))
        .innerJoin(item, eq(item.id, salesOrderLine.itemId))
        .where(and(ne(salesOrder.status, "cancelled"), eq(salesOrderLine.isCancelled, false), gte(salesOrder.orderedOn, range.from), lte(salesOrder.orderedOn, range.to)))
        .orderBy(asc(salesOrder.orderedOn), asc(salesOrder.id), asc(salesOrderLine.lineNo));
      return {
        dataset,
        period,
        header: ["발주번호", "발주일", "납기", "거래처코드", "거래처", "국내·해외", "상태", "통화", "환율", "줄", "품목코드", "품목", "수량", "단위", "단가", "발주 금액(문서 통화)", "발주 금액(원)"],
        rows: lines.map((l) => {
          const docAmount = dec(l.qty).times(l.unitPrice);
          return [l.orderNo, l.orderedOn, l.lineDueOn ?? l.dueOn, l.partnerCode, l.partnerName, PARTNER_REGION_LABELS[l.region], l.status === "closed" ? "종결" : "진행", l.currency, dec(l.exchangeRate).toString(), l.lineNo, l.itemCode, l.itemName, l.qty, l.unit, l.unitPrice, toAmount(docAmount), toAmount(docAmount.times(l.exchangeRate))];
        }),
      };
    }
    case "pnl": {
      const month = parseMonth(params.month) ?? monthStartOf(asOf);
      const trend = (await getPnlTrend(month, TREND_MONTHS, asOf, amount, db))!;
      return {
        dataset,
        period: `${trend[0].month.slice(0, 7)}~${month.slice(0, 7)}`,
        header: ["월", "매출(공급가)", "매출원가", "매출총이익", "매출총이익률(%)", "기타비용", "영업이익", "영업이익률(%)", "원가 미확정 포함"],
        rows: trend.map((m) => [m.month.slice(0, 7), m.sales, m.cost, m.grossProfit, m.grossPct, m.otherCost, m.operatingProfit, m.operatingPct, yn(m.hasUncosted)]),
      };
    }
  }
}

export type ExportResponse = { status: 401 | 403 | 404 } | { status: 200; csv: string; asciiName: string; fileName: string; rowCount: number };

/**
 * 요청 하나를 처리한다: 로그인(401) → 데이터셋 이름(404) → 권한(403) → CSV. 비밀번호 변경 대상 계정은 403.
 * `user` 는 Route Handler 가 `getCurrentUser()` 로 읽어 넘긴다.
 */
export async function runExport(
  user: (AuthUser & { mustChangePassword?: boolean }) | null,
  dataset: string,
  params: ExportParams,
  asOf: string,
  db: DbOrTx = getDb(),
): Promise<ExportResponse> {
  if (!user) return { status: 401 };
  if (!isExportDataset(dataset)) return { status: 404 };
  if (user.mustChangePassword || !canExport(user, dataset)) return { status: 403 };
  const table = await buildExport(dataset, params, asOf, db);
  const stamp = table.period.replace(/-/g, "").replace("~", "-");
  return {
    status: 200,
    csv: toCsv(table.header, table.rows),
    asciiName: `oneflow-${dataset}-${stamp}.csv`,
    fileName: `${EXPORT_LABELS[dataset]} ${table.period}.csv`,
    rowCount: table.rows.length,
  };
}

/** 화면의 "내려받기" 링크 주소 */
export function exportHref(dataset: ExportDataset, params: ExportParams = {}): string {
  const query = new URLSearchParams();
  if (params.from) query.set("from", params.from);
  if (params.to) query.set("to", params.to);
  if (params.month) query.set("month", params.month.slice(0, 7));
  const text = query.toString();
  return `/api/export/${dataset}${text ? `?${text}` : ""}`;
}
