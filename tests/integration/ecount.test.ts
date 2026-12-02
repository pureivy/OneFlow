import { asc, eq, like, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appSetting, auditLog, item, purchaseReceipt, salesInvoice, salesReturnLine } from "@/db/schema";
import { createSession } from "@/lib/auth-core";
import type { AuthUser } from "@/lib/authz";
import { setTestClock } from "@/lib/clock";
import { CSV_BOM, parseCsv } from "@/lib/csv";
import { dec, toAmount } from "@/lib/decimal";
import { setSetting } from "@/lib/settings";
import { listPurchaseInvoices, listSalesInvoices } from "@/modules/finance/queries";
import { DEFAULT_ECOUNT_COLUMNS, DEFAULT_ECOUNT_COMMON, DEFAULT_ECOUNT_HEADERS, ECOUNT_SEQ_OVERFLOW_MESSAGE, columnsFromHeaders, parseHeaderPaste, sourceCheckText } from "@/modules/reports/ecount-format";
import { ECOUNT_COLUMNS_KEYS, ECOUNT_COMMON_KEY, buildEcountExport, canEditEcount, canUseEcount, getEcountColumns, getEcountCommon, getEcountOptions, runEcountDownload } from "@/modules/reports/ecount-queries";
import { resetEcountColumns, saveEcountColumns, saveEcountCommon } from "@/modules/reports/ecount-service";
import { getMonthlyPnl } from "@/modules/reports/queries";
import { createReturn, inspectReturn, receiveReturn } from "@/modules/shipping/service";
import { createTestUser, resetAndSeed, testDb } from "../helpers/db";
import { setRequestToken } from "../helpers/next-context";
import { FLOW_D9 as D9, FLOW_NOW as NOW, FLOW_TODAY as TODAY, createFlow, type Flow } from "./flow-fixture";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", async () => (await import("../helpers/next-context")).headersMock);
vi.mock("next/navigation", async () => (await import("../helpers/next-context")).navigationMock);
vi.mock("next/cache", async () => (await import("../helpers/next-context")).cacheMock);

/**
 * 이카운트 올리기 자료: docs/plan.md 5절 시나리오(기본 시드 + flow-fixture)로 판매·구매 줄과 합계를 검산한다.
 * 고정하는 것: 공급가액 합 = 같은 기간 화면의 매출(공급가, 반품 제외)·매입 합, 반품 제외 건수, 외화·영세율 줄, 설정 저장·권한.
 */
const AMOUNT = { includeAmount: true };
const RANGE = { from: TODAY, to: D9 };

const CEO: AuthUser = { id: 1, role: "ceo", isAdmin: false, departmentFunction: null };
const SALES_STAFF: AuthUser = { id: 2, role: "staff", isAdmin: false, departmentFunction: "sales" };
const ADMIN_STAFF: AuthUser = { id: 3, role: "staff", isAdmin: false, departmentFunction: "admin" };
const PRODUCTION_MANAGER: AuthUser = { id: 4, role: "manager", isAdmin: false, departmentFunction: "production" };
const LOGISTICS_STAFF: AuthUser = { id: 5, role: "staff", isAdmin: false, departmentFunction: "logistics" };
const FLOOR: AuthUser = { id: 6, role: "floor", isAdmin: false, departmentFunction: null };

const sumOf = (values: (string | null)[]) => toAmount(values.reduce((s, v) => s.plus(v ?? "0"), dec(0)));

