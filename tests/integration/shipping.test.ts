import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auditLog, item, lot, partner, qcCheck, salesOrder, salesOrderChange, salesOrderLine, salesReturnLine, shipment, shipmentLine, shipmentPick, stockLedger, transactionStatement, warehouse } from "@/db/schema";
import { setTestClock } from "@/lib/clock";
import { dec } from "@/lib/decimal";
import { UserError } from "@/lib/errors";
import { getFinanceSummary } from "@/modules/finance/queries";
import { getAvailableQty } from "@/modules/inventory/queries";
import { adjustStock, changeLotStatus, receiveStock, scrapStock, transferStock } from "@/modules/inventory/service";
import { getOrderAttention, getOrderDemand, listOrderBoard } from "@/modules/orders/queries";
import { cancelOrder, createOrder, updateOrder } from "@/modules/orders/service";
import type { OrderLineInput } from "@/modules/orders/validators";
import { getWorkOrder } from "@/modules/production/plan-queries";
import { listMaterialCandidates } from "@/modules/production/result-queries";
import { completeWorkOrder, registerProductionResult, startWorkOrder } from "@/modules/production/result-service";
import { createWorkOrder, releaseWorkOrder } from "@/modules/production/service";
import { WRONG_ITEM_MESSAGE } from "@/modules/shipping/labels";
import { CONFIRMED_SALE_CANCEL_MESSAGE, cancelShipment, confirmShipment, createReturn, createShipment, inspectReturn, pickShipment, reallocateShipment, receiveReturn, resetPick, saveShipmentInfo } from "@/modules/shipping/service";
import { countShipments, getShipment, getShippingSummary, getStatement, listReturns, listShippableOrders, listShipments, resolveShipScan } from "@/modules/shipping/ship-queries";
import { computeStatementAmounts } from "@/modules/shipping/statement";
import { createFieldWorker, createTestUser, resetAndSeed, testDb } from "../helpers/db";
import { holdLock, waitForLockWaiters } from "../helpers/locks";

/**
 * M9 출고·물류: 출고계획의 과출고 검사와 선입선출 할당, 스캔 검증, 확정(원장·명세서·발주 종결), 할당 보호, 반품·교환.
 * 기본 시드(docs/plan.md 5절 시작 상태, 기준일 2026-12-01) 위에서 확인한다:
 * 제품 1 = LOT 80 + 40(단가 9,500, 판매가 30,000), 제품 2 = LOT 10(기한 늦음) + 10(기한 빠름), 원재료 A 500, 부재료 B 200, 포장재 1,000.
 */
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T09:00:00+09:00");
const D9 = "2026-12-09";
const NOW9 = new Date("2026-12-09T09:00:00+09:00");

const orderLine = (itemId: number, qty: string, extra: Partial<OrderLineInput> = {}): OrderLineInput => ({ id: undefined, itemId, qty, unitPrice: "30000.00", dueOn: null, note: null, isCancelled: false, ...extra });

