import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { appUser, employee, item, lot, partner, qcCheck, salesOrder, salesOrderLine, salesReturnLine, shipmentLine, shipmentPick, warehouse } from "@/db/schema";
import { addDays } from "@/lib/clock";
import type { Db } from "@/lib/db";
import { changeLotStatus, scrapStock } from "@/modules/inventory/service";
import { receivePurchase } from "@/modules/inventory/operations";
import { createOrder } from "@/modules/orders/service";
import { listQcRecords } from "@/modules/production/result-queries";
import { completeWorkOrder, recordQcChecks, registerProductionResult, saveLaborRate, startWorkOrder, verifyQcRecord } from "@/modules/production/result-service";
import { createWorkOrder, releaseWorkOrder } from "@/modules/production/service";
import { getWorkOrder } from "@/modules/production/plan-queries";
import { confirmShipment, createReturn, createShipment, inspectReturn, pickShipment, receiveReturn, saveShipmentInfo } from "@/modules/shipping/service";
import type { SeedOptions } from "./base";

/**
 * 시연 시드 — 최근 30일의 [샘플] 업무 이력(M5~M9 통합). 현황판·발주 보드·생산·재고·출고 화면이 비어 보이지 않게
 * 구매 입고 → 생산지시·실적·완료 → 발주 → 출고(스캔·확정·배송) → 반품의 한 달치를 **실제 service 함수로** 만든다.
 * 원장은 건드리지 않는다(모두 `postMovement`를 거치는 service 가 쓴다).
 *
 * 날짜는 모두 시드 기준일(D = startedOn)에서 계산하고, service 에 그 날의 `today`·`now`를 넘겨 날짜순으로 부른다
 * ("오늘 이후만" 같은 service 의 검사는 그대로 통과한다. 검사를 풀지 않는다).
 *
 *   D-30  표준 가공비 단가 15,000원/시간, 구매 입고(원재료 A 800kg · 부재료 B 200kg · 포장재 500개)
 *   D-29  발주 1(거래처 A × 제품 1 150박스, 납기 D-20)
 *   D-28  생산지시 1(제품 1 300박스, 예정 D-26, 발주 1 연결) 확정
 *   D-26  생산 실적(양품 294 · 불량 6, 2명 × 4시간), 품질 점검 3건, 완료 → 생산 LOT 출고 가능
 *   D-24  발주 1 출고 150 확정 → 발주 종결, D-23 배송 완료
 *   D-18  반품 4박스 접수 → D-17 입고·검수(재입고)
 *   D-16  발주 2(제품 1 40박스, 납기 D-8) → D-12 출고 확정, D-11 배송 완료
 *   D-14  생산지시 2(제품 1 100박스, 예정 D-12) → D-12 실적(양품 98 · 로스 2), 점검 1건 부적합 → 완료하면 LOT 보류
 *         → D-11 부서장 확인(조치 메모) 뒤 LOT 해제
 *   D-9   구매 입고(원재료 A 300kg)
 *   D-6   발주 3(제품 1 60박스, 납기 D-1) → D-1 부분출고 30 확정(배송 중) → D 에는 잔량 30 이 납기 지연
 *   D     발주 4(제품 1 450박스, 납기 D+10), 발주 5(해외 거래처 B × 제품 2 8박스, 납기 D+2 — 납기 임박),
 *         발주 3 잔량 30 의 출고계획(오늘 예정), 생산지시 3(100박스, 예정 D+1, 지시 확정), 생산지시 4(30박스, 오늘, 작업 중),
 *         부재료 B 기초재고 160kg 폐기(남은 40kg < 안전재고 50 → 재고 부족, 남은 지시의 소요 65kg 에도 모자란다)
 *
 * 재고의 앞뒤가 맞도록 한 것
 *  - 기초재고는 기준일(D) 0시에 원장에 들어간다. 그 전 날짜의 생산·출고가 기초재고를 쓰면 원장에서 "입고보다 출고가 먼저"가 되므로,
 *    이력의 생산은 이력의 구매 입고 LOT 만 투입하고(LOT 을 직접 고른다), 이력의 출고는 생산지시 1 의 LOT(제조 D-26 —
 *    기초재고 LOT 보다 선입선출 순서가 앞선다) 안에서 끝난다. 출고는 `createShipment`가 선입선출로 잡은 할당을 그대로 스캔한다.
 *  - 끝난 뒤 제품 1 가용재고 = 기초 120 + 생산 1 의 남은 78 + 생산 2 의 98 = 296, 발주 잔량 480, 생산예정 130 → 필요수량 54.
 *
 * 멱등: 표식 메모의 발주가 이미 있으면 아무것도 하지 않는다. 전체가 한 트랜잭션이라 중간에 실패하면 아무것도 남지 않는다.
 * **E2E DB 에는 넣지 않는다**(`scripts/e2e-prepare.ts`가 `history: false`로 부른다): E2E 는 docs/plan.md 5절의 시작 상태
 * (제품 1 120박스 등)를 그대로 쓰는 스펙이 많다.
 */
