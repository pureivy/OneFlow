import { asc, eq } from "drizzle-orm";
import { item, lot, partner, qcCheck, salesOrderLine, shipmentLine, shipmentPick, warehouse } from "@/db/schema";
import { createPurchaseOrder } from "@/modules/finance/purchase-service";
import { createPayment } from "@/modules/finance/service";
import { receivePurchase, type PurchaseLine } from "@/modules/inventory/operations";
import { createOrder } from "@/modules/orders/service";
import type { OrderLineInput } from "@/modules/orders/validators";
import { getWorkOrder } from "@/modules/production/plan-queries";
import { listMaterialCandidates } from "@/modules/production/result-queries";
import { completeWorkOrder, registerProductionResult, saveLaborRate, startWorkOrder } from "@/modules/production/result-service";
import { createWorkOrder, releaseWorkOrder } from "@/modules/production/service";
import { confirmShipment, createShipment, pickShipment } from "@/modules/shipping/service";
import { createFieldWorker, createTestUser, testDb } from "../helpers/db";

/**
 * 종단 시나리오(docs/plan.md 5절)를 service 수준으로 만드는 도우미. 기본 시드(`resetAndSeed`) 뒤에 `createFlow()` 를 부른다.
 * 보고(M11) 통합 테스트가 쓴다. 같은 모양의 도우미가 `finance.test.ts` 안에도 있다(M10 이 먼저 썼고 그대로 두었다).
 */
export const FLOW_TODAY = "2026-12-01";
export const FLOW_NOW = new Date("2026-12-01T09:00:00+09:00");
export const FLOW_D9 = "2026-12-09";
export const FLOW_NOW9 = new Date("2026-12-09T09:00:00+09:00");

const orderLine = (itemId: number, qty: string, extra: Partial<OrderLineInput> = {}): OrderLineInput => ({ id: undefined, itemId, qty, unitPrice: "30000.00", dueOn: null, note: null, isCancelled: false, ...extra });
const at = (day: string) => (day === FLOW_D9 ? { today: FLOW_D9, now: FLOW_NOW9 } : { today: FLOW_TODAY, now: FLOW_NOW });

export type Flow = Awaited<ReturnType<typeof createFlow>>;