describe("출고·물류(M9)", () => {
  let sales: { id: number };
  let logistics: { id: number };
  let planner: { id: number };
  let pad: { id: number; actingEmployeeId: number };
  let worker2: number;
  let items: Record<string, number>;
  let partners: Record<string, number>;
  let warehouses: Record<string, number>;

  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetAndSeed();
    sales = { id: (await createTestUser({ role: "manager", departmentFunction: "sales" })).userId };
    logistics = { id: (await createTestUser({ role: "manager", departmentFunction: "logistics" })).userId };
    planner = { id: (await createTestUser({ role: "manager", departmentFunction: "production" })).userId };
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
  const ledgerCount = async () => (await testDb().select({ id: stockLedger.id }).from(stockLedger)).length;
  const lotsOf = (code: string) => testDb().select().from(lot).where(eq(lot.itemId, items[code])).orderBy(asc(lot.id));
  const picksOf = (shipmentId: number) =>
    testDb()
      .select({ id: shipmentPick.id, lineId: shipmentPick.shipmentLineId, lotId: shipmentPick.lotId, warehouseId: shipmentPick.warehouseId, allocated: shipmentPick.allocatedQty, picked: shipmentPick.pickedQty })
      .from(shipmentPick)
      .innerJoin(shipmentLine, eq(shipmentLine.id, shipmentPick.shipmentLineId))
      .where(eq(shipmentLine.shipmentId, shipmentId))
      .orderBy(asc(shipmentPick.id));

  async function order(qty: string, options: { partner?: string; item?: string; dueOn?: string; lines?: OrderLineInput[] } = {}) {
    const created = await tx((t) =>
      createOrder(t, {
        actor: sales,
        input: { partnerId: partners[options.partner ?? "C001"], orderedOn: TODAY, dueOn: options.dueOn ?? "2026-12-08", exchangeRate: options.partner === "C002" ? "1400" : null, shipTo: null, partnerOrderRef: null, note: null, lines: options.lines ?? [orderLine(items[options.item ?? "FG-001"], qty)] },
        today: TODAY,
        now: NOW,
      }),
    );
    const lines = await testDb().select().from(salesOrderLine).where(eq(salesOrderLine.salesOrderId, created.id)).orderBy(salesOrderLine.lineNo);
    return { ...created, lines };
  }

  async function changeQty(orderId: number, qty: string, reason: string, at: { today: string; now: Date } = { today: TODAY, now: NOW }) {
    const [o] = await testDb().select().from(salesOrder).where(eq(salesOrder.id, orderId));
    const [l] = await testDb().select().from(salesOrderLine).where(eq(salesOrderLine.salesOrderId, orderId));
    return tx((t) =>
      updateOrder(t, {
        actor: sales,
        input: { id: orderId, revision: o.revision, reason, dueOn: o.dueOn, exchangeRate: null, shipTo: o.shipTo, partnerOrderRef: o.partnerOrderRef, note: o.note, lines: [orderLine(l.itemId, qty, { id: l.id, unitPrice: l.unitPrice })] },
        today: at.today,
        now: at.now,
      }),
    );
  }

  const plan = (orderId: number, lines: { salesOrderLineId: number; qty: string }[], at: { today: string; now: Date } = { today: TODAY, now: NOW }) =>
    tx((t) => createShipment(t, { actor: logistics, input: { kind: "normal", salesOrderId: orderId, plannedOn: at.today, lines }, today: at.today, now: at.now }));
  const sample = (lines: { itemId: number; qty: string }[], partnerCode = "C001") =>
    tx((t) => createShipment(t, { actor: logistics, input: { kind: "sample", partnerId: partners[partnerCode], plannedOn: TODAY, lines }, today: TODAY, now: NOW }));
  const pick = (shipmentId: number, lotId: number, qty: string, extra: { acceptOlderLot?: boolean; today?: string; now?: Date } = {}) =>
    tx((t) => pickShipment(t, { actor: pad, employeeId: pad.actingEmployeeId, input: { shipmentId, lotId, qty, acceptOlderLot: extra.acceptOlderLot }, today: extra.today ?? TODAY, now: extra.now ?? NOW }));
  const confirm = (shipmentId: number, partial = false, at: { today: string; now: Date } = { today: TODAY, now: NOW }) =>
    tx((t) => confirmShipment(t, { actor: pad, employeeId: pad.actingEmployeeId, shipmentId, partial, today: at.today, now: at.now }));
  /** 할당된 대로 모두 찍는다 */
  async function pickAll(shipmentId: number) {
    for (const p of await picksOf(shipmentId)) if (Number(p.allocated) > Number(p.picked)) await pick(shipmentId, p.lotId, p.allocated);
  }

  /** 5절 3~4번: 제품 1 생산지시 200 → 실적(양품 196) → 완료. 생산 LOT 을 돌려준다. */
  async function produce196() {
    const created = await tx((t) => createWorkOrder(t, { actor: planner, input: { itemId: items["FG-001"], plannedQty: "200", plannedOn: TODAY, salesOrderLineId: null, note: null }, today: TODAY, now: NOW }));
    const view = (await getWorkOrder(created.id, TODAY))!;
    await tx((t) => releaseWorkOrder(t, { actor: planner, input: { id: created.id, version: view.version }, now: NOW }));
    await tx((t) => startWorkOrder(t, { actor: pad, workOrderId: created.id, workerEmployeeIds: [pad.actingEmployeeId, worker2], now: NOW }));
    const first = async (code: string) => {
      const [c] = await listMaterialCandidates([items[code]], TODAY);
      return { lotId: c.lotId, warehouseId: c.warehouseId };
    };
    await tx(async (t) =>
      registerProductionResult(t, {
        actor: pad,
        input: {
          workOrderId: created.id,
          goodQty: "196.000",
          defectQty: "4.000",
          lossQty: "0.000",
          defectReason: "외관 불량",
          lossReason: null,
          warehouseId: warehouses["WH-F"],
          consumptions: [{ ...(await first("RM-001")), qty: "410" }, { ...(await first("SM-001")), qty: "100" }, { ...(await first("PK-001")), qty: "200" }],
          offBomReason: null,
        },
        today: TODAY,
        now: NOW,
      }),
    );
    await tx((t) => completeWorkOrder(t, { actor: pad, workOrderId: created.id, now: new Date("2026-12-01T13:00:00+09:00") }));
    const [made] = await testDb().select().from(lot).where(eq(lot.workOrderId, created.id));
    return made;
  }

  it("docs/plan.md 5절 5~8번: 1차 200(80+40+80) → 116·잔량 120·6,600,000 → 12-09 지연 1 → 2차 116 → 0·잔량 4·3,828,000 → 316 변경 → 종결·지연 0", async () => {
    const o = await order("300");
    await changeQty(o.id, "320", "[테스트] 수량 증가");
    const made = await produce196();
    expect(await available("FG-001")).toBe("316.000");
    const [old1, old2] = await lotsOf("FG-001");

    // ── 5. 1차 출고 200: 선입선출 할당 80 + 40 + 80 ──
    const first = await plan(o.id, [{ salesOrderLineId: o.lines[0].id, qty: "200" }]);
    expect(first.shortages).toEqual([]);
    expect((await picksOf(first.id)).map((p) => [p.lotId, p.allocated])).toEqual([[old1.id, "80.000"], [old2.id, "40.000"], [made.id, "80.000"]]);
    // 최신 LOT 을 먼저 찍으면 경고(계속을 고르지 않으면 기록하지 않는다)
    const scan = await resolveShipScan(first.id, made.labelBarcode!, TODAY);
    expect(scan).toMatchObject({ kind: "ok", suggestedQty: "80.000", olderLots: [old1.lotNo, old2.lotNo] });
    await expect(pick(first.id, made.id, "80")).rejects.toThrow(/더 오래된 LOT 이 있습니다/);
    expect((await picksOf(first.id)).every((p) => p.picked === "0.000")).toBe(true);
    const overridden = await pick(first.id, made.id, "80", { acceptOlderLot: true });
    expect(overridden).toMatchObject({ fefoOverridden: true, linePicked: "80.000", linePlanned: "200.000" });
    await pick(first.id, old1.id, "80");
    await pick(first.id, old2.id, "40");
    const [audit] = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "shipment_pick"), eq(auditLog.action, "override")));
    expect(audit.actingEmployeeId).toBe(pad.actingEmployeeId);

    const before = await ledgerCount();
    const done = await confirm(first.id);
    expect(done).toMatchObject({ isPartial: false, orderStatus: "confirmed", replayed: false });
    expect(await ledgerCount()).toBe(before + 3);
    expect(await available("FG-001")).toBe("116.000");
    const st1 = (await getStatement(first.id))!;
    expect(st1.statementNo).toMatch(/^TS-2612-\d{4}$/);
    expect(st1.snapshot).toMatchObject({ supplyAmount: "6000000.00", vatAmount: "600000.00", totalAmount: "6600000.00", currency: "KRW", orderNo: o.orderNo, issuedOn: TODAY });
    expect(st1.snapshot.lines).toEqual([expect.objectContaining({ itemCode: "FG-001", qty: "200.000", unitPrice: "30000.00", supplyAmount: "6000000.00", vatAmount: "600000.00" })]);
    let demand = await getOrderDemand(TODAY);
    expect(demand.byLine.get(o.lines[0].id)).toMatchObject({ shipped: "200.000", remaining: "120.000", status: "partial" });

    // ── 6. 12-09: 납기(12-08) 지연 1건, 잔량 120 ──
    expect((await getOrderAttention(D9)).delayed).toEqual({ orders: 1, lines: 1 });
    expect((await getOrderDemand(D9)).byLine.get(o.lines[0].id)).toMatchObject({ remaining: "120.000", delayed: true });

    // ── 7. 2차 출고 116: 다른 품목 스캔은 거부 ──
    const at9 = { today: D9, now: NOW9 };
    const second = await plan(o.id, [{ salesOrderLineId: o.lines[0].id, qty: "116" }], at9);
    expect((await picksOf(second.id)).map((p) => [p.lotId, p.allocated])).toEqual([[made.id, "116.000"]]);
    const [rawLot] = await lotsOf("RM-001");
    expect(await resolveShipScan(second.id, rawLot.labelBarcode!, D9)).toMatchObject({ kind: "wrong_item", itemName: "[샘플] 원재료 A" });
    await expect(pick(second.id, rawLot.id, "1", at9)).rejects.toThrow(WRONG_ITEM_MESSAGE);
    await pick(second.id, made.id, "116", at9);
    const done2 = await confirm(second.id, false, at9);
    expect(done2.orderStatus).toBe("confirmed");
    expect(await available("FG-001", D9)).toBe("0.000");
    expect((await getOrderDemand(D9)).byLine.get(o.lines[0].id)).toMatchObject({ shipped: "316.000", remaining: "4.000" });
    expect((await getStatement(second.id))!.snapshot).toMatchObject({ supplyAmount: "3480000.00", vatAmount: "348000.00", totalAmount: "3828000.00", issuedOn: D9 });

    // 현황판 매출(M10: sales_invoice, 출고 확정일 기준 공급가): 이번 달 9,480,000, 12-09 하루 3,480,000. 미수금은 부가세 포함.
    expect(await getShippingSummary(D9)).toMatchObject({ confirmedMonth: 2, confirmedToday: 1 });
    const summary = (await getFinanceSummary(D9, { includeAmount: true }))!;
    expect(summary).toMatchObject({ salesMonth: "9480000.00", salesToday: "3480000.00", salesMonthCount: 2, receivable: "10428000.00", payable: "0.00" });
    expect(summary.byPartner).toEqual([{ partnerId: expect.any(Number), name: "[샘플] 거래처 A", amountKrw: "9480000.00" }]);
    expect(summary.byItem).toEqual([{ itemId: expect.any(Number), name: "[샘플] 제품 1", qty: "316.000", unit: "박스", amountKrw: "9480000.00" }]);
    // 금액 권한이 없으면 조회 함수가 금액을 주지 않는다.
    expect(await getFinanceSummary(D9, { includeAmount: false })).toBeNull();

    // ── 8. 320 → 316: 이력 2건, 발주 종결, 지연 0 ──
    await expect(changeQty(o.id, "315", "[테스트] 하한 아래", at9)).rejects.toThrow(UserError);
    const closed = await changeQty(o.id, "316", "[테스트] 잔량 정리", at9);
    expect(closed.status).toBe("closed");
    expect(await testDb().select({ id: salesOrderChange.id }).from(salesOrderChange).where(eq(salesOrderChange.salesOrderId, o.id))).toHaveLength(2);
    expect((await getOrderAttention(D9)).delayed).toEqual({ orders: 0, lines: 0 });
    demand = await getOrderDemand(D9);
    expect(demand.byLine.has(o.lines[0].id)).toBe(false);
    const [board] = await listOrderBoard({ status: "closed" }, D9, { includeAmount: false });
    expect(board.lines[0]).toMatchObject({ shipped: "316.000", remaining: "0.000" });

    // ── 출고 완료 목록의 조건·쪽 나누기(2026-12-04): 확정일은 서울 날짜, 그날 23:59 확정도 그날에 든다 ──
    const confirmedList = await listShipments({ view: "confirmed" }, D9, { includeAmount: false });
    expect(confirmedList).toHaveLength(2);
    const older = confirmedList[1];
    await testDb().update(shipment).set({ confirmedAt: new Date("2026-12-01T23:59:00+09:00") }).where(eq(shipment.id, older.id));
    expect(await countShipments({ view: "confirmed", confirmedFrom: TODAY, confirmedTo: TODAY })).toBe(1);
    expect(await countShipments({ view: "confirmed", confirmedFrom: "2026-12-02", confirmedTo: D9 })).toBe(1);
    expect(await countShipments({ view: "confirmed", confirmedTo: "2026-11-30" })).toBe(0);
    expect(await countShipments({ view: "confirmed", partnerId: partners["C001"] })).toBe(2);
    expect(await countShipments({ view: "confirmed", partnerId: partners["V001"] })).toBe(0);
    expect(await countShipments({ view: "open" })).toBe(0);
    expect((await listShipments({ view: "confirmed", limit: 1, offset: 1 }, D9, { includeAmount: false })).map((r) => r.id)).toEqual([older.id]);
  });

  it("동시에 만든 출고계획 2건의 할당 합계는 재고를 넘지 않는다(커넥션 2개가 품목 잠금에서 만난다)", async () => {
    // 제품 2 는 20. 두 계획이 각각 15 를 잡으려 한다. 세 번째 커넥션이 품목 행을 쥐고 있어 두 트랜잭션이 모두 품목 잠금을 기다린 뒤 함께 풀린다.
    const gate = await holdLock(sql`select id from item where id = ${items["FG-002"]} for update`);
    let both: Promise<Awaited<ReturnType<typeof sample>>[]>;
    try {
      const first = sample([{ itemId: items["FG-002"], qty: "15" }]);
      await waitForLockWaiters(1);
      const second = sample([{ itemId: items["FG-002"], qty: "15" }]);
      both = Promise.all([first, second]);
      both.catch(() => undefined);
      await waitForLockWaiters(2);
    } finally {
      await gate.release();
    }
    const results = await both;
    const picks = [...(await picksOf(results[0].id)), ...(await picksOf(results[1].id))];
    expect(picks.reduce((sum, p) => sum.plus(p.allocated), dec(0)).toFixed(3)).toBe("20.000");
    // 먼저 잠금을 얻은 쪽이 15 를 다 잡고, 뒤쪽은 남은 5 만 잡는다(부족 10).
    expect(results.map((r) => r.shortages[0]?.shortage ?? "0").sort()).toEqual(["0", "10.000"]);
    // (LOT, 창고)별로도 재고(10)를 넘지 않는다.
    const byLot = new Map<number, ReturnType<typeof dec>>();
    for (const p of picks) byLot.set(p.lotId, (byLot.get(p.lotId) ?? dec(0)).plus(p.allocated));
    expect([...byLot.values()].map((v) => v.toFixed(3))).toEqual(["10.000", "10.000"]);
  });

  it("여러 품목을 서로 다른 순서로 담은 출고 2건을 동시에 확정해도 교착하지 않는다(품목을 id 순으로 잠근다)", async () => {
    const a = await sample([{ itemId: items["FG-001"], qty: "5" }, { itemId: items["FG-002"], qty: "5" }]);
    const b = await sample([{ itemId: items["FG-002"], qty: "5" }, { itemId: items["FG-001"], qty: "5" }]);
    await pickAll(a.id);
    await pickAll(b.id);
    // 세 번째 커넥션이 id 가 작은 품목을 쥔다. 두 확정이 모두 그 품목에서 기다리면(= 둘 다 작은 id 부터 잠그면) 풀린 뒤 차례로 끝난다.
    // 첫 줄이 작은 id 인 출고를 먼저 보낸다. 줄 순서대로 잠갔다면 그 출고가 작은 id 의 대기열 맨 앞에 서고, 다른 출고는 큰 id 를 쥔 채 그 뒤에 선다.
    // 풀리면 앞의 출고가 작은 id 를 얻고 큰 id 를 기다려 교착(40P01)한다. id 순으로 잠그면 둘 다 아무것도 쥐지 않은 채 기다린다.
    const lower = Math.min(items["FG-001"], items["FG-002"]);
    const [lead, follow] = lower === items["FG-001"] ? [a, b] : [b, a];
    const gate = await holdLock(sql`select id from item where id = ${lower} for update`);
    let both: Promise<PromiseSettledResult<Awaited<ReturnType<typeof confirm>>>[]>;
    try {
      const first = confirm(lead.id);
      await waitForLockWaiters(1);
      const second = confirm(follow.id);
      both = Promise.allSettled([first, second]);
      await waitForLockWaiters(2);
    } finally {
      await gate.release();
    }
    const settled = await both;
    expect(settled.map((r) => (r.status === "rejected" ? String(r.reason) : "ok"))).toEqual(["ok", "ok"]);
    // 같은 출고의 확정이 겹쳐 들어와도(재전송) 한 번만 쓰인다.
    const again = await Promise.all([confirm(a.id), confirm(b.id)]);
    expect(again.every((d) => d.replayed)).toBe(true);
    expect(await testDb().select({ id: stockLedger.id }).from(stockLedger).where(eq(stockLedger.moveType, "shipment_issue"))).toHaveLength(4);
    expect(await available("FG-001")).toBe("110.000");
    expect(await available("FG-002")).toBe("10.000");
  });

  it("확정 재전송: 원장은 한 벌만 쓰이고 기존 결과를 돌려준다", async () => {
    const s = await sample([{ itemId: items["FG-002"], qty: "12" }]);
    await pickAll(s.id);
    const before = await ledgerCount();
    const first = await confirm(s.id);
    const again = await confirm(s.id);
    expect(again).toEqual({ ...first, replayed: true });
    expect(await ledgerCount()).toBe(before + 2);
    const rows = await testDb().select().from(stockLedger).where(eq(stockLedger.moveType, "shipment_issue"));
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.refTable === "shipment_pick" && r.actingEmployeeId === pad.actingEmployeeId)).toBe(true);
    expect(await testDb().select().from(transactionStatement).where(eq(transactionStatement.shipmentId, s.id))).toHaveLength(1);
    // 확정된 출고는 더 찍거나 다시 할당할 수 없다.
    const [anyLot] = await lotsOf("FG-002");
    await expect(pick(s.id, anyLot.id, "1")).rejects.toThrow("이미 확정된 출고입니다.");
    await expect(tx((t) => reallocateShipment(t, { actor: logistics, shipmentId: s.id, now: NOW }))).rejects.toThrow(UserError);
  });

  it("교환·샘플 출고의 명세서는 금액 0 이고 매출에 잡히지 않는다. 해외 거래처는 영세율이다", async () => {
    const s = await sample([{ itemId: items["FG-002"], qty: "3" }]);
    await pickAll(s.id);
    await confirm(s.id);
    expect((await getStatement(s.id))!.snapshot).toMatchObject({ supplyAmount: "0.00", vatAmount: "0.00", totalAmount: "0.00", orderNo: null });
    expect(await getShippingSummary(TODAY)).toMatchObject({ confirmedToday: 1 });
    expect((await getFinanceSummary(TODAY, { includeAmount: true }))!).toMatchObject({ salesToday: "0.00", salesMonthCount: 0 });

    const o = await order("2", { partner: "C002", item: "FG-002" });
    const sh = await plan(o.id, [{ salesOrderLineId: o.lines[0].id, qty: "2" }]);
    await pickAll(sh.id);
    expect((await confirm(sh.id)).orderStatus).toBe("closed");
    expect((await getStatement(sh.id))!.snapshot).toMatchObject({ currency: "USD", supplyAmount: "60000.00", vatAmount: "0.00", totalAmount: "60000.00" });
    // 매출은 원화 환산(2 × 30,000 × 1,400)
    expect((await getFinanceSummary(TODAY, { includeAmount: true }))!.salesToday).toBe("84000000.00");

    // 순수 계산: 원화는 원 단위, 그 밖은 소수 둘째 자리
    expect(computeStatementAmounts([{ itemCode: "X", itemName: "x", spec: null, unit: "kg", qty: "1.5", unitPrice: "333.33" }], { currency: "KRW", taxFree: false })).toMatchObject({ supplyAmount: "500.00", vatAmount: "50.00", totalAmount: "550.00" });
    expect(computeStatementAmounts([{ itemCode: "X", itemName: "x", spec: null, unit: "kg", qty: "1.5", unitPrice: "333.33" }], { currency: "USD", taxFree: true })).toMatchObject({ supplyAmount: "500.00", vatAmount: "0.00", totalAmount: "500.00" });
  });

  it("과출고 거부, 부분출고는 명시해야 하고, 부분출고 뒤 잔량만큼 다시 계획할 수 있다. 진행 중 출고가 있는 발주는 감량·취소할 수 없다", async () => {
    const o = await order("100");
    const lineId = o.lines[0].id;
    await expect(plan(o.id, [{ salesOrderLineId: lineId, qty: "101" }])).rejects.toThrow(/발주 수량을 넘습니다/);
    const first = await plan(o.id, [{ salesOrderLineId: lineId, qty: "100" }]);
    // 미확정 계획 100 이 있어 더 계획할 수 없고, 발주를 줄이거나 취소할 수도 없다.
    await expect(plan(o.id, [{ salesOrderLineId: lineId, qty: "1" }])).rejects.toThrow(/발주 수량을 넘습니다/);
    expect(await listShippableOrders(TODAY)).toEqual([]);
    await expect(changeQty(o.id, "99", "[테스트] 감량")).rejects.toThrow(UserError);
    const cancelInput = async () => ({ id: o.id, revision: (await testDb().select().from(salesOrder).where(eq(salesOrder.id, o.id)))[0].revision, reason: "[테스트] 취소" });
    await expect(tx(async (t) => cancelOrder(t, { actor: sales, input: await cancelInput(), today: TODAY, now: NOW }))).rejects.toThrow(/출고계획이 잡혀 있어/);

    const [old1] = await lotsOf("FG-001");
    await pick(first.id, old1.id, "60");
    await expect(tx(async (t) => cancelOrder(t, { actor: sales, input: await cancelInput(), today: TODAY, now: NOW }))).rejects.toThrow(/피킹을 시작한 출고/);
    await expect(pick(first.id, old1.id, "41")).rejects.toThrow(/남은 수량을 넘습니다/);
    await expect(confirm(first.id)).rejects.toThrow(/부분출고/);
    const done = await confirm(first.id, true);
    expect(done).toMatchObject({ isPartial: true, orderStatus: "confirmed" });
    expect(await available("FG-001")).toBe("60.000");
    expect((await getShipment(first.id, TODAY, { includeAmount: true }))!).toMatchObject({ status: "confirmed", isPartial: true, pickedTotal: "60.000", plannedTotal: "100.000", totalAmount: "1980000.00" });
    expect((await getShipment(first.id, TODAY, { includeAmount: false }))!.totalAmount).toBeNull();

    // 잔량 40: 41 은 거부, 40 은 된다(확정 60 + 계획 40 ≤ 100).
    expect((await listShippableOrders(TODAY))[0].lines[0]).toMatchObject({ shipped: "60.000", openPlanned: "0.000", room: "40.000" });
    await expect(plan(o.id, [{ salesOrderLineId: lineId, qty: "41" }])).rejects.toThrow(/발주 수량을 넘습니다/);
    const second = await plan(o.id, [{ salesOrderLineId: lineId, qty: "40" }]);
    // 감량 하한 = 기출고 60 + 미확정 계획 40
    await expect(changeQty(o.id, "99", "[테스트] 감량")).rejects.toThrow(UserError);
    // 계획을 취소하면 할당이 풀리고 60 까지 줄일 수 있다(→ 종결).
    await expect(tx((t) => cancelShipment(t, { actor: logistics, shipmentId: second.id, reason: " ", now: NOW }))).rejects.toThrow("사유를 입력해 주세요.");
    await tx((t) => cancelShipment(t, { actor: logistics, shipmentId: second.id, reason: "[테스트] 계획 취소", now: NOW }));
    expect((await changeQty(o.id, "60", "[테스트] 감량")).status).toBe("closed");
  });

  it("확정할 때 발주 줄을 다시 검증한다: 다른 출고가 먼저 나가 발주 수량을 넘게 되면 거부한다", async () => {
    const o = await order("50");
    const a = await plan(o.id, [{ salesOrderLineId: o.lines[0].id, qty: "50" }]);
    await pickAll(a.id);
    // 계획 검사를 거치지 않은 출고가 같은 줄에 하나 더 있다고 가정(직접 넣는다)
    const [rogue] = await testDb().insert(shipment).values({ shipmentNo: "SH-TEST-1", partnerId: partners["C001"], salesOrderId: o.id, plannedOn: TODAY }).returning();
    const [rogueLine] = await testDb().insert(shipmentLine).values({ shipmentId: rogue.id, salesOrderLineId: o.lines[0].id, itemId: items["FG-001"], plannedQty: "10" }).returning();
    const [, old2] = await lotsOf("FG-001");
    await testDb().insert(shipmentPick).values({ shipmentLineId: rogueLine.id, itemId: items["FG-001"], lotId: old2.id, warehouseId: warehouses["WH-F"], pickedQty: "10" });
    await confirm(a.id);
    await expect(confirm(rogue.id)).rejects.toThrow(/발주 수량을 넘습니다/);
    expect(await testDb().select().from(stockLedger).where(and(eq(stockLedger.moveType, "shipment_issue"), eq(stockLedger.lotId, old2.id)))).toHaveLength(0);
  });

  it("할당된 재고는 조정·이동·폐기·생산 투입이 가져가지 못한다. 계획을 취소하면 풀린다", async () => {
    // 제품 2: 기한 빠른 LOT 10 전부 + 늦은 LOT 5 가 잡힌다.
    const s = await sample([{ itemId: items["FG-002"], qty: "15" }]);
    const [late, early] = await lotsOf("FG-002");
    expect((await picksOf(s.id)).map((p) => [p.lotId, p.allocated])).toEqual([[early.id, "10.000"], [late.id, "5.000"]]);
    const wh = warehouses["WH-C"];
    const reserved = /다른 출고에 잡힌 재고입니다/;
    await expect(tx((t) => adjustStock(t, { actor: logistics, lotId: early.id, warehouseId: wh, mode: "delta", qty: "-1", reason: "[테스트]", now: NOW }))).rejects.toThrow(reserved);
    await expect(tx((t) => transferStock(t, { actor: logistics, lotId: early.id, fromWarehouseId: wh, toWarehouseId: warehouses["WH-F"], qty: "1", reason: "[테스트]", now: NOW }))).rejects.toThrow(reserved);
    await expect(tx((t) => scrapStock(t, { actor: logistics, lotId: early.id, warehouseId: wh, qty: "1", reason: "[테스트]", now: NOW }))).rejects.toThrow(reserved);
    // 잡히지 않은 5 는 움직일 수 있다(6 은 안 된다).
    await expect(tx((t) => scrapStock(t, { actor: logistics, lotId: late.id, warehouseId: wh, qty: "6", reason: "[테스트]", now: NOW }))).rejects.toThrow(reserved);
    await tx((t) => scrapStock(t, { actor: logistics, lotId: late.id, warehouseId: wh, qty: "5", reason: "[테스트]", now: NOW }));
    // 스캔한 수량도 확정 전까지 잡혀 있다.
    await pick(s.id, early.id, "10");
    await expect(tx((t) => adjustStock(t, { actor: logistics, lotId: early.id, warehouseId: wh, mode: "counted", qty: "0", reason: "[테스트]", now: NOW }))).rejects.toThrow(reserved);

    // 생산 투입: 원재료 A 500 가운데 450 을 샘플 출고가 잡으면 투입은 50 까지만 된다.
    const raw = await sample([{ itemId: items["RM-001"], qty: "450" }]);
    const wo = await tx((t) => createWorkOrder(t, { actor: planner, input: { itemId: items["FG-001"], plannedQty: "30", plannedOn: TODAY, salesOrderLineId: null, note: null }, today: TODAY, now: NOW }));
    const view = (await getWorkOrder(wo.id, TODAY))!;
    await tx((t) => releaseWorkOrder(t, { actor: planner, input: { id: wo.id, version: view.version }, now: NOW }));
    await tx((t) => startWorkOrder(t, { actor: pad, workOrderId: wo.id, workerEmployeeIds: [pad.actingEmployeeId], now: NOW }));
    const [rm] = await lotsOf("RM-001");
    const [sm] = await lotsOf("SM-001");
    const [pk] = await lotsOf("PK-001");
    const result = (a: string) => ({
      workOrderId: wo.id,
      goodQty: "30.000",
      defectQty: "0.000",
      lossQty: "0.000",
      defectReason: null,
      lossReason: null,
      warehouseId: warehouses["WH-F"],
      consumptions: [{ lotId: rm.id, warehouseId: warehouses["WH-C"], qty: a }, { lotId: sm.id, warehouseId: warehouses["WH-A"], qty: "15" }, { lotId: pk.id, warehouseId: warehouses["WH-A"], qty: "30" }],
      offBomReason: null,
    });
    const before = await ledgerCount();
    await expect(tx((t) => registerProductionResult(t, { actor: pad, input: result("60"), today: TODAY, now: NOW }))).rejects.toThrow(UserError);
    expect(await ledgerCount()).toBe(before);
    await tx((t) => cancelShipment(t, { actor: logistics, shipmentId: raw.id, reason: "[테스트] 샘플 취소", now: NOW }));
    await tx((t) => registerProductionResult(t, { actor: pad, input: result("60"), today: TODAY, now: NOW }));
    expect(await available("RM-001")).toBe("440.000");
  });

  it("스캔 검증: 보류·기한 지난 LOT 거부, 다른 출고의 할당은 침범하지 못하고, 할당하지 않은 LOT 을 찍으면 자기 미사용 할당이 풀린다", async () => {
    const [late, early] = await lotsOf("FG-002");
    const a = await sample([{ itemId: items["FG-002"], qty: "10" }]); // early 10
    const b = await sample([{ itemId: items["FG-002"], qty: "5" }]); // late 5
    expect((await picksOf(a.id)).map((p) => [p.lotId, p.allocated])).toEqual([[early.id, "10.000"]]);
    expect((await picksOf(b.id)).map((p) => [p.lotId, p.allocated])).toEqual([[late.id, "5.000"]]);

    // A 가 할당하지 않은 late 를 찍는다: early 가 남아 있어 경고, 계속해도 B 가 잡은 5 는 침범하지 못한다.
    expect(await resolveShipScan(a.id, late.labelBarcode!, TODAY)).toMatchObject({ kind: "ok", olderLots: [early.lotNo], suggestedQty: "5.000" });
    await expect(pick(a.id, late.id, "5")).rejects.toThrow(/더 오래된 LOT/);
    await expect(pick(a.id, late.id, "6", { acceptOlderLot: true })).rejects.toThrow(/다른 출고에 잡힌 재고입니다/);
    await pick(a.id, late.id, "5", { acceptOlderLot: true });
    // 자기 미사용 할당(early 10)에서 5 가 풀렸다.
    expect((await picksOf(a.id)).map((p) => [p.lotId, p.allocated, p.picked])).toEqual([[early.id, "5.000", "0.000"], [late.id, "0.000", "5.000"]]);
    // 풀린 early 5 는 다른 계획이 잡을 수 있다.
    const c = await sample([{ itemId: items["FG-002"], qty: "6" }]);
    expect(c.shortages).toEqual([{ itemName: "[샘플] 제품 2", unit: "박스", shortage: "1.000" }]);
    expect((await picksOf(c.id)).map((p) => [p.lotId, p.allocated])).toEqual([[early.id, "5.000"]]);
    expect((await getShipment(c.id, TODAY, { includeAmount: false }))!.lines[0].unallocated).toBe("1.000");

    // 스캔 취소 → 할당 없는 행은 사라진다. 다시 할당하면 남은 재고로 채운다.
    const [, latePick] = await picksOf(a.id);
    await tx((t) => resetPick(t, { actor: pad, shipmentId: a.id, pickId: latePick.id, now: NOW }));
    expect((await picksOf(a.id)).map((p) => [p.lotId, p.allocated, p.picked])).toEqual([[early.id, "5.000", "0.000"]]);
    expect((await tx((t) => reallocateShipment(t, { actor: logistics, shipmentId: a.id, now: NOW }))).shortages).toEqual([]);
    expect((await picksOf(a.id)).map((p) => [p.lotId, p.allocated])).toEqual([[early.id, "5.000"], [late.id, "5.000"]]);

    // 보류 LOT·기한 지난 LOT 은 찍을 수 없고, 확정 때도 다시 본다.
    await pick(a.id, early.id, "5");
    await tx((t) => changeLotStatus(t, { actor: logistics, lotId: late.id, status: "hold", reason: "[테스트] 보류", now: NOW }));
    expect(await resolveShipScan(a.id, late.labelBarcode!, TODAY)).toMatchObject({ kind: "error", message: expect.stringContaining("출고할 수 없는 상태") });
    await expect(pick(a.id, late.id, "5")).rejects.toThrow(/출고할 수 없는 상태/);
    const afterExpiry = { today: "2026-12-25", now: new Date("2026-12-25T09:00:00+09:00") };
    await expect(pick(a.id, early.id, "1", afterExpiry)).rejects.toThrow(/소비기한/);
    await expect(confirm(a.id, true, afterExpiry)).rejects.toThrow(/지금 출고할 수 없습니다/);
    expect((await confirm(a.id, true)).isPartial).toBe(true);
    // 등록되지 않은 라벨·품목 바코드
    expect(await resolveShipScan(b.id, "0000000000", TODAY)).toMatchObject({ kind: "error" });
  });

  it("반품·교환: 원 출고의 LOT·수량 한도 안에서만, 재입고는 원 LOT 으로(원장 +), 폐기는 원장 없음, 교환 출고는 금액 0. 반품이 있는 출고는 취소할 수 없다", async () => {
    const o = await order("100");
    const sh = await plan(o.id, [{ salesOrderLineId: o.lines[0].id, qty: "100" }]);
    await pickAll(sh.id);
    await confirm(sh.id);
    const picks = await picksOf(sh.id); // LOT1 80, LOT2 20
    expect(picks.map((p) => p.picked)).toEqual(["80.000", "20.000"]);
    expect(await available("FG-001")).toBe("20.000");

    // 다른 출고의 pick 은 이 출고의 반품에 쓸 수 없다. 수량은 출고 수량을 넘을 수 없다.
    const other = await sample([{ itemId: items["FG-002"], qty: "1" }]);
    await pickAll(other.id);
    await confirm(other.id);
    const [foreign] = await picksOf(other.id);
    const ret = (lines: { shipmentPickId: number; qty: string }[], kind: "return" | "exchange" = "return") => tx((t) => createReturn(t, { actor: logistics, input: { shipmentId: sh.id, kind, reason: "[테스트] 포장 파손", lines }, today: TODAY, now: NOW }));
    await expect(ret([{ shipmentPickId: foreign.id, qty: "1" }])).rejects.toThrow("이 출고에서 나간 LOT 이 아닙니다.");
    await expect(ret([{ shipmentPickId: picks[1].id, qty: "21" }])).rejects.toThrow(/반품할 수 있는 수량은 20/);
    const r1 = await ret([{ shipmentPickId: picks[0].id, qty: "10" }, { shipmentPickId: picks[1].id, qty: "15" }], "exchange");
    expect(r1.returnNo).toMatch(/^RT-2612-\d{4}$/);
    // 기반품을 뺀 한도: LOT2 는 5 만 더 받을 수 있다.
    await expect(ret([{ shipmentPickId: picks[1].id, qty: "6" }])).rejects.toThrow(/반품할 수 있는 수량은 5/);
    // 반품이 접수된 확정 출고는 취소할 수 없다.
    await expect(tx((t) => cancelShipment(t, { actor: logistics, shipmentId: sh.id, reason: "[테스트]", now: NOW }))).rejects.toThrow(/반품·교환이 접수된 출고/);

    // 접수 → 입고 확인 → 검수(재입고 10, 폐기 15)
    const lines = await testDb().select().from(salesReturnLine).where(eq(salesReturnLine.salesReturnId, r1.id)).orderBy(asc(salesReturnLine.id));
    const inspect = (decisions: { lineId: number; disposition: "restock" | "scrap"; warehouseId?: number }[]) => tx((t) => inspectReturn(t, { actor: logistics, input: { returnId: r1.id, lines: decisions }, now: NOW }));
    await expect(inspect([{ lineId: lines[0].id, disposition: "restock", warehouseId: warehouses["WH-F"] }])).rejects.toThrow("입고 확인을 먼저 해 주세요.");
    await tx((t) => receiveReturn(t, { actor: logistics, returnId: r1.id, now: NOW }));
    await expect(inspect([{ lineId: lines[0].id, disposition: "restock", warehouseId: warehouses["WH-F"] }])).rejects.toThrow(/재입고·폐기 중 하나/);
    await expect(inspect([{ lineId: lines[0].id, disposition: "restock" }, { lineId: lines[1].id, disposition: "scrap" }])).rejects.toThrow(/재입고할 창고/);
    const before = await ledgerCount();
    expect(await inspect([{ lineId: lines[0].id, disposition: "restock", warehouseId: warehouses["WH-F"] }, { lineId: lines[1].id, disposition: "scrap" }])).toEqual({ restocked: 1, scrapped: 1 });
    expect(await ledgerCount()).toBe(before + 1);
    const [back] = await testDb().select().from(stockLedger).where(eq(stockLedger.moveType, "sales_return"));
    expect(back).toMatchObject({ lotId: picks[0].lotId, qty: "10.000", refTable: "sales_return_line", refId: lines[0].id });
    expect(await available("FG-001")).toBe("30.000");
    await expect(inspect([{ lineId: lines[0].id, disposition: "scrap" }, { lineId: lines[1].id, disposition: "scrap" }])).rejects.toThrow("이미 검수를 마친 반품입니다.");
    expect((await listReturns())[0]).toMatchObject({ returnNo: r1.returnNo, status: "inspected", kind: "exchange", shipmentNo: sh.shipmentNo });
    expect((await getShipment(sh.id, TODAY, { includeAmount: false }))!.lines[0].picks.map((p) => p.returnedQty)).toEqual(["10.000", "15.000"]);
    // 발주의 출고 수량은 반품으로 줄지 않는다(발주는 종결 그대로).
    expect((await testDb().select().from(salesOrder).where(eq(salesOrder.id, o.id)))[0].status).toBe("closed");

    // 교환 출고: 반품 수량(25) 안에서만, 발주 줄 없이, 명세서 금액 0
    const exchange = (qty: string) => tx((t) => createShipment(t, { actor: logistics, input: { kind: "exchange", salesReturnId: r1.id, plannedOn: TODAY, lines: [{ itemId: items["FG-001"], qty }] }, today: TODAY, now: NOW }));
    await expect(exchange("26")).rejects.toThrow(/교환 출고 수량이 반품 수량을 넘습니다/);
    const ex = await exchange("25");
    await expect(exchange("1")).rejects.toThrow(/교환 출고 수량이 반품 수량을 넘습니다/);
    await pickAll(ex.id);
    expect((await confirm(ex.id)).orderStatus).toBeNull();
    expect((await getStatement(ex.id))!.snapshot).toMatchObject({ totalAmount: "0.00", supplyAmount: "0.00" });
    expect((await getStatement(ex.id))!.snapshot.lines[0]).toMatchObject({ qty: "25.000", unitPrice: "0.00" });
    expect(await available("FG-001")).toBe("5.000");
    // 매출은 발주 출고 100 × 30,000 뿐이다.
    expect((await getFinanceSummary(TODAY, { includeAmount: true }))!.salesMonth).toBe("3000000.00");
    // 일반 반품에서는 교환 출고를 만들 수 없다.
    const r2 = await ret([{ shipmentPickId: picks[0].id, qty: "1" }]);
    await expect(tx((t) => createShipment(t, { actor: logistics, input: { kind: "exchange", salesReturnId: r2.id, plannedOn: TODAY, lines: [{ itemId: items["FG-001"], qty: "1" }] }, today: TODAY, now: NOW }))).rejects.toThrow(/교환으로 접수한 반품/);
  });

  it("확정된 발주 출고는 매출이 생겨 취소할 수 없다(반품으로 처리). 재고·발주·명세서는 그대로다", async () => {
    const o = await order("120");
    const sh = await plan(o.id, [{ salesOrderLineId: o.lines[0].id, qty: "120" }]);
    await pickAll(sh.id);
    expect((await confirm(sh.id)).orderStatus).toBe("closed");
    expect(await available("FG-001")).toBe("0.000");
    const before = await ledgerCount();
    await expect(tx((t) => cancelShipment(t, { actor: logistics, shipmentId: sh.id, reason: "[테스트] 오출고", now: NOW }))).rejects.toThrow(CONFIRMED_SALE_CANCEL_MESSAGE);
    expect(await ledgerCount()).toBe(before);
    expect(await available("FG-001")).toBe("0.000");
    expect((await testDb().select().from(salesOrder).where(eq(salesOrder.id, o.id)))[0].status).toBe("closed");
    expect((await getShipment(sh.id, TODAY, { includeAmount: true }))!).toMatchObject({ status: "confirmed", totalAmount: "3960000.00" });
    expect((await getFinanceSummary(TODAY, { includeAmount: true }))!.salesMonth).toBe("3600000.00");
  });

  it("확정한 샘플 출고(매출 없음) 취소: 나간 수량이 원 LOT 으로 돌아오고 명세서는 열리지 않는다", async () => {
    const sh = await sample([{ itemId: items["FG-001"], qty: "120" }]);
    await pickAll(sh.id);
    expect((await confirm(sh.id)).orderStatus).toBeNull();
    expect(await available("FG-001")).toBe("0.000");
    await tx((t) => saveShipmentInfo(t, { actor: logistics, input: { shipmentId: sh.id, deliveryMethod: "courier", carrier: "CJ대한통운", trackingNo: "1234-5678-9012", deliveryStatus: "delivered" }, today: TODAY, now: NOW }));
    expect((await getShipment(sh.id, TODAY, { includeAmount: false }))!).toMatchObject({ deliveryStatus: "delivered", deliveredOn: TODAY, trackingUrl: "https://trace.cjlogistics.com/next/tracking.html?wblNo=123456789012" });

    await tx((t) => cancelShipment(t, { actor: logistics, shipmentId: sh.id, reason: "[테스트] 오출고", now: NOW }));
    expect(await available("FG-001")).toBe("120.000");
    // 변경마다 감사 기록: 계획 등록(create) · 확정(status) · 배송 정보(update) · 취소(status, 사유)
    const audits = await testDb().select({ action: auditLog.action, reason: auditLog.reason, actorUserId: auditLog.userId }).from(auditLog).where(and(eq(auditLog.entityTable, "shipment"), eq(auditLog.entityId, String(sh.id)))).orderBy(asc(auditLog.id));
    expect(audits.map((x) => x.action)).toEqual(["create", "status", "update", "status"]);
    expect(audits[3]).toMatchObject({ reason: "[테스트] 오출고", actorUserId: logistics.id });
    expect(audits[1].actorUserId).toBe(pad.id);
    const [l1, l2] = await lotsOf("FG-001");
    const sums = await testDb().select({ lotId: stockLedger.lotId, qty: sql<string>`sum(${stockLedger.qty})::text` }).from(stockLedger).where(inArray(stockLedger.lotId, [l1.id, l2.id])).groupBy(stockLedger.lotId).orderBy(stockLedger.lotId);
    expect(sums.map((s) => s.qty)).toEqual(["80.000", "40.000"]);
    expect(await getStatement(sh.id)).toBeNull();
    expect((await getShipment(sh.id, TODAY, { includeAmount: true }))!).toMatchObject({ status: "cancelled", statementNo: null, totalAmount: null, deliveryStatus: "preparing" });
    expect(await getShippingSummary(TODAY)).toMatchObject({ confirmedMonth: 0 });
  });

  it("배송·주의: 예정일이 지난 미확정 출고(출고 누락), 확정 뒤 3일이 지나도록 배송 미완료", async () => {
    const s = await sample([{ itemId: items["FG-002"], qty: "2" }]);
    await expect(tx((t) => saveShipmentInfo(t, { actor: logistics, input: { shipmentId: s.id, deliveryStatus: "in_transit" }, today: TODAY, now: NOW }))).rejects.toThrow(/출고를 확정한 뒤/);
    await expect(tx((t) => createShipment(t, { actor: logistics, input: { kind: "sample", partnerId: partners["C001"], plannedOn: "2026-11-30", lines: [{ itemId: items["FG-002"], qty: "1" }] }, today: TODAY, now: NOW }))).rejects.toThrow(/오늘 이후/);
    expect(await getShippingSummary(TODAY)).toMatchObject({ plannedToday: 1, overdueOpen: 0, confirmedToday: 0, deliveryLate: 0 });
    expect(await getShippingSummary("2026-12-02")).toMatchObject({ plannedToday: 0, overdueOpen: 1 });
    expect((await listShipments({ view: "open" }, "2026-12-02", { includeAmount: false }))[0].overdue).toBe(true);
    expect(await listShipments({ view: "open", plannedUntil: "2026-11-30" }, TODAY, { includeAmount: false })).toEqual([]);

    await pickAll(s.id);
    await confirm(s.id);
    expect(await getShippingSummary(TODAY)).toMatchObject({ plannedToday: 0, confirmedToday: 1, deliveryLate: 0 });
    // 확정일 + 3일(12-04)까지는 괜찮고 12-05 부터 주의
    expect((await getShippingSummary("2026-12-04")).deliveryLate).toBe(0);
    expect((await getShippingSummary("2026-12-05")).deliveryLate).toBe(1);
    expect((await getShipment(s.id, "2026-12-05", { includeAmount: false }))!.deliveryLate).toBe(true);
    await tx((t) => saveShipmentInfo(t, { actor: logistics, input: { shipmentId: s.id, deliveryStatus: "delivered" }, today: "2026-12-05", now: NOW }));
    expect((await getShippingSummary("2026-12-05")).deliveryLate).toBe(0);
  });

  it("미확정 교환·샘플 출고가 잡은 수량은 필요수량의 가용재고에서 빠진다(D1). 확정·취소하면 이중으로 빼지 않는다", async () => {
    // 제품 2 가용 20. 발주 10 은 재고로 채워져 필요 0 · 출고대기다.
    const o = await order("10", { item: "FG-002" });
    const row = async () => (await getOrderDemand(TODAY)).requirements.find((r) => r.itemId === items["FG-002"])!;
    const lineStatus = async () => (await getOrderDemand(TODAY)).byLine.get(o.lines[0].id)!;
    expect(await row()).toMatchObject({ remaining: "10.000", available: "20.000", reservedOther: "0.000", required: "0.000" });

    // 샘플 출고 20 을 계획하면 재고 20 이 모두 잡힌다 → 발주에 줄 재고가 없다: 필요 10 · 생산필요.
    const s = await sample([{ itemId: items["FG-002"], qty: "20" }]);
    expect(await row()).toMatchObject({ remaining: "10.000", available: "0.000", reservedOther: "20.000", required: "10.000" });
    expect(await lineStatus()).toMatchObject({ status: "needed", fromStock: "0.000", shortage: "10.000" });
    // 화면 숫자와 실제 할당이 맞는다: 그 발주로 출고계획을 세우면 10 이 모자란다.
    const p = await plan(o.id, [{ salesOrderLineId: o.lines[0].id, qty: "10" }]);
    expect(p.shortages).toEqual([{ itemName: "[샘플] 제품 2", unit: "박스", shortage: "10.000" }]);
    await tx((t) => cancelShipment(t, { actor: logistics, shipmentId: p.id, reason: "[테스트] 계획 취소", now: NOW }));

    // 스캔한 수량도 확정 전에는 원장에 남아 있으므로 계획 수량 전체가 계속 빠진다.
    const [, early] = await lotsOf("FG-002");
    await pick(s.id, early.id, "10");
    expect(await row()).toMatchObject({ available: "0.000", reservedOther: "20.000", required: "10.000" });

    // 샘플을 부분 확정(10)하면 원장에서 10 이 빠지고 예약은 사라진다: 가용 10 → 필요 0(이중으로 빼지 않는다).
    await confirm(s.id, true);
    expect(await available("FG-002")).toBe("10.000");
    expect(await row()).toMatchObject({ available: "10.000", reservedOther: "0.000", required: "0.000" });
    expect((await lineStatus()).status).toBe("ready");

    // 가용보다 많이 잡힌 샘플 계획은 가용을 0 아래로 내리지 않는다(줄 부족분의 합 = 품목 필요수량 유지).
    await sample([{ itemId: items["FG-002"], qty: "25" }]);
    expect(await row()).toMatchObject({ available: "0.000", reservedOther: "25.000", required: "10.000" });
  });

  it("보류된 LOT 이 미확정 출고에 잡혀 있으면 폐기가 막히고, 문구가 어느 출고인지와 다시 할당을 안내한다. 다시 할당하면 폐기된다", async () => {
    const s = await sample([{ itemId: items["FG-002"], qty: "15" }]);
    const [late, early] = await lotsOf("FG-002");
    await tx((t) => changeLotStatus(t, { actor: logistics, lotId: early.id, status: "hold", reason: "[테스트] 보류", now: NOW }));
    const scrap = () => tx((t) => scrapStock(t, { actor: logistics, lotId: early.id, warehouseId: warehouses["WH-C"], qty: "10", reason: "[테스트] 폐기", now: NOW }));
    const failure = await scrap().then(() => null, (e: unknown) => e as Error);
    expect(failure).toBeInstanceOf(UserError);
    expect(failure!.message).toContain("다른 출고에 잡힌 재고입니다");
    expect(failure!.message).toContain(`잡고 있는 출고: ${s.shipmentNo}`);
    expect(failure!.message).toContain("다시 할당");
    // 안내대로 다시 할당하면 보류 LOT 의 할당이 풀리고(남은 재고 10 으로 채우고 5 부족) 폐기할 수 있다.
    expect((await tx((t) => reallocateShipment(t, { actor: logistics, shipmentId: s.id, now: NOW }))).shortages).toEqual([{ itemName: "[샘플] 제품 2", unit: "박스", shortage: "5.000" }]);
    expect((await picksOf(s.id)).map((p) => [p.lotId, p.allocated])).toEqual([[late.id, "10.000"]]);
    await scrap();
  });

  it("출고 예정일을 바꾸면 새 예정일 기준으로 다시 할당한다: 그날 기한이 지나는 LOT 은 풀리고 부족분을 돌려준다", async () => {
    // 제품 2: 기한 빠른 LOT(12-21) 10 + 늦은 LOT(다음 해 1-10) 10. 12-01 출고 15 → 빠른 LOT 10 + 늦은 LOT 5.
    const s = await sample([{ itemId: items["FG-002"], qty: "15" }]);
    const [late, early] = await lotsOf("FG-002");
    expect(early.expiresOn).toBe("2026-12-21");
    expect((await picksOf(s.id)).map((p) => [p.lotId, p.allocated])).toEqual([[early.id, "10.000"], [late.id, "5.000"]]);
    const save = (input: Partial<Parameters<typeof saveShipmentInfo>[1]["input"]>) =>
      tx((t) => saveShipmentInfo(t, { actor: logistics, input: { shipmentId: s.id, ...input }, today: TODAY, now: NOW }));

    // 날짜가 그대로면 할당을 건드리지 않는다.
    expect(await save({ plannedOn: TODAY, note: "[테스트] 메모만" })).toEqual({ reallocated: false, shortages: [] });
    // 12-25 로 늦추면 빠른 LOT 은 그날 기한이 지나 있다 → 늦은 LOT 10 만 잡히고 5 가 모자란다.
    expect(await save({ plannedOn: "2026-12-25" })).toEqual({ reallocated: true, shortages: [{ itemName: "[샘플] 제품 2", unit: "박스", shortage: "5.000" }] });
    expect((await picksOf(s.id)).map((p) => [p.lotId, p.allocated, p.picked])).toEqual([[late.id, "10.000", "0.000"]]);
    // 풀린 빠른 LOT 은 다른 일(폐기)에 쓸 수 있다.
    await tx((t) => scrapStock(t, { actor: logistics, lotId: early.id, warehouseId: warehouses["WH-C"], qty: "10", reason: "[테스트]", now: NOW }));
    const [audit] = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "shipment"), eq(auditLog.entityId, String(s.id)), eq(auditLog.action, "update"))).orderBy(sql`${auditLog.id} desc`).limit(1);
    expect(audit.after).toMatchObject({ plannedOn: "2026-12-25", reallocated: true });

    // 스캔한 수량은 날짜를 바꿔도 남는다.
    const s2 = await sample([{ itemId: items["PK-001"], qty: "30" }]);
    const [pk] = await lotsOf("PK-001");
    await pick(s2.id, pk.id, "12");
    await tx((t) => saveShipmentInfo(t, { actor: logistics, input: { shipmentId: s2.id, plannedOn: "2026-12-03" }, today: TODAY, now: NOW }));
    expect((await picksOf(s2.id)).map((p) => [p.lotId, p.allocated, p.picked])).toEqual([[pk.id, "30.000", "12.000"]]);
  });

  it("재고가 모자라도 계획은 세울 수 있고, 재고가 생긴 뒤 다시 할당한다", async () => {
    const s = await sample([{ itemId: items["FG-002"], qty: "25" }]);
    expect(s.shortages).toEqual([{ itemName: "[샘플] 제품 2", unit: "박스", shortage: "5.000" }]);
    await tx((t) => receiveStock(t, { actor: logistics, kind: "opening", lines: [{ itemId: items["FG-002"], warehouseId: warehouses["WH-C"], qty: "7", manufacturedOn: TODAY }], today: TODAY, now: NOW }));
    expect((await tx((t) => reallocateShipment(t, { actor: logistics, shipmentId: s.id, now: NOW }))).shortages).toEqual([]);
    expect((await picksOf(s.id)).reduce((sum, p) => sum + Number(p.allocated), 0)).toBe(25);
    // 다 찍지 않은 채 스캔 없이 확정할 수 없다.
    await expect(confirm(s.id, true)).rejects.toThrow(/스캔한 수량이 없습니다/);
  });
});
