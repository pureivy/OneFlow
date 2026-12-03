import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  appUser,
  auditLog,
  bom,
  department,
  item,
  lot,
  notification,
  partner,
  salesOrder,
  salesOrderChange,
  salesOrderLine,
  shipment,
  shipmentLine,
  shipmentPick,
  warehouse,
  workOrder,
  type ShipmentStatus,
  type WorkOrderStatus,
} from "@/db/schema";
import { setTestClock, today } from "@/lib/clock";
import { dec, sum } from "@/lib/decimal";
import { UserError } from "@/lib/errors";
import { changeLotStatus, receiveStock } from "@/modules/inventory/service";
import {
  getOrderAttention,
  getOrderDemand,
  getOrderSummary,
  listLeads,
  listOrderBoard,
  listOrderBoardPage,
  listOrderChanges,
  productionRequirement,
} from "@/modules/orders/queries";
import { cancelOrder, createOrder, recomputeOrderClosure, saveLead, updateOrder } from "@/modules/orders/service";
import { cancelOrderSchema, createOrderSchema, leadSchema, orderLinesSchema, updateOrderSchema, type OrderLineInput } from "@/modules/orders/validators";
import { getScheduledProductionQty } from "@/modules/production/queries";
import { getShippedAndPlanned } from "@/modules/shipping/queries";
import { createTestUser, resetAndSeed, testDb } from "../helpers/db";

/**
 * M5 발주: 필요수량·줄 상태(asOf), 변경·취소 이력, 감량 하한·취소 차단, 종결 판정, 납기 지연, 통화, 알림, 금액 가림.
 * 기본 시드(docs/plan.md 5절 시작 상태, 기준일 2026-12-01) 위에서 확인한다: 제품 1(FG-001) 가용 120 = LOT 80 + 40.
 * 출고(M9)·생산지시(M6)는 아직 service 가 없어 행을 직접 넣는다.
 */
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T09:00:00+09:00");

type Ids = { items: Record<string, number>; partners: Record<string, number>; warehouses: Record<string, number> };

async function ids(): Promise<Ids> {
  const db = testDb();
  const items = Object.fromEntries((await db.select({ id: item.id, code: item.code }).from(item)).map((r) => [r.code, r.id]));
  const partners = Object.fromEntries((await db.select({ id: partner.id, code: partner.code }).from(partner)).map((r) => [r.code, r.id]));
  const warehouses = Object.fromEntries((await db.select({ id: warehouse.id, code: warehouse.code }).from(warehouse)).map((r) => [r.code, r.id]));
  return { items, partners, warehouses };
}

const line = (itemId: number, qty: string, extra: Partial<OrderLineInput> = {}): OrderLineInput => ({
  id: undefined,
  itemId,
  qty,
  unitPrice: "30000.00",
  dueOn: null,
  note: null,
  isCancelled: false,
  ...extra,
});

