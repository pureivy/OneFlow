import { readFileSync } from "node:fs";
import { and, asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auditLog, item, lot, partner, payment, purchaseInvoice, purchaseOrder, purchaseOrderLine, purchaseReceipt, qcCheck, salesInvoice, salesOrderLine, salesReturnLine, shipmentLine, shipmentPick, warehouse } from "@/db/schema";
import { setTestClock } from "@/lib/clock";
import { dec, toAmount } from "@/lib/decimal";
import { UserError } from "@/lib/errors";
import { cancelPurchaseOrder, closePurchaseOrder, createPurchaseOrder, updatePurchaseOrder } from "@/modules/finance/purchase-service";
import { getFinanceSummary, getPartnerBalances, getPartnerLedger, listOpenPurchaseLines, listPayments, listPurchaseInvoices, listPurchaseOrders, listSalesInvoices, listUnpricedReceipts, summarizePayments, summarizePurchaseInvoices, summarizeSalesInvoices, countLiveSales } from "@/modules/finance/queries";
import { createPayment, deletePayment } from "@/modules/finance/service";
import { cancelPurchaseReceipt, correctPurchaseReceiptPrice, receivePurchase, setPurchaseReceiptPrice, type PurchaseLine } from "@/modules/inventory/operations";
import { getAvailableQty } from "@/modules/inventory/queries";
import { adjustStock, receiveStock } from "@/modules/inventory/service";
import { createOrder } from "@/modules/orders/service";
import type { OrderLineInput } from "@/modules/orders/validators";
import { getWorkOrder } from "@/modules/production/plan-queries";
import { listMaterialCandidates } from "@/modules/production/result-queries";
import { completeWorkOrder, registerProductionResult, saveLaborRate, startWorkOrder } from "@/modules/production/result-service";
import { createWorkOrder, releaseWorkOrder } from "@/modules/production/service";
import { cancelShipment, confirmShipment, createReturn, createShipment, inspectReturn, officeConfirmShipment, pickShipment, receiveReturn } from "@/modules/shipping/service";
import { getStatement } from "@/modules/shipping/ship-queries";
import { createFieldWorker, createTestUser, resetAndSeed, testDb } from "../helpers/db";

/**
 * M10 재무: 출고 확정 → 매출(금액 = 거래명세서, 원가 = LOT 단가 × 수량), 반품 → 음수 매출, 구매발주 → 입고 → 매입,
 * 단가 미입력 입고, 입금·지급, 거래처 잔액·원장. 기본 시드(docs/plan.md 5절 시작 상태, 기준일 2026-12-01) 위에서 확인한다.
 * 금액 기준: 손익은 공급가, 거래처 잔액은 부가세 포함 합계.
 */
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T09:00:00+09:00");
const D9 = "2026-12-09";
const NOW9 = new Date("2026-12-09T09:00:00+09:00");
const AMOUNT = { includeAmount: true };

const orderLine = (itemId: number, qty: string, extra: Partial<OrderLineInput> = {}): OrderLineInput => ({ id: undefined, itemId, qty, unitPrice: "30000.00", dueOn: null, note: null, isCancelled: false, ...extra });