describe("이카운트 올리기 자료", () => {
  let flow: Flow;

  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetAndSeed();
    flow = await createFlow();
  });

  /** 5절: 발주 320 → 생산 196 → 출고 200(12-01)·116(12-09) → 구매발주 A 500kg × 4,000 입고(12-09) */
  async function fullFlow() {
    const o = await flow.order("320");
    await flow.produce();
    const sh1 = await flow.ship(o.id, o.lines[0].id, "200");
    const sh2 = await flow.ship(o.id, o.lines[0].id, "116", D9);
    const po = await flow.purchaseOrder([{ itemId: flow.items["RM-001"], qty: "500", unitPrice: "4000" }]);
    const [line] = (await flow.db.execute(sql`select id from purchase_order_line where purchase_order_id = ${po.id}`)).rows as { id: number }[];
    await flow.receive([{ itemId: flow.items["RM-001"], warehouseId: flow.warehouses["WH-C"], qty: "500", manufacturedOn: "2026-12-07", purchaseOrderLineId: line.id }], { day: D9 });
    return { order: o, sh1, sh2 };
  }

  const ok = async (kind: "sales" | "purchases", range = RANGE) => {
    const data = await buildEcountExport(kind, range);
    if (!data.ok) throw new Error(data.error);
    return data;
  };

  it("5절 판매: 품목 줄 1개 = 1행, 매출 1건 = 순번 1개. 공급가액 합 = 화면의 매출 9,480,000(기본 열 구성)", async () => {
    const { sh1, sh2 } = await fullFlow();
    const invoices = await flow.db.select().from(salesInvoice).orderBy(asc(salesInvoice.id));
    expect(invoices.map((i) => i.invoiceNo)).toEqual(["SI-2612-0001", "SI-2612-0002"]);

    const data = await ok("sales");
    expect(data.isDefault).toBe(true);
    expect(data.columns.map((c) => c.header)).toEqual([...DEFAULT_ECOUNT_HEADERS]);
    // 일자, 순번, 거래처코드, 거래처명, 창고, 거래유형, 통화, 환율, 품목코드, 품목명, 규격, 수량, 단가, 외화금액, 공급가액, 부가세, 적요
    expect(data.matrix).toEqual([
      ["20261201", "1", "C001", "[샘플] 거래처 A", "", "", "", "", "FG-001", "[샘플] 제품 1", "", "200", "30000", "", "6000000", "600000", `SI-2612-0001 ${sh1.shipmentNo}`],
      ["20261209", "2", "C001", "[샘플] 거래처 A", "", "", "", "", "FG-001", "[샘플] 제품 1", "", "116", "30000", "", "3480000", "348000", `SI-2612-0002 ${sh2.shipmentNo}`],
    ]);
    expect(data.text).toBe(data.matrix.map((r) => r.join("\t")).join("\n"));
    expect(data.text).not.toContain("일자");
    expect(data.summary).toEqual({ lineCount: 2, voucherCount: 2, supply: "9480000.00", vat: "948000.00", total: "10428000.00" });
    expect(data.warnings).toEqual([]);
    // 공통 설정이 비어 있으면 거래유형·창고 칸이 빈 채로 나간다는 것을 자료 단위로 알린다(줄 경고가 아니다)
    expect(data.notices).toEqual([expect.stringContaining("거래유형 칸이 2줄 비어 있습니다"), expect.stringContaining("창고 칸이 2줄 비어 있습니다")]);
    expect(data.excludedReturns).toBe(0);

    // 화면과 같은 숫자: 구매·재무 > 매출 목록의 공급가 합, 보고 > 월 손익의 매출
    const screen = await listSalesInvoices(RANGE, AMOUNT);
    expect(data.summary.supply).toBe(sumOf(screen.filter((r) => r.kind === "sale").map((r) => r.supplyAmountKrw)));
    expect(data.summary.vat).toBe(sumOf(screen.filter((r) => r.kind === "sale").map((r) => r.vatAmountKrw)));
    expect(data.summary.supply).toBe((await getMonthlyPnl("2026-12-01", D9, AMOUNT))!.sales);
    expect(data.sourceSupply).toBe(data.summary.supply);
    // 줄 값은 매출 줄 스냅샷 그대로다(원화는 이미 원 단위)
    expect(invoices.map((i) => [i.lines[0].qty, i.lines[0].unitPrice, i.lines[0].supplyAmount, i.lines[0].vatAmount])).toEqual([["200.000", "30000.00", "6000000.00", "600000.00"], ["116.000", "30000.00", "3480000.00", "348000.00"]]);

    // 기간으로 자른다: 12-09 하루 → 순번은 다시 1부터
    const d9 = await ok("sales", { from: D9, to: D9 });
    expect(d9.matrix.map((r) => [r[0], r[1], r[14]])).toEqual([["20261209", "1", "3480000"]]);
    expect((await ok("sales", { from: "2026-11-01", to: "2026-11-30" })).matrix).toEqual([]);
  });

  it("5절 구매: 입고 1행 = 1행, 같은 입고번호 = 같은 순번. 공급가액 합 = 화면의 매입 합. 단가 없는 입고는 건수만 알린다", async () => {
    await fullFlow();
    // 사무 입고(금액 권한자, 단가 직접 입력) 한 번에 두 품목 → 같은 입고번호. 수량 소수 셋째 자리는 경고
    await flow.receive(
      [
        { itemId: flow.items["SM-001"], warehouseId: flow.warehouses["WH-A"], qty: "10.125", unitPrice: "1000", manufacturedOn: "2026-12-07" },
        { itemId: flow.items["PK-001"], warehouseId: flow.warehouses["WH-A"], qty: "100", unitPrice: "500" },
      ],
      { actor: flow.admin, canSetPrice: true, day: D9 },
    );
    // 패드 입고(단가 없음) → 매입이 없어 자료에 들어가지 않는다
    await flow.receive([{ itemId: flow.items["PK-001"], warehouseId: flow.warehouses["WH-A"], qty: "7" }], { day: D9 });
    const receipts = await flow.db.select({ receiptNo: purchaseReceipt.receiptNo, unitPrice: purchaseReceipt.unitPrice }).from(purchaseReceipt).orderBy(asc(purchaseReceipt.id));
    const [first, second] = [receipts[0].receiptNo, receipts[1].receiptNo];
    expect(receipts.map((r) => r.receiptNo)).toEqual([first, second, second, receipts[3].receiptNo]);
    expect(first).not.toBe(second);

    await flow.tx((t) => saveEcountCommon(t, { actor: flow.admin, common: { defaultWarehouse: "100", warehouseMap: { "WH-C": "200" }, vatType: { sales: { taxable: "91", zero: "92" }, purchases: { taxable: "11", zero: "12" } }, currencyMap: {} } }));
    const data = await ok("purchases");
    // 구매 줄에는 구매용 거래유형 코드가 들어간다(판매용 91·92 가 아니다). 코드가 다 채워져 알림이 없다
    expect(data.notices).toEqual([]);
    const sm = toAmount(dec("10.125").times(1000).round(0, 1));
    expect(data.matrix).toEqual([
      ["20261209", "1", "V001", "[샘플] 공급처 C", "200", "11", "", "", "RM-001", "[샘플] 원재료 A", "", "500", "4000", "", "2000000", "200000", first],
      ["20261209", "2", "V001", "[샘플] 공급처 C", "100", "11", "", "", "SM-001", "[샘플] 부재료 B", "", "10.125", "1000", "", "10125", "1013", second],
      ["20261209", "2", "V001", "[샘플] 공급처 C", "100", "11", "", "", "PK-001", "[샘플] 포장재 박스", "", "100", "500", "", "50000", "5000", second],
    ]);
    expect(sm).toBe("10125.00");
    expect(data.summary).toEqual({ lineCount: 3, voucherCount: 2, supply: "2060125.00", vat: "206013.00", total: "2266138.00" });
    expect(data.warnings).toEqual([{ row: 2, message: expect.stringContaining("수량 10.125 이 소수 2자리를 넘습니다") }]);
    expect(data.unpricedReceipts).toBe(1);

    const screen = await listPurchaseInvoices(RANGE, AMOUNT);
    expect(screen).toHaveLength(3);
    expect(data.summary.supply).toBe(sumOf(screen.map((r) => r.supplyAmount)));
    expect(data.summary.vat).toBe(sumOf(screen.map((r) => r.vatAmount)));
    expect(data.summary.total).toBe(sumOf(screen.map((r) => r.totalAmount)));
    // 기간 밖
    expect((await ok("purchases", { from: TODAY, to: "2026-12-08" })).matrix).toEqual([]);
  });

  it("반품 매출은 넣지 않고 건수만 알린다. 외화·영세율 줄은 통화·환율·외화금액 + 원화 공급가액, 부가세 0, 영세율 거래유형", async () => {
    const o = await flow.order("10");
    const sh = await flow.ship(o.id, o.lines[0].id, "10");
    const other = await flow.order("4", { item: "FG-002", unitPrice: "10000.00", partner: "C002" });
    const sh2 = await flow.ship(other.id, other.lines[0].id, "4");
    const [pick] = await flow.picksOf(sh.id);
    const ret = await flow.tx((t) => createReturn(t, { actor: flow.logistics, input: { shipmentId: sh.id, kind: "return", reason: "[테스트] 반품", lines: [{ shipmentPickId: pick.id, qty: "2" }] }, today: TODAY, now: NOW }));
    await flow.tx((t) => receiveReturn(t, { actor: flow.logistics, returnId: ret.id, now: NOW }));
    const [line] = await flow.db.select().from(salesReturnLine).where(eq(salesReturnLine.salesReturnId, ret.id));
    await flow.tx((t) => inspectReturn(t, { actor: flow.logistics, input: { returnId: ret.id, lines: [{ lineId: line.id, disposition: "restock", warehouseId: flow.warehouses["WH-F"] }] }, now: NOW }));
    await flow.db.update(item).set({ spec: '"1kg"\t× 10' }).where(eq(item.id, flow.items["FG-002"]));
    await flow.tx((t) => saveEcountCommon(t, { actor: flow.admin, common: { defaultWarehouse: "100", warehouseMap: { "WH-F": "300" }, vatType: { sales: { taxable: "11", zero: "12" }, purchases: { taxable: "21", zero: "22" } }, currencyMap: { USD: "00001" } } }));

    const invoices = await flow.db.select().from(salesInvoice).orderBy(asc(salesInvoice.id));
    expect(invoices.map((i) => i.kind)).toEqual(["sale", "sale", "return"]);

    const data = await ok("sales", { from: TODAY, to: TODAY });
    expect(data.excludedReturns).toBe(1);
    expect(data.matrix).toEqual([
      ["20261201", "1", "C001", "[샘플] 거래처 A", "300", "11", "", "", "FG-001", "[샘플] 제품 1", "", "10", "30000", "", "300000", "30000", `${invoices[0].invoiceNo} ${sh.shipmentNo}`],
      // 해외 거래처(USD, 환율 1,400): 4 × 10,000 USD = 40,000 USD → 56,000,000원. 제품 2 는 냉장 창고(대응 없음 → 기본 100). 규격의 탭은 빈칸으로
      ["20261201", "2", "C002", "[샘플] 해외 거래처 B", "100", "12", "00001", "1400", "FG-002", "[샘플] 제품 2", '"1kg" × 10', "4", "10000", "40000", "56000000", "0", `${invoices[1].invoiceNo} ${sh2.shipmentNo}`],
    ]);
    expect(data.matrix.every((r) => r.every((cell) => !/[\t\n]/.test(cell)))).toBe(true);
    // 큰따옴표는 바꾸지 않고, 큰따옴표로 시작하는 칸(규격)이 있는 줄에 경고를 붙인다
    expect(data.warnings).toEqual([{ row: 2, message: expect.stringContaining('큰따옴표(")로 시작하는 칸이 있습니다("1kg" × 10)') }]);
    // 합계는 반품을 뺀 매출만이다: 화면 목록의 '매출' 구분 합과 같고, 반품까지 뺀 월 손익의 매출(− 60,000)과는 다르다
    expect(data.summary).toMatchObject({ lineCount: 2, voucherCount: 2, supply: "56300000.00", vat: "30000.00" });
    const screen = await listSalesInvoices({ from: TODAY, to: TODAY }, AMOUNT);
    expect(data.summary.supply).toBe(sumOf(screen.filter((r) => r.kind === "sale").map((r) => r.supplyAmountKrw)));
    expect((await getMonthlyPnl("2026-12-01", TODAY, AMOUNT))!.sales).toBe("56240000.00");
    // 통화 대응을 지우면 OneFlow 통화 코드 그대로
    await flow.tx((t) => saveEcountCommon(t, { actor: flow.admin, common: {} }));
    expect((await ok("sales", { from: TODAY, to: TODAY })).matrix.map((r) => [r[4], r[5], r[6]])).toEqual([["", "", ""], ["", "", "USD"]]);

    // 해외 거래처를 국내로 바꾼 뒤에도 그 전표의 부가세는 0 이다: 영세율 코드를 넣지 않고(과세 코드) 그 줄에 경고한다
    await flow.tx((t) => saveEcountCommon(t, { actor: flow.admin, common: { vatType: { sales: { taxable: "11", zero: "12" } } } }));
    await flow.db.execute(sql`update partner set region = 'domestic' where code = 'C002'`);
    const moved = await ok("sales", { from: TODAY, to: TODAY });
    expect(moved.matrix.map((r) => r[5])).toEqual(["11", "11"]);
    expect(moved.warnings).toEqual([{ row: 2, message: expect.stringContaining("국내 거래처인데 부가세가 0") }, { row: 2, message: expect.stringContaining("큰따옴표") }]);
    await flow.db.execute(sql`update partner set region = 'overseas' where code = 'C002'`);
    expect((await ok("sales", { from: TODAY, to: TODAY })).matrix.map((r) => r[5])).toEqual(["11", "12"]);

    // 외화 매출의 원화 환산에 원 미만이 있으면: 자료는 원 단위(전표의 마지막 줄에서 머리 금액의 반올림과 맞춘다), 화면 합과의 차이를 문구로 알린다
    await flow.db.execute(sql`update sales_invoice set supply_amount_krw = supply_amount_krw + 0.40, total_amount_krw = total_amount_krw + 0.40, lines = jsonb_set(lines, '{0,supplyAmountKrw}', '"56000000.40"') where id = ${invoices[1].id}`);
    const fx = await ok("sales", { from: TODAY, to: TODAY });
    expect(fx.matrix[1][14]).toBe("56000000");
    expect([fx.sourceSupply, fx.summary.supply]).toEqual(["56300000.40", "56300000.00"]);
    expect(fx.sourceSupply).toBe(sumOf((await listSalesInvoices({ from: TODAY, to: TODAY }, AMOUNT)).filter((r) => r.kind === "sale").map((r) => r.supplyAmountKrw)));
    expect(sourceCheckText(fx.sourceSupply, fx.summary.supply)).toBe("외화 전표의 원화 환산을 전표마다 원 단위로 반올림해 공급가액 합과 0.40원 차이가 납니다(전표당 0.5원 이내).");
    expect(sourceCheckText(data.sourceSupply, data.summary.supply)).toBe("공급가액 합과 같습니다.");
  });

  it("서식 저장: 붙여넣은 머리글 순서대로 내보낸다. 짝 없는 열은 빈 칸, 고정값은 모든 줄에. 감사 기록이 남고, 되돌리면 기본 구성", async () => {
    await fullFlow();
    const columns = columnsFromHeaders(parseHeaderPaste("일자\t순번\t거래처코드\t거래처명\t업체전화번호\t출하창고\t거래유형\t품목코드\t수량\t단가(vat포함)\t단가\t공급가액\t부가세\t부서\t판매No.").headers);
    expect(columns.filter((c) => c.source === "blank").map((c) => c.header)).toEqual(["업체전화번호", "부서", "판매No."]);
    columns[13] = { header: "부서", source: "fixed", fixed: "001" };
    columns[14] = { header: "판매No.", source: "docNo" };

    const saved = await flow.tx((t) => saveEcountColumns(t, { actor: flow.admin, kind: "sales", columns }));
    expect(saved).toMatchObject({ changed: true });
    expect(await getEcountColumns("sales")).toEqual({ columns, isDefault: false });
    expect((await getEcountColumns("purchases")).isDefault).toBe(true);
    // 같은 내용을 다시 저장하면 바뀐 것이 없다
    expect((await flow.tx((t) => saveEcountColumns(t, { actor: flow.admin, kind: "sales", columns }))).changed).toBe(false);

    const data = await ok("sales");
    expect(data.isDefault).toBe(false);
    expect(data.matrix).toEqual([
      ["20261201", "1", "C001", "[샘플] 거래처 A", "", "", "", "FG-001", "200", "33000", "30000", "6000000", "600000", "001", "SI-2612-0001"],
      ["20261209", "2", "C001", "[샘플] 거래처 A", "", "", "", "FG-001", "116", "33000", "30000", "3480000", "348000", "001", "SI-2612-0002"],
    ]);

    // 머리글 포함 내려받기: 같은 열 + 머리글 1줄(기존 CSV 규칙)
    const res = await runEcountDownload(CEO, "sales", RANGE, D9);
    if (res.status !== 200) throw new Error(`status ${res.status}`);
    expect(res.csv.startsWith(CSV_BOM)).toBe(true);
    expect(parseCsv(res.csv)).toEqual([columns.map((c) => c.header), ...data.matrix]);
    expect(res).toMatchObject({ asciiName: "oneflow-ecount-sales-20261201-20261209.csv", fileName: "이카운트 판매 2026-12-01~2026-12-09.csv", rowCount: 2 });

    // 거부: 모양이 깨진 열, 전부 비워 둔 열
    await expect(flow.tx((t) => saveEcountColumns(t, { actor: flow.admin, kind: "sales", columns: [{ header: "일자", source: "nope" }] }))).rejects.toThrow("서식의 열 구성을 읽을 수 없습니다");
    await expect(flow.tx((t) => saveEcountColumns(t, { actor: flow.admin, kind: "sales", columns: [{ header: "미수금", source: "blank" }] }))).rejects.toThrow("값을 넣을 열이 하나도 없습니다");
    await expect(flow.tx((t) => saveEcountCommon(t, { actor: flow.admin, common: { defaultWarehouse: "1".repeat(31) } }))).rejects.toThrow("공통 설정을 읽을 수 없습니다");

    // 뜻이 모호한 머리글(거래처·품목·구분·창고)은 제안만 한다: 확인 전에는 저장을 거부하고(화면이 아니라 service 가), 확인하면 저장한다
    const vague = columnsFromHeaders(parseHeaderPaste("일자\t거래처\t품목\t수량").headers);
    expect(vague.map((c) => c.source)).toEqual(["date", "partnerName", "itemName", "qty"]);
    await expect(flow.tx((t) => saveEcountColumns(t, { actor: flow.admin, kind: "purchases", columns: vague }))).rejects.toThrow('뜻이 모호한 머리글의 값을 확인해 주세요: 2열 "거래처", 3열 "품목"');
    await expect(flow.tx((t) => saveEcountColumns(t, { actor: flow.admin, kind: "purchases", columns: DEFAULT_ECOUNT_COLUMNS }))).rejects.toThrow('5열 "창고"');
    expect((await getEcountColumns("purchases")).isDefault).toBe(true);
    const checked = [vague[0], { ...vague[1], confirmed: true as const }, { header: "품목", source: "itemCode" as const }, vague[3]];
    await flow.tx((t) => saveEcountColumns(t, { actor: flow.admin, kind: "purchases", columns: checked }));
    expect(await getEcountColumns("purchases")).toEqual({ columns: [{ header: "일자", source: "date" }, { header: "거래처", source: "partnerName", confirmed: true }, { header: "품목", source: "itemCode" }, { header: "수량", source: "qty" }], isDefault: false });
    expect((await flow.tx((t) => saveEcountColumns(t, { actor: flow.admin, kind: "purchases", columns: checked }))).changed).toBe(false);
    await flow.tx((t) => resetEcountColumns(t, { actor: flow.admin, kind: "purchases" }));

    // 감사 기록: 열 구성 저장 1건(전·후), 되돌리기 1건
    expect((await flow.tx((t) => resetEcountColumns(t, { actor: flow.admin, kind: "sales" }))).changed).toBe(true);
    expect((await flow.tx((t) => resetEcountColumns(t, { actor: flow.admin, kind: "sales" }))).changed).toBe(false);
    expect((await getEcountColumns("sales")).isDefault).toBe(true);
    const audits = await flow.db.select({ action: auditLog.action, entityId: auditLog.entityId, userId: auditLog.userId }).from(auditLog).where(eq(auditLog.entityId, ECOUNT_COLUMNS_KEYS.sales)).orderBy(asc(auditLog.id));
    expect(audits).toEqual([
      { action: "create", entityId: ECOUNT_COLUMNS_KEYS.sales, userId: flow.admin.id },
      { action: "delete", entityId: ECOUNT_COLUMNS_KEYS.sales, userId: flow.admin.id },
    ]);
  });

  it("저장된 설정이 깨져 있으면 기본 구성으로 돌아간다. 공통 설정의 선택지는 사용 중인 창고와 원화 아닌 통화다", async () => {
    await setSetting(flow.db, ECOUNT_COLUMNS_KEYS.purchases, { not: "an array" });
    await setSetting(flow.db, ECOUNT_COMMON_KEY, "문자열");
    expect(await getEcountColumns("purchases")).toEqual({ columns: [...DEFAULT_ECOUNT_COLUMNS], isDefault: true });
    expect(await getEcountCommon()).toEqual(DEFAULT_ECOUNT_COMMON);
    expect((await ok("purchases")).matrix).toEqual([]);
    expect(await getEcountOptions()).toEqual({ warehouses: [{ code: "WH-A", name: "[샘플] 상온 창고" }, { code: "WH-C", name: "[샘플] 냉장 창고" }, { code: "WH-F", name: "[샘플] 냉동 창고" }], currencies: ["USD"] });
    // 공통 설정 저장은 감사 기록에 전·후가 남는다
    await flow.tx((t) => saveEcountCommon(t, { actor: flow.admin, common: { defaultWarehouse: "100" } }));
    const [audit] = await flow.db.select().from(auditLog).where(eq(auditLog.entityId, ECOUNT_COMMON_KEY));
    expect(audit).toMatchObject({ action: "update", entityTable: "app_setting", before: DEFAULT_ECOUNT_COMMON, after: { ...DEFAULT_ECOUNT_COMMON, defaultWarehouse: "100" } });
  });

  it("전표가 9,999건을 넘으면 만들지 않고 기간을 나누라고 안내한다(9,999건까지는 만든다)", async () => {
    // 입고번호가 서로 다른 매입 n건을 한 트랜잭션에서 넣어 보고 되돌린다(LOT·원장은 만들지 않는다)
    const withPurchases = (n: number, check: (t: Parameters<Parameters<Flow["tx"]>[0]>[0]) => Promise<void>) =>
      expect(
        flow.tx(async (t) => {
          await t.execute(sql`
            with r as (
              insert into purchase_receipt (receipt_no, partner_id, item_id, warehouse_id, qty, unit_price, received_on)
              select 'PR-X-' || lpad(g::text, 5, '0'), ${flow.partners["V001"]}, ${flow.items["RM-001"]}, ${flow.warehouses["WH-C"]}, 1, 4000, ${TODAY}::date from generate_series(1, ${n}::int) g
              returning id, partner_id, received_on
            )
            insert into purchase_invoice (purchase_receipt_id, partner_id, invoiced_on, supply_amount, vat_amount, total_amount)
            select id, partner_id, received_on, 4000, 400, 4400 from r`);
          await check(t);
          throw new Error("rollback");
        }),
      ).rejects.toThrow("rollback");

    await withPurchases(10_000, async (t) => {
      expect(await buildEcountExport("purchases", { from: TODAY, to: TODAY }, t)).toMatchObject({ ok: false, error: ECOUNT_SEQ_OVERFLOW_MESSAGE });
      expect(await runEcountDownload(CEO, "purchases", { from: TODAY, to: TODAY }, TODAY, t)).toEqual({ status: 400, error: ECOUNT_SEQ_OVERFLOW_MESSAGE });
    });
    await withPurchases(9_999, async (t) => {
      const data = await buildEcountExport("purchases", { from: TODAY, to: TODAY }, t);
      if (!data.ok) throw new Error(data.error);
      expect(data.summary).toEqual({ lineCount: 9_999, voucherCount: 9_999, supply: "39996000.00", vat: "3999600.00", total: "43995600.00" });
      expect([data.matrix[0][1], data.matrix[9_998][1], data.matrix[9_998][16]]).toEqual(["1", "9999", "PR-X-09999"]);
    });
    expect((await ok("purchases", { from: TODAY, to: TODAY })).matrix).toEqual([]);
  });

  it("권한: 보기·만들기는 export.run + view_amount(대표·관리·영업), 설정 저장은 finance.edit + view_amount(대표·관리). 현장 단말·생산·물류는 못 쓴다", async () => {
    expect([CEO, SALES_STAFF, ADMIN_STAFF, PRODUCTION_MANAGER, LOGISTICS_STAFF, FLOOR, null].map((u) => [canUseEcount(u), canEditEcount(u)])).toEqual([[true, true], [true, false], [true, true], [false, false], [false, false], [false, false], [false, false]]);
    for (const kind of ["sales", "purchases"]) {
      expect((await runEcountDownload(null, kind, {}, TODAY)).status).toBe(401);
      expect((await runEcountDownload(FLOOR, kind, {}, TODAY)).status).toBe(403);
      expect((await runEcountDownload(PRODUCTION_MANAGER, kind, {}, TODAY)).status).toBe(403);
      expect((await runEcountDownload(LOGISTICS_STAFF, kind, {}, TODAY)).status).toBe(403);
      expect((await runEcountDownload({ ...CEO, mustChangePassword: true }, kind, {}, TODAY)).status).toBe(403);
      // 자료가 없어도 머리글만 있는 CSV 가 나온다
      const empty = await runEcountDownload(SALES_STAFF, kind, {}, TODAY);
      expect(empty.status === 200 && parseCsv(empty.csv)).toEqual([[...DEFAULT_ECOUNT_HEADERS]]);
    }
    expect((await runEcountDownload(CEO, "payments", {}, TODAY)).status).toBe(404);
    expect((await runEcountDownload(null, "payments", {}, TODAY)).status).toBe(401);

    // Server Action: 영업 부서장은 저장하지 못하고(finance.edit 없음), 관리 직원은 저장한다
    const { saveEcountColumnsAction, saveEcountCommonAction, resetEcountColumnsAction } = await import("@/modules/reports/actions");
    const form = (values: Record<string, string>) => {
      const data = new FormData();
      for (const [key, value] of Object.entries(values)) data.set(key, value);
      return data;
    };
    const actAs = async (role: "manager" | "staff", departmentFunction: "sales" | "admin") => {
      const user = await createTestUser({ role, departmentFunction });
      const { token } = await createSession(testDb(), { userId: user.userId, role, now: new Date() });
      setRequestToken(token);
    };
    const columns = JSON.stringify([{ header: "일자", source: "date" }, { header: "미수금", source: "blank" }]);
    await actAs("manager", "sales");
    expect(await saveEcountColumnsAction(null, form({ kind: "sales", columns }))).toMatchObject({ ok: false });
    expect(await saveEcountCommonAction(null, form({ common: "{}" }))).toMatchObject({ ok: false });
    expect(await resetEcountColumnsAction(null, form({ kind: "sales" }))).toMatchObject({ ok: false });
    expect(await flow.db.select().from(appSetting).where(like(appSetting.key, "ecount_%"))).toEqual([]);

    await actAs("staff", "admin");
    expect(await saveEcountColumnsAction(null, form({ kind: "purchases", columns }))).toEqual({ ok: true, message: "구매 서식 2열을 저장했습니다." });
    expect(await saveEcountColumnsAction(null, form({ kind: "purchases", columns: "{깨진 글" }))).toMatchObject({ ok: false });
    expect(await saveEcountColumnsAction(null, form({ kind: "returns", columns }))).toMatchObject({ ok: false });
    expect(await saveEcountCommonAction(null, form({ common: JSON.stringify({ defaultWarehouse: "100", vatType: { purchases: { taxable: "11" } } }) }))).toEqual({ ok: true, message: "공통 설정을 저장했습니다." });
    expect((await getEcountColumns("purchases")).columns).toEqual([{ header: "일자", source: "date" }, { header: "미수금", source: "blank" }]);
    expect(await getEcountCommon()).toMatchObject({ defaultWarehouse: "100", vatType: { sales: { taxable: "", zero: "" }, purchases: { taxable: "11", zero: "" } } });
    expect(await resetEcountColumnsAction(null, form({ kind: "purchases" }))).toEqual({ ok: true, message: "구매 서식을 기본 구성으로 되돌렸습니다." });
    expect((await getEcountColumns("purchases")).isDefault).toBe(true);
    setRequestToken(null);
  });
});
