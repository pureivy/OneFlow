import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auditLog, bom, item, partner, salesOrderLine, stockLedger, workOrder } from "@/db/schema";
import { setTestClock } from "@/lib/clock";
import { UserError } from "@/lib/errors";
import { saveBom } from "@/modules/inventory/service";
import { getOrderDemand, productionRequirement } from "@/modules/orders/queries";
import { cancelOrder, createOrder } from "@/modules/orders/service";
import { materialNeeds } from "@/modules/production/labels";
import {
  getMaterialOutlook,
  getPlanTable,
  getProductionSummary,
  getWorkOrder,
  linkableLines,
  listProducibleItems,
  listWorkOrders,
  planRange,
} from "@/modules/production/plan-queries";
import { getScheduledProductionQty } from "@/modules/production/queries";
import { cancelWorkOrder, createWorkOrder, releaseWorkOrder, updateWorkOrder } from "@/modules/production/service";
import { cancelWorkOrderSchema, createWorkOrderSchema, updateWorkOrderSchema } from "@/modules/production/validators";
import { createTestUser, resetAndSeed, testDb } from "../helpers/db";

/**
 * M6 생산계획·지시: BOM 소요량과 원자재 과부족, 지시 생성·취소에 따른 필요수량·생산예정·발주 줄 상태, 과잉 생산예정,
 * 수정·확정·취소의 상태·버전 검사.
 * 기본 시드(docs/plan.md 5절 시작 상태, 기준일 2026-12-01) 위에서 확인한다:
 * 제품 1(FG-001) 가용 120, 원재료 A(RM-001) 500kg, 부재료 B(SM-001) 200kg, 포장재(PK-001) 1,000개,
 * BOM 1박스 = A 2.0kg + B 0.5kg + 포장재 1개.
 */
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T09:00:00+09:00");
const LATER = new Date("2026-12-01T10:00:00+09:00");