describe("재무(M10)", () => {
  let ceo: { id: number };
  let sales: { id: number };
  let logistics: { id: number };
  let planner: { id: number };
  let admin: { id: number };
  let pad: { id: number; actingEmployeeId: number };
  let worker2: number;
  let items: Record<string, number>;
  let partners: Record<string, number>;
  let warehouses: Record<string, number>;

  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetAndSeed();
    ceo = { id: (await createTestUser({ role: "ceo" })).userId };
    sales = { id: (await createTestUser({ role: "manager", departmentFunction: "sales" })).userId };
    logistics = { id: (await createTestUser({ role: "manager", departmentFunction: "logistics" })).userId };
    planner = { id: (await createTestUser({ role: "manager", departmentFunction: "production" })).userId };
    admin = { id: (await createTestUser({ role: "staff", departmentFunction: "admin" })).userId };
    pad = { id: (await createTestUser({ role: "floor" })).userId, actingEmployeeId: (await createFieldWorker()).employeeId };
    worker2 = (await createFieldWorker()).employeeId;
    const db = testDb();
    items = Object.fromEntries((await db.select({ id: item.id, code: item.code }).from(item)).map((r) => [r.code, r.id]));
    partners = Object.fromEntries((await db.select({ id: partner.id, code: partner.code }).from(partner)).map((r) => [r.code, r.id]));
    warehouses = Object.fromEntries((await db.select({ id: warehouse.id, code: warehouse.code }).from(warehouse)).map((r) => [r.code, r.id]));
    await db.update(qcCheck).set({ isRequired: false });
  });

  // ── 도우미 ──
  const tx = testDb().transaction.bind(testDb());
  const available = async (code: string, asOf = TODAY) => (await getAvailableQty([items[code]], asOf)).get(items[code]);
  const invoices = () => testDb().select().from(salesInvoice).orderBy(asc(salesInvoice.id));
  const picksOf = (shipmentId: number) =>
    testDb()
      .select({ id: shipmentPick.id, lineId: shipmentPick.shipmentLineId, lotId: shipmentPick.lotId, warehouseId: shipmentPick.warehouseId, allocated: shipmentPick.allocatedQty, picked: shipmentPick.pickedQty })
      .from(shipmentPick)
      .innerJoin(shipmentLine, eq(shipmentLine.id, shipmentPick.shipmentLineId))
      .where(eq(shipmentLine.shipmentId, shipmentId))
      .orderBy(asc(shipmentPick.id));

  async function order(qty: string, options: { partner?: string; item?: string; unitPrice?: string } = {}) {
    const created = await tx((t) =>
      createOrder(t, {
        actor: sales,
        input: { partnerId: partners[options.partner ?? "C001"], orderedOn: TODAY, dueOn: "2026-12-08", exchangeRate: options.partner === "C002" ? "1400" : null, shipTo: null, partnerOrderRef: null, note: null, lines: [orderLine(items[options.item ?? "FG-001"], qty, options.unitPrice ? { unitPrice: options.unitPrice } : {})] },
        today: TODAY,
        now: NOW,
      }),
    );
    const lines = await testDb().select().from(salesOrderLine).where(eq(salesOrderLine.salesOrderId, created.id)).orderBy(salesOrderLine.lineNo);
    return { ...created, lines };
  }
  const at = (day: string) => (day === D9 ? { today: D9, now: NOW9 } : { today: TODAY, now: NOW });
  /** 출고계획 → 할당대로 전부 스캔 → 확정 */
  async function ship(orderId: number, lineId: number, qty: string, day = TODAY) {
    const when = at(day);
    const sh = await tx((t) => createShipment(t, { actor: logistics, input: { kind: "normal", salesOrderId: orderId, plannedOn: when.today, lines: [{ salesOrderLineId: lineId, qty }] }, ...when }));
    await pickAndConfirm(sh.id, day);
    return sh;
  }
  async function pickAndConfirm(shipmentId: number, day = TODAY) {
    const when = at(day);
    for (const p of await picksOf(shipmentId)) await tx((t) => pickShipment(t, { actor: pad, employeeId: pad.actingEmployeeId, input: { shipmentId, lotId: p.lotId, qty: p.allocated, acceptOlderLot: true }, ...when }));
    return tx((t) => confirmShipment(t, { actor: pad, employeeId: pad.actingEmployeeId, shipmentId, partial: false, ...when }));
  }
  /** 5절 3~4번: 가공비 15,000/시간, 제품 1 생산지시 200 → 양품 196(A 410·B 100·포장재 200, 2명 × 4시간) → 단위원가 10,000 */
  async function produce196() {
    await tx((t) => saveLaborRate(t, { actor: ceo, rate: "15000" }));
    const created = await tx((t) => createWorkOrder(t, { actor: planner, input: { itemId: items["FG-001"], plannedQty: "200", plannedOn: TODAY, salesOrderLineId: null, note: null }, today: TODAY, now: NOW }));
    const view = (await getWorkOrder(created.id, TODAY))!;
    await tx((t) => releaseWorkOrder(t, { actor: planner, input: { id: created.id, version: view.version }, now: NOW }));
    await tx((t) => startWorkOrder(t, { actor: pad, workOrderId: created.id, workerEmployeeIds: [pad.actingEmployeeId, worker2], now: NOW }));
    const first = async (code: string) => {
      const [c] = await listMaterialCandidates([items[code]], TODAY);
      return { lotId: c.lotId, warehouseId: c.warehouseId };
    };
    const consumptions = [{ ...(await first("RM-001")), qty: "410" }, { ...(await first("SM-001")), qty: "100" }, { ...(await first("PK-001")), qty: "200" }];
    await tx((t) =>
      registerProductionResult(t, {
        actor: pad,
        input: { workOrderId: created.id, goodQty: "196.000", defectQty: "4.000", lossQty: "0.000", defectReason: "외관 불량", lossReason: null, warehouseId: warehouses["WH-F"], consumptions, offBomReason: null },
        today: TODAY,
        now: NOW,
      }),
    );
    await tx((t) => completeWorkOrder(t, { actor: pad, workOrderId: created.id, now: new Date("2026-12-01T13:00:00+09:00") }));
    const [made] = await testDb().select().from(lot).where(eq(lot.workOrderId, created.id));
    return made;
  }
  const po = (lines: { itemId: number; qty: string; unitPrice?: string | null }[], options: { actor?: { id: number }; canSetPrice?: boolean; partner?: string } = {}) =>
    tx((t) => createPurchaseOrder(t, { actor: options.actor ?? admin, input: { partnerId: partners[options.partner ?? "V001"], orderedOn: TODAY, expectedOn: "2026-12-05", note: "[테스트] 구매", lines }, canSetPrice: options.canSetPrice ?? true, today: TODAY, now: NOW }));
  const poLines = (orderId: number) => testDb().select().from(purchaseOrderLine).where(eq(purchaseOrderLine.purchaseOrderId, orderId)).orderBy(asc(purchaseOrderLine.lineNo));
  const poView = async (id: number, includeAmount = true) => (await listPurchaseOrders({ status: "all" }, TODAY, { includeAmount })).find((o) => o.id === id)!;
  const receive = (lines: PurchaseLine[], options: { actor?: { id: number; actingEmployeeId?: number }; canSetPrice?: boolean; partner?: string; day?: string } = {}) =>
    tx((t) => receivePurchase(t, { actor: options.actor ?? pad, partnerId: partners[options.partner ?? "V001"], lines, canSetPrice: options.canSetPrice ?? false, ...at(options.day ?? TODAY) }));
  const pay = (direction: "in" | "out", partnerCode: string, amount: string, paidOn = TODAY, today = TODAY) =>
    tx((t) => createPayment(t, { actor: admin, input: { partnerId: partners[partnerCode], direction, amount, paidOn, method: "계좌이체", note: null }, today, now: NOW }));

  it("docs/plan.md 5절 5·7·9·10번: 매출 2건(6,600,000 · 3,828,000, 원가 3,100,000), 구매 500kg → 매입·미지급금 2,200,000, 입금 6,600,000 → 미수금 3,828,000", async () => {
    const o = await order("320");
    const made = await produce196();
    expect(made.unitCost).toBe("10000.00");

    // ── 5. 1차 출고 200(80 + 40 + 80) → 매출 1건: 금액은 명세서 그대로, 원가 = 120 × 9,500 + 80 × 10,000 ──
    const first = await ship(o.id, o.lines[0].id, "200");
    const statement = (await getStatement(first.id))!.snapshot;
    let rows = await invoices();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      invoiceNo: "SI-2612-0001", kind: "sale", shipmentId: first.id, salesReturnId: null, partnerId: partners["C001"], recognizedOn: TODAY, currency: "KRW", exchangeRate: "1.000000",
      supplyAmount: statement.supplyAmount, vatAmount: statement.vatAmount, totalAmount: statement.totalAmount,
      supplyAmountKrw: "6000000.00", vatAmountKrw: "600000.00", totalAmountKrw: "6600000.00", costAmount: "1940000.00", hasUncosted: false, createdBy: pad.id,
    });
    expect(rows[0].lines).toHaveLength(1);
    expect(rows[0].lines[0]).toMatchObject({ itemId: items["FG-001"], itemCode: "FG-001", qty: "200.000", unitPrice: "30000.00", supplyAmount: "6000000.00", vatAmount: "600000.00", supplyAmountKrw: "6000000.00", costAmount: "1940000.00", uncostedQty: "0.000", salesOrderLineId: o.lines[0].id });
    expect(rows[0].lines[0].lots.map((l) => [l.qty, l.unitCost])).toEqual([["80.000", "9500.00"], ["40.000", "9500.00"], ["80.000", "10000.00"]]);
    // 재전송(같은 출고를 다시 확정): 매출은 그대로 1건
    expect((await tx((t) => confirmShipment(t, { actor: pad, employeeId: pad.actingEmployeeId, shipmentId: first.id, partial: false, today: TODAY, now: NOW }))).replayed).toBe(true);
    expect(await invoices()).toHaveLength(1);
    const audits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "sales_invoice"), eq(auditLog.entityId, String(rows[0].id))));
    expect(audits.map((a) => a.action)).toEqual(["create"]);

    // ── 7. 12-09 2차 출고 116 → 매출 3,828,000, 원가 116 × 10,000. 매출 인식일 = 출고 확정일 ──
    await ship(o.id, o.lines[0].id, "116", D9);
    rows = await invoices();
    expect(rows[1]).toMatchObject({ recognizedOn: D9, supplyAmountKrw: "3480000.00", vatAmountKrw: "348000.00", totalAmountKrw: "3828000.00", costAmount: "1160000.00" });
    const listed = await listSalesInvoices({}, AMOUNT);
    expect(listed.map((r) => [r.invoiceNo, r.totalAmountKrw, r.costAmount])).toEqual([["SI-2612-0002", "3828000.00", "1160000.00"], ["SI-2612-0001", "6600000.00", "1940000.00"]]);
    // 손익 기준(공급가): 매출 9,480,000 − 매출원가 3,100,000
    expect((await getFinanceSummary(D9, AMOUNT))!).toMatchObject({ salesMonth: "9480000.00", salesToday: "3480000.00", receivable: "10428000.00" });
    expect(toAmount(rows.reduce((s, r) => s.plus(r.costAmount), dec(0)))).toBe("3100000.00");

    // ── 9. 구매발주 A 500kg × 4,000 → 패드 입고(단가는 화면에 없고 서버가 발주 줄에서 읽는다) → 매입 2,200,000 ──
    expect(await available("RM-001", D9)).toBe("90.000");
    const purchase = await po([{ itemId: items["RM-001"], qty: "500", unitPrice: "4000" }]);
    expect(purchase.poNo).toBe("PO-2612-0001");
    const [line] = await poLines(purchase.id);
    expect((await listOpenPurchaseLines()).map((l) => ({ ...l }))).toEqual([{ lineId: line.id, poNo: "PO-2612-0001", partnerId: partners["V001"], partnerName: "[샘플] 공급처 C", expectedOn: "2026-12-05", itemId: items["RM-001"], itemCode: "RM-001", itemName: "[샘플] 원재료 A", unit: "kg", remainingQty: "500.000", hasPrice: true }]);
    const received = await receive([{ itemId: items["RM-001"], warehouseId: warehouses["WH-C"], qty: "500", manufacturedOn: "2026-12-07", purchaseOrderLineId: line.id, unitPrice: "1" }], { day: D9 });
    expect(await available("RM-001", D9)).toBe("590.000");
    const [receipt] = await testDb().select().from(purchaseReceipt).where(eq(purchaseReceipt.id, received.lines[0].receiptId));
    expect(receipt).toMatchObject({ unitPrice: "4000.00", purchaseOrderLineId: line.id, receivedOn: D9, actingEmployeeId: pad.actingEmployeeId });
    expect((await testDb().select().from(lot).where(eq(lot.id, received.lines[0].lotId)))[0].unitCost).toBe("4000.00");
    const purchases = await testDb().select().from(purchaseInvoice);
    expect(purchases).toHaveLength(1);
    expect(purchases[0]).toMatchObject({ purchaseReceiptId: receipt.id, partnerId: partners["V001"], invoicedOn: D9, supplyAmount: "2000000.00", vatAmount: "200000.00", totalAmount: "2200000.00" });
    // 전량 입고 → 자동 종결
    expect(await poView(purchase.id)).toMatchObject({ status: "closed", supplyAmount: "2000000.00" });
    expect(await listOpenPurchaseLines()).toEqual([]);
    expect(await listUnpricedReceipts()).toEqual([]);

    // ── 10. 입금 6,600,000 → 미수금 3,828,000. 미지급금 2,200,000 ──
    await pay("in", "C001", "6600000", D9, D9);
    const balances = (await getPartnerBalances(D9, AMOUNT))!;
    expect(balances).toMatchObject({ receivable: "3828000.00", payable: "2200000.00" });
    expect(balances.rows).toEqual([
      { partnerId: partners["C001"], code: "C001", name: "[샘플] 거래처 A", salesTotal: "10428000.00", received: "6600000.00", receivable: "3828000.00", purchaseTotal: "0.00", paid: "0.00", payable: "0.00" },
      { partnerId: partners["V001"], code: "V001", name: "[샘플] 공급처 C", salesTotal: "0.00", received: "0.00", receivable: "0.00", purchaseTotal: "2200000.00", paid: "0.00", payable: "2200000.00" },
    ]);
    // 날짜 기준: 12-08 까지는 1차 매출만 있다
    expect((await getPartnerBalances("2026-12-08", AMOUNT))!).toMatchObject({ receivable: "6600000.00", payable: "0.00" });
    // 거래처별 원장: 매출 → 매출 → 입금, 누계 잔액
    const ledger = (await getPartnerLedger(partners["C001"], D9, AMOUNT))!;
    expect(ledger.entries.map((e) => [e.date, e.kind, e.receivableDelta, e.receivable])).toEqual([
      [TODAY, "sale", "6600000.00", "6600000.00"],
      [D9, "sale", "3828000.00", "10428000.00"],
      [D9, "receipt_in", "-6600000.00", "3828000.00"],
    ]);
    const supplierLedger = (await getPartnerLedger(partners["V001"], D9, AMOUNT))!;
    expect(supplierLedger.entries.map((e) => [e.kind, e.ref, e.payableDelta, e.payable])).toEqual([["purchase", received.receiptNo, "2200000.00", "2200000.00"]]);
    await pay("out", "V001", "1200000", D9, D9);
    expect((await getPartnerBalances(D9, AMOUNT))!.payable).toBe("1000000.00");
    expect((await getFinanceSummary(D9, AMOUNT))!).toMatchObject({ receivable: "3828000.00", payable: "1000000.00" });

    // ── 금액 권한이 없으면 조회 함수가 금액을 주지 않는다 ──
    const hidden = { includeAmount: false };
    expect(await getPartnerBalances(D9, hidden)).toBeNull();
    expect(await getPartnerLedger(partners["C001"], D9, hidden)).toBeNull();
    expect(await getFinanceSummary(D9, hidden)).toBeNull();
    expect((await listSalesInvoices({}, hidden)).map((r) => [r.supplyAmountKrw, r.vatAmountKrw, r.totalAmountKrw, r.totalAmount, r.costAmount])).toEqual([[null, null, null, null, null], [null, null, null, null, null]]);
    expect((await listPurchaseInvoices({}, hidden)).map((r) => [r.unitPrice, r.supplyAmount, r.vatAmount, r.totalAmount])).toEqual([[null, null, null, null]]);
    expect((await listPayments({}, hidden)).map((r) => r.amount)).toEqual([null, null]);
    const hiddenPo = await poView(purchase.id, false);
    expect(hiddenPo.supplyAmount).toBeNull();
    expect(hiddenPo.lines[0]).toMatchObject({ unitPrice: null, hasPrice: true, receivedQty: "500.000", remainingQty: "0.000" });
    expect((await listPurchaseInvoices({}, AMOUNT))[0]).toMatchObject({ receiptNo: received.receiptNo, poNo: "PO-2612-0001", unitPrice: "4000.00", totalAmount: "2200000.00", itemName: "[샘플] 원재료 A" });

    // ── 목록 쪽 나누기(2026-12-04): 조건 전체의 건수·합계, offset ──
    expect(await summarizeSalesInvoices({}, AMOUNT)).toEqual({ count: 2, supply: "9480000.00", vat: "948000.00", total: "10428000.00" });
    expect(await summarizeSalesInvoices({ from: D9, to: D9, partnerId: partners["C001"] }, AMOUNT)).toEqual({ count: 1, supply: "3480000.00", vat: "348000.00", total: "3828000.00" });
    expect(await summarizeSalesInvoices({ partnerId: partners["V001"] }, AMOUNT)).toEqual({ count: 0, supply: "0.00", vat: "0.00", total: "0.00" });
    expect(await summarizeSalesInvoices({}, hidden)).toEqual({ count: 2, supply: null, vat: null, total: null });
    const newest = await listSalesInvoices({}, AMOUNT);
    expect((await listSalesInvoices({ limit: 1, offset: 1 }, AMOUNT)).map((r) => r.id)).toEqual([newest[1].id]);
    expect(await summarizePurchaseInvoices({ partnerId: partners["V001"] }, AMOUNT)).toEqual({ count: 1, supply: "2000000.00", vat: "200000.00", total: "2200000.00" });
    expect(await summarizePurchaseInvoices({}, hidden)).toEqual({ count: 1, supply: null, vat: null, total: null });
    expect(await summarizePayments({}, AMOUNT)).toEqual({ count: 2, receivedTotal: "6600000.00", paidTotal: "1200000.00" });
    expect(await summarizePayments({ partnerId: partners["V001"] }, hidden)).toEqual({ count: 1, receivedTotal: null, paidTotal: null });
    expect((await listPayments({ limit: 1, offset: 1 }, AMOUNT)).map((r) => r.direction)).toEqual([(await listPayments({}, AMOUNT))[1].direction]);
  });

  it("교환·샘플 출고는 매출을 만들지 않는다. 해외 거래처는 영세율이고 원화 환산 금액을 함께 저장한다", async () => {
    const sample = await tx((t) => createShipment(t, { actor: logistics, input: { kind: "sample", partnerId: partners["C001"], plannedOn: TODAY, lines: [{ itemId: items["FG-002"], qty: "3" }] }, today: TODAY, now: NOW }));
    await pickAndConfirm(sample.id);
    expect(await invoices()).toEqual([]);

    const o = await order("2", { partner: "C002", item: "FG-002" });
    await ship(o.id, o.lines[0].id, "2");
    const [inv] = await invoices();
    expect(inv).toMatchObject({ currency: "USD", exchangeRate: "1400.000000", supplyAmount: "60000.00", vatAmount: "0.00", totalAmount: "60000.00", supplyAmountKrw: "84000000.00", vatAmountKrw: "0.00", totalAmountKrw: "84000000.00" });
    expect(inv.lines[0]).toMatchObject({ supplyAmount: "60000.00", vatAmount: "0.00", supplyAmountKrw: "84000000.00" });
    // 미수금은 원화 환산 합계로 센다
    expect((await getPartnerBalances(TODAY, AMOUNT))!.rows).toMatchObject([{ code: "C002", receivable: "84000000.00" }]);
    expect((await listSalesInvoices({ partnerId: partners["C002"] }, AMOUNT))[0]).toMatchObject({ currency: "USD", totalAmount: "60000.00", totalAmountKrw: "84000000.00" });

    // 교환으로 접수한 반품과 그 교환 출고: 매출을 되돌리지도, 새로 만들지도 않는다
    const d = await order("10");
    const sh = await ship(d.id, d.lines[0].id, "10");
    const [pick] = await picksOf(sh.id);
    const ret = await tx((t) => createReturn(t, { actor: logistics, input: { shipmentId: sh.id, kind: "exchange", reason: "[테스트] 교환", lines: [{ shipmentPickId: pick.id, qty: "4" }] }, today: TODAY, now: NOW }));
    await tx((t) => receiveReturn(t, { actor: logistics, returnId: ret.id, now: NOW }));
    const [retLine] = await testDb().select().from(salesReturnLine).where(eq(salesReturnLine.salesReturnId, ret.id));
    await tx((t) => inspectReturn(t, { actor: logistics, input: { returnId: ret.id, lines: [{ lineId: retLine.id, disposition: "restock", warehouseId: warehouses["WH-F"] }] }, now: NOW }));
    const exchange = await tx((t) => createShipment(t, { actor: logistics, input: { kind: "exchange", salesReturnId: ret.id, plannedOn: TODAY, lines: [{ itemId: items["FG-001"], qty: "4" }] }, today: TODAY, now: NOW }));
    await pickAndConfirm(exchange.id);
    expect((await invoices()).map((r) => [r.kind, r.totalAmountKrw])).toEqual([["sale", "84000000.00"], ["sale", "330000.00"]]);
  });

  it("반품 검수 → 음수 매출 1건: 매출은 반품 수량 전부, 원가는 재입고분만 원 매출이 얼린 LOT 단가로 환입한다", async () => {
    const o = await order("100");
    const sh = await ship(o.id, o.lines[0].id, "100");
    const picks = await picksOf(sh.id);
    expect(picks.map((p) => p.picked)).toEqual(["80.000", "20.000"]);
    const ret = await tx((t) => createReturn(t, { actor: logistics, input: { shipmentId: sh.id, kind: "return", reason: "[테스트] 파손", lines: [{ shipmentPickId: picks[0].id, qty: "10" }, { shipmentPickId: picks[1].id, qty: "5" }] }, today: TODAY, now: NOW }));
    await tx((t) => receiveReturn(t, { actor: logistics, returnId: ret.id, now: NOW9 }));
    expect(await invoices()).toHaveLength(1);
    const lines = await testDb().select().from(salesReturnLine).where(eq(salesReturnLine.salesReturnId, ret.id)).orderBy(asc(salesReturnLine.id));
    await tx((t) => inspectReturn(t, { actor: logistics, input: { returnId: ret.id, lines: [{ lineId: lines[0].id, disposition: "restock", warehouseId: warehouses["WH-F"] }, { lineId: lines[1].id, disposition: "scrap" }] }, now: NOW9 }));
    const rows = await invoices();
    expect(rows).toHaveLength(2);
    // 15 × 30,000 = 450,000(부가세 45,000) 을 되돌리고, 원가는 재입고 10 × 9,500 만 환입한다(폐기 5 는 원가 그대로)
    expect(rows[1]).toMatchObject({
      kind: "return", shipmentId: null, salesReturnId: ret.id, partnerId: partners["C001"], recognizedOn: D9,
      supplyAmount: "-450000.00", vatAmount: "-45000.00", totalAmount: "-495000.00", supplyAmountKrw: "-450000.00", totalAmountKrw: "-495000.00", costAmount: "-95000.00", hasUncosted: false,
    });
    expect(rows[1].lines).toHaveLength(1);
    expect(rows[1].lines[0]).toMatchObject({ qty: "15.000", unitPrice: "30000.00", supplyAmount: "-450000.00", vatAmount: "-45000.00", costAmount: "-95000.00", lots: [{ lotId: picks[0].lotId, qty: "10.000", unitCost: "9500.00" }] });
    // 매출 인식일이 다르다: 12-01 매출 3,000,000 → 12-09 순매출 2,550,000, 미수금 3,300,000 − 495,000
    expect((await getFinanceSummary(TODAY, AMOUNT))!).toMatchObject({ salesMonth: "3000000.00", receivable: "3300000.00" });
    const summary = (await getFinanceSummary(D9, AMOUNT))!;
    expect(summary).toMatchObject({ salesMonth: "2550000.00", salesToday: "-450000.00", salesMonthCount: 1, receivable: "2805000.00" });
    expect(summary.byItem).toEqual([{ itemId: items["FG-001"], name: "[샘플] 제품 1", qty: "85.000", unit: "박스", amountKrw: "2550000.00" }]);
    expect((await getPartnerLedger(partners["C001"], D9, AMOUNT))!.entries.map((e) => [e.kind, e.receivableDelta, e.receivable])).toEqual([["sale", "3300000.00", "3300000.00"], ["return", "-495000.00", "2805000.00"]]);
    expect((await listSalesInvoices({ from: D9, to: D9 }, AMOUNT)).map((r) => [r.kind, r.sourceNo, r.shipmentId])).toEqual([["return", ret.returnNo, sh.id]]);
  });

  it("단가 없는 LOT 이 나간 매출은 원가 0·원가 미확정 표시이고, 뒤에 LOT 단가가 채워져도 매출과 반품 환입은 바뀌지 않는다", async () => {
    const [noCost] = await tx((t) => receiveStock(t, { actor: logistics, kind: "opening", lines: [{ itemId: items["SF-001"], warehouseId: warehouses["WH-C"], qty: "8", manufacturedOn: "2026-11-30", note: "[테스트] 단가 없음" }], today: TODAY, now: NOW }));
    const o = await order("5", { item: "SF-001", unitPrice: "2000.00" });
    const sh = await ship(o.id, o.lines[0].id, "5");
    const [sale] = await invoices();
    expect(sale).toMatchObject({ supplyAmountKrw: "10000.00", costAmount: "0.00", hasUncosted: true });
    expect(sale.lines[0]).toMatchObject({ costAmount: "0.00", uncostedQty: "5.000", lots: [{ lotId: noCost.lotId, qty: "5.000", unitCost: null }] });
    expect((await listSalesInvoices({}, { includeAmount: false }))[0].hasUncosted).toBe(true);

    await testDb().update(lot).set({ unitCost: "700.00" }).where(eq(lot.id, noCost.lotId));
    const [pick] = await picksOf(sh.id);
    const ret = await tx((t) => createReturn(t, { actor: logistics, input: { shipmentId: sh.id, kind: "return", reason: "[테스트] 반품", lines: [{ shipmentPickId: pick.id, qty: "2" }] }, today: TODAY, now: NOW }));
    await tx((t) => receiveReturn(t, { actor: logistics, returnId: ret.id, now: NOW }));
    const [line] = await testDb().select().from(salesReturnLine).where(eq(salesReturnLine.salesReturnId, ret.id));
    await tx((t) => inspectReturn(t, { actor: logistics, input: { returnId: ret.id, lines: [{ lineId: line.id, disposition: "restock", warehouseId: warehouses["WH-C"] }] }, now: NOW }));
    const rows = await invoices();
    expect(rows[0]).toMatchObject({ costAmount: "0.00", hasUncosted: true });
    expect(rows[1]).toMatchObject({ kind: "return", supplyAmountKrw: "-4000.00", vatAmountKrw: "-400.00", costAmount: "0.00", hasUncosted: true });
    expect(rows[1].lines[0]).toMatchObject({ uncostedQty: "2.000", lots: [{ lotId: noCost.lotId, qty: "2.000", unitCost: null }] });
  });

  it("단가 없는 패드 입고는 매입을 만들지 않고 목록에 남는다. 단가를 넣으면 매입·입고 단가·LOT 단가가 생긴다(LOT 단가는 비어 있을 때만)", async () => {
    const received = await receive([
      { itemId: items["RM-001"], warehouseId: warehouses["WH-C"], qty: "30", manufacturedOn: "2026-11-30", unitPrice: "4000" },
      { itemId: items["PK-001"], warehouseId: warehouses["WH-A"], qty: "12.5" },
    ]);
    expect(await testDb().select().from(purchaseInvoice)).toEqual([]);
    const unpriced = await listUnpricedReceipts();
    expect(unpriced.map((r) => [r.receiptNo, r.itemCode, r.qty, r.poNo])).toEqual([[received.receiptNo, "RM-001", "30.000", null], [received.receiptNo, "PK-001", "12.500", null]]);
    expect((await getPartnerBalances(TODAY, AMOUNT))!.payable).toBe("0.00");

    const [first, second] = received.lines;
    const set = (receiptId: number, unitPrice: string) => tx((t) => setPurchaseReceiptPrice(t, { actor: admin, receiptId, unitPrice, now: NOW9 }));
    await expect(set(first.receiptId, "-1")).rejects.toThrow("단가는 0 이상의 숫자로 입력해 주세요.");
    await expect(set(999999, "1")).rejects.toThrow("구매 입고를 찾을 수 없습니다.");
    expect(await set(first.receiptId, "4000")).toEqual({ receiptNo: received.receiptNo, totalAmount: "132000.00", lotCostSet: true });
    expect((await testDb().select().from(purchaseReceipt).where(eq(purchaseReceipt.id, first.receiptId)))[0].unitPrice).toBe("4000.00");
    expect((await testDb().select().from(lot).where(eq(lot.id, first.lotId)))[0].unitCost).toBe("4000.00");
    // 매입일 = 입고일(단가를 넣은 날이 아니다). 12.5 × 333.33 = 4,166.625 → 원 단위 4,167, 부가세 417
    const [inv] = await testDb().select().from(purchaseInvoice);
    expect(inv).toMatchObject({ purchaseReceiptId: first.receiptId, invoicedOn: TODAY, supplyAmount: "120000.00", vatAmount: "12000.00", totalAmount: "132000.00", createdBy: admin.id });
    await expect(set(first.receiptId, "5000")).rejects.toThrow(/이미 단가가 들어 있는 입고/);
    expect(await testDb().select().from(purchaseInvoice)).toHaveLength(1);
    // LOT 단가가 이미 있으면(다른 경로로 정해짐) 덮어쓰지 않는다
    await testDb().update(lot).set({ unitCost: "450.00" }).where(eq(lot.id, second.lotId));
    expect(await set(second.receiptId, "333.33")).toMatchObject({ totalAmount: "4584.00", lotCostSet: false });
    expect((await testDb().select().from(lot).where(eq(lot.id, second.lotId)))[0].unitCost).toBe("450.00");
    expect(await listUnpricedReceipts()).toEqual([]);
    expect((await getPartnerBalances(TODAY, AMOUNT))!.payable).toBe("136584.00");
    const audits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "purchase_receipt"), eq(auditLog.action, "update"))).orderBy(asc(auditLog.id));
    expect(audits.map((a) => [a.entityId, a.userId, (a.after as { unitPrice: string }).unitPrice])).toEqual([[String(first.receiptId), admin.id, "4000.00"], [String(second.receiptId), admin.id, "333.33"]]);
    // 금액 권한자가 사무 화면에서 단가를 넣어 입고하면 바로 매입이 생긴다. 해외 공급처는 영세율.
    await testDb().update(partner).set({ region: "overseas" }).where(eq(partner.id, partners["V001"]));
    const office = await receive([{ itemId: items["SM-001"], warehouseId: warehouses["WH-A"], qty: "10", unitPrice: "1000" }], { actor: admin, canSetPrice: true });
    expect((await testDb().select().from(purchaseInvoice).where(eq(purchaseInvoice.purchaseReceiptId, office.lines[0].receiptId)))[0]).toMatchObject({ supplyAmount: "10000.00", vatAmount: "0.00", totalAmount: "10000.00" });
  });

  it("매입 금액이 DB 한도(numeric(16,2))를 넘으면 일반 오류가 아니라 안내 문구로 거부하고 아무것도 남기지 않는다", async () => {
    // 2 × 60,000,000,000,000 = 1.2e14 ≥ 1e14
    const received = await receive([{ itemId: items["PK-001"], warehouseId: warehouses["WH-A"], qty: "2" }]);
    const receiptId = received.lines[0].receiptId;
    await expect(tx((t) => setPurchaseReceiptPrice(t, { actor: admin, receiptId, unitPrice: "60000000000000", now: NOW9 }))).rejects.toThrow(UserError);
    await expect(tx((t) => setPurchaseReceiptPrice(t, { actor: admin, receiptId, unitPrice: "60000000000000", now: NOW9 }))).rejects.toThrow("금액이 너무 큽니다");
    expect((await testDb().select().from(purchaseReceipt).where(eq(purchaseReceipt.id, receiptId)))[0].unitPrice).toBeNull();
    expect((await testDb().select().from(lot).where(eq(lot.id, received.lines[0].lotId)))[0].unitCost).toBeNull();
    // 부가세를 더해 넘는 경우도 같다: 2 × 46,000,000,000,000 = 9.2e13, × 1.1 = 1.012e14
    await expect(tx((t) => setPurchaseReceiptPrice(t, { actor: admin, receiptId, unitPrice: "46000000000000", now: NOW9 }))).rejects.toThrow("금액이 너무 큽니다");
    // 단가를 넣어 받는 사무 입고도 같은 문구로 거부되고 입고·재고가 남지 않는다
    const before = (await testDb().select().from(purchaseReceipt)).length;
    await expect(receive([{ itemId: items["PK-001"], warehouseId: warehouses["WH-A"], qty: "2", unitPrice: "60000000000000" }], { actor: admin, canSetPrice: true })).rejects.toThrow("금액이 너무 큽니다");
    expect(await testDb().select().from(purchaseReceipt)).toHaveLength(before);
    expect(await testDb().select().from(purchaseInvoice)).toEqual([]);
  });

  it("매출 취소(2026-12-04): 출고 확정과 매출을 함께 되돌리고(취소한 날의 음수 행, 원가 포함), 새 출고계획을 사무 PC 에서 확정해 다시 넣는다", async () => {
    const o = await order("100");
    const sh = await ship(o.id, o.lines[0].id, "100");
    const [sale] = await invoices();
    expect(sale).toMatchObject({ kind: "sale", supplyAmount: "3000000.00", totalAmountKrw: "3300000.00", costAmount: "950000.00" });
    expect(await available("FG-001")).toBe("20.000");

    // 물류의 일반 취소는 막힌다(매출 취소는 재무만)
    await expect(tx((t) => cancelShipment(t, { actor: logistics, shipmentId: sh.id, reason: "[테스트]", now: NOW9 }))).rejects.toThrow(/매출 취소/);
    expect(await tx((t) => cancelShipment(t, { actor: admin, shipmentId: sh.id, reason: "[테스트] 단가 오입력", now: NOW9, cancelSale: true }))).toMatchObject({ cancelInvoiceNo: expect.stringMatching(/^SI-/) });
    const [, cancel] = await invoices();
    expect(cancel).toMatchObject({ kind: "cancel", shipmentId: sh.id, recognizedOn: D9, supplyAmount: "-3000000.00", totalAmountKrw: "-3300000.00", costAmount: "-950000.00" });
    expect(cancel.lines.map((l) => l.qty)).toEqual(["-100.000"]);
    expect(await available("FG-001", D9)).toBe("120.000");
    expect((await getPartnerBalances(D9, AMOUNT))!.receivable).toBe("0.00");
    // 지난 날(확정일)의 미수금은 그대로다
    expect((await getPartnerBalances(TODAY, AMOUNT))!.receivable).toBe("3300000.00");
    expect((await getPartnerLedger(partners["C001"], D9, AMOUNT))!.entries.map((e) => e.kind)).toEqual(["sale", "cancel"]);
    await expect(tx((t) => cancelShipment(t, { actor: admin, shipmentId: sh.id, reason: "[테스트]", now: NOW9, cancelSale: true }))).rejects.toThrow("이미 취소된 출고입니다.");

    // 다시 넣기: 발주가 다시 열려 있어 새 출고계획을 만들고, 물건은 이미 나갔으므로 사무 PC 에서 할당대로 확정한다
    const again = await tx((t) => createShipment(t, { actor: logistics, input: { kind: "normal", salesOrderId: o.id, plannedOn: D9, lines: [{ salesOrderLineId: o.lines[0].id, qty: "100" }] }, today: D9, now: NOW9 }));
    await expect(tx((t) => officeConfirmShipment(t, { actor: logistics, shipmentId: again.id, reason: " ", partial: false, today: D9, now: NOW9 }))).rejects.toThrow(UserError);
    const confirmed = await tx((t) => officeConfirmShipment(t, { actor: logistics, shipmentId: again.id, reason: "[테스트] 매출 취소 뒤 다시 확정", partial: false, today: D9, now: NOW9 }));
    expect(confirmed).toMatchObject({ isPartial: false, orderStatus: "closed" });
    const [, , resale] = await invoices();
    expect(resale).toMatchObject({ kind: "sale", shipmentId: again.id, recognizedOn: D9, supplyAmount: "3000000.00", costAmount: "950000.00" });
    expect(await available("FG-001", D9)).toBe("20.000");
    expect((await getPartnerBalances(D9, AMOUNT))!.receivable).toBe("3300000.00");
    const [office] = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "shipment"), eq(auditLog.entityId, String(again.id)), eq(auditLog.action, "override")));
    expect(office.reason).toBe("[테스트] 매출 취소 뒤 다시 확정");
    // 월 매출 건수: 매출 2 − 취소 1
    expect((await getFinanceSummary(D9, AMOUNT))!.salesMonthCount).toBe(1);
    // 다른 달 매출을 이번 달에 취소하면 이번 달 건수는 음수가 아니라 0 이다(취소 행은 세지 않는다)
    expect(countLiveSales([{ kind: "cancel", shipmentId: 1 }])).toBe(0);
    expect(countLiveSales([{ kind: "sale", shipmentId: 1 }, { kind: "cancel", shipmentId: 1 }, { kind: "sale", shipmentId: 2 }, { kind: "return", shipmentId: null }])).toBe(1);
  });

  it("입고 취소(2026-12-04): 재고 adjust −, 매입은 오늘 날짜 되돌림 행, 자동 종결된 발주는 다시 열린다. LOT 을 쓴 입고·이미 취소된 입고는 거부", async () => {
    const order = await po([{ itemId: items["RM-001"], qty: "100", unitPrice: "4000" }]);
    const [line] = await poLines(order.id);
    const received = await receive([{ itemId: items["RM-001"], warehouseId: warehouses["WH-C"], qty: "100", purchaseOrderLineId: line.id }]);
    const receiptId = received.lines[0].receiptId;
    expect((await testDb().select().from(purchaseOrder).where(eq(purchaseOrder.id, order.id)))[0].status).toBe("closed");
    expect(await available("RM-001")).toBe("600.000");
    const cancel = (id: number, reason = "[테스트] 수량 오입력") => tx((t) => cancelPurchaseReceipt(t, { actor: logistics, receiptId: id, reason, today: D9, now: NOW9 }));

    await expect(cancel(receiptId, " ")).rejects.toThrow("사유를 적어 주세요.");
    expect(await cancel(receiptId)).toEqual({ receiptNo: received.receiptNo, reversedTotal: "-440000.00", reopenedOrder: true });
    expect(await available("RM-001")).toBe("500.000");
    const rows = await testDb().select().from(purchaseInvoice).orderBy(asc(purchaseInvoice.id));
    expect(rows.map((r) => [r.kind, r.invoicedOn, r.totalAmount, r.reversesId])).toEqual([["purchase", TODAY, "440000.00", null], ["reversal", D9, "-440000.00", rows[0].id]]);
    expect((await getPartnerBalances(D9, AMOUNT))!.payable).toBe("0.00");
    // 지난 날짜(입고일)의 미지급금은 그대로다(되돌림은 취소한 날에 잡힌다)
    expect((await getPartnerBalances(TODAY, AMOUNT))!.payable).toBe("440000.00");
    expect((await testDb().select().from(purchaseOrder).where(eq(purchaseOrder.id, order.id)))[0]).toMatchObject({ status: "open", closedAt: null });
    expect((await poView(order.id)).lines[0]).toMatchObject({ receivedQty: "0.000" });
    const [row] = await testDb().select().from(purchaseReceipt).where(eq(purchaseReceipt.id, receiptId));
    expect(row).toMatchObject({ cancelReason: "[테스트] 수량 오입력", cancelledBy: logistics.id });
    await expect(cancel(receiptId)).rejects.toThrow("이미 취소된 입고입니다.");
    expect((await listPurchaseInvoices({}, AMOUNT)).map((r) => [r.kind, r.live])).toEqual([["reversal", false], ["purchase", false]]);

    // 단가 없는 입고를 취소하면 되돌릴 매입이 없고, 단가 미입력 목록에서 빠진다
    const unpriced = await receive([{ itemId: items["PK-001"], warehouseId: warehouses["WH-A"], qty: "5" }]);
    expect(await cancel(unpriced.lines[0].receiptId)).toMatchObject({ reversedTotal: null, reopenedOrder: false });
    expect(await listUnpricedReceipts()).toEqual([]);

    // LOT 을 조정·출고·투입한 입고는 취소할 수 없다
    const used = await receive([{ itemId: items["SM-001"], warehouseId: warehouses["WH-A"], qty: "10", unitPrice: "1000" }], { actor: admin, canSetPrice: true });
    await tx((t) => adjustStock(t, { actor: admin, lotId: used.lines[0].lotId, warehouseId: warehouses["WH-A"], mode: "delta", qty: "-1", reason: "[테스트] 파손", now: NOW }));
    await expect(cancel(used.lines[0].receiptId)).rejects.toThrow(/이미 출고·투입·이동·조정됐습니다/);
  });

  it("입고 단가 정정(2026-12-04): 원 매입을 되돌리고 새 단가로 오늘 날짜 매입을 만든다. 입고·LOT 단가가 바뀌고 재고는 그대로", async () => {
    const received = await receive([{ itemId: items["RM-001"], warehouseId: warehouses["WH-C"], qty: "100", unitPrice: "4000" }], { actor: admin, canSetPrice: true });
    const { receiptId, lotId } = received.lines[0];
    const correct = (unitPrice: string, id = receiptId) => tx((t) => correctPurchaseReceiptPrice(t, { actor: admin, receiptId: id, unitPrice, reason: "[테스트] 단가 오입력", today: D9, now: NOW9 }));
    await expect(correct("4000")).rejects.toThrow("지금 단가와 같습니다.");
    expect(await correct("3500")).toEqual({ receiptNo: received.receiptNo, totalAmount: "385000.00" });
    expect(await available("RM-001")).toBe("600.000");
    expect((await testDb().select().from(purchaseReceipt).where(eq(purchaseReceipt.id, receiptId)))[0].unitPrice).toBe("3500.00");
    expect((await testDb().select().from(lot).where(eq(lot.id, lotId)))[0].unitCost).toBe("3500.00");
    const rows = await testDb().select().from(purchaseInvoice).orderBy(asc(purchaseInvoice.id));
    expect(rows.map((r) => [r.kind, r.invoicedOn, r.unitPrice, r.totalAmount])).toEqual([
      ["purchase", TODAY, "4000.00", "440000.00"],
      ["reversal", D9, "4000.00", "-440000.00"],
      ["purchase", D9, "3500.00", "385000.00"],
    ]);
    expect((await getPartnerBalances(D9, AMOUNT))!.payable).toBe("385000.00");
    expect((await summarizePurchaseInvoices({}, AMOUNT)).total).toBe("385000.00");
    const list = await listPurchaseInvoices({}, AMOUNT);
    expect(list.map((r) => [r.kind, r.unitPrice, r.live])).toEqual([["purchase", "3500.00", true], ["reversal", "4000.00", false], ["purchase", "4000.00", false]]);
    const ledger = (await getPartnerLedger(partners["V001"], D9, AMOUNT))!;
    expect(ledger.entries.filter((e) => e.kind === "purchase").map((e) => e.payableDelta)).toEqual(["440000.00", "-440000.00", "385000.00"]);
    // 정정한 뒤 입고를 취소하면 살아 있는 매입(새 단가)을 되돌린다
    expect(await tx((t) => cancelPurchaseReceipt(t, { actor: admin, receiptId, reason: "[테스트] 반품", today: D9, now: NOW9 }))).toMatchObject({ reversedTotal: "-385000.00" });
    expect((await getPartnerBalances(D9, AMOUNT))!.payable).toBe("0.00");
    await expect(correct("3000")).rejects.toThrow("취소된 입고입니다.");
    const unpriced = await receive([{ itemId: items["PK-001"], warehouseId: warehouses["WH-A"], qty: "5" }]);
    await expect(correct("100", unpriced.lines[0].receiptId)).rejects.toThrow(/단가 미입력 입고/);
  });

  it("0016: 매입의 단가 칸은 마이그레이션이 입고의 단가로 채운다", async () => {
    const received = await receive([{ itemId: items["RM-001"], warehouseId: warehouses["WH-C"], qty: "10", unitPrice: "4000" }], { actor: admin, canSetPrice: true });
    await testDb().update(purchaseInvoice).set({ unitPrice: null });
    const backfill = readFileSync("drizzle/0016_purchase_receipt_cancel.sql", "utf8").split("--> statement-breakpoint").find((st) => /^\s*UPDATE /m.test(st));
    expect(backfill).toBeDefined();
    await testDb().execute(sql.raw(backfill!));
    const [inv] = await testDb().select().from(purchaseInvoice).where(eq(purchaseInvoice.purchaseReceiptId, received.lines[0].receiptId));
    expect(inv.unitPrice).toBe("4000.00");
  });

  it("구매발주: 단가는 금액 권한자만, 수정은 입고 누계 아래로 줄이지 못하고, 초과 입고·다른 공급처·종결된 발주의 입고는 거부한다", async () => {
    // 금액 권한이 없는 생산 부서장이 등록하면 단가는 비고, 금액 권한자가 채운다
    const created = await po([{ itemId: items["RM-001"], qty: "100", unitPrice: "4000" }, { itemId: items["SM-001"], qty: "50" }], { actor: planner, canSetPrice: false });
    let view = await poView(created.id);
    expect(view).toMatchObject({ status: "open", partnerName: "[샘플] 공급처 C", supplyAmount: "0.00", isLate: false });
    expect(view.lines.map((l) => [l.lineNo, l.itemCode, l.qty, l.unitPrice, l.hasPrice])).toEqual([[1, "RM-001", "100.000", null, false], [2, "SM-001", "50.000", null, false]]);
    expect((await listPurchaseOrders({ status: "all" }, "2026-12-06", AMOUNT))[0].isLate).toBe(true);
    const update = (lines: { id?: number; itemId: number; qty: string; unitPrice?: string | null; isCancelled?: boolean }[], options: { version?: number; canSetPrice?: boolean; actor?: { id: number } } = {}) =>
      tx(async (t) => updatePurchaseOrder(t, { actor: options.actor ?? admin, input: { id: created.id, version: options.version ?? (await poView(created.id)).version, expectedOn: "2026-12-05", note: "[테스트] 구매", lines }, canSetPrice: options.canSetPrice ?? true, now: NOW }));
    const [l1, l2] = view.lines;
    await expect(update([{ id: l1.id, itemId: items["RM-001"], qty: "100", unitPrice: "4000" }], { version: view.version - 1 })).rejects.toThrow(/그 사이 다른 사람이/);
    await expect(update([{ id: l1.id, itemId: items["SM-001"], qty: "100" }])).rejects.toThrow(/줄의 품목은 바꿀 수 없습니다/);
    await update([{ id: l1.id, itemId: items["RM-001"], qty: "100", unitPrice: "4000" }, { id: l2.id, itemId: items["SM-001"], qty: "50", unitPrice: "1000" }]);
    view = await poView(created.id);
    expect(view.supplyAmount).toBe("450000.00");
    // 금액 권한이 없는 사람이 수량을 고쳐도 단가는 지워지지 않는다(보낸 단가는 버린다)
    await update([{ id: l1.id, itemId: items["RM-001"], qty: "120", unitPrice: "1" }, { id: l2.id, itemId: items["SM-001"], qty: "50" }], { actor: planner, canSetPrice: false });
    expect((await poLines(created.id)).map((l) => [l.qty, l.unitPrice])).toEqual([["120.000", "4000.00"], ["50.000", "1000.00"]]);

    // 입고 연결 검증
    const line = (qty: string, extra: Partial<PurchaseLine> = {}): PurchaseLine => ({ itemId: items["RM-001"], warehouseId: warehouses["WH-C"], qty, manufacturedOn: "2026-11-30", purchaseOrderLineId: l1.id, ...extra });
    await expect(receive([line("121")])).rejects.toThrow(/남은 수량 120 보다 많이 입고할 수 없습니다/);
    await expect(receive([line("70"), line("60")])).rejects.toThrow(/남은 수량 120 보다 많이/);
    await expect(receive([line("10", { itemId: items["SM-001"], warehouseId: warehouses["WH-A"] })])).rejects.toThrow(/발주한 품목과 입고 품목이 다릅니다/);
    await testDb().update(partner).set({ isSupplier: true }).where(eq(partner.id, partners["C001"]));
    await expect(receive([line("10")], { partner: "C001" })).rejects.toThrow(/이 구매발주의 공급처가 아닙니다/);
    await expect(receive([line("10", { purchaseOrderLineId: 999999 })])).rejects.toThrow("구매발주 줄을 찾을 수 없습니다.");
    expect(await testDb().select().from(purchaseReceipt)).toEqual([]);

    // 분할 입고 70 → 잔량 50. 발주 단가가 직접 넣은 단가를 이긴다
    const part = await receive([line("70", { unitPrice: "9999" })], { actor: admin, canSetPrice: true });
    expect((await testDb().select().from(purchaseReceipt).where(eq(purchaseReceipt.id, part.lines[0].receiptId)))[0].unitPrice).toBe("4000.00");
    view = await poView(created.id);
    expect(view.status).toBe("open");
    expect(view.lines.map((l) => [l.receivedQty, l.remainingQty])).toEqual([["70.000", "50.000"], ["0.000", "50.000"]]);
    expect((await listOpenPurchaseLines()).map((l) => [l.itemCode, l.remainingQty])).toEqual([["RM-001", "50.000"], ["SM-001", "50.000"]]);
    await expect(update([{ id: l1.id, itemId: items["RM-001"], qty: "69" }, { id: l2.id, itemId: items["SM-001"], qty: "50" }])).rejects.toThrow(/이미 70 입고돼 그보다 적게 줄일 수 없습니다/);
    await expect(update([{ id: l1.id, itemId: items["RM-001"], qty: "120", isCancelled: true }, { id: l2.id, itemId: items["SM-001"], qty: "50" }])).rejects.toThrow(/이미 70 입고된 줄은 취소할 수 없습니다/);
    await expect(tx((t) => cancelPurchaseOrder(t, { actor: admin, id: created.id, reason: "[테스트]", now: NOW }))).rejects.toThrow(/이미 입고된 구매발주는 취소할 수 없습니다/);
    // 남은 줄을 취소하고 1번 줄을 입고 수량에 맞추면 자동 종결된다
    expect(await update([{ id: l1.id, itemId: items["RM-001"], qty: "70", unitPrice: "4000" }, { id: l2.id, itemId: items["SM-001"], qty: "50", unitPrice: "1000", isCancelled: true }])).toEqual({ id: created.id, status: "closed" });
    await expect(receive([line("1")])).rejects.toThrow(/종결된 구매발주입니다/);
    await expect(update([{ id: l1.id, itemId: items["RM-001"], qty: "80" }])).rejects.toThrow("종결된 구매발주는 고칠 수 없습니다.");
    const [head] = await testDb().select().from(purchaseOrder).where(eq(purchaseOrder.id, created.id));
    expect(head.closedAt).not.toBeNull();

    // 단가 없는 발주 줄로 받으면: 금액 권한자가 넣은 단가를 쓰고, 패드면 단가 미입력 입고가 된다
    const second = await po([{ itemId: items["PK-001"], qty: "100" }], { actor: planner, canSetPrice: false });
    const [pk] = await poLines(second.id);
    const pkLine = (qty: string, unitPrice?: string): PurchaseLine => ({ itemId: items["PK-001"], warehouseId: warehouses["WH-A"], qty, purchaseOrderLineId: pk.id, unitPrice });
    const typed = await receive([pkLine("40", "500")], { actor: admin, canSetPrice: true });
    expect((await testDb().select().from(purchaseReceipt).where(eq(purchaseReceipt.id, typed.lines[0].receiptId)))[0].unitPrice).toBe("500.00");
    await receive([pkLine("10", "500")]);
    expect((await listUnpricedReceipts()).map((r) => [r.itemCode, r.qty, r.poNo])).toEqual([["PK-001", "10.000", second.poNo]]);
    // 사람이 종결(사유 필수) → 더 받지 않는다. 취소는 입고가 없을 때만
    await expect(tx((t) => closePurchaseOrder(t, { actor: admin, id: second.id, reason: " ", now: NOW }))).rejects.toThrow("사유를 입력해 주세요.");
    await tx((t) => closePurchaseOrder(t, { actor: admin, id: second.id, reason: "[테스트] 잔량 미입고", now: NOW }));
    await expect(receive([pkLine("1")])).rejects.toThrow(/종결된 구매발주입니다/);
    const third = await po([{ itemId: items["PK-001"], qty: "5", unitPrice: "500" }]);
    await tx((t) => cancelPurchaseOrder(t, { actor: admin, id: third.id, reason: "[테스트] 잘못 등록", now: NOW }));
    expect(await poView(third.id)).toMatchObject({ status: "cancelled" });
    expect((await listPurchaseOrders({ status: "open" }, TODAY, AMOUNT)).map((o) => o.id)).toEqual([]);
    const audits = await testDb().select({ action: auditLog.action, reason: auditLog.reason }).from(auditLog).where(and(eq(auditLog.entityTable, "purchase_order"), eq(auditLog.entityId, String(second.id)))).orderBy(asc(auditLog.id));
    expect(audits).toEqual([{ action: "create", reason: null }, { action: "status", reason: "[테스트] 잔량 미입고" }]);
    // 등록 검증
    await expect(po([])).rejects.toThrow("품목을 한 줄 이상 넣어 주세요.");
    await expect(po([{ itemId: items["RM-001"], qty: "0" }])).rejects.toThrow(/수량은 0 보다 큰 숫자/);
    await testDb().update(partner).set({ isSupplier: false }).where(eq(partner.id, partners["C001"]));
    await expect(po([{ itemId: items["RM-001"], qty: "1" }], { partner: "C001" })).rejects.toThrow(/매입처로 등록된 거래처가 아닙니다/);
  });

  it("입금·지급: 매출처에만 입금, 매입처에만 지급, 오늘까지의 날짜. 삭제는 사유 필수이고 감사 로그에 지운 행이 남는다", async () => {
    await expect(pay("in", "V001", "1000")).rejects.toThrow(/매출처가 아니라 입금을 등록할 수 없습니다/);
    await expect(pay("out", "C001", "1000")).rejects.toThrow(/매입처가 아니라 지급을 등록할 수 없습니다/);
    await expect(pay("in", "C001", "0")).rejects.toThrow("금액은 0 보다 큰 숫자로 입력해 주세요.");
    await expect(pay("in", "C001", "1000", "2026-12-02")).rejects.toThrow("입금일은 오늘보다 늦을 수 없습니다.");
    const created = await pay("in", "C001", "150000.5", "2026-11-30");
    // 받은 것이 매출보다 많으면 미수금이 음수(선수금)로 보인다
    expect((await getPartnerBalances(TODAY, AMOUNT))!).toMatchObject({ receivable: "-150000.50", payable: "0.00" });
    expect((await listPayments({}, AMOUNT))[0]).toMatchObject({ id: created.id, paidOn: "2026-11-30", direction: "in", partnerName: "[샘플] 거래처 A", amount: "150000.50", method: "계좌이체" });
    await expect(tx((t) => deletePayment(t, { actor: admin, id: created.id, reason: "" }))).rejects.toThrow("사유를 입력해 주세요.");
    await tx((t) => deletePayment(t, { actor: admin, id: created.id, reason: "[테스트] 잘못 입력" }));
    await expect(tx((t) => deletePayment(t, { actor: admin, id: created.id, reason: "[테스트]" }))).rejects.toThrow(/찾을 수 없습니다/);
    expect(await testDb().select().from(payment)).toEqual([]);
    expect((await getPartnerBalances(TODAY, AMOUNT))!.rows).toEqual([]);
    const audits = await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "payment")).orderBy(asc(auditLog.id));
    expect(audits.map((a) => [a.action, a.reason])).toEqual([["create", null], ["delete", "[테스트] 잘못 입력"]]);
    expect(audits[1].before).toMatchObject({ amount: "150000.50", partnerId: partners["C001"], direction: "in" });
  });
});
