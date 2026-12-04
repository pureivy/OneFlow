import { and, asc, eq, gt, gte, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { item, partner, purchaseInvoice, purchaseReceipt, salesInvoice, shipment, shipmentPick, warehouse } from "@/db/schema";
import { can, type AuthUser } from "@/lib/authz";
import { toCsv } from "@/lib/csv";
import { getDb, type DbOrTx } from "@/lib/db";
import { dec, toAmount } from "@/lib/decimal";
import { getSetting } from "@/lib/settings";
import {
  DEFAULT_ECOUNT_COLUMNS,
  DEFAULT_ECOUNT_COMMON,
  ECOUNT_KIND_LABELS,
  ECOUNT_MAX_SEQ,
  ECOUNT_SEQ_OVERFLOW_MESSAGE,
  blankCodeNotices,
  buildEcountRows,
  isEcountKind,
  quoteWarnings,
  renderEcountRows,
  sanitizeColumns,
  sanitizeCommon,
  toPasteText,
  type EcountColumn,
  type EcountCommon,
  type EcountDoc,
  type EcountKind,
  type EcountSummary,
} from "./ecount-format";
import { parseRange, type DateRange } from "./period";

/**
 * "이카운트 올리기 자료"의 조회. 형식 규칙은 `ecount-format.ts`(순수 함수)에 있고 여기서는 설정과 전표를 읽어 넘긴다.
 * Next API 를 쓰지 않는다(통합 테스트가 직접 부른다). **금액이 곧 내용이라 부르는 쪽이 `canUseEcount(user)` 를 먼저 확인한다.**
 *
 * - 판매 = `sales_invoice`(kind = 'sale')의 줄 스냅샷(`lines`). 품목 줄 1개 = 1행, 매출 1건 = 순번 1개. 일자 = 매출 인식일.
 *   **반품 매출(kind = 'return')은 넣지 않고 건수만 돌려준다**(음수 줄을 이카운트가 어떻게 받는지 확인하지 못했다).
 * - 구매 = `purchase_invoice`(입고 1행 = 1행). 같은 (매입일, 입고번호, 공급처) = 순번 1개. 일자 = 매입일(= 입고일).
 *   단가가 없어 매입이 아직 없는 입고는 들어가지 않고 건수만 돌려준다.
 * - 거래처·품목 코드는 OneFlow 의 코드 그대로다(이카운트에 같은 코드로 등록돼 있다는 가정). 규격은 지금의 품목 기준정보에서 읽는다
 *   (매출 스냅샷에 규격이 없다).
 * - 합계: 공급가액의 합 = 같은 기간 화면의 매출(공급가, 반품 제외)·매입 합(tests/integration/ecount.test.ts 가 고정).
 * - 영세율 = 해외 거래처(`partner.region = 'overseas'`)이면서 전표의 부가세가 0. 금액만으로는 정하지 않는다
 *   (국내 거래처의 공급가 1~4원 전표는 부가세가 반올림으로 0 이지만 과세다). 어긋난 전표는 `buildEcountRows` 가 경고한다.
 *   외화 매출은 전표마다 원 미만을 반올림하므로 그 합이 화면 합(`sourceSupply`)과 전표당 0.5원 안에서 다를 수 있다.
 */
export const ECOUNT_COLUMNS_KEYS: Record<EcountKind, string> = { sales: "ecount_columns_sales", purchases: "ecount_columns_purchases" };
export const ECOUNT_COMMON_KEY = "ecount_common";

/** 보기·자료 만들기: export.run + view_amount(대표·시스템 관리자, 관리·영업). 현장 단말은 못 쓴다. */
export function canUseEcount(user: AuthUser | null | undefined): boolean {
  return !!user && user.role !== "floor" && can(user, "export.run") && can(user, "view_amount");
}

/** 설정 저장: finance.edit + view_amount(대표·시스템 관리자, 관리 부서). */
export function canEditEcount(user: AuthUser | null | undefined): boolean {
  return !!user && user.role !== "floor" && can(user, "finance.edit") && can(user, "view_amount");
}

export type EcountColumnSetting = { columns: EcountColumn[]; /** 저장한 서식이 없어 기본(추정) 구성을 쓰는 중 */ isDefault: boolean };

/** 저장된 열 구성. 없거나 모양이 깨졌으면 기본 구성(추정)으로 돌아간다. */
export async function getEcountColumns(kind: EcountKind, db: DbOrTx = getDb()): Promise<EcountColumnSetting> {
  const saved = sanitizeColumns(await getSetting(ECOUNT_COLUMNS_KEYS[kind], db));
  return saved ? { columns: saved, isDefault: false } : { columns: DEFAULT_ECOUNT_COLUMNS.map((c) => ({ ...c })), isDefault: true };
}

export async function getEcountCommon(db: DbOrTx = getDb()): Promise<EcountCommon> {
  return sanitizeCommon(await getSetting(ECOUNT_COMMON_KEY, db)) ?? { ...DEFAULT_ECOUNT_COMMON };
}

/** 공통 설정 화면의 선택지: 사용 중인 창고와, 거래처에 쓰인 원화 아닌 통화 */
export async function getEcountOptions(db: DbOrTx = getDb()): Promise<{ warehouses: { code: string; name: string }[]; currencies: string[] }> {
  const warehouses = await db.select({ code: warehouse.code, name: warehouse.name }).from(warehouse).where(eq(warehouse.isActive, true)).orderBy(asc(warehouse.code));
  const currencies = await db.selectDistinct({ currency: partner.currency }).from(partner).where(ne(partner.currency, "KRW")).orderBy(asc(partner.currency));
  return { warehouses, currencies: currencies.map((c) => c.currency) };
}

export type EcountSource = {
  docs: EcountDoc[];
  /** 화면의 매출(공급가, 반품 제외)·매입 합 — 원 미만까지 그대로 */
  sourceSupply: string;
  sourceVat: string;
  /** 판매: 넣지 않은 반품 매출 건수 */
  excludedReturns: number;
  /** 구매: 단가가 없어 매입이 없는 입고 건수 */
  unpricedReceipts: number;
  /** 전표가 9,999건을 넘어 읽지 않았다 */
  overflow: boolean;
};

async function loadSalesDocs(range: DateRange, db: DbOrTx): Promise<EcountSource> {
  const inRange = and(gte(salesInvoice.recognizedOn, range.from), lte(salesInvoice.recognizedOn, range.to));
  const [counts] = await db
    .select({
      sales: sql<number>`count(*) filter (where ${salesInvoice.kind} = 'sale')::int`,
      returns: sql<number>`count(*) filter (where ${salesInvoice.kind} = 'return')::int`,
    })
    .from(salesInvoice)
    .where(inRange);
  const base = { docs: [], sourceSupply: "0.00", sourceVat: "0.00", excludedReturns: counts.returns, unpricedReceipts: 0 };
  if (counts.sales > ECOUNT_MAX_SEQ) return { ...base, overflow: true };

  const invoices = await db
    .select({
      id: salesInvoice.id,
      invoiceNo: salesInvoice.invoiceNo,
      recognizedOn: salesInvoice.recognizedOn,
      partnerCode: partner.code,
      partnerName: partner.name,
      region: partner.region,
      currency: salesInvoice.currency,
      exchangeRate: salesInvoice.exchangeRate,
      supplyAmount: salesInvoice.supplyAmount,
      vatAmount: salesInvoice.vatAmount,
      supplyAmountKrw: salesInvoice.supplyAmountKrw,
      vatAmountKrw: salesInvoice.vatAmountKrw,
      lines: salesInvoice.lines,
      shipmentNo: shipment.shipmentNo,
    })
    .from(salesInvoice)
    .innerJoin(partner, eq(partner.id, salesInvoice.partnerId))
    .leftJoin(shipment, eq(shipment.id, salesInvoice.shipmentId))
    // 매출 취소된 매출(cancel 행이 있는 출고)은 넣지 않는다(2026-12-04 — 이미 넘긴 자료는 이카운트에서 직접 고친다)
    .where(and(inRange, eq(salesInvoice.kind, "sale"), sql`not exists (select 1 from sales_invoice c where c.kind = 'cancel' and c.shipment_id = ${salesInvoice.shipmentId})`))
    .orderBy(asc(salesInvoice.recognizedOn), asc(salesInvoice.id));

  const itemIds = [...new Set(invoices.flatMap((inv) => inv.lines.map((l) => l.itemId)))];
  const specs = new Map((itemIds.length > 0 ? await db.select({ id: item.id, spec: item.spec }).from(item).where(inArray(item.id, itemIds)) : []).map((r) => [r.id, r.spec]));
  const lineIds = [...new Set(invoices.flatMap((inv) => inv.lines.map((l) => l.shipmentLineId).filter((id): id is number => id !== null)))];
  const picked =
    lineIds.length > 0
      ? await db
          .selectDistinct({ lineId: shipmentPick.shipmentLineId, code: warehouse.code })
          .from(shipmentPick)
          .innerJoin(warehouse, eq(warehouse.id, shipmentPick.warehouseId))
          .where(and(inArray(shipmentPick.shipmentLineId, lineIds), gt(shipmentPick.pickedQty, "0")))
          .orderBy(asc(shipmentPick.shipmentLineId), asc(warehouse.code))
      : [];
  const warehousesByLine = new Map<number, string[]>();
  for (const p of picked) warehousesByLine.set(p.lineId, [...(warehousesByLine.get(p.lineId) ?? []), p.code]);

  let supply = dec(0);
  let vat = dec(0);
  const docs = invoices.map((inv): EcountDoc => {
    supply = supply.plus(inv.supplyAmountKrw);
    vat = vat.plus(inv.vatAmountKrw);
    return {
      date: inv.recognizedOn,
      docNo: inv.invoiceNo,
      note: inv.shipmentNo ? `${inv.invoiceNo} ${inv.shipmentNo}` : inv.invoiceNo,
      partnerCode: inv.partnerCode,
      partnerName: inv.partnerName,
      currency: inv.currency,
      exchangeRate: inv.exchangeRate,
      overseas: inv.region === "overseas",
      supplyAmountKrw: inv.supplyAmountKrw,
      vatAmountKrw: inv.vatAmountKrw,
      lines: inv.lines.map((l) => ({
        itemCode: l.itemCode,
        itemName: l.itemName,
        spec: specs.get(l.itemId) ?? null,
        qty: l.qty,
        unitPrice: l.unitPrice,
        supplyAmount: l.supplyAmount,
        vatAmount: l.vatAmount,
        supplyAmountKrw: l.supplyAmountKrw,
        warehouseCodes: l.shipmentLineId === null ? [] : (warehousesByLine.get(l.shipmentLineId) ?? []),
      })),
    };
  });
  return { ...base, docs, sourceSupply: toAmount(supply), sourceVat: toAmount(vat), overflow: false };
}

async function loadPurchaseDocs(range: DateRange, db: DbOrTx): Promise<EcountSource> {
  const [unpriced] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(purchaseReceipt)
    .leftJoin(purchaseInvoice, eq(purchaseInvoice.purchaseReceiptId, purchaseReceipt.id))
    .where(and(isNull(purchaseInvoice.id), isNull(purchaseReceipt.cancelledAt), gte(purchaseReceipt.receivedOn, range.from), lte(purchaseReceipt.receivedOn, range.to)));
  const rows = await db
    .select({
      invoicedOn: purchaseInvoice.invoicedOn,
      receiptNo: purchaseReceipt.receiptNo,
      partnerId: purchaseInvoice.partnerId,
      partnerCode: partner.code,
      partnerName: partner.name,
      region: partner.region,
      itemCode: item.code,
      itemName: item.name,
      spec: item.spec,
      qty: purchaseReceipt.qty,
      unitPrice: sql<string | null>`coalesce(${purchaseInvoice.unitPrice}, ${purchaseReceipt.unitPrice})`,
      supplyAmount: purchaseInvoice.supplyAmount,
      vatAmount: purchaseInvoice.vatAmount,
      warehouseCode: warehouse.code,
    })
    .from(purchaseInvoice)
    .innerJoin(purchaseReceipt, eq(purchaseReceipt.id, purchaseInvoice.purchaseReceiptId))
    .innerJoin(partner, eq(partner.id, purchaseInvoice.partnerId))
    .innerJoin(item, eq(item.id, purchaseReceipt.itemId))
    .innerJoin(warehouse, eq(warehouse.id, purchaseReceipt.warehouseId))
    .where(
      and(
        gte(purchaseInvoice.invoicedOn, range.from),
        lte(purchaseInvoice.invoicedOn, range.to),
        // 되돌림 행과 되돌려진 매입은 넣지 않는다(입고 취소·단가 정정, 2026-12-04 — 정정한 새 매입만 나간다. 이미 넘긴 자료는 이카운트에서 직접 고친다)
        eq(purchaseInvoice.kind, "purchase"),
        sql`not exists (select 1 from purchase_invoice r where r.reverses_id = ${purchaseInvoice.id})`,
      ),
    )
    .orderBy(asc(purchaseInvoice.invoicedOn), asc(purchaseReceipt.receiptNo), asc(purchaseInvoice.partnerId), asc(purchaseInvoice.id));

  type Group = { doc: EcountDoc; supply: ReturnType<typeof dec>; vat: ReturnType<typeof dec> };
  const groups = new Map<string, Group>();
  let supply = dec(0);
  let vat = dec(0);
  for (const r of rows) {
    const key = `${r.invoicedOn}|${r.receiptNo}|${r.partnerId}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        supply: dec(0),
        vat: dec(0),
        doc: { date: r.invoicedOn, docNo: r.receiptNo, note: r.receiptNo, partnerCode: r.partnerCode, partnerName: r.partnerName, currency: "KRW", exchangeRate: "1", overseas: r.region === "overseas", supplyAmountKrw: "0", vatAmountKrw: "0", lines: [] },
      };
      groups.set(key, g);
    }
    g.supply = g.supply.plus(r.supplyAmount);
    g.vat = g.vat.plus(r.vatAmount);
    supply = supply.plus(r.supplyAmount);
    vat = vat.plus(r.vatAmount);
    g.doc.lines.push({ itemCode: r.itemCode, itemName: r.itemName, spec: r.spec, qty: r.qty, unitPrice: r.unitPrice ?? "0", supplyAmount: r.supplyAmount, vatAmount: r.vatAmount, supplyAmountKrw: r.supplyAmount, warehouseCodes: [r.warehouseCode] });
  }
  const docs = [...groups.values()].map((g): EcountDoc => ({ ...g.doc, supplyAmountKrw: toAmount(g.supply), vatAmountKrw: toAmount(g.vat) }));
  if (docs.length > ECOUNT_MAX_SEQ) return { docs: [], sourceSupply: "0.00", sourceVat: "0.00", excludedReturns: 0, unpricedReceipts: unpriced.n, overflow: true };
  return { docs, sourceSupply: toAmount(supply), sourceVat: toAmount(vat), excludedReturns: 0, unpricedReceipts: unpriced.n, overflow: false };
}

export async function loadEcountSource(kind: EcountKind, range: DateRange, db: DbOrTx = getDb()): Promise<EcountSource> {
  return kind === "sales" ? loadSalesDocs(range, db) : loadPurchaseDocs(range, db);
}

export type EcountWarning = { /** 자료의 몇 번째 줄인가(1부터) */ row: number; message: string };

export type EcountExport = {
  kind: EcountKind;
  range: DateRange;
  columns: EcountColumn[];
  isDefault: boolean;
  excludedReturns: number;
  unpricedReceipts: number;
} & (
  | { ok: false; error: string }
  | {
      ok: true;
      /** 머리글 없는 칸 배열(열 설정 순서) */
      matrix: string[][];
      /** 붙여넣기 글(탭 구분, 머리글 없음, 줄 끝 LF) */
      text: string;
      summary: EcountSummary;
      /** 화면의 매출(공급가, 반품 제외)·매입 합. `summary.supply` 와 다르면 외화 전표의 원 미만 반올림 때문이다 */
      sourceSupply: string;
      sourceVat: string;
      warnings: EcountWarning[];
      /** 자료 단위 알림(거래유형·창고 칸이 빈 줄 수) */
      notices: string[];
    }
);

/** 기간의 판매(구매) 전표를 저장된 열 구성대로 만든다. */
export async function buildEcountExport(kind: EcountKind, range: DateRange, db: DbOrTx = getDb()): Promise<EcountExport> {
  // 차례로 읽는다(트랜잭션을 넘겨받으면 한 커넥션이라 겹쳐 보낼 수 없다).
  const setting = await getEcountColumns(kind, db);
  const common = await getEcountCommon(db);
  const source = await loadEcountSource(kind, range, db);
  const head = { kind, range, columns: setting.columns, isDefault: setting.isDefault, excludedReturns: source.excludedReturns, unpricedReceipts: source.unpricedReceipts };
  if (source.overflow) return { ...head, ok: false, error: ECOUNT_SEQ_OVERFLOW_MESSAGE };
  const built = buildEcountRows(kind, source.docs, common);
  if (!built.ok) return { ...head, ok: false, error: built.error };
  const matrix = renderEcountRows(setting.columns, built.rows);
  const warnings = [...built.rows.flatMap((row, index) => row.warnings.map((message) => ({ row: index + 1, message }))), ...quoteWarnings(matrix)].sort((a, b) => a.row - b.row);
  const notices = blankCodeNotices(kind, setting.columns, built.rows);
  return { ...head, ok: true, matrix, text: toPasteText(matrix), summary: built.summary, sourceSupply: source.sourceSupply, sourceVat: source.sourceVat, warnings, notices };
}

export type EcountDownload = { status: 401 | 403 | 404 } | { status: 400; error: string } | { status: 200; csv: string; asciiName: string; fileName: string; rowCount: number };

/**
 * "머리글 포함 내려받기"(`GET /api/export/ecount/[kind]`)의 본체: 로그인(401) → 종류(404) → 권한(403) → CSV.
 * 엑셀에서 열어 서식과 대조하는 용도다(기존 CSV 규칙: BOM·CRLF·수식 방지 접두). **이카운트에 붙여넣는 것은 화면의 글상자다.**
 */
export async function runEcountDownload(
  user: (AuthUser & { mustChangePassword?: boolean }) | null,
  kind: string,
  params: { from?: string | null; to?: string | null },
  asOf: string,
  db: DbOrTx = getDb(),
): Promise<EcountDownload> {
  if (!user) return { status: 401 };
  if (!isEcountKind(kind)) return { status: 404 };
  if (user.mustChangePassword || !canUseEcount(user)) return { status: 403 };
  const range = parseRange(params.from, params.to, asOf);
  const built = await buildEcountExport(kind, range, db);
  if (!built.ok) return { status: 400, error: built.error };
  const stamp = `${range.from}-${range.to}`.replace(/(\d{4})-(\d{2})-(\d{2})/g, "$1$2$3");
  return {
    status: 200,
    csv: toCsv(built.columns.map((c) => c.header), built.matrix),
    asciiName: `oneflow-ecount-${kind}-${stamp}.csv`,
    fileName: `이카운트 ${ECOUNT_KIND_LABELS[kind]} ${range.from}~${range.to}.csv`,
    rowCount: built.matrix.length,
  };
}

/** 화면의 "머리글 포함 내려받기" 주소 */
export function ecountDownloadHref(kind: EcountKind, range: DateRange): string {
  return `/api/export/ecount/${kind}?from=${range.from}&to=${range.to}`;
}