describe("발주(M5)", () => {
  let actor: { id: number };
  let ref: Ids;
  let shipmentSeq = 0;
  let workOrderSeq = 0;

  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetAndSeed();
    actor = { id: (await createTestUser({ role: "manager", departmentFunction: "sales" })).userId };
    ref = await ids();
  });

  /** 발주 1건 등록(기본: 국내 거래처 A, 제품 1, 납기 12-08) */
  async function order(qty: string, options: { partner?: string; dueOn?: string; orderedOn?: string; exchangeRate?: string | null; lines?: OrderLineInput[] } = {}) {
    const created = await testDb().transaction((tx) =>
      createOrder(tx, {
        actor,
        input: {
          partnerId: ref.partners[options.partner ?? "C001"],
          orderedOn: options.orderedOn ?? TODAY,
          dueOn: options.dueOn ?? "2026-12-08",
          exchangeRate: options.exchangeRate ?? null,
          shipTo: null,
          partnerOrderRef: null,
          note: null,
          lines: options.lines ?? [line(ref.items["FG-001"], qty)],
        },
        today: TODAY,
        now: NOW,
      }),
    );
    const lines = await testDb().select().from(salesOrderLine).where(eq(salesOrderLine.salesOrderId, created.id)).orderBy(salesOrderLine.lineNo);
    return { ...created, lines };
  }

  async function head(orderId: number) {
    const [row] = await testDb().select().from(salesOrder).where(eq(salesOrder.id, orderId));
    return row;
  }

  /** 수량만 바꾸는 변경 */
  async function changeQty(orderId: number, lineRow: { id: number; itemId: number; unitPrice: string }, qty: string, reason = "[테스트] 수량 변경") {
    const o = await head(orderId);
    return testDb().transaction((tx) =>
      updateOrder(tx, {
        actor,
        input: {
          id: orderId,
          revision: o.revision,
          reason,
          dueOn: o.dueOn,
          exchangeRate: o.currency === "KRW" ? null : o.exchangeRate,
          shipTo: o.shipTo,
          partnerOrderRef: o.partnerOrderRef,
          note: o.note,
          lines: [line(lineRow.itemId, qty, { id: lineRow.id, unitPrice: lineRow.unitPrice })],
        },
        today: TODAY,
        now: NOW,
      }),
    );
  }

  /** 출고 행을 직접 만든다(M9 의 service 가 생기기 전). picked 는 스캔 실적. */
  async function makeShipment(orderId: number, lineRow: { id: number; itemId: number }, status: ShipmentStatus, plannedQty: string, picked: string | null = null) {
    const db = testDb();
    const o = await head(orderId);
    shipmentSeq += 1;
    const [s] = await db
      .insert(shipment)
      .values({
        shipmentNo: `SH-TEST-${String(shipmentSeq).padStart(4, "0")}`,
        partnerId: o.partnerId,
        salesOrderId: orderId,
        kind: "normal",
        plannedOn: TODAY,
        status,
        confirmedAt: status === "confirmed" ? NOW : null,
        cancelledAt: status === "cancelled" ? NOW : null,
      })
      .returning({ id: shipment.id });
    const [sl] = await db.insert(shipmentLine).values({ shipmentId: s.id, salesOrderLineId: lineRow.id, itemId: lineRow.itemId, plannedQty }).returning({ id: shipmentLine.id });
    if (picked !== null) {
      const [l] = await db.select({ id: lot.id }).from(lot).where(eq(lot.itemId, lineRow.itemId)).orderBy(lot.id).limit(1);
      await db.insert(shipmentPick).values({ shipmentLineId: sl.id, itemId: lineRow.itemId, lotId: l.id, warehouseId: ref.warehouses["WH-F"], allocatedQty: plannedQty, pickedQty: picked });
    }
    return s.id;
  }

  async function makeWorkOrder(itemCode: string, plannedQty: string, status: WorkOrderStatus = "released", createdBy: number | null = null) {
    const db = testDb();
    const [b] = await db.select({ id: bom.id }).from(bom).where(and(eq(bom.itemId, ref.items[itemCode]), eq(bom.isActive, true)));
    workOrderSeq += 1;
    await db.insert(workOrder).values({
      woNo: `WO-TEST-${String(workOrderSeq).padStart(4, "0")}`,
      itemId: ref.items[itemCode],
      bomId: b.id,
      plannedQty,
      plannedOn: TODAY,
      status,
      startedAt: status === "in_progress" || status === "completed" ? NOW : null,
      completedAt: status === "completed" ? NOW : null,
      cancelledAt: status === "cancelled" ? NOW : null,
      createdBy,
    });
  }

  const requirementOf = async (itemCode: string, asOf = TODAY) => (await productionRequirement(asOf)).find((r) => r.itemCode === itemCode) ?? null;
  const changeCount = async (orderId: number) =>
    (await testDb().select({ id: salesOrderChange.id }).from(salesOrderChange).where(eq(salesOrderChange.salesOrderId, orderId))).length;

  // ───────────────────────── 필요수량 ─────────────────────────
  describe("필요수량 = max(0, 발주잔량 − 가용재고 − 생산예정)", () => {
    it("발주가 없으면 품목이 나오지 않는다", async () => {
      expect(await productionRequirement(TODAY)).toEqual([]);
    });

    it("경계값: 잔량이 가용과 같으면 0, 0.001 많으면 0.001", async () => {
      const a = await order("120");
      expect(await requirementOf("FG-001")).toMatchObject({ remaining: "120.000", available: "120.000", scheduled: "0.000", required: "0.000" });
      let demand = await getOrderDemand(TODAY);
      expect(demand.byLine.get(a.lines[0].id)).toMatchObject({ status: "ready", shortage: "0.000", fromStock: "120.000" });

      await changeQty(a.id, a.lines[0], "120.001");
      expect(await requirementOf("FG-001")).toMatchObject({ remaining: "120.001", required: "0.001" });
      demand = await getOrderDemand(TODAY);
      expect(demand.byLine.get(a.lines[0].id)).toMatchObject({ status: "needed", shortage: "0.001" });
    });

    it("plan 5절 1~2단계: 발주 300 → 필요 180, 320 으로 바꾸면 필요 200", async () => {
      const a = await order("300");
      expect(await requirementOf("FG-001")).toMatchObject({ remaining: "300.000", available: "120.000", required: "180.000" });
      await changeQty(a.id, a.lines[0], "320");
      expect(await requirementOf("FG-001")).toMatchObject({ remaining: "320.000", required: "200.000" });
    });

    it("생산예정: 완료되지 않은 지시(계획·지시·작업 중)만 빼고, 완료·취소 지시는 빼지 않는다", async () => {
      const a = await order("300");
      await makeWorkOrder("FG-001", "100", "planned");
      expect(await requirementOf("FG-001")).toMatchObject({ scheduled: "100.000", required: "80.000" });
      await makeWorkOrder("FG-001", "50", "released");
      await makeWorkOrder("FG-001", "29.999", "in_progress");
      expect(await requirementOf("FG-001")).toMatchObject({ scheduled: "179.999", required: "0.001" });
      await makeWorkOrder("FG-001", "500", "completed");
      await makeWorkOrder("FG-001", "500", "cancelled");
      expect(await requirementOf("FG-001")).toMatchObject({ scheduled: "179.999", required: "0.001" });
      expect((await getScheduledProductionQty([ref.items["FG-001"], ref.items["FG-002"]])).get(ref.items["FG-002"])).toBe("0.000");

      await makeWorkOrder("FG-001", "0.001", "planned");
      expect(await requirementOf("FG-001")).toMatchObject({ scheduled: "180.000", required: "0.000" });
      // 가용 120 을 먼저 쓰고 나머지 180 을 생산예정으로 채우므로 줄 상태는 "생산예정"이다.
      expect((await getOrderDemand(TODAY)).byLine.get(a.lines[0].id)).toMatchObject({ status: "scheduled", fromStock: "120.000", fromScheduled: "180.000", shortage: "0.000" });
      // 생산예정이 잔량보다 많아도 음수가 되지 않는다.
      await makeWorkOrder("FG-001", "1000", "planned");
      expect(await requirementOf("FG-001")).toMatchObject({ required: "0.000" });
    });

    it("가용재고에는 만료 LOT·보류 LOT 이 들어가지 않는다", async () => {
      await order("300");
      // 소비기한이 이미 지난 LOT 50 을 더 넣어도 가용은 120 그대로다.
      await testDb().transaction((tx) =>
        receiveStock(tx, {
          actor: null,
          kind: "opening",
          lines: [{ itemId: ref.items["FG-001"], warehouseId: ref.warehouses["WH-F"], qty: "50", manufacturedOn: "2026-10-01", expiresOn: "2026-11-30" }],
          today: TODAY,
          now: NOW,
        }),
      );
      expect(await requirementOf("FG-001")).toMatchObject({ available: "120.000", required: "180.000" });
      // 소비기한 당일까지는 가용이다: 기한이 12-01 인 LOT 30 은 12-01 에는 들어가고 12-02 에는 빠진다.
      await testDb().transaction((tx) =>
        receiveStock(tx, {
          actor: null,
          kind: "opening",
          lines: [{ itemId: ref.items["FG-001"], warehouseId: ref.warehouses["WH-F"], qty: "30", manufacturedOn: "2026-10-01", expiresOn: TODAY }],
          today: TODAY,
          now: NOW,
        }),
      );
      expect(await requirementOf("FG-001", TODAY)).toMatchObject({ available: "150.000", required: "150.000" });
      expect(await requirementOf("FG-001", "2026-12-02")).toMatchObject({ available: "120.000", required: "180.000" });

      // 80 짜리 LOT 을 보류하면 가용 40.
      const [big] = await testDb().select({ id: lot.id }).from(lot).where(eq(lot.note, "[샘플] 기초재고 제품 1 (1)"));
      await testDb().transaction((tx) => changeLotStatus(tx, { actor, lotId: big.id, status: "hold", reason: "[테스트] 보류", now: NOW }));
      expect(await requirementOf("FG-001", "2026-12-02")).toMatchObject({ available: "40.000", required: "260.000" });
      // 모든 LOT 의 소비기한이 지난 먼 날짜에는 가용 0 → 잔량 전부가 필요수량.
      expect(await requirementOf("FG-001", "2030-01-01")).toMatchObject({ available: "0.000", required: "300.000" });
    });

    it("잔량은 확정 출고만큼 줄고(부분출고는 스캔 수량만), 미확정·취소 출고는 잔량을 줄이지 않는다", async () => {
      const a = await order("300");
      await makeShipment(a.id, a.lines[0], "confirmed", "100", "50");
      await makeShipment(a.id, a.lines[0], "planned", "70");
      await makeShipment(a.id, a.lines[0], "picking", "30", "30");
      await makeShipment(a.id, a.lines[0], "cancelled", "90", "90");
      const ship = (await getShippedAndPlanned([a.lines[0].id, 999_999])).get(a.lines[0].id);
      expect(ship).toEqual({ shipped: "50.000", openPlanned: "100.000", hasPlanned: true, hasPicking: true, hasConfirmed: true });
      expect((await getShippedAndPlanned([999_999])).get(999_999)).toEqual({ shipped: "0.000", openPlanned: "0.000", hasPlanned: false, hasPicking: false, hasConfirmed: false });
      expect(await requirementOf("FG-001")).toMatchObject({ remaining: "250.000", required: "130.000" });
      expect((await getOrderDemand(TODAY)).byLine.get(a.lines[0].id)).toMatchObject({ status: "partial", shipped: "50.000", remaining: "250.000", shortage: "130.000" });
    });

    it("납기가 빠른 줄부터 재고를 채운다. 줄 부족분의 합 = 품목 필요수량", async () => {
      const late = await order("100", { dueOn: "2026-12-20" });
      const early = await order("100", { dueOn: "2026-12-05" });
      const other = await order("5", { lines: [line(ref.items["FG-002"], "5", { unitPrice: "1000.00" })] });
      const demand = await getOrderDemand(TODAY);
      expect(demand.byLine.get(early.lines[0].id)).toMatchObject({ status: "ready", fromStock: "100.000", shortage: "0.000" });
      expect(demand.byLine.get(late.lines[0].id)).toMatchObject({ status: "needed", fromStock: "20.000", shortage: "80.000" });
      expect(demand.byLine.get(other.lines[0].id)).toMatchObject({ status: "ready" });
      for (const r of demand.requirements) {
        const shortage = sum(demand.lines.filter((l) => l.itemId === r.itemId).map((l) => l.shortage));
        expect(shortage.eq(r.required), r.itemCode).toBe(true);
      }
      expect(await requirementOf("FG-001")).toMatchObject({ remaining: "200.000", required: "80.000" });
      expect(await requirementOf("FG-002")).toMatchObject({ remaining: "5.000", available: "20.000", required: "0.000" });

      // 보드의 필터는 계산 뒤에 걸린다: 늦은 발주만 걸러 봐도 그 줄은 여전히 "생산필요"다.
      const board = await listOrderBoard({ status: "needed" }, TODAY, { includeAmount: true });
      expect(board.map((o) => o.id)).toEqual([late.id]);
      expect(board[0]).toMatchObject({ status: "needed", lines: [{ status: "needed", shortage: "80.000", remaining: "100.000" }] });
      const onlyLatePeriod = await listOrderBoard({ status: "active", dueFrom: "2026-12-10" }, TODAY, { includeAmount: true });
      expect(onlyLatePeriod.map((o) => o.lines[0].status)).toEqual(["needed"]);

      // 쪽 나누기(2026-12-04): total 은 판정 뒤 조건에 맞는 전체, 쪽은 같은 순서로 자른다. 알림에서 연 발주는 어느 쪽이든 맨 위에.
      const active = await listOrderBoard({ status: "active" }, TODAY, { includeAmount: true });
      expect(active.length).toBeGreaterThan(1);
      const second = await listOrderBoardPage({ status: "active" }, TODAY, { includeAmount: true }, { offset: 1, limit: 1 });
      expect(second.total).toBe(active.length);
      expect(second.orders.map((o) => o.id)).toEqual([active[1].id]);
      const withOpened = await listOrderBoardPage({ status: "active", includeOrderId: active[0].id }, TODAY, { includeAmount: true }, { offset: 1, limit: 1 });
      expect(withOpened.orders.map((o) => o.id)).toEqual([active[0].id, active[1].id]);
      expect(withOpened.total).toBe(active.length);
      // 조건 밖의 발주(취소 조건에는 없는 진행 중 발주)를 알림으로 열면: 건수는 조건만, 그 발주는 맨 위에 덧붙는다
      const outside = await listOrderBoardPage({ status: "cancelled", includeOrderId: active[0].id }, TODAY, { includeAmount: true }, { offset: 0, limit: 100 });
      const cancelled = await listOrderBoard({ status: "cancelled" }, TODAY, { includeAmount: true });
      expect(outside.total).toBe(cancelled.length);
      expect(outside.orders.map((o) => o.id)).toEqual([active[0].id, ...cancelled.map((o) => o.id)]);
      expect((await listOrderBoardPage({ status: "needed" }, TODAY, { includeAmount: true }, { offset: 0, limit: 100 })).total).toBe(1);
    });

    it("취소된 발주와 취소된 줄은 잔량에 들어가지 않는다", async () => {
      const a = await order("300", { lines: [line(ref.items["FG-001"], "300"), line(ref.items["FG-001"], "50")] });
      expect(await requirementOf("FG-001")).toMatchObject({ remaining: "350.000", required: "230.000" });
      const o = await head(a.id);
      await testDb().transaction((tx) =>
        updateOrder(tx, {
          actor,
          input: { id: a.id, revision: 0, reason: "[테스트] 줄 취소", dueOn: o.dueOn, exchangeRate: null, shipTo: null, partnerOrderRef: null, note: null, lines: [line(ref.items["FG-001"], "50", { id: a.lines[1].id, isCancelled: true })] },
          today: TODAY,
          now: NOW,
        }),
      );
      expect(await requirementOf("FG-001")).toMatchObject({ remaining: "300.000", required: "180.000" });
      await testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: a.id, revision: 1, reason: "[테스트] 취소" }, today: TODAY, now: NOW }));
      expect(await requirementOf("FG-001")).toBeNull();
    });
  });

  // ───────────────────────── 변경·취소 이력 ─────────────────────────
  describe("변경·취소 이력", () => {
    it("등록은 이력을 만들지 않고, 변경마다 1건·취소 1건이 쌓인다", async () => {
      const a = await order("300");
      expect(a.orderNo).toBe("SO-2612-0001");
      expect(await changeCount(a.id)).toBe(0);
      expect(await head(a.id)).toMatchObject({ status: "confirmed", revision: 0, currency: "KRW", exchangeRate: "1.000000" });

      const r1 = await changeQty(a.id, a.lines[0], "320", "[테스트] 거래처 증량 요청");
      expect(r1).toMatchObject({ revision: 1, status: "confirmed" });
      let rows = await testDb().select().from(salesOrderChange).where(eq(salesOrderChange.salesOrderId, a.id)).orderBy(salesOrderChange.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ revision: 1, changeType: "update", salesOrderLineId: a.lines[0].id, reason: "[테스트] 거래처 증량 요청", changedBy: actor.id });
      expect(rows[0].before).toMatchObject({ lines: [{ lineId: a.lines[0].id, qty: "300.000" }] });
      expect(rows[0].after).toMatchObject({ lines: [{ lineId: a.lines[0].id, qty: "320.000" }] });

      // 머리(납기)와 줄 추가를 한 번에 저장해도 이력은 1건이다.
      const o = await head(a.id);
      await testDb().transaction((tx) =>
        updateOrder(tx, {
          actor,
          input: { id: a.id, revision: 1, reason: "[테스트] 납기 조정·품목 추가", dueOn: "2026-12-10", exchangeRate: null, shipTo: o.shipTo, partnerOrderRef: null, note: null, lines: [line(ref.items["FG-002"], "3", { unitPrice: "1000.00" })] },
          today: TODAY,
          now: NOW,
        }),
      );
      rows = await testDb().select().from(salesOrderChange).where(eq(salesOrderChange.salesOrderId, a.id)).orderBy(salesOrderChange.id);
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatchObject({ revision: 2, changeType: "update", salesOrderLineId: null });
      expect(rows[1].before).toEqual({ dueOn: "2026-12-08" });
      expect(rows[1].after).toMatchObject({ dueOn: "2026-12-10", lines: [{ lineNo: 2, itemCode: "FG-002", qty: "3.000", unitPrice: "1000.00" }] });

      await testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: a.id, revision: 2, reason: "[테스트] 거래처 사정" }, today: TODAY, now: NOW }));
      rows = await testDb().select().from(salesOrderChange).where(eq(salesOrderChange.salesOrderId, a.id)).orderBy(salesOrderChange.id);
      expect(rows.map((r) => r.changeType)).toEqual(["update", "update", "order_cancel"]);
      expect(rows[2]).toMatchObject({ revision: 3, before: { status: "confirmed" }, after: { status: "cancelled" }, reason: "[테스트] 거래처 사정" });
      const cancelled = await head(a.id);
      expect(cancelled).toMatchObject({ status: "cancelled", revision: 3 });
      expect(cancelled.cancelledAt).toEqual(NOW);

      // 감사 로그: 등록 1 + 변경 2 + 취소 1
      const audits = await testDb().select({ action: auditLog.action, reason: auditLog.reason }).from(auditLog).where(and(eq(auditLog.entityTable, "sales_order"), eq(auditLog.entityId, String(a.id)))).orderBy(auditLog.id);
      expect(audits.map((x) => x.action)).toEqual(["create", "update", "update", "status"]);
      expect(audits[3].reason).toBe("[테스트] 거래처 사정");
    });

    it("줄만 추가하면 line_add, 줄만 취소하면 line_cancel 로 남는다", async () => {
      const a = await order("10");
      const base = { id: a.id, dueOn: "2026-12-08", exchangeRate: null, shipTo: null, partnerOrderRef: null, note: null };
      await testDb().transaction((tx) => updateOrder(tx, { actor, input: { ...base, revision: 0, reason: "[테스트] 추가", lines: [line(ref.items["FG-002"], "2")] }, today: TODAY, now: NOW }));
      const lines = await testDb().select().from(salesOrderLine).where(eq(salesOrderLine.salesOrderId, a.id)).orderBy(salesOrderLine.lineNo);
      expect(lines.map((l) => l.lineNo)).toEqual([1, 2]);
      await testDb().transaction((tx) =>
        updateOrder(tx, { actor, input: { ...base, revision: 1, reason: "[테스트] 취소", lines: [line(lines[1].itemId, "2", { id: lines[1].id, isCancelled: true })] }, today: TODAY, now: NOW }),
      );
      const rows = await testDb().select().from(salesOrderChange).where(eq(salesOrderChange.salesOrderId, a.id)).orderBy(salesOrderChange.id);
      expect(rows.map((r) => [r.changeType, r.salesOrderLineId])).toEqual([["line_add", lines[1].id], ["line_cancel", lines[1].id]]);
      expect(rows[0].before).toBeNull();
      // 마지막 남은 줄은 줄 취소로 없앨 수 없다(발주 취소를 쓴다).
      await expect(
        testDb().transaction((tx) =>
          updateOrder(tx, { actor, input: { ...base, revision: 2, reason: "[테스트] 전부 취소", lines: [line(lines[0].itemId, "10", { id: lines[0].id, isCancelled: true })] }, today: TODAY, now: NOW }),
        ),
      ).rejects.toThrow(/모든 줄을 취소할 수는 없습니다/);
      expect(await changeCount(a.id)).toBe(2);
    });

    it("바뀐 것이 없는 저장·옛 화면에서 온 저장·취소된 발주의 수정은 거부하고 이력이 늘지 않는다", async () => {
      const a = await order("300");
      await expect(changeQty(a.id, a.lines[0], "300")).rejects.toThrow(/바뀐 내용이 없습니다/);
      expect(await changeCount(a.id)).toBe(0);
      expect((await head(a.id)).revision).toBe(0);

      await changeQty(a.id, a.lines[0], "310");
      const stale = { id: a.id, revision: 0, reason: "[테스트] 옛 화면", dueOn: "2026-12-08", exchangeRate: null, shipTo: null, partnerOrderRef: null, note: null, lines: [line(ref.items["FG-001"], "330", { id: a.lines[0].id })] };
      await expect(testDb().transaction((tx) => updateOrder(tx, { actor, input: stale, today: TODAY, now: NOW }))).rejects.toThrow(/먼저 바꿨습니다/);
      await expect(testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: a.id, revision: 0, reason: "[테스트]" }, today: TODAY, now: NOW }))).rejects.toThrow(/먼저 바꿨습니다/);
      expect(await changeCount(a.id)).toBe(1);

      // 품목은 바꿀 수 없다.
      await expect(
        testDb().transaction((tx) => updateOrder(tx, { actor, input: { ...stale, revision: 1, lines: [line(ref.items["FG-002"], "310", { id: a.lines[0].id })] }, today: TODAY, now: NOW })),
      ).rejects.toThrow(/품목은 바꿀 수 없습니다/);

      await testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: a.id, revision: 1, reason: "[테스트] 취소" }, today: TODAY, now: NOW }));
      await expect(changeQty(a.id, a.lines[0], "50")).rejects.toThrow(/취소된 발주는 수정할 수 없습니다/);
      await expect(testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: a.id, revision: 2, reason: "[테스트]" }, today: TODAY, now: NOW }))).rejects.toThrow(/이미 취소된 발주/);
      expect(await changeCount(a.id)).toBe(2);
    });

    it("사유가 없으면 변경·취소 입력이 통과하지 못한다", () => {
      const base = { id: "1", revision: "0", dueOn: "2026-12-08", lines: "[]" };
      expect(updateOrderSchema.safeParse({ ...base, reason: "" }).success).toBe(false);
      expect(updateOrderSchema.safeParse({ ...base, reason: "   " }).success).toBe(false);
      expect(updateOrderSchema.safeParse({ ...base, reason: "증량" }).success).toBe(true);
      expect(cancelOrderSchema.safeParse({ id: "1", revision: "0", reason: " " }).success).toBe(false);
      expect(cancelOrderSchema.safeParse({ id: "1", revision: "0" }).success).toBe(false);
      expect(cancelOrderSchema.safeParse({ id: "1", revision: "0", reason: "거래처 사정" }).success).toBe(true);
    });

    it("이력 행은 고치거나 지울 수 없다", async () => {
      const a = await order("300");
      await changeQty(a.id, a.lines[0], "320");
      await expect(testDb().execute(sql`update sales_order_change set reason = '고침' where sales_order_id = ${a.id}`)).rejects.toThrow();
      await expect(testDb().execute(sql`delete from sales_order_change where sales_order_id = ${a.id}`)).rejects.toThrow();
      const [row] = await testDb().select().from(salesOrderChange).where(eq(salesOrderChange.salesOrderId, a.id));
      expect(row.reason).toBe("[테스트] 수량 변경");
    });

    it("이력 조회: 단가는 금액 권한이 있을 때만 값이 보인다", async () => {
      const a = await order("300");
      const o = await head(a.id);
      await testDb().transaction((tx) =>
        updateOrder(tx, {
          actor,
          input: { id: a.id, revision: 0, reason: "[테스트] 단가·수량", dueOn: o.dueOn, exchangeRate: null, shipTo: null, partnerOrderRef: null, note: null, lines: [line(ref.items["FG-001"], "320", { id: a.lines[0].id, unitPrice: "31000.00" })] },
          today: TODAY,
          now: NOW,
        }),
      );
      const withAmount = (await listOrderChanges([a.id], { includeAmount: true })).get(a.id) ?? [];
      expect(withAmount).toHaveLength(1);
      expect(withAmount[0].entries).toEqual([
        { label: "1번 줄 [샘플] 제품 1 수량", before: "300 박스", after: "320 박스" },
        { label: "1번 줄 [샘플] 제품 1 단가", before: "30,000", after: "31,000" },
      ]);
      const withoutAmount = (await listOrderChanges([a.id], { includeAmount: false })).get(a.id) ?? [];
      expect(JSON.stringify(withoutAmount)).not.toMatch(/30,000|31,000|30000|31000/);
      expect(withoutAmount[0].entries[1]).toEqual({ label: "1번 줄 [샘플] 제품 1 단가", before: "비공개", after: "비공개" });

      const hidden = await listOrderBoard({ status: "active" }, TODAY, { includeAmount: false });
      expect(hidden[0]).toMatchObject({ amount: null, amountKrw: null, lines: [{ unitPrice: null, amount: null, qty: "320.000" }] });
      expect(JSON.stringify(hidden)).not.toMatch(/31,?000/);
      const shown = await listOrderBoard({ status: "active" }, TODAY, { includeAmount: true });
      expect(shown[0]).toMatchObject({ amount: "9920000.00", amountKrw: "9920000.00", revision: 1, lines: [{ unitPrice: "31000.00", amount: "9920000.00" }] });
      expect(shown[0].changes).toHaveLength(1);
    });
  });

  // ───────────────────────── 감량 하한·취소 차단 ─────────────────────────
  describe("감량 하한·취소 차단(출고 행을 직접 만들어)", () => {
    it("감량 하한 = 기출고 + 미확정 출고 계획량. 같은 값까지는 되고 0.001 적으면 거부", async () => {
      const a = await order("300");
      await makeShipment(a.id, a.lines[0], "confirmed", "200", "150"); // 부분출고: 나간 것은 150
      await makeShipment(a.id, a.lines[0], "planned", "50");
      await makeShipment(a.id, a.lines[0], "cancelled", "100", "100"); // 취소된 출고는 세지 않는다
      await expect(changeQty(a.id, a.lines[0], "199.999")).rejects.toThrow(/200 아래로 줄일 수 없습니다/);
      expect(await changeCount(a.id)).toBe(0);
      expect((await head(a.id)).revision).toBe(0);
      await expect(changeQty(a.id, a.lines[0], "200")).resolves.toMatchObject({ revision: 1, status: "confirmed" });
      const [l] = await testDb().select().from(salesOrderLine).where(eq(salesOrderLine.id, a.lines[0].id));
      expect(l.qty).toBe("200.000");
      // 늘리는 것은 언제나 된다.
      await expect(changeQty(a.id, a.lines[0], "500")).resolves.toMatchObject({ revision: 2 });
    });

    it("출고됐거나 출고계획이 있는 줄은 줄 취소할 수 없다", async () => {
      const a = await order("10", { lines: [line(ref.items["FG-001"], "10"), line(ref.items["FG-001"], "20")] });
      await makeShipment(a.id, a.lines[1], "planned", "5");
      const input = { id: a.id, revision: 0, reason: "[테스트] 줄 취소", dueOn: "2026-12-08", exchangeRate: null, shipTo: null, partnerOrderRef: null, note: null, lines: [line(ref.items["FG-001"], "20", { id: a.lines[1].id, isCancelled: true })] };
      await expect(testDb().transaction((tx) => updateOrder(tx, { actor, input, today: TODAY, now: NOW }))).rejects.toThrow(/취소할 수 없습니다/);
      const [l] = await testDb().select().from(salesOrderLine).where(eq(salesOrderLine.id, a.lines[1].id));
      expect(l.isCancelled).toBe(false);
    });

    it.each([
      ["피킹을 시작한 출고", "picking" as const, "10", /피킹을 시작한 출고/],
      ["확정된 출고", "confirmed" as const, "10", /이미 출고된 수량/],
      ["출고계획만 있는 경우(계획을 먼저 취소해야 한다 — 문구가 물류에 요청하라고 안내한다)", "planned" as const, null, /출고계획이 잡혀 있어 취소할 수 없습니다\. 물류 담당에게 출고계획 취소를 요청/],
    ])("발주 취소 차단: %s", async (_name, status, picked, message) => {
      const a = await order("300");
      await makeShipment(a.id, a.lines[0], status, "10", picked);
      await expect(testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: a.id, revision: 0, reason: "[테스트] 취소" }, today: TODAY, now: NOW }))).rejects.toThrow(message);
      expect((await head(a.id)).status).toBe("confirmed");
      expect(await changeCount(a.id)).toBe(0);
    });

    it("취소된 출고만 있으면 발주를 취소할 수 있다", async () => {
      const a = await order("300");
      await makeShipment(a.id, a.lines[0], "cancelled", "10", "10");
      await testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: a.id, revision: 0, reason: "[테스트] 취소" }, today: TODAY, now: NOW }));
      expect((await head(a.id)).status).toBe("cancelled");
    });
  });

  // ───────────────────────── 종결 판정 ─────────────────────────
  describe("종결 판정(recomputeOrderClosure)", () => {
    it("plan 5절 8단계: 316 출고 뒤 320 → 316 으로 줄이면 이력은 사람이 한 변경만 남고 발주가 종결된다. 다시 늘리면 풀린다", async () => {
      const a = await order("300");
      await changeQty(a.id, a.lines[0], "320");
      await makeShipment(a.id, a.lines[0], "confirmed", "200", "200");
      await makeShipment(a.id, a.lines[0], "confirmed", "120", "116");
      // 출고 확정(M9)이 부르게 될 호출: 잔량 4 가 남아 그대로 확정 상태.
      expect(await testDb().transaction((tx) => recomputeOrderClosure(tx, { orderId: a.id, actor, now: NOW }))).toBe("confirmed");

      const result = await changeQty(a.id, a.lines[0], "316", "[테스트] 잔량 정리");
      expect(result).toMatchObject({ revision: 2, status: "closed" });
      const closed = await head(a.id);
      expect(closed.status).toBe("closed");
      expect(closed.closedAt).toEqual(NOW);
      expect(await changeCount(a.id)).toBe(2);
      const statusAudits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "sales_order"), eq(auditLog.action, "status")));
      expect(statusAudits).toHaveLength(1);
      expect(statusAudits[0]).toMatchObject({ before: { status: "confirmed" }, after: { status: "closed" } });
      expect(await requirementOf("FG-001")).toBeNull();
      expect((await getOrderAttention("2026-12-09")).delayed).toEqual({ orders: 0, lines: 0 });
      const board = await listOrderBoard({ status: "closed" }, TODAY, { includeAmount: false });
      expect(board[0]).toMatchObject({ id: a.id, status: "closed", lines: [{ status: "shipped", shipped: "316.000", remaining: "0.000" }] });

      // 판정을 다시 불러도 바뀌지 않는다(감사 로그도 늘지 않는다).
      expect(await testDb().transaction((tx) => recomputeOrderClosure(tx, { orderId: a.id, actor: null, now: NOW }))).toBe("closed");
      expect(await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "sales_order"), eq(auditLog.action, "status")))).toHaveLength(1);

      // 종결된 발주는 취소할 수 없고, 수량을 늘리면 종결이 풀린다.
      await expect(testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: a.id, revision: 2, reason: "[테스트]" }, today: TODAY, now: NOW }))).rejects.toThrow(/종결된 발주는 취소할 수 없습니다/);
      expect(await changeQty(a.id, a.lines[0], "330")).toMatchObject({ status: "confirmed" });
      const reopened = await head(a.id);
      expect(reopened).toMatchObject({ status: "confirmed", closedAt: null });
      expect(await changeCount(a.id)).toBe(3);
    });

    it("취소된 발주는 판정하지 않는다", async () => {
      const a = await order("10");
      await testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: a.id, revision: 0, reason: "[테스트] 취소" }, today: TODAY, now: NOW }));
      expect(await testDb().transaction((tx) => recomputeOrderClosure(tx, { orderId: a.id, actor, now: NOW }))).toBe("cancelled");
    });
  });

  // ───────────────────────── 납기 지연 ─────────────────────────
  describe("주의 필요(주입 시계)", () => {
    it("납기 당일까지는 지연이 아니고 다음 날 1건이 된다", async () => {
      const a = await order("300", { dueOn: "2026-12-08" });

      setTestClock("2026-12-08T23:30:00+09:00");
      let asOf = await today();
      expect(asOf).toBe("2026-12-08");
      let attention = await getOrderAttention(asOf);
      expect(attention.delayed).toEqual({ orders: 0, lines: 0 });
      expect(attention.unshipped).toEqual({ orders: 1, lines: 1 });
      expect(attention.dueSoon).toEqual({ orders: 1, lines: 1 });

      setTestClock("2026-12-09T00:10:00+09:00");
      asOf = await today();
      expect(asOf).toBe("2026-12-09");
      attention = await getOrderAttention(asOf);
      expect(attention.delayed).toEqual({ orders: 1, lines: 1 });
      expect(attention.unshipped).toEqual({ orders: 1, lines: 1 });
      expect(attention.dueSoon).toEqual({ orders: 0, lines: 0 });
      expect(attention.delayedLines).toMatchObject([{ orderId: a.id, remaining: "300.000", dueOn: "2026-12-08", daysLate: 1 }]);

      const board = await listOrderBoard({ status: "delayed" }, asOf, { includeAmount: false });
      expect(board).toMatchObject([{ id: a.id, delayed: true, lines: [{ delayed: true, daysLate: 1 }] }]);
      expect(await listOrderBoard({ status: "delayed" }, "2026-12-08", { includeAmount: false })).toEqual([]);
    });

    it("줄 납기가 따로 있으면 그 날짜로 판정하고, 한 발주의 여러 줄이 늦어도 발주 1건으로 센다", async () => {
      await order("10", { dueOn: "2026-12-20", lines: [line(ref.items["FG-001"], "10", { dueOn: "2026-12-03" }), line(ref.items["FG-002"], "5", { dueOn: "2026-12-04" }), line(ref.items["FG-002"], "1")] });
      expect((await getOrderAttention("2026-12-04")).delayed).toEqual({ orders: 1, lines: 1 });
      expect((await getOrderAttention("2026-12-05")).delayed).toEqual({ orders: 1, lines: 2 });
      expect((await getOrderAttention("2026-12-21")).delayed).toEqual({ orders: 1, lines: 3 });
    });

    it("전량 출고된 줄과 취소된 발주는 지연·미출고에 들어가지 않는다", async () => {
      const shippedOrder = await order("10", { dueOn: "2026-12-02" });
      await makeShipment(shippedOrder.id, shippedOrder.lines[0], "confirmed", "10", "10");
      const cancelled = await order("10", { dueOn: "2026-12-02" });
      await testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: cancelled.id, revision: 0, reason: "[테스트] 취소" }, today: TODAY, now: NOW }));
      const attention = await getOrderAttention("2026-12-10");
      expect(attention.delayed).toEqual({ orders: 0, lines: 0 });
      expect(attention.unshipped).toEqual({ orders: 0, lines: 0 });
    });
  });

  // ───────────────────────── 통화·금액 ─────────────────────────
  describe("통화·발주 금액", () => {
    it("해외 발주는 거래처의 통화와 입력한 환율로 저장되고, 원화 발주는 환율을 넣어도 1 이다", async () => {
      await expect(order("10", { partner: "C002" })).rejects.toThrow(/환율을 입력해 주세요/);
      const overseas = await order("10", { partner: "C002", exchangeRate: "1350.500000", lines: [line(ref.items["FG-001"], "10", { unitPrice: "25.50" })] });
      expect(await head(overseas.id)).toMatchObject({ currency: "USD", exchangeRate: "1350.500000" });
      const domestic = await order("2", { exchangeRate: "999.000000" });
      expect(await head(domestic.id)).toMatchObject({ currency: "KRW", exchangeRate: "1.000000" });

      const board = await listOrderBoard({ status: "active", region: "overseas" }, TODAY, { includeAmount: true });
      expect(board).toHaveLength(1);
      expect(board[0]).toMatchObject({ id: overseas.id, region: "overseas", currency: "USD", amount: "255.00", amountKrw: "344377.50" });

      // 환율 변경도 이력에 남는다.
      await testDb().transaction((tx) =>
        updateOrder(tx, {
          actor,
          input: { id: overseas.id, revision: 0, reason: "[테스트] 환율 정정", dueOn: "2026-12-08", exchangeRate: "1400.000000", shipTo: null, partnerOrderRef: null, note: null, lines: [] },
          today: TODAY,
          now: NOW,
        }),
      );
      const [change] = await testDb().select().from(salesOrderChange).where(eq(salesOrderChange.salesOrderId, overseas.id));
      expect(change).toMatchObject({ before: { exchangeRate: "1350.500000" }, after: { exchangeRate: "1400.000000" } });
    });

    it("현황판 요약: 일·월 발주 금액(원화 환산), 국내/해외, 취소 제외. 금액 권한이 없으면 건수만", async () => {
      await order("10"); // 300,000
      await order("10", { partner: "C002", exchangeRate: "1000", lines: [line(ref.items["FG-001"], "10", { unitPrice: "25.50" })] }); // 255 USD = 255,000
      await order("1", { orderedOn: "2026-11-30", dueOn: "2026-12-08" }); // 지난달
      const yesterdayInMonth = await order("4", { orderedOn: "2026-12-01", dueOn: "2026-12-08", lines: [line(ref.items["FG-001"], "4"), line(ref.items["FG-001"], "100")] });
      // 줄 하나를 취소하면 그 줄 금액이 빠진다: 4 × 30,000 = 120,000 만 남는다.
      await testDb().transaction((tx) =>
        updateOrder(tx, {
          actor,
          input: { id: yesterdayInMonth.id, revision: 0, reason: "[테스트] 줄 취소", dueOn: "2026-12-08", exchangeRate: null, shipTo: null, partnerOrderRef: null, note: null, lines: [line(ref.items["FG-001"], "100", { id: yesterdayInMonth.lines[1].id, isCancelled: true })] },
          today: TODAY,
          now: NOW,
        }),
      );
      const cancelled = await order("1000");
      await testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: cancelled.id, revision: 0, reason: "[테스트] 취소" }, today: TODAY, now: NOW }));

      const summary = await getOrderSummary("2026-12-01", { includeAmount: true, includeLeads: false });
      expect(summary.today).toEqual({ count: 3, amountKrw: "675000.00" });
      expect(summary.month).toEqual({ count: 3, amountKrw: "675000.00" });
      expect(summary.domestic).toEqual({ count: 2, amountKrw: "420000.00" });
      expect(summary.overseas).toEqual({ count: 1, amountKrw: "255000.00" });
      expect(summary.leads).toBeNull();
      // SQL 로 직접 계산한 값과 같다.
      const direct = await testDb().execute<{ total: string }>(sql`
        select coalesce(sum(l.qty * l.unit_price * o.exchange_rate), 0)::numeric(16,2)::text as total
        from sales_order o join sales_order_line l on l.sales_order_id = o.id
        where o.status <> 'cancelled' and not l.is_cancelled and o.ordered_on >= '2026-12-01' and o.ordered_on < '2027-01-01'`);
      expect(dec(direct.rows[0].total).eq(summary.month.amountKrw ?? "0")).toBe(true);

      // 다음 날에는 "오늘" 발주가 없다.
      const next = await getOrderSummary("2026-12-02", { includeAmount: true, includeLeads: false });
      expect(next.today).toEqual({ count: 0, amountKrw: "0.00" });
      expect(next.month.count).toBe(3);

      const noAmount = await getOrderSummary("2026-12-01", { includeAmount: false, includeLeads: false });
      expect(noAmount.month).toEqual({ count: 3, amountKrw: null });
      expect(noAmount.overseas).toEqual({ count: 1, amountKrw: null });
    });

    it("등록 검증: 매출처가 아닌 거래처·사용 중지 품목·발주일보다 빠른 줄 납기는 거부", async () => {
      await expect(order("10", { partner: "V001" })).rejects.toThrow(UserError);
      await expect(order("10", { lines: [line(ref.items["FG-001"], "10", { dueOn: "2026-11-30" })] })).rejects.toThrow(/납기일은 발주일보다 빠를 수 없습니다/);
      await testDb().update(item).set({ isActive: false }).where(eq(item.id, ref.items["FG-002"]));
      await expect(order("10", { lines: [line(ref.items["FG-002"], "10")] })).rejects.toThrow(/사용 중지된 품목/);
      expect(await testDb().select().from(salesOrder)).toHaveLength(0);

      // 입력 스키마: 납기 < 발주일, 수량 0·음수·소수 넷째 자리, 음수 단가
      expect(createOrderSchema.safeParse({ partnerId: "1", orderedOn: "2026-12-05", dueOn: "2026-12-04", lines: "[]" }).success).toBe(false);
      const bad = (extra: Record<string, unknown>) => orderLinesSchema.safeParse([{ itemId: 1, qty: "1", unitPrice: "0", ...extra }]).success;
      expect(bad({})).toBe(true);
      expect(bad({ qty: "0" })).toBe(false);
      expect(bad({ qty: "-1" })).toBe(false);
      expect(bad({ qty: "1.0001" })).toBe(false);
      expect(bad({ unitPrice: "-1" })).toBe(false);
      expect(bad({ unitPrice: "" })).toBe(false);
      expect(orderLinesSchema.safeParse([]).success).toBe(false);
    });
  });

  // ───────────────────────── 알림 ─────────────────────────
  describe("발주 변경 알림", () => {
    const recipients = async () =>
      (
        await testDb()
          .select({ loginId: appUser.loginId, kind: notification.kind, title: notification.title, body: notification.body, link: notification.link })
          .from(notification)
          .innerJoin(appUser, eq(appUser.id, notification.recipientUserId))
          .orderBy(notification.id)
      );

    it("수량 변경: 물류 부서장에게 가고, 그 품목의 미완료 생산지시가 있으면 생산 부서장과 지시 작성자에게도 간다. 금액은 넣지 않는다", async () => {
      const a = await order("300");
      expect(await recipients()).toEqual([]);

      await changeQty(a.id, a.lines[0], "320", "[테스트] 증량");
      let sent = await recipients();
      expect(sent.map((n) => n.loginId)).toEqual(["S3001"]);
      expect(sent[0]).toMatchObject({ kind: "order_change", title: "발주 변경: SO-2612-0001 ([샘플] 거래처 A)", link: `/orders?order=${a.id}` });
      expect(sent[0].body).toBe("[샘플] 제품 1 수량 300 → 320 박스\n사유: [테스트] 증량");

      const [staff] = await testDb().select({ id: appUser.id }).from(appUser).where(eq(appUser.loginId, "S2002"));
      await makeWorkOrder("FG-001", "200", "released", staff.id);
      await testDb().delete(notification);
      await changeQty(a.id, a.lines[0], "330", "[테스트] 또 증량");
      sent = await recipients();
      expect(sent.map((n) => n.loginId).sort()).toEqual(["S2001", "S2002", "S3001"]);

      // 단가만 바꾸면 알리지 않는다. 본문·제목 어디에도 단가가 없다.
      await testDb().delete(notification);
      const o = await head(a.id);
      await testDb().transaction((tx) =>
        updateOrder(tx, {
          actor,
          input: { id: a.id, revision: o.revision, reason: "[테스트] 단가 조정", dueOn: o.dueOn, exchangeRate: null, shipTo: null, partnerOrderRef: null, note: null, lines: [line(ref.items["FG-001"], "330", { id: a.lines[0].id, unitPrice: "29000.00" })] },
          today: TODAY,
          now: NOW,
        }),
      );
      expect(await recipients()).toEqual([]);

      await testDb().transaction((tx) => cancelOrder(tx, { actor, input: { id: a.id, revision: o.revision + 1, reason: "[테스트] 취소" }, today: TODAY, now: NOW }));
      sent = await recipients();
      expect(sent.map((n) => n.loginId).sort()).toEqual(["S2001", "S2002", "S3001"]);
      expect(sent[0].title).toBe("발주 취소: SO-2612-0001 ([샘플] 거래처 A)");
      expect(JSON.stringify(sent)).not.toMatch(/29,?000|30,?000/);
    });

    it("영업·물류 부서(물류를 맡는 영업 부서)의 부서장도 물류 부서장으로 받는다. 영업 부서장은 받지 않는다", async () => {
      // 실제 조직: 물류 부서가 없고 영업관리 온라인팀(영업·물류)이 물류를 맡는다
      await testDb().update(department).set({ function: "sales_logistics" }).where(eq(department.code, "D30"));
      const a = await order("300");
      await changeQty(a.id, a.lines[0], "320", "[테스트] 증량");
      expect((await recipients()).map((n) => n.loginId)).toEqual(["S3001"]);
    });

    it("바꾼 본인에게는 보내지 않는다", async () => {
      const [logisticsHead] = await testDb().select({ id: appUser.id }).from(appUser).where(eq(appUser.loginId, "S3001"));
      actor = { id: logisticsHead.id };
      const a = await order("300");
      await changeQty(a.id, a.lines[0], "320");
      expect(await recipients()).toEqual([]);
    });
  });

  // ───────────────────────── 영업 진행 ─────────────────────────
  describe("영업 진행", () => {
    const lead = (extra: Record<string, unknown>) => leadSchema.parse({ region: "domestic", stage: "lead", ...extra });

    it("거래처 또는 잠재 거래처 이름 중 하나만 받는다", () => {
      expect(leadSchema.safeParse({ region: "domestic", stage: "lead" }).success).toBe(false);
      expect(leadSchema.safeParse({ region: "domestic", stage: "lead", partnerId: "1", prospectName: "[샘플] 잠재" }).success).toBe(false);
      expect(leadSchema.safeParse({ region: "domestic", stage: "lead", prospectName: "[샘플] 잠재" }).success).toBe(true);
      expect(leadSchema.safeParse({ region: "domestic", stage: "nope", prospectName: "[샘플] 잠재" }).success).toBe(false);
      expect(lead({ prospectName: "[샘플] 잠재", currency: "usd" }).currency).toBe("USD");
      expect(lead({ prospectName: "[샘플] 잠재" })).toMatchObject({ currency: "KRW", expectedAmount: null });
    });

    it("등록·단계 변경이 감사 로그와 함께 저장되고, 예상 금액은 금액 권한이 있을 때만 나온다", async () => {
      const id1 = await testDb().transaction((tx) => saveLead(tx, { actor, input: lead({ prospectName: "[샘플] 잠재 거래처", stage: "quote", expectedAmount: "5000000", region: "domestic" }), now: NOW }));
      await testDb().transaction((tx) => saveLead(tx, { actor, input: lead({ partnerId: String(ref.partners["C002"]), stage: "negotiation", expectedAmount: "12000", currency: "USD", region: "overseas" }), now: NOW }));
      await testDb().transaction((tx) => saveLead(tx, { actor, input: lead({ prospectName: "[샘플] 끝난 건", stage: "lost" }), now: NOW }));

      const open = await listLeads({}, { includeAmount: true });
      expect(open.map((l) => [l.name, l.stage, l.expectedAmount, l.currency]).sort()).toEqual([
        ["[샘플] 잠재 거래처", "quote", "5000000.00", "KRW"],
        ["[샘플] 해외 거래처 B", "negotiation", "12000.00", "USD"],
      ]);
      expect(await listLeads({ stage: "all" }, { includeAmount: true })).toHaveLength(3);
      expect((await listLeads({ region: "overseas" }, { includeAmount: false })).map((l) => [l.name, l.expectedAmount])).toEqual([["[샘플] 해외 거래처 B", null]]);

      await testDb().transaction((tx) => saveLead(tx, { actor, input: lead({ id: String(id1), prospectName: "[샘플] 잠재 거래처", stage: "won", expectedAmount: "5000000" }), now: NOW }));
      expect((await listLeads({ stage: "won" }, { includeAmount: true })).map((l) => l.id)).toEqual([id1]);
      const audits = await testDb().select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.entityTable, "sales_lead"), eq(auditLog.entityId, String(id1)))).orderBy(auditLog.id);
      expect(audits.map((x) => x.action)).toEqual(["create", "update"]);

      const summary = await getOrderSummary(TODAY, { includeAmount: true, includeLeads: true });
      expect(summary.leads).toEqual([
        { stage: "lead", count: 0, amounts: [] },
        { stage: "contact", count: 0, amounts: [] },
        { stage: "quote", count: 0, amounts: [] },
        { stage: "negotiation", count: 1, amounts: [{ currency: "USD", amount: "12000.00" }] },
      ]);
      const noAmount = await getOrderSummary(TODAY, { includeAmount: false, includeLeads: true });
      expect(noAmount.leads?.[3]).toEqual({ stage: "negotiation", count: 1, amounts: [] });

      await expect(testDb().transaction((tx) => saveLead(tx, { actor, input: lead({ partnerId: "999999" }), now: NOW }))).rejects.toThrow(/거래처를 찾을 수 없습니다/);
    });

    it("금액 권한이 없는 저장은 예상 금액을 쓰지 않는다: 새 건은 비워 두고, 수정은 적혀 있던 금액·통화를 그대로 둔다", async () => {
      const read = async (id: number) => (await listLeads({ stage: "all" }, { includeAmount: true })).find((l) => l.id === id);
      const created = await testDb().transaction((tx) =>
        saveLead(tx, { actor, input: lead({ prospectName: "[샘플] 금액 없는 건", expectedAmount: "777", currency: "USD" }), now: NOW, canAmount: false }),
      );
      expect(await read(created)).toMatchObject({ expectedAmount: null, currency: "KRW" });

      const priced = await testDb().transaction((tx) =>
        saveLead(tx, { actor, input: lead({ prospectName: "[샘플] 금액 있는 건", expectedAmount: "12000", currency: "USD", stage: "quote" }), now: NOW }),
      );
      // 금액 칸이 없는 폼은 expectedAmount 를 보내지 않는다(검증기가 null·KRW 로 채운다). 그래도 저장된 값은 남아야 한다.
      await testDb().transaction((tx) =>
        saveLead(tx, { actor, input: lead({ id: String(priced), prospectName: "[샘플] 금액 있는 건", stage: "negotiation" }), now: NOW, canAmount: false }),
      );
      expect(await read(priced)).toMatchObject({ stage: "negotiation", expectedAmount: "12000.00", currency: "USD" });
    });
  });
});