export async function createFlow() {
  const db = testDb();
  const tx = db.transaction.bind(db);
  const ceo = { id: (await createTestUser({ role: "ceo" })).userId };
  const sales = { id: (await createTestUser({ role: "manager", departmentFunction: "sales" })).userId };
  const logistics = { id: (await createTestUser({ role: "manager", departmentFunction: "logistics" })).userId };
  const planner = { id: (await createTestUser({ role: "manager", departmentFunction: "production" })).userId };
  const admin = { id: (await createTestUser({ role: "staff", departmentFunction: "admin" })).userId };
  const pad = { id: (await createTestUser({ role: "floor" })).userId, actingEmployeeId: (await createFieldWorker()).employeeId };
  const worker2 = (await createFieldWorker()).employeeId;
  const items: Record<string, number> = Object.fromEntries((await db.select({ id: item.id, code: item.code }).from(item)).map((r) => [r.code, r.id]));
  const partners: Record<string, number> = Object.fromEntries((await db.select({ id: partner.id, code: partner.code }).from(partner)).map((r) => [r.code, r.id]));
  const warehouses: Record<string, number> = Object.fromEntries((await db.select({ id: warehouse.id, code: warehouse.code }).from(warehouse)).map((r) => [r.code, r.id]));
  await db.update(qcCheck).set({ isRequired: false });

  const picksOf = (shipmentId: number) =>
    db
      .select({ id: shipmentPick.id, lineId: shipmentPick.shipmentLineId, lotId: shipmentPick.lotId, warehouseId: shipmentPick.warehouseId, allocated: shipmentPick.allocatedQty, picked: shipmentPick.pickedQty })
      .from(shipmentPick)
      .innerJoin(shipmentLine, eq(shipmentLine.id, shipmentPick.shipmentLineId))
      .where(eq(shipmentLine.shipmentId, shipmentId))
      .orderBy(asc(shipmentPick.id));

  /** 발주 등록(기본: 거래처 A × 제품 1, 단가 30,000, 12-01 발주) */
  async function order(qty: string, options: { partner?: string; item?: string; unitPrice?: string } = {}) {
    const created = await tx((t) =>
      createOrder(t, {
        actor: sales,
        input: { partnerId: partners[options.partner ?? "C001"], orderedOn: FLOW_TODAY, dueOn: "2026-12-08", exchangeRate: options.partner === "C002" ? "1400" : null, shipTo: null, partnerOrderRef: null, note: null, lines: [orderLine(items[options.item ?? "FG-001"], qty, options.unitPrice ? { unitPrice: options.unitPrice } : {})] },
        today: FLOW_TODAY,
        now: FLOW_NOW,
      }),
    );
    const lines = await db.select().from(salesOrderLine).where(eq(salesOrderLine.salesOrderId, created.id)).orderBy(salesOrderLine.lineNo);
    return { ...created, lines };
  }

  /** 출고계획 → 할당대로 전부 스캔 → 확정(= 매출 생성) */
  async function ship(orderId: number, lineId: number, qty: string, day = FLOW_TODAY) {
    const when = at(day);
    const sh = await tx((t) => createShipment(t, { actor: logistics, input: { kind: "normal", salesOrderId: orderId, plannedOn: when.today, lines: [{ salesOrderLineId: lineId, qty }] }, ...when }));
    for (const p of await picksOf(sh.id)) await tx((t) => pickShipment(t, { actor: pad, employeeId: pad.actingEmployeeId, input: { shipmentId: sh.id, lotId: p.lotId, qty: p.allocated, acceptOlderLot: true }, ...when }));
    await tx((t) => confirmShipment(t, { actor: pad, employeeId: pad.actingEmployeeId, shipmentId: sh.id, partial: false, ...when }));
    return sh;
  }

  const firstCandidate = async (code: string) => {
    const [c] = await listMaterialCandidates([items[code]], FLOW_TODAY);
    return { lotId: c.lotId, warehouseId: c.warehouseId };
  };

  /**
   * 제품 1 생산지시 → 확정 → 시작(2명) → 실적 → 4시간 뒤 완료. 가공비 단가 15,000/시간.
   * 기본값은 5절 3~4번: 계획 200, 양품 196·불량 4, A 410·B 100·포장재 200 → 단위원가 10,000.
   */
  async function produce(options: { plannedQty?: string; goodQty?: string; defectQty?: string; consumptions?: { lotId: number; warehouseId: number; qty: string }[] } = {}) {
    await tx((t) => saveLaborRate(t, { actor: ceo, rate: "15000" }));
    const created = await tx((t) => createWorkOrder(t, { actor: planner, input: { itemId: items["FG-001"], plannedQty: options.plannedQty ?? "200", plannedOn: FLOW_TODAY, salesOrderLineId: null, note: null }, today: FLOW_TODAY, now: FLOW_NOW }));
    const view = (await getWorkOrder(created.id, FLOW_TODAY))!;
    await tx((t) => releaseWorkOrder(t, { actor: planner, input: { id: created.id, version: view.version }, now: FLOW_NOW }));
    await tx((t) => startWorkOrder(t, { actor: pad, workOrderId: created.id, workerEmployeeIds: [pad.actingEmployeeId, worker2], now: FLOW_NOW }));
    const consumptions = options.consumptions ?? [{ ...(await firstCandidate("RM-001")), qty: "410" }, { ...(await firstCandidate("SM-001")), qty: "100" }, { ...(await firstCandidate("PK-001")), qty: "200" }];
    const defectQty = options.defectQty ?? "4.000";
    await tx((t) =>
      registerProductionResult(t, {
        actor: pad,
        input: { workOrderId: created.id, goodQty: options.goodQty ?? "196.000", defectQty, lossQty: "0.000", defectReason: Number(defectQty) > 0 ? "외관 불량" : null, lossReason: null, warehouseId: warehouses["WH-F"], consumptions, offBomReason: null },
        today: FLOW_TODAY,
        now: FLOW_NOW,
      }),
    );
    await tx((t) => completeWorkOrder(t, { actor: pad, workOrderId: created.id, now: new Date("2026-12-01T13:00:00+09:00") }));
    const [made] = await db.select().from(lot).where(eq(lot.workOrderId, created.id));
    return { workOrderId: created.id, woNo: created.woNo, lot: made };
  }

  const purchaseOrder = (lines: { itemId: number; qty: string; unitPrice?: string | null }[]) =>
    tx((t) => createPurchaseOrder(t, { actor: admin, input: { partnerId: partners["V001"], orderedOn: FLOW_TODAY, expectedOn: "2026-12-05", note: "[테스트] 구매", lines }, canSetPrice: true, today: FLOW_TODAY, now: FLOW_NOW }));

  /** 구매 입고. 기본은 패드(단가를 넣지 못한다) */
  const receive = (lines: PurchaseLine[], options: { actor?: { id: number; actingEmployeeId?: number }; canSetPrice?: boolean; day?: string } = {}) =>
    tx((t) => receivePurchase(t, { actor: options.actor ?? pad, partnerId: partners["V001"], lines, canSetPrice: options.canSetPrice ?? false, ...at(options.day ?? FLOW_TODAY) }));

  const pay = (direction: "in" | "out", partnerCode: string, amount: string, paidOn = FLOW_TODAY) =>
    tx((t) => createPayment(t, { actor: admin, input: { partnerId: partners[partnerCode], direction, amount, paidOn, method: "계좌이체", note: null }, today: paidOn, now: at(paidOn).now }));

  return { db, tx, ceo, sales, logistics, planner, admin, pad, worker2, items, partners, warehouses, picksOf, order, ship, firstCandidate, produce, purchaseOrder, receive, pay };
}