export const HISTORY_MARKER_NOTE = "[샘플] 시연 이력 발주 1";

type Actor = { id: number; actingEmployeeId?: number | null };

export async function seedDemoHistory(db: Db, options: SeedOptions): Promise<void> {
  const D = options.startedOn;
  const day = (offset: number) => addDays(D, offset);
  const at = (offset: number, time: string) => new Date(`${day(offset)}T${time}:00+09:00`);

  await db.transaction(async (tx) => {
    const marker = await tx.select({ id: salesOrder.id }).from(salesOrder).where(eq(salesOrder.note, HISTORY_MARKER_NOTE)).limit(1);
    if (marker.length > 0) return;

    // ── 기본 시드에서 읽는 것 ──
    const users = new Map((await tx.select({ id: appUser.id, loginId: appUser.loginId }).from(appUser)).map((u) => [u.loginId, u.id]));
    const user = (loginId: string): Actor => {
      const id = users.get(loginId);
      if (id === undefined) throw new Error(`시연 이력에 필요한 계정이 없습니다: ${loginId}`);
      return { id };
    };
    const items = new Map((await tx.select({ id: item.id, code: item.code }).from(item)).map((i) => [i.code, i.id]));
    const partners = new Map((await tx.select({ id: partner.id, code: partner.code }).from(partner)).map((p) => [p.code, p.id]));
    const warehouses = new Map((await tx.select({ id: warehouse.id, code: warehouse.code }).from(warehouse)).map((w) => [w.code, w.id]));
    const need = (map: Map<string, number>, code: string): number => {
      const id = map.get(code);
      if (id === undefined) throw new Error(`시연 이력에 필요한 기본 시드가 없습니다: ${code}`);
      return id;
    };
    const workers = await tx
      .select({ id: employee.id })
      .from(employee)
      .where(inArray(employee.employeeNo, ["S2011", "S2012"]))
      .orderBy(asc(employee.employeeNo));
    if (workers.length !== 2) throw new Error("시연 이력에 필요한 현장 작업자(S2011, S2012)가 없습니다.");
    const checks = await tx.select({ id: qcCheck.id, checkType: qcCheck.checkType }).from(qcCheck).where(and(isNull(qcCheck.itemId), eq(qcCheck.isActive, true))).orderBy(asc(qcCheck.sortOrder));

    const ceo = user("S0001");
    const sales = user("S1002");
    const planner = user("S2001");
    const logistics = user("S3002");
    const admin = user("S4001");
    /** 패드에서 한 일: 단말 계정 + PIN 으로 확인된 작업자 */
    const pad: Actor = { id: user("PAD01").id, actingEmployeeId: workers[0].id };

    const product1 = need(items, "FG-001");
    const product2 = need(items, "FG-002");
    const customerA = need(partners, "C001");
    const customerB = need(partners, "C002");
    const supplier = need(partners, "V001");
    const frozen = need(warehouses, "WH-F");
    const chilled = need(warehouses, "WH-C");
    const ambient = need(warehouses, "WH-A");

    // ── 도우미 ──
    const order = async (offset: number, input: { partnerId: number; itemId: number; qty: string; unitPrice: string; dueOffset: number; exchangeRate: string | null; note: string }) => {
      const created = await createOrder(tx, {
        actor: sales,
        input: {
          partnerId: input.partnerId,
          orderedOn: day(offset),
          dueOn: day(input.dueOffset),
          exchangeRate: input.exchangeRate,
          shipTo: null,
          partnerOrderRef: null,
          note: input.note,
          lines: [{ id: undefined, itemId: input.itemId, qty: input.qty, unitPrice: input.unitPrice, dueOn: null, note: null, isCancelled: false }],
        },
        today: day(offset),
        now: at(offset, "10:00"),
      });
      const [line] = await tx.select({ id: salesOrderLine.id }).from(salesOrderLine).where(eq(salesOrderLine.salesOrderId, created.id)).limit(1);
      return { id: created.id, lineId: line.id };
    };

    /** 출고계획 → 할당된 LOT 을 그대로 스캔(qty 만큼) → 확정. 계획 수량 전부를 찍지 않으면 부분출고다. */
    const ship = async (args: { orderId: number; lineId: number; plannedQty: string; planOffset: number; shipOffset: number; partial?: boolean; note: string }) => {
      const created = await createShipment(tx, {
        actor: logistics,
        input: { kind: "normal", salesOrderId: args.orderId, plannedOn: day(args.shipOffset), deliveryMethod: "courier", note: args.note, lines: [{ salesOrderLineId: args.lineId, qty: args.plannedQty }] },
        today: day(args.planOffset),
        now: at(args.planOffset, "11:00"),
      });
      if (created.shortages.length > 0) throw new Error(`시연 이력: 출고 ${created.shipmentNo} 에 할당할 재고가 모자랍니다.`);
      const allocations = await tx
        .select({ id: shipmentPick.id, lotId: shipmentPick.lotId, warehouseId: shipmentPick.warehouseId, allocatedQty: shipmentPick.allocatedQty })
        .from(shipmentPick)
        .innerJoin(shipmentLine, eq(shipmentLine.id, shipmentPick.shipmentLineId))
        .where(eq(shipmentLine.shipmentId, created.id))
        .orderBy(asc(shipmentPick.id));
      for (const a of allocations) {
        await pickShipment(tx, {
          actor: pad,
          employeeId: workers[0].id,
          input: { shipmentId: created.id, lotId: a.lotId, warehouseId: a.warehouseId, qty: a.allocatedQty },
          today: day(args.shipOffset),
          now: at(args.shipOffset, "14:00"),
        });
      }
      await confirmShipment(tx, { actor: pad, employeeId: workers[0].id, shipmentId: created.id, partial: args.partial ?? false, today: day(args.shipOffset), now: at(args.shipOffset, "15:00") });
      return { id: created.id, pickIds: allocations.map((a) => a.id) };
    };

    const deliver = async (shipmentId: number, offset: number, trackingNo: string, status: "in_transit" | "delivered") => {
      await saveShipmentInfo(tx, {
        actor: logistics,
        input: { shipmentId, carrier: "[샘플] 운송사", trackingNo, deliveryStatus: status },
        today: day(offset),
        now: at(offset, "17:00"),
      });
    };

    /** 생산지시 등록 → 확정 → (패드) 시작 → 실적 → 품질 점검 → 완료 */
    const produce = async (args: {
      plannedQty: string;
      planOffset: number;
      runOffset: number;
      salesOrderLineId: number | null;
      good: string;
      defect: string;
      loss: string;
      consumptions: { lotId: number; warehouseId: number; qty: string }[];
      rangeValue: string;
      note: string;
    }) => {
      const created = await createWorkOrder(tx, {
        actor: planner,
        input: { itemId: product1, plannedQty: args.plannedQty, plannedOn: day(args.runOffset), salesOrderLineId: args.salesOrderLineId, note: args.note },
        today: day(args.planOffset),
        now: at(args.planOffset, "09:30"),
      });
      const view = await getWorkOrder(created.id, day(args.planOffset), tx);
      if (!view) throw new Error("시연 이력: 방금 만든 생산지시를 읽지 못했습니다.");
      await releaseWorkOrder(tx, { actor: planner, input: { id: created.id, version: view.version }, now: at(args.planOffset, "09:40") });
      await startWorkOrder(tx, { actor: pad, workOrderId: created.id, workerEmployeeIds: workers.map((w) => w.id), now: at(args.runOffset, "08:30") });
      const result = await registerProductionResult(tx, {
        actor: pad,
        input: {
          workOrderId: created.id,
          goodQty: args.good,
          defectQty: args.defect,
          lossQty: args.loss,
          defectReason: args.defect === "0.000" ? null : "외관 불량",
          lossReason: args.loss === "0.000" ? null : "공정 손실",
          warehouseId: frozen,
          consumptions: args.consumptions,
          offBomReason: null,
        },
        today: day(args.runOffset),
        now: at(args.runOffset, "12:00"),
      });
      await recordQcChecks(tx, {
        actor: pad,
        workOrderId: created.id,
        entries: checks.map((c) => ({ qcCheckId: c.id, value: c.checkType === "range" ? args.rangeValue : c.checkType === "yes_no" ? "yes" : "[샘플] 이상 없음" })),
        now: at(args.runOffset, "12:10"),
      });
      const done = await completeWorkOrder(tx, {
        actor: pad,
        workOrderId: created.id,
        workMinutes: workers.map((w) => ({ employeeId: w.id, minutes: 240 })),
        now: at(args.runOffset, "12:30"),
      });
      return { id: created.id, lotId: result.lotId, lots: done.lots };
    };

    // ── D-30: 가공비 단가, 구매 입고 ──
    await saveLaborRate(tx, { actor: ceo, rate: "15000" });
    const receipt1 = await receivePurchase(tx, {
      actor: admin,
      partnerId: supplier,
      canSetPrice: true,
      note: "[샘플] 시연 이력 구매 입고 1",
      lines: [
        { itemId: need(items, "RM-001"), warehouseId: chilled, qty: "800", manufacturedOn: day(-32), supplierLotNo: "[샘플] C-A-01", unitPrice: "4000" },
        { itemId: need(items, "SM-001"), warehouseId: ambient, qty: "200", manufacturedOn: day(-32), supplierLotNo: "[샘플] C-B-01", unitPrice: "1000" },
        { itemId: need(items, "PK-001"), warehouseId: ambient, qty: "500", unitPrice: "500" },
      ],
      today: day(-30),
      now: at(-30, "10:00"),
    });
    const [rawLot, subLot, packLot] = receipt1.lines.map((l) => l.lotId);
    const materials = (a: string, b: string, pk: string) => [
      { lotId: rawLot, warehouseId: chilled, qty: a },
      { lotId: subLot, warehouseId: ambient, qty: b },
      { lotId: packLot, warehouseId: ambient, qty: pk },
    ];

    // ── D-29 ~ D-23: 발주 1 → 생산 1 → 출고 → 배송 완료 ──
    const order1 = await order(-29, { partnerId: customerA, itemId: product1, qty: "150.000", unitPrice: "30000.00", dueOffset: -20, exchangeRate: null, note: HISTORY_MARKER_NOTE });
    await produce({ plannedQty: "300.000", planOffset: -28, runOffset: -26, salesOrderLineId: order1.lineId, good: "294.000", defect: "6.000", loss: "0.000", consumptions: materials("600.000", "150.000", "300.000"), rangeValue: "5", note: "[샘플] 시연 이력 생산 1" });
    const shipment1 = await ship({ orderId: order1.id, lineId: order1.lineId, plannedQty: "150.000", planOffset: -25, shipOffset: -24, note: "[샘플] 시연 이력 출고 1" });
    await deliver(shipment1.id, -24, "[샘플] 0001", "in_transit");
    await deliver(shipment1.id, -23, "[샘플] 0001", "delivered");

    // ── D-18 ~ D-17: 반품 4박스(재입고) ──
    const returned = await createReturn(tx, {
      actor: logistics,
      input: { shipmentId: shipment1.id, kind: "return", reason: "[샘플] 외박스 파손", lines: [{ shipmentPickId: shipment1.pickIds[0], qty: "4.000" }] },
      today: day(-18),
      now: at(-18, "10:00"),
    });
    await receiveReturn(tx, { actor: logistics, returnId: returned.id, now: at(-17, "10:00") });
    const returnLines = await tx.select({ id: salesReturnLine.id }).from(salesReturnLine).where(eq(salesReturnLine.salesReturnId, returned.id));
    await inspectReturn(tx, { actor: logistics, input: { returnId: returned.id, lines: returnLines.map((l) => ({ lineId: l.id, disposition: "restock" as const, warehouseId: frozen })) }, now: at(-17, "11:00") });

    // ── D-16 ~ D-11: 발주 2 → 출고 → 배송 완료 ──
    const order2 = await order(-16, { partnerId: customerA, itemId: product1, qty: "40.000", unitPrice: "30000.00", dueOffset: -8, exchangeRate: null, note: "[샘플] 시연 이력 발주 2" });
    const shipment2 = await ship({ orderId: order2.id, lineId: order2.lineId, plannedQty: "40.000", planOffset: -13, shipOffset: -12, note: "[샘플] 시연 이력 출고 2" });
    await deliver(shipment2.id, -12, "[샘플] 0002", "in_transit");
    await deliver(shipment2.id, -11, "[샘플] 0002", "delivered");

    // ── D-14 ~ D-11: 생산 2 — 점검 1건 부적합 → LOT 보류 → 부서장 확인 뒤 해제 ──
    const production2 = await produce({ plannedQty: "100.000", planOffset: -14, runOffset: -12, salesOrderLineId: null, good: "98.000", defect: "0.000", loss: "2.000", consumptions: materials("200.000", "50.000", "100.000"), rangeValue: "12", note: "[샘플] 시연 이력 생산 2" });
    const openRecords = (await listQcRecords("open", tx)).filter((r) => r.workOrderId === production2.id);
    for (const record of openRecords) {
      await verifyQcRecord(tx, { actor: planner, id: record.id, actionNote: "[샘플] 재측정 결과 범위 안", now: at(-11, "09:00") });
    }
    for (const l of production2.lots) {
      if (l.status === "hold") await changeLotStatus(tx, { actor: planner, lotId: l.lotId, status: "released", reason: "[샘플] 부적합 확인 완료", now: at(-11, "09:30") });
    }

    // ── D-9: 구매 입고 2 ──
    await receivePurchase(tx, {
      actor: admin,
      partnerId: supplier,
      canSetPrice: true,
      note: "[샘플] 시연 이력 구매 입고 2",
      lines: [
        { itemId: need(items, "RM-001"), warehouseId: chilled, qty: "300", manufacturedOn: day(-11), supplierLotNo: "[샘플] C-A-02", unitPrice: "4000" },
      ],
      today: day(-9),
      now: at(-9, "10:00"),
    });

    // ── D-6 ~ D-1: 발주 3 → 부분출고 30(배송 중). D 에는 잔량 30 이 납기 지연이다 ──
    const order3 = await order(-6, { partnerId: customerA, itemId: product1, qty: "60.000", unitPrice: "30000.00", dueOffset: -1, exchangeRate: null, note: "[샘플] 시연 이력 발주 3" });
    const shipment3 = await ship({ orderId: order3.id, lineId: order3.lineId, plannedQty: "30.000", planOffset: -2, shipOffset: -1, note: "[샘플] 시연 이력 출고 3" });
    await deliver(shipment3.id, -1, "[샘플] 0003", "in_transit");

    // ── D(오늘): 새 발주 2건, 오늘 출고 예정 1건, 지시 확정 1건, 작업 중 1건 ──
    await order(0, { partnerId: customerA, itemId: product1, qty: "450.000", unitPrice: "30000.00", dueOffset: 10, exchangeRate: null, note: "[샘플] 시연 이력 발주 4" });
    await order(0, { partnerId: customerB, itemId: product2, qty: "8.000", unitPrice: "12.00", dueOffset: 2, exchangeRate: "1350.000000", note: "[샘플] 시연 이력 발주 5" });
    const planned = await createShipment(tx, {
      actor: logistics,
      input: { kind: "normal", salesOrderId: order3.id, plannedOn: D, deliveryMethod: "courier", note: "[샘플] 시연 이력 출고 4", lines: [{ salesOrderLineId: order3.lineId, qty: "30.000" }] },
      today: D,
      now: at(0, "08:10"),
    });
    if (planned.shortages.length > 0) throw new Error("시연 이력: 오늘 출고계획에 할당할 재고가 모자랍니다.");

    const next = await createWorkOrder(tx, {
      actor: planner,
      input: { itemId: product1, plannedQty: "100.000", plannedOn: day(1), salesOrderLineId: null, note: "[샘플] 시연 이력 생산 3" },
      today: D,
      now: at(0, "08:00"),
    });
    const nextView = await getWorkOrder(next.id, D, tx);
    await releaseWorkOrder(tx, { actor: planner, input: { id: next.id, version: nextView!.version }, now: at(0, "08:05") });
    const running = await createWorkOrder(tx, {
      actor: planner,
      input: { itemId: product1, plannedQty: "30.000", plannedOn: D, salesOrderLineId: null, note: "[샘플] 시연 이력 생산 4" },
      today: D,
      now: at(0, "08:00"),
    });
    const runningView = await getWorkOrder(running.id, D, tx);
    await releaseWorkOrder(tx, { actor: planner, input: { id: running.id, version: runningView!.version }, now: at(0, "08:05") });
    await startWorkOrder(tx, { actor: pad, workOrderId: running.id, workerEmployeeIds: [workers[0].id], now: at(0, "08:30") });

    // 재고 부족이 화면에 보이도록: 부재료 B 의 기초재고 LOT 에서 160kg 폐기(오늘 일이라 기초재고를 써도 원장의 앞뒤가 맞는다)
    const [openingSub] = await tx
      .select({ id: lot.id })
      .from(lot)
      .where(and(eq(lot.itemId, need(items, "SM-001")), eq(lot.origin, "opening")))
      .orderBy(asc(lot.id))
      .limit(1);
    if (!openingSub) throw new Error("시연 이력: 부재료 B 의 기초재고 LOT 이 없습니다.");
    await scrapStock(tx, { actor: user("S3001"), lotId: openingSub.id, warehouseId: ambient, qty: "160", reason: "[샘플] 보관 중 포장 파손", now: at(0, "08:20") });
  });
}