describe("생산계획·지시(M6)", () => {
  let actor: { id: number };
  let sales: { id: number };
  let items: Record<string, number>;
  let partners: Record<string, number>;

  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetAndSeed();
    actor = { id: (await createTestUser({ role: "manager", departmentFunction: "production" })).userId };
    sales = { id: (await createTestUser({ role: "manager", departmentFunction: "sales" })).userId };
    const db = testDb();
    items = Object.fromEntries((await db.select({ id: item.id, code: item.code }).from(item)).map((r) => [r.code, r.id]));
    partners = Object.fromEntries((await db.select({ id: partner.id, code: partner.code }).from(partner)).map((r) => [r.code, r.id]));
  });

  /** 제품 1 발주 1건(납기 12-08) */
  async function order(qty: string, itemCode = "FG-001") {
    const created = await testDb().transaction((tx) =>
      createOrder(tx, {
        actor: sales,
        input: {
          partnerId: partners.C001,
          orderedOn: TODAY,
          dueOn: "2026-12-08",
          exchangeRate: null,
          shipTo: null,
          partnerOrderRef: null,
          note: null,
          lines: [{ id: undefined, itemId: items[itemCode], qty, unitPrice: "30000.00", dueOn: null, note: null, isCancelled: false }],
        },
        today: TODAY,
        now: NOW,
      }),
    );
    const [line] = await testDb().select().from(salesOrderLine).where(eq(salesOrderLine.salesOrderId, created.id));
    return { ...created, line };
  }

  async function plan(qty: string, extra: { itemCode?: string; plannedOn?: string; salesOrderLineId?: number | null; note?: string | null } = {}) {
    return testDb().transaction((tx) =>
      createWorkOrder(tx, {
        actor,
        input: {
          itemId: items[extra.itemCode ?? "FG-001"],
          plannedQty: qty,
          plannedOn: extra.plannedOn ?? "2026-12-02",
          salesOrderLineId: extra.salesOrderLineId ?? null,
          note: extra.note ?? null,
        },
        today: TODAY,
        now: NOW,
      }),
    );
  }

  async function view(id: number) {
    const row = await getWorkOrder(id, TODAY);
    if (!row) throw new Error("생산지시를 찾을 수 없습니다.");
    return row;
  }

  const need = (rows: { code: string; need: string; available: string; shortage: string }[], code: string) => {
    const row = rows.find((r) => r.code === code);
    if (!row) throw new Error(`자재 ${code} 가 없습니다.`);
    return { need: row.need, available: row.available, shortage: row.shortage };
  };

  async function requirement(code = "FG-001") {
    return (await productionRequirement(TODAY)).find((r) => r.itemCode === code) ?? null;
  }

  async function planRow(code = "FG-001") {
    return (await getPlanTable(TODAY)).find((r) => r.itemCode === code) ?? null;
  }

  // ───────────────────────── BOM 소요량·과부족 ─────────────────────────

  it("200박스 지시의 BOM 소요량은 A 400 · B 100 · 포장재 200 이고 부족이 없다", async () => {
    const created = await plan("200");
    expect(created.woNo).toBe("WO-2612-0001");
    const wo = await view(created.id);
    expect(wo.plannedQty).toBe("200.000");
    expect(wo.status).toBe("planned");
    expect(wo.materials.map((m) => m.code)).toEqual(["RM-001", "SM-001", "PK-001"]);
    expect(need(wo.materials, "RM-001")).toEqual({ need: "400.000", available: "500.000", shortage: "0.000" });
    expect(need(wo.materials, "SM-001")).toEqual({ need: "100.000", available: "200.000", shortage: "0.000" });
    expect(need(wo.materials, "PK-001")).toEqual({ need: "200.000", available: "1000.000", shortage: "0.000" });
    expect(wo.hasShortage).toBe(false);
    // 계획·지시는 원장을 쓰지 않는다(자재 차감은 실적 등록 때).
    const ledger = await testDb().select({ id: stockLedger.id }).from(stockLedger).where(eq(stockLedger.moveType, "production_issue"));
    expect(ledger).toHaveLength(0);
  });

  it("300박스는 원재료 A 가 100 부족하다(600 > 500). 부족해도 등록은 된다", async () => {
    const created = await plan("300");
    const wo = await view(created.id);
    expect(need(wo.materials, "RM-001")).toEqual({ need: "600.000", available: "500.000", shortage: "100.000" });
    expect(need(wo.materials, "SM-001")).toEqual({ need: "150.000", available: "200.000", shortage: "0.000" });
    expect(need(wo.materials, "PK-001")).toEqual({ need: "300.000", available: "1000.000", shortage: "0.000" });
    expect(wo.hasShortage).toBe(true);
  });

  it("지시 하나씩은 넉넉해도 합치면 모자란 자재를 전체 과부족이 잡는다(200 + 100 → A 600, 부족 100)", async () => {
    const first = await plan("200");
    const second = await plan("100", { plannedOn: "2026-12-03" });
    expect((await view(first.id)).hasShortage).toBe(false);
    expect((await view(second.id)).hasShortage).toBe(false);
    const outlook = await getMaterialOutlook(TODAY);
    expect(need(outlook, "RM-001")).toEqual({ need: "600.000", available: "500.000", shortage: "100.000" });
    expect(need(outlook, "SM-001")).toEqual({ need: "150.000", available: "200.000", shortage: "0.000" });
    expect(outlook.find((r) => r.code === "RM-001")?.workOrders).toBe(2);

    // 취소한 지시는 소요에서 빠진다.
    const v = await view(second.id);
    await testDb().transaction((tx) => cancelWorkOrder(tx, { actor, input: { id: second.id, version: v.version, reason: "[테스트] 취소" }, now: LATER }));
    expect(need(await getMaterialOutlook(TODAY), "RM-001")).toEqual({ need: "400.000", available: "500.000", shortage: "0.000" });
  });

  it("소요량은 지시를 만들 때의 BOM 버전으로 본다(BOM 을 고쳐도 이미 만든 지시는 그대로, 새 지시는 새 버전)", async () => {
    const before = await plan("10");
    await testDb().transaction((tx) =>
      saveBom(tx, { actor, input: { itemId: items["FG-001"], baseQty: "1.000", note: null, lines: [{ componentItemId: items["RM-001"], qty: "3.000", note: null }] }, now: NOW }),
    );
    const after = await plan("10", { plannedOn: "2026-12-03" });
    const [oldView, newView] = [await view(before.id), await view(after.id)];
    expect(oldView.basis.versionNo).toBe(1);
    expect(need(oldView.materials, "RM-001").need).toBe("20.000");
    expect(oldView.materials).toHaveLength(3);
    expect(newView.basis.versionNo).toBe(2);
    expect(newView.materials.map((m) => [m.code, m.need])).toEqual([["RM-001", "30.000"]]);
    const [row] = await testDb().select({ bomId: workOrder.bomId }).from(workOrder).where(eq(workOrder.id, after.id));
    const [active] = await testDb().select({ id: bom.id }).from(bom).where(and(eq(bom.itemId, items["FG-001"]), eq(bom.isActive, true)));
    expect(row.bomId).toBe(active.id);
  });

  it("materialNeeds 는 기준 수량으로 나누고 소수 셋째 자리로 반올림한다. 숫자가 아닌 입력은 소요 0", () => {
    const basis = { bomId: 1, versionNo: 1, baseQty: "3.000", lines: [{ itemId: 9, code: "X", name: "x", unit: "kg", qty: "1.000", available: "0.500" }] };
    expect(materialNeeds(basis, "2")).toEqual([{ itemId: 9, code: "X", name: "x", unit: "kg", need: "0.667", available: "0.500", shortage: "0.167" }]);
    expect(materialNeeds(basis, "")[0].need).toBe("0.000");
    expect(materialNeeds(basis, "abc")[0]).toMatchObject({ need: "0.000", shortage: "0.000" });
    expect(materialNeeds(basis, "-5")[0].need).toBe("0.000");
  });

  // ───────────────────────── 필요수량·생산예정·줄 상태 ─────────────────────────

  it("발주 320 → 필요 200. 지시 200 을 만들면 필요 0 · 생산예정 200 · 줄 상태 생산예정, 취소하면 원복", async () => {
    const o = await order("320");
    expect(await requirement()).toMatchObject({ remaining: "320.000", available: "120.000", scheduled: "0.000", required: "200.000" });
    expect((await getOrderDemand(TODAY)).byLine.get(o.line.id)?.status).toBe("needed");

    const created = await plan("200", { salesOrderLineId: o.line.id });
    expect(await requirement()).toMatchObject({ remaining: "320.000", available: "120.000", scheduled: "200.000", required: "0.000" });
    expect((await getScheduledProductionQty([items["FG-001"]])).get(items["FG-001"])).toBe("200.000");
    const demand = await getOrderDemand(TODAY);
    expect(demand.byLine.get(o.line.id)).toMatchObject({ status: "scheduled", fromStock: "120.000", fromScheduled: "200.000", shortage: "0.000" });
    expect(await planRow()).toMatchObject({ required: "0.000", scheduled: "200.000", overScheduled: "0.000" });

    // 지시 확정(released)은 생산예정을 바꾸지 않는다.
    let v = await view(created.id);
    await testDb().transaction((tx) => releaseWorkOrder(tx, { actor, input: { id: created.id, version: v.version }, now: LATER }));
    expect((await view(created.id)).status).toBe("released");
    expect(await requirement()).toMatchObject({ scheduled: "200.000", required: "0.000" });

    // 취소하면 생산예정에서 빠지고 필요수량이 되살아난다.
    v = await view(created.id);
    await testDb().transaction((tx) => cancelWorkOrder(tx, { actor, input: { id: created.id, version: v.version, reason: "[테스트] 계획 변경" }, now: LATER }));
    expect(await requirement()).toMatchObject({ remaining: "320.000", available: "120.000", scheduled: "0.000", required: "200.000" });
    expect((await getOrderDemand(TODAY)).byLine.get(o.line.id)?.status).toBe("needed");
    const [row] = await testDb().select().from(workOrder).where(eq(workOrder.id, created.id));
    expect(row.status).toBe("cancelled");
    expect(row.cancelReason).toBe("[테스트] 계획 변경");
    expect((await getWorkOrder(created.id, TODAY))?.cancelReason).toBe("[테스트] 계획 변경");
    expect(row.cancelledAt?.getTime()).toBe(LATER.getTime());
    const audits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "work_order"), eq(auditLog.entityId, String(created.id))));
    expect(audits.map((a) => a.action)).toEqual(["create", "status", "status"]);
    expect(audits.at(-1)).toMatchObject({ reason: "[테스트] 계획 변경", userId: actor.id });
  });

  it("수량을 200 → 150 으로 줄이면 필요수량이 50 생긴다", async () => {
    await order("320");
    const created = await plan("200");
    const v = await view(created.id);
    const result = await testDb().transaction((tx) =>
      updateWorkOrder(tx, { actor, input: { id: created.id, version: v.version, plannedQty: "150.000", plannedOn: v.plannedOn, salesOrderLineId: null, note: null }, today: TODAY, now: LATER }),
    );
    expect(result.changed).toBe(true);
    expect(await requirement()).toMatchObject({ scheduled: "150.000", required: "50.000" });
    expect(need((await view(created.id)).materials, "RM-001").need).toBe("300.000");
  });

  // ───────────────────────── 과잉 생산예정 ─────────────────────────

  it("발주를 취소하면 남은 지시가 과잉 생산예정으로 표에 남는다(발주 잔량 0, 생산예정 200, 과잉 200)", async () => {
    const o = await order("320");
    await plan("200", { salesOrderLineId: o.line.id });
    expect((await planRow())?.overScheduled).toBe("0.000");

    await testDb().transaction((tx) => cancelOrder(tx, { actor: sales, input: { id: o.id, revision: 0, reason: "[테스트] 거래처 취소" }, today: TODAY, now: LATER }));
    // 발주 화면의 필요수량 표에서는 사라지지만(잔량 없음) 생산 화면의 표에는 남아 경고한다.
    expect(await requirement()).toBeNull();
    expect(await planRow()).toMatchObject({ remaining: "0.000", available: "120.000", scheduled: "200.000", required: "0.000", overScheduled: "200.000" });
    const summary = await getProductionSummary(TODAY);
    expect(summary.overScheduledItems).toBe(1);
    expect(summary.topRequired).toEqual([]);
  });

  it("과잉 = 생산예정 − max(0, 잔량 − 가용재고): 200 이면 되는데 250 을 잡으면 50 이 과잉이다", async () => {
    await order("320");
    await plan("250");
    expect(await planRow()).toMatchObject({ required: "0.000", scheduled: "250.000", overScheduled: "50.000" });
  });

  it("재고로 다 채우는 발주(100 ≤ 가용 120)에 지시를 내면 전량이 과잉이다", async () => {
    await order("100");
    await plan("30");
    expect(await planRow()).toMatchObject({ remaining: "100.000", available: "120.000", required: "0.000", scheduled: "30.000", overScheduled: "30.000" });
  });

  // ───────────────────────── 등록 검증 ─────────────────────────

  it("등록: 원재료·BOM 없는 품목·지난 날짜·다른 품목의 발주 줄·취소된 발주는 거부한다", async () => {
    const reject = async (extra: Parameters<typeof plan>[1], message: RegExp) => {
      await expect(plan("10", extra)).rejects.toThrow(message);
    };
    await reject({ itemCode: "RM-001" }, /완제품·반제품만/);
    await reject({ itemCode: "FG-002" }, /BOM 이 없습니다/);
    await reject({ plannedOn: "2026-11-30" }, /오늘 이후/);

    const other = await order("5", "FG-002");
    await reject({ salesOrderLineId: other.line.id }, /품목이 생산할 품목과 다릅니다/);
    await reject({ salesOrderLineId: 999_999 }, /연결할 발주를 찾을 수 없습니다/);

    const cancelled = await order("10");
    await testDb().transaction((tx) => cancelOrder(tx, { actor: sales, input: { id: cancelled.id, revision: 0, reason: "[테스트] 취소" }, today: TODAY, now: LATER }));
    await reject({ salesOrderLineId: cancelled.line.id }, /취소됐거나 종결된 발주/);

    await testDb().update(item).set({ isActive: false }).where(eq(item.id, items["FG-001"]));
    await reject({}, /사용 중지된 품목/);
    expect(await testDb().select({ id: workOrder.id }).from(workOrder)).toHaveLength(0);
  });

  it("등록한 계정이 created_by 에 남고(발주 변경 알림의 수신자), 문서번호가 이어진다", async () => {
    const first = await plan("10");
    const second = await plan("20", { note: "[테스트] 메모" });
    expect([first.woNo, second.woNo]).toEqual(["WO-2612-0001", "WO-2612-0002"]);
    const rows = await testDb().select().from(workOrder).orderBy(workOrder.id);
    expect(rows.map((r) => r.createdBy)).toEqual([actor.id, actor.id]);
    expect(rows[1]).toMatchObject({ note: "[테스트] 메모", status: "planned", plannedOn: "2026-12-02", cancelledAt: null, startedAt: null, materialCost: null });
  });

  it("연결 발주 줄이 상세에 나온다(발주번호·잔량·줄 상태). 발주가 취소되면 '취소'로 보인다", async () => {
    const o = await order("320");
    const created = await plan("200", { salesOrderLineId: o.line.id });
    expect((await view(created.id)).linkedLine).toMatchObject({ lineId: o.line.id, orderId: o.id, orderNo: o.orderNo, lineNo: 1, qty: "320.000", dueOn: "2026-12-08", remaining: "320.000", statusLabel: "생산예정" });
    expect(linkableLines(await getOrderDemand(TODAY))).toEqual([
      { lineId: o.line.id, itemId: items["FG-001"], orderNo: o.orderNo, partnerName: "[샘플] 거래처 A", dueOn: "2026-12-08", remaining: "320.000", shortage: "0.000" },
    ]);
    await testDb().transaction((tx) => cancelOrder(tx, { actor: sales, input: { id: o.id, revision: 0, reason: "[테스트] 취소" }, today: TODAY, now: LATER }));
    expect((await view(created.id)).linkedLine).toMatchObject({ remaining: null, statusLabel: "취소" });
  });

  // ───────────────────────── 수정·확정·취소의 상태·버전 ─────────────────────────

  it("옛 버전으로는 수정·확정·취소할 수 없다(다른 사람이 먼저 바꾼 지시)", async () => {
    const created = await plan("200");
    const opened = await view(created.id);
    await testDb().transaction((tx) =>
      updateWorkOrder(tx, { actor, input: { id: created.id, version: opened.version, plannedQty: "180.000", plannedOn: opened.plannedOn, salesOrderLineId: null, note: null }, today: TODAY, now: NOW }),
    );
    // 시계가 멈춰 있어도(같은 NOW) 버전은 반드시 달라진다.
    expect((await view(created.id)).version).toBeGreaterThan(opened.version);

    const stale = /다른 사람이 이 생산지시를 먼저 바꿨습니다/;
    await expect(
      testDb().transaction((tx) =>
        updateWorkOrder(tx, { actor, input: { id: created.id, version: opened.version, plannedQty: "50.000", plannedOn: opened.plannedOn, salesOrderLineId: null, note: null }, today: TODAY, now: NOW }),
      ),
    ).rejects.toThrow(stale);
    await expect(testDb().transaction((tx) => releaseWorkOrder(tx, { actor, input: { id: created.id, version: opened.version }, now: NOW }))).rejects.toThrow(stale);
    await expect(testDb().transaction((tx) => cancelWorkOrder(tx, { actor, input: { id: created.id, version: opened.version, reason: "x" }, now: NOW }))).rejects.toThrow(stale);
    expect(await view(created.id)).toMatchObject({ plannedQty: "180.000", status: "planned" });
  });

  it("바뀐 것이 없으면 저장하지 않는다(버전·감사 로그 그대로). 예정일을 과거로 옮길 수 없다", async () => {
    const created = await plan("200", { note: "[테스트] 메모" });
    const v = await view(created.id);
    const same = { id: created.id, version: v.version, plannedQty: "200", plannedOn: v.plannedOn, salesOrderLineId: null, note: "[테스트] 메모" };
    const result = await testDb().transaction((tx) => updateWorkOrder(tx, { actor, input: same, today: TODAY, now: LATER }));
    expect(result.changed).toBe(false);
    expect((await view(created.id)).version).toBe(v.version);
    const audits = await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "work_order"));
    expect(audits).toHaveLength(1);

    await expect(
      testDb().transaction((tx) => updateWorkOrder(tx, { actor, input: { ...same, plannedOn: "2026-11-30" }, today: TODAY, now: LATER })),
    ).rejects.toThrow(/오늘 이후/);

    // 예정일이 이미 지난 지시(다음 날이 됨)는 날짜를 그대로 두고 수량만 고칠 수 있다.
    const moved = await testDb().transaction((tx) =>
      updateWorkOrder(tx, { actor, input: { ...same, plannedQty: "210" }, today: "2026-12-05", now: LATER }),
    );
    expect(moved.changed).toBe(true);
    expect((await getWorkOrder(created.id, "2026-12-05"))?.overdue).toBe(true);
    expect((await getWorkOrder(created.id, "2026-12-02"))?.overdue).toBe(false);
  });

  it("확정은 계획에서만, 수정은 작업 시작 전까지만 된다", async () => {
    const created = await plan("200");
    let v = await view(created.id);
    await testDb().transaction((tx) => releaseWorkOrder(tx, { actor, input: { id: created.id, version: v.version }, now: LATER }));
    v = await view(created.id);
    await expect(testDb().transaction((tx) => releaseWorkOrder(tx, { actor, input: { id: created.id, version: v.version }, now: LATER }))).rejects.toThrow(/이미 확정된/);

    // 작업을 시작한 지시(M7 이 만드는 상태)
    await testDb().update(workOrder).set({ status: "in_progress", startedAt: LATER }).where(eq(workOrder.id, created.id));
    v = await view(created.id);
    const input = { id: created.id, version: v.version };
    // 작업 중인 지시의 취소는 실적이 없을 때만 된다(M7 — production-results.test.ts 가 두 경우를 모두 확인한다).
    await expect(
      testDb().transaction((tx) => updateWorkOrder(tx, { actor, input: { ...input, plannedQty: "1", plannedOn: v.plannedOn, salesOrderLineId: null, note: null }, today: TODAY, now: LATER })),
    ).rejects.toThrow(/작업 중 상태의 생산지시는 수정할 수 없습니다/);
    await expect(testDb().transaction((tx) => releaseWorkOrder(tx, { actor, input, now: LATER }))).rejects.toThrow(/확정할 수 없습니다/);
    // 작업 중인 지시도 생산예정에 든다.
    expect((await getScheduledProductionQty([items["FG-001"]])).get(items["FG-001"])).toBe("200.000");

    const second = await plan("10");
    const v2 = await view(second.id);
    await testDb().transaction((tx) => cancelWorkOrder(tx, { actor, input: { id: second.id, version: v2.version, reason: "[테스트]" }, now: LATER }));
    const v3 = await view(second.id);
    await expect(testDb().transaction((tx) => cancelWorkOrder(tx, { actor, input: { id: second.id, version: v3.version, reason: "[테스트]" }, now: LATER }))).rejects.toThrow(/이미 취소된/);
    await expect(testDb().transaction((tx) => cancelWorkOrder(tx, { actor, input: { id: 999_999, version: 0, reason: "[테스트]" }, now: LATER }))).rejects.toThrow(UserError);
  });

  // ───────────────────────── 목록·기간·요약 ─────────────────────────

  it("목록은 예정일 범위와 상태로 거른다. 열려 있는 지시(?wo=)는 조건 밖이어도 함께 온다", async () => {
    const a = await plan("10", { plannedOn: "2026-12-01" });
    const b = await plan("20", { plannedOn: "2026-12-07" });
    const c = await plan("30", { plannedOn: "2026-12-08" });
    const vc = await view(c.id);
    await testDb().transaction((tx) => cancelWorkOrder(tx, { actor, input: { id: c.id, version: vc.version, reason: "[테스트]" }, now: LATER }));

    const week = planRange("week", TODAY);
    expect(week).toMatchObject({ from: "2026-11-30", to: "2026-12-06", prev: "2026-11-23", next: "2026-12-07" });
    expect((await listWorkOrders({ from: week.from, to: week.to, status: "all" }, TODAY)).map((w) => w.id)).toEqual([a.id]);
    expect((await listWorkOrders({ from: week.from, to: week.to, status: "all", includeId: c.id }, TODAY)).map((w) => w.id)).toEqual([a.id, c.id]);
    expect((await listWorkOrders({ status: "open" }, TODAY)).map((w) => w.id)).toEqual([a.id, b.id]);
    expect((await listWorkOrders({ status: "cancelled" }, TODAY)).map((w) => w.id)).toEqual([c.id]);
    expect((await listWorkOrders({ status: "all" }, TODAY)).map((w) => w.id)).toEqual([a.id, b.id, c.id]);
    // 조건 없는 전체 조회에 열어 둘 지시를 함께 넘겨도 전체가 그대로 온다.
    expect((await listWorkOrders({ status: "all", includeId: c.id }, TODAY)).map((w) => w.id)).toEqual([a.id, b.id, c.id]);
    expect((await listWorkOrders({ status: "open", includeId: c.id }, TODAY)).map((w) => w.id)).toEqual([a.id, b.id, c.id]);

    expect(planRange("day", TODAY)).toMatchObject({ from: TODAY, to: TODAY, prev: "2026-11-30", next: "2026-12-02" });
    // 2026-12: 1일이 화요일, 31일이 목요일 → 격자는 11-30(월) ~ 2027-01-03(일)
    expect(planRange("month", "2026-12-15")).toMatchObject({ from: "2026-11-30", to: "2027-01-03", prev: "2026-11-30", next: "2027-01-01" });
  });

  it("현황판 요약: 오늘·이번 주(월~일) 계획 수량(취소 제외)과 필요수량 상위", async () => {
    await order("320");
    const empty = await getProductionSummary(TODAY);
    expect(empty.today).toEqual({ workOrders: 0, items: [] });
    expect(empty.topRequired.map((r) => [r.itemCode, r.required])).toEqual([["FG-001", "200.000"]]);

    await plan("50", { plannedOn: "2026-12-01" });
    await plan("30", { plannedOn: "2026-12-01" });
    await plan("70", { plannedOn: "2026-12-06" });
    await plan("40", { plannedOn: "2026-12-07" }); // 다음 주
    const dropped = await plan("999", { plannedOn: "2026-12-01" });
    const v = await view(dropped.id);
    await testDb().transaction((tx) => cancelWorkOrder(tx, { actor, input: { id: dropped.id, version: v.version, reason: "[테스트]" }, now: LATER }));

    const summary = await getProductionSummary(TODAY);
    expect(summary).toMatchObject({ weekFrom: "2026-11-30", weekTo: "2026-12-06", overdueWorkOrders: 0, overScheduledItems: 0 });
    expect(summary.today).toEqual({ workOrders: 2, items: [{ itemId: items["FG-001"], itemCode: "FG-001", itemName: "[샘플] 제품 1", unit: "박스", qty: "80.000", workOrders: 2 }] });
    expect(summary.week.workOrders).toBe(3);
    expect(summary.week.items[0].qty).toBe("150.000");
    // 필요 = 320 − 120 − 190 = 10
    expect(summary.topRequired.map((r) => [r.itemCode, r.required])).toEqual([["FG-001", "10.000"]]);

    // 날짜가 지나면 시작하지 않은 지시가 "예정일 지남"으로 잡힌다.
    expect((await getProductionSummary("2026-12-07")).overdueWorkOrders).toBe(3);
  });

  it("지시를 만들 수 있는 품목은 사용 중 BOM 이 있는 완제품·반제품뿐이다", async () => {
    const producible = await listProducibleItems(TODAY);
    expect(producible.map((p) => p.code)).toEqual(["FG-001"]);
    expect(producible[0].basis).toMatchObject({ versionNo: 1, baseQty: "1.000" });
    expect(producible[0].basis.lines.map((l) => [l.code, l.qty, l.available])).toEqual([
      ["RM-001", "2.000", "500.000"],
      ["SM-001", "0.500", "200.000"],
      ["PK-001", "1.000", "1000.000"],
    ]);
  });

  // ───────────────────────── 폼 검증 ─────────────────────────

  it("폼 검증: 수량은 0 보다 큰 숫자(소수 셋째 자리까지), 날짜·사유는 필수", () => {
    const ok = createWorkOrderSchema.parse({ itemId: "3", plannedQty: "1,200.5", plannedOn: "2026-12-02", salesOrderLineId: "", note: "" });
    expect(ok).toEqual({ itemId: 3, plannedQty: "1200.500", plannedOn: "2026-12-02", salesOrderLineId: null, note: null });
    for (const plannedQty of ["0", "-1", "abc", "", "1.2345"]) {
      expect(createWorkOrderSchema.safeParse({ itemId: "3", plannedQty, plannedOn: "2026-12-02" }).success).toBe(false);
    }
    expect(createWorkOrderSchema.safeParse({ itemId: "", plannedQty: "1", plannedOn: "2026-12-02" }).success).toBe(false);
    expect(createWorkOrderSchema.safeParse({ itemId: "3", plannedQty: "1", plannedOn: "2026-02-30" }).success).toBe(false);
    expect(updateWorkOrderSchema.safeParse({ id: "1", plannedQty: "1", plannedOn: "2026-12-02" }).success).toBe(false);
    expect(cancelWorkOrderSchema.safeParse({ id: "1", version: "5", reason: "  " }).success).toBe(false);
    expect(cancelWorkOrderSchema.parse({ id: "1", version: "5", reason: " 사유 " })).toEqual({ id: 1, version: 5, reason: "사유" });
  });
});
