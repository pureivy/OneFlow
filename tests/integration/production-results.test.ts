import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auditLog, item, lot, materialConsumption, padRequest, productionResult, productionWorker, qcCheck, qcRecord, stockLedger, warehouse, workOrder } from "@/db/schema";
import { setTestClock } from "@/lib/clock";
import { UserError } from "@/lib/errors";
import { setSetting } from "@/lib/settings";
import { withPadRequest } from "@/modules/inventory/pad-request";
import { getAvailableQty } from "@/modules/inventory/queries";
import { changeLotStatus, receiveStock } from "@/modules/inventory/service";
import { getMaterialOutlook, getWorkOrder } from "@/modules/production/plan-queries";
import { getLaborRate, getScheduledProductionQty, listLotsWithOpenNonconformance } from "@/modules/production/queries";
import { LABOR_RATE_KEY } from "@/modules/production/result-labels";
import {
  countOpenNonconformances,
  getFloorWorkOrder,
  getProductionProgress,
  getResultAnalysis,
  getWorkOrderExecution,
  listFloorWorkOrders,
  listMaterialCandidates,
  listQcRecords,
  resolveMaterialScan,
} from "@/modules/production/result-queries";
import {
  cancelProductionResult,
  completeWorkOrder,
  recordQcChecks,
  registerProductionResult,
  saveLaborRate,
  saveQcCheck,
  setQcCheckActive,
  startWorkOrder,
  verifyQcRecord,
} from "@/modules/production/result-service";
import type { ProductionResultInput } from "@/modules/production/result-validators";
import { floorResultSchema, qcCheckSchema } from "@/modules/production/result-validators";
import { cancelWorkOrder, createWorkOrder, releaseWorkOrder } from "@/modules/production/service";
import { createFieldWorker, createTestUser, resetAndSeed, testDb } from "../helpers/db";

/**
 * M7 생산 실적: 실적 1건 = 자재 출고(−) + 양품 입고(+)의 원자성·멱등, 투입 LOT 검사, 품질 점검과 보류,
 * 지시 완료의 작업시간·원가 확정과 LOT 해제, 실적 분석 수치.
 * 기본 시드(docs/plan.md 5절 시작 상태, 기준일 2026-12-01) 위에서 확인한다:
 * 제품 1 가용 120, 원재료 A 500kg(단가 4,000), 부재료 B 200kg(1,000), 포장재 1,000개(500),
 * BOM 1박스 = A 2.0kg + B 0.5kg + 포장재 1개.
 */
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T09:00:00+09:00");
const END = new Date("2026-12-01T13:00:00+09:00");

describe("생산 실적(M7)", () => {
  let planner: { id: number };
  let pad: { id: number; actingEmployeeId: number };
  let worker2: number;
  let items: Record<string, number>;
  let warehouses: Record<string, number>;

  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetAndSeed();
    planner = { id: (await createTestUser({ role: "manager", departmentFunction: "production" })).userId };
    const floorUser = await createTestUser({ role: "floor" });
    pad = { id: floorUser.userId, actingEmployeeId: (await createFieldWorker()).employeeId };
    worker2 = (await createFieldWorker()).employeeId;
    const db = testDb();
    items = Object.fromEntries((await db.select({ id: item.id, code: item.code }).from(item)).map((r) => [r.code, r.id]));
    warehouses = Object.fromEntries((await db.select({ id: warehouse.id, code: warehouse.code }).from(warehouse)).map((r) => [r.code, r.id]));
    // 필수 점검 항목은 필요한 테스트가 스스로 켠다(시드의 [샘플] 점검항목은 여기서 모두 선택 항목으로 둔다).
    await db.update(qcCheck).set({ isRequired: false });
  });

  /** 제품 1 지시를 만들고 확정한다 */
  async function releasedOrder(qty = "200") {
    const created = await testDb().transaction((tx) =>
      createWorkOrder(tx, { actor: planner, input: { itemId: items["FG-001"], plannedQty: qty, plannedOn: TODAY, salesOrderLineId: null, note: null }, today: TODAY, now: NOW }),
    );
    const view = (await getWorkOrder(created.id, TODAY))!;
    await testDb().transaction((tx) => releaseWorkOrder(tx, { actor: planner, input: { id: created.id, version: view.version }, now: NOW }));
    return created.id;
  }

  async function started(qty = "200", workers: number[] = [pad.actingEmployeeId, worker2]) {
    const id = await releasedOrder(qty);
    await testDb().transaction((tx) => startWorkOrder(tx, { actor: pad, workOrderId: id, workerEmployeeIds: workers, now: NOW }));
    return id;
  }

  /** 품목의 (LOT, 창고) 후보 가운데 첫째(선입선출 순) */
  async function firstLot(code: string) {
    const [c] = await listMaterialCandidates([items[code]], TODAY);
    return { lotId: c.lotId, warehouseId: c.warehouseId };
  }

  async function resultInput(workOrderId: number, over: Partial<ProductionResultInput> & { a?: string; b?: string; pk?: string } = {}): Promise<ProductionResultInput> {
    const { a = "410", b = "100", pk = "200", ...rest } = over;
    const consumptions = [];
    if (a !== "0") consumptions.push({ ...(await firstLot("RM-001")), qty: a });
    if (b !== "0") consumptions.push({ ...(await firstLot("SM-001")), qty: b });
    if (pk !== "0") consumptions.push({ ...(await firstLot("PK-001")), qty: pk });
    return {
      workOrderId,
      goodQty: "196.000",
      defectQty: "4.000",
      lossQty: "0.000",
      defectReason: "외관 불량",
      lossReason: null,
      warehouseId: warehouses["WH-C"],
      consumptions,
      offBomReason: null,
      ...rest,
    };
  }

  const register = (input: ProductionResultInput, now = NOW) => testDb().transaction((tx) => registerProductionResult(tx, { actor: pad, input, today: TODAY, now }));
  const available = async (code: string) => (await getAvailableQty([items[code]], TODAY)).get(items[code]);
  const ledgerCount = async () => (await testDb().select({ id: stockLedger.id }).from(stockLedger)).length;

  it("docs/plan.md 5절 4번: 양품 196·불량 4, A 410·B 100·포장재 200, 2명×4시간 → 가용 316, A 90, 단위원가 10,000, 달성률 98.0%, 자재 차이 A 10", async () => {
    await setSetting(testDb(), LABOR_RATE_KEY, "15000");
    expect(await getLaborRate()).toBe("15000.00");
    const id = await started();
    const before = await ledgerCount();
    const registered = await register(await resultInput(id));
    expect(await ledgerCount()).toBe(before + 4);
    expect(registered.lotNo).toMatch(/^FG-001-261201-/);

    // 완료 전: LOT 은 격리라 가용이 아니고, 생산예정에는 지시 수량이 그대로 남는다.
    const [made] = await testDb().select().from(lot).where(eq(lot.workOrderId, id));
    expect(made.status).toBe("quarantine");
    expect(made.origin).toBe("production");
    expect(made.manufacturedOn).toBe(TODAY);
    expect(await available("FG-001")).toBe("120.000");
    expect(await available("RM-001")).toBe("90.000");
    expect(await available("SM-001")).toBe("100.000");
    expect(await available("PK-001")).toBe("800.000");
    expect((await getScheduledProductionQty([items["FG-001"]])).get(items["FG-001"])).toBe("200.000");

    const done = await testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, now: END }));
    expect(done).toMatchObject({ goodQty: "196.000", laborMinutes: 480, openNonconformances: 0 });
    expect(done.lots).toEqual([{ lotId: made.id, lotNo: made.lotNo, status: "released" }]);
    // 완료는 원장을 쓰지 않는다.
    expect(await ledgerCount()).toBe(before + 4);

    expect(await available("FG-001")).toBe("316.000");
    expect(await available("RM-001")).toBe("90.000");
    expect((await getScheduledProductionQty([items["FG-001"]])).get(items["FG-001"]) ?? "0.000").toBe("0.000");

    const [order] = await testDb().select().from(workOrder).where(eq(workOrder.id, id));
    expect(order).toMatchObject({ status: "completed", materialCost: "1840000.00", laborMinutes: 480, laborCost: "120000.00", unitCost: "10000.00" });
    expect(order.completedAt?.getTime()).toBe(END.getTime());
    const [after] = await testDb().select().from(lot).where(eq(lot.id, made.id));
    expect(after).toMatchObject({ status: "released", unitCost: "10000.00" });
    const closed = await testDb().select().from(productionWorker).where(eq(productionWorker.workOrderId, id));
    expect(closed.map((w) => w.workMinutes)).toEqual([240, 240]);
    expect(closed.every((w) => w.endedAt?.getTime() === END.getTime())).toBe(true);

    const [row] = await getResultAnalysis({ from: TODAY, to: TODAY });
    expect(row).toMatchObject({ id, goodQty: "196.000", defectQty: "4.000", lossQty: "0.000", achievementPct: "98.0", defectPct: "2.0", lossPct: "0.0", laborMinutes: 480 });
    const variance = Object.fromEntries(row.variances.map((v) => [v.code, v]));
    expect(variance["RM-001"]).toMatchObject({ standard: "400.000", actual: "410.000", variance: "10.000", inBom: true });
    expect(variance["SM-001"]).toMatchObject({ standard: "100.000", actual: "100.000", variance: "0.000" });
    expect(variance["PK-001"]).toMatchObject({ standard: "200.000", actual: "200.000", variance: "0.000" });

    // 계보·원가: 금액은 includeAmount 일 때만
    const hidden = (await getWorkOrderExecution(id))!;
    expect(hidden.cost).toBeNull();
    expect(hidden.outputLots).toEqual([expect.objectContaining({ lotNo: made.lotNo, status: "released", qty: "196.000", unitCost: null })]);
    expect(hidden.inputLots.map((l) => [l.itemCode, l.qty])).toEqual([["PK-001", "200.000"], ["RM-001", "410.000"], ["SM-001", "100.000"]]);
    const shown = (await getWorkOrderExecution(id, { includeAmount: true }))!;
    expect(shown.cost).toEqual({ materialCost: "1840000.00", laborCost: "120000.00", unitCost: "10000.00", hasUncostedMaterial: false, uncostedLotNos: [] });
    expect(shown.outputLots[0].unitCost).toBe("10000.00");

    const progress = await getProductionProgress(TODAY);
    expect(progress.today).toEqual([expect.objectContaining({ itemCode: "FG-001", plannedQty: "200.000", goodQty: "196.000", achievementPct: "98.0", workOrders: 1, completed: 1 })]);

    // 감사 기록: 실적, 지시 완료
    const audits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "work_order"), eq(auditLog.entityId, String(id))));
    expect(audits.filter((a) => a.action === "status").length).toBe(3); // 확정, 시작, 완료
    expect((await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "production_result"))).length).toBe(1);

    // 완료한 지시에는 더 쓸 수 없다.
    await expect(register(await resultInput(id, { a: "1", b: "0", pk: "0" }))).rejects.toThrow(/완료 상태의 생산지시는 실적을 입력할 수 없습니다/);
    await expect(testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, now: END }))).rejects.toThrow(/완료 상태/);
  });

  it("원자성: 둘째 자재의 재고가 모자라면 실적·투입·LOT·원장이 하나도 남지 않는다", async () => {
    const id = await started();
    const before = await ledgerCount();
    // 부재료 B 는 200kg 뿐이다. 첫째 줄(A 410)은 문제없고 둘째 줄에서 실패한다.
    await expect(register(await resultInput(id, { b: "250" }))).rejects.toThrow(UserError);
    expect(await ledgerCount()).toBe(before);
    expect(await testDb().select().from(productionResult)).toHaveLength(0);
    expect(await testDb().select().from(materialConsumption)).toHaveLength(0);
    expect(await testDb().select().from(lot).where(eq(lot.workOrderId, id))).toHaveLength(0);
    expect(await available("RM-001")).toBe("500.000");
    expect(await available("FG-001")).toBe("120.000");

    // 원장 기록 뒤(감사 기록 직전)에 터져도 마찬가지다.
    const input = await resultInput(id);
    await expect(
      testDb().transaction(async (tx) => {
        await registerProductionResult(tx, { actor: pad, input, today: TODAY, now: NOW });
        throw new Error("[테스트] 중간 실패");
      }),
    ).rejects.toThrow(/중간 실패/);
    expect(await ledgerCount()).toBe(before);
    expect(await testDb().select().from(productionResult)).toHaveLength(0);
    expect(await testDb().select().from(lot).where(eq(lot.workOrderId, id))).toHaveLength(0);
  });

  it("멱등: 같은 요청 번호로 두 번 보내면 원장·실적이 한 번만 남고 처음 결과를 돌려준다", async () => {
    const id = await started();
    const before = await ledgerCount();
    const requestId = randomUUID();
    const input = await resultInput(id);
    const send = () =>
      testDb().transaction((tx) =>
        withPadRequest(tx, requestId, "floor.production.result", () => registerProductionResult(tx, { actor: pad, input, today: TODAY, now: NOW }), { userId: pad.id, actingEmployeeId: pad.actingEmployeeId }),
      );
    const first = await send();
    const second = await send();
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.result).toEqual(first.result);
    expect(await ledgerCount()).toBe(before + 4);
    expect(await testDb().select().from(productionResult)).toHaveLength(1);
    expect(await testDb().select().from(materialConsumption)).toHaveLength(3);
    expect(await testDb().select().from(padRequest).where(eq(padRequest.requestId, requestId))).toHaveLength(1);
    expect(await available("RM-001")).toBe("90.000");
  });

  it("같은 날의 추가 실적은 같은 LOT 에 쌓이고, 같은 (LOT, 창고) 두 줄은 한 줄로 합친다", async () => {
    const id = await started();
    const a = await firstLot("RM-001");
    // 시작만 한 지시는 계획 수량 전체로 센다.
    expect((await getMaterialOutlook(TODAY)).find((m) => m.code === "RM-001")).toMatchObject({ need: "400.000", available: "500.000", shortage: "0.000" });
    const first = await register(await resultInput(id, { goodQty: "100.000", defectQty: "0.000", defectReason: null, a: "0", b: "0", pk: "0", consumptions: [{ ...a, qty: "100.000" }, { ...a, qty: "105.000" }] }));
    // 100 을 만든 뒤: 남은 100 의 소요(A 200)만 세고, 가용은 이미 빠진 295 다.
    expect((await getMaterialOutlook(TODAY)).find((m) => m.code === "RM-001")).toMatchObject({ need: "200.000", available: "295.000", shortage: "0.000" });
    const second = await register(await resultInput(id, { goodQty: "96.000", defectQty: "4.000", a: "205", b: "100", pk: "200" }));
    expect(second.lotId).toBe(first.lotId);
    expect(await testDb().select().from(lot).where(eq(lot.workOrderId, id))).toHaveLength(1);
    const lines = await testDb().select().from(materialConsumption).where(eq(materialConsumption.productionResultId, first.resultId));
    expect(lines.map((l) => l.qty)).toEqual(["205.000"]);
    expect(await available("RM-001")).toBe("90.000");
    const detail = (await getFloorWorkOrder(id, TODAY))!;
    expect(detail.totals).toEqual({ good: "196.000", defect: "4.000", loss: "0.000", results: 2 });
    // 계획 200 을 다 만들었으므로 자재 과부족 표에는 더 필요한 자재가 없다.
    expect(await getMaterialOutlook(TODAY)).toEqual([]);
    expect(detail.defaultWarehouseId).toBe(warehouses["WH-C"]);
  });

  it("투입 LOT 은 출고 가능·미만료만: 보류·만료 LOT, 제품 자신의 LOT 은 거부한다", async () => {
    const id = await started();
    const a = await firstLot("RM-001");
    await testDb().transaction((tx) => changeLotStatus(tx, { actor: planner, lotId: a.lotId, status: "hold", reason: "[테스트] 보류", now: NOW }));
    const held = await resultInput(id, { a: "0", b: "0", pk: "0", consumptions: [{ ...a, qty: "10.000" }] });
    await expect(register(held)).rejects.toThrow(/보류 상태라 투입할 수 없습니다/);
    await testDb().transaction((tx) => changeLotStatus(tx, { actor: planner, lotId: a.lotId, status: "released", reason: "[테스트] 해제", now: NOW }));

    // 소비기한이 어제까지인 LOT
    const [expired] = await testDb().transaction((tx) =>
      receiveStock(tx, { actor: planner, kind: "opening", lines: [{ itemId: items["RM-001"], warehouseId: warehouses["WH-C"], qty: "50", manufacturedOn: "2026-11-01", expiresOn: "2026-11-30", note: "[테스트] 만료" }], today: TODAY, now: NOW }),
    );
    await expect(register(await resultInput(id, { a: "0", b: "0", pk: "0", consumptions: [{ lotId: expired.lotId, warehouseId: warehouses["WH-C"], qty: "10.000" }] }))).rejects.toThrow(/소비기한\(2026-11-30\)이 지나 투입할 수 없습니다/);
    // 소비기한 당일까지는 투입할 수 있다.
    const [lastDay] = await testDb().transaction((tx) =>
      receiveStock(tx, { actor: planner, kind: "opening", lines: [{ itemId: items["RM-001"], warehouseId: warehouses["WH-C"], qty: "50", manufacturedOn: "2026-11-01", expiresOn: TODAY, note: "[테스트] 당일" }], today: TODAY, now: NOW }),
    );
    await register(await resultInput(id, { a: "0", b: "0", pk: "0", consumptions: [{ lotId: lastDay.lotId, warehouseId: warehouses["WH-C"], qty: "10.000" }] }));

    // 이 지시가 만드는 품목의 LOT
    const fg = await firstLot("FG-001");
    await expect(register(await resultInput(id, { a: "0", b: "0", pk: "0", consumptions: [{ ...fg, qty: "1.000" }] }))).rejects.toThrow(/이 지시가 만드는 품목/);

    // 패드 스캔 조회도 같은 이유를 알려 준다.
    const [expiredLot] = await testDb().select().from(lot).where(eq(lot.id, expired.lotId));
    expect(await resolveMaterialScan(id, expiredLot.labelBarcode!, TODAY)).toMatchObject({ ok: false, error: expect.stringMatching(/소비기한/) });
    const [okLot] = await testDb().select().from(lot).where(eq(lot.id, a.lotId));
    expect(await resolveMaterialScan(id, okLot.labelBarcode!, TODAY)).toMatchObject({ ok: true, itemCode: "RM-001", inBom: true });
    expect(await resolveMaterialScan(id, "0000000000", TODAY)).toMatchObject({ ok: false });
  });

  it("BOM 에 없는 자재는 사유가 있어야 투입되고, 자재 차이에 표준 0 으로 나온다", async () => {
    const id = await started();
    const [sf] = await testDb().transaction((tx) =>
      receiveStock(tx, { actor: planner, kind: "opening", lines: [{ itemId: items["SF-001"], warehouseId: warehouses["WH-C"], qty: "30", manufacturedOn: TODAY, note: "[테스트] BOM 외" }], today: TODAY, now: NOW }),
    );
    const line = { lotId: sf.lotId, warehouseId: warehouses["WH-C"], qty: "5.000" };
    const base = await resultInput(id);
    await expect(register({ ...base, consumptions: [...base.consumptions, line] })).rejects.toThrow(/BOM 에 없는 자재입니다.*투입 사유/);
    const ok = await register({ ...base, consumptions: [...base.consumptions, line], offBomReason: "대체 자재" });
    const [saved] = await testDb().select().from(productionResult).where(eq(productionResult.id, ok.resultId));
    expect(saved.note).toBe("BOM 외 자재 투입 사유: 대체 자재");
    const [audit] = await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "production_result"));
    expect(audit.reason).toBe("대체 자재");
    const [row] = await getResultAnalysis({ from: TODAY, to: TODAY });
    expect(row.variances.find((v) => v.code === "SF-001")).toMatchObject({ standard: "0.000", actual: "5.000", variance: "5.000", inBom: false });
  });

  it("입력 검사: 작업 중인 지시만, 수량 합 > 0, 불량·로스에는 사유, 양품에는 창고", async () => {
    const releasedId = await releasedOrder();
    await expect(register(await resultInput(releasedId))).rejects.toThrow(/작업을 시작한 뒤에 실적을 입력할 수 있습니다/);
    const id = await started("50");
    await expect(register(await resultInput(id, { goodQty: "0.000", defectQty: "0.000", defectReason: null }))).rejects.toThrow(/하나는 0 보다 커야/);
    await expect(register(await resultInput(id, { defectReason: null }))).rejects.toThrow(/불량 사유/);
    await expect(register(await resultInput(id, { lossQty: "1.000" }))).rejects.toThrow(/로스 사유/);
    await expect(register(await resultInput(id, { warehouseId: null }))).rejects.toThrow(/창고를 골라/);
    await expect(register(await resultInput(999_999))).rejects.toThrow(/생산지시를 찾을 수 없습니다/);
    expect(await testDb().select().from(productionResult)).toHaveLength(0);

    // 폼 검증: 빈 수량은 0, 음수·글자는 거부
    const parsed = floorResultSchema.parse({ requestId: randomUUID(), workOrderId: String(id), goodQty: "10", defectQty: "", lossQty: "", warehouseId: String(warehouses["WH-C"]), consumptions: JSON.stringify([{ lotId: 1, warehouseId: 2, qty: "1.5" }]) });
    expect(parsed).toMatchObject({ goodQty: "10.000", defectQty: "0.000", lossQty: "0.000", consumptions: [{ lotId: 1, warehouseId: 2, qty: "1.500" }] });
    expect(floorResultSchema.safeParse({ requestId: randomUUID(), workOrderId: String(id), goodQty: "-1" }).success).toBe(false);
    expect(floorResultSchema.safeParse({ requestId: randomUUID(), workOrderId: String(id), goodQty: "1", consumptions: "[{\"lotId\":1,\"warehouseId\":2,\"qty\":\"0\"}]" }).success).toBe(false);
  });

  it("작업 시작: 확정된 지시만, 작업자는 현장 작업자만, 다시 부르면 새 작업자만 더한다", async () => {
    const created = await testDb().transaction((tx) =>
      createWorkOrder(tx, { actor: planner, input: { itemId: items["FG-001"], plannedQty: "10", plannedOn: TODAY, salesOrderLineId: null, note: null }, today: TODAY, now: NOW }),
    );
    await expect(testDb().transaction((tx) => startWorkOrder(tx, { actor: pad, workOrderId: created.id, workerEmployeeIds: [pad.actingEmployeeId], now: NOW }))).rejects.toThrow(/아직 확정되지 않은 계획/);
    // 계획은 패드 목록에 나오지 않는다.
    expect(await listFloorWorkOrders(TODAY)).toHaveLength(0);

    const id = await releasedOrder("10");
    const office = await createFieldWorker({ isFieldWorker: false });
    await expect(testDb().transaction((tx) => startWorkOrder(tx, { actor: pad, workOrderId: id, workerEmployeeIds: [office.employeeId], now: NOW }))).rejects.toThrow(/현장 작업자로 지정돼 있지 않습니다/);
    await expect(testDb().transaction((tx) => startWorkOrder(tx, { actor: pad, workOrderId: id, workerEmployeeIds: [], now: NOW }))).rejects.toThrow(/한 명 이상/);

    const first = await testDb().transaction((tx) => startWorkOrder(tx, { actor: pad, workOrderId: id, workerEmployeeIds: [pad.actingEmployeeId], now: NOW }));
    expect(first).toMatchObject({ started: true, workerIds: [pad.actingEmployeeId] });
    const again = await testDb().transaction((tx) => startWorkOrder(tx, { actor: pad, workOrderId: id, workerEmployeeIds: [pad.actingEmployeeId, worker2], now: END }));
    expect(again).toMatchObject({ started: false, workerIds: [worker2] });
    const [order] = await testDb().select().from(workOrder).where(eq(workOrder.id, id));
    expect(order.status).toBe("in_progress");
    expect(order.startedAt?.getTime()).toBe(NOW.getTime());
    const cards = await listFloorWorkOrders(TODAY);
    expect(cards.map((c) => [c.id, c.status])).toEqual([[id, "in_progress"]]);
    expect((await getFloorWorkOrder(id, TODAY))!.workers.map((w) => w.employeeId)).toEqual([pad.actingEmployeeId, worker2]);
  });

  it("잘못 시작한 지시는 실적이 없을 때만 취소할 수 있다", async () => {
    const id = await started("10", [pad.actingEmployeeId]);
    await register(await resultInput(id, { goodQty: "1.000", defectQty: "0.000", defectReason: null, a: "2", b: "0.5", pk: "1" }));
    const withResult = (await getWorkOrder(id, TODAY))!;
    await expect(testDb().transaction((tx) => cancelWorkOrder(tx, { actor: planner, input: { id, version: withResult.version, reason: "[테스트]" }, now: END }))).rejects.toThrow(/실적이 등록된 생산지시는 취소할 수 없습니다/);

    const empty = await started("10", [pad.actingEmployeeId]);
    const view = (await getWorkOrder(empty, TODAY))!;
    await expect(testDb().transaction((tx) => cancelWorkOrder(tx, { actor: planner, input: { id: empty, version: view.version - 1, reason: "[테스트]" }, now: END }))).rejects.toThrow(UserError);
    await testDb().transaction((tx) => cancelWorkOrder(tx, { actor: planner, input: { id: empty, version: view.version, reason: "[테스트] 잘못 시작" }, now: END }));
    const [order] = await testDb().select().from(workOrder).where(eq(workOrder.id, empty));
    expect(order.status).toBe("cancelled");
    expect((await listFloorWorkOrders(TODAY)).map((c) => c.id)).toEqual([id]);
    // 시작 때 연 작업 구간은 취소와 함께 닫힌다(09:00 시작 → 13:00 취소 = 240분). 열린 구간이 취소된 지시에 남지 않는다.
    const closed = await testDb().select().from(productionWorker).where(eq(productionWorker.workOrderId, empty));
    expect(closed.map((w) => [w.workMinutes, w.endedAt?.getTime()])).toEqual([[240, END.getTime()]]);
    const [cancelAudit] = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "work_order"), eq(auditLog.entityId, String(empty)), eq(auditLog.action, "status"))).orderBy(desc(auditLog.id)).limit(1);
    expect(cancelAudit.after).toMatchObject({ status: "cancelled", closedWorkers: [{ employeeId: pad.actingEmployeeId, minutes: 240 }] });

    // 시계가 멈춰 있어도(시작과 같은 시각에 취소) 닫힌다: 1분, 끝 시각은 비운다(ended_at > started_at CHECK).
    const instant = await started("10", [pad.actingEmployeeId, worker2]);
    const instantView = (await getWorkOrder(instant, TODAY))!;
    await testDb().transaction((tx) => cancelWorkOrder(tx, { actor: planner, input: { id: instant, version: instantView.version, reason: "[테스트] 바로 취소" }, now: NOW }));
    expect((await testDb().select().from(productionWorker).where(eq(productionWorker.workOrderId, instant))).map((w) => [w.workMinutes, w.endedAt])).toEqual([[1, null], [1, null]]);
  });

  it("실적 취소(2026-12-04): 작업 중인 지시에서 재고를 되돌리고, 취소된 실적은 합계·원가에서 빠진다. 다시 입력하면 같은 LOT 에 쌓인다", async () => {
    await setSetting(testDb(), LABOR_RATE_KEY, "15000");
    const id = await started();
    const wrong = await register(await resultInput(id, { a: "450" }));
    expect(await available("RM-001")).toBe("50.000");
    const before = await ledgerCount();

    await expect(testDb().transaction((tx) => cancelProductionResult(tx, { actor: planner, resultId: wrong.resultId, reason: "  ", now: END }))).rejects.toThrow(/취소 사유/);
    await testDb().transaction((tx) => cancelProductionResult(tx, { actor: planner, resultId: wrong.resultId, reason: "[테스트] 원재료 수량 오입력", now: END }));
    // 원장은 지우지 않고 조정 4줄(자재 3 +, 양품 −)을 더한다
    expect(await ledgerCount()).toBe(before + 4);
    const adjusts = await testDb().select().from(stockLedger).where(eq(stockLedger.moveType, "adjust"));
    expect(adjusts.every((l) => l.reason?.startsWith("생산 실적 취소 ") && l.refTable === null)).toBe(true);
    expect(await available("RM-001")).toBe("500.000");
    expect(await available("SM-001")).toBe("200.000");
    expect(await available("PK-001")).toBe("1000.000");
    const [row] = await testDb().select().from(productionResult).where(eq(productionResult.id, wrong.resultId));
    expect(row).toMatchObject({ cancelReason: "[테스트] 원재료 수량 오입력", cancelledBy: planner.id });
    expect(row.cancelledAt?.getTime()).toBe(END.getTime());
    const [audit] = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "production_result"), eq(auditLog.entityId, String(wrong.resultId)), eq(auditLog.action, "status")));
    expect(audit.reason).toBe("[테스트] 원재료 수량 오입력");
    await expect(testDb().transaction((tx) => cancelProductionResult(tx, { actor: planner, resultId: wrong.resultId, reason: "[테스트] 또", now: END }))).rejects.toThrow(/이미 취소된 실적/);

    const cancelledView = (await getWorkOrderExecution(id))!;
    expect(cancelledView).toMatchObject({ goodQty: "0.000", defectQty: "0.000" });
    expect(cancelledView.results.map((r) => r.cancelReason)).toEqual(["[테스트] 원재료 수량 오입력"]);
    expect(cancelledView.inputLots).toEqual([]);
    expect(cancelledView.outputLots).toEqual([expect.objectContaining({ lotNo: wrong.lotNo, qty: "0.000" })]);
    // 실적이 모두 취소되면 "실적 없음"과 같다: 완료할 수 없다
    await expect(testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, now: END }))).rejects.toThrow(/실적을 먼저 입력/);

    // 다시 입력: 같은 날이라 같은 LOT 에 쌓이고, 완료 원가는 살아 있는 실적만 센다
    const right = await register(await resultInput(id, { a: "400" }));
    expect(right.lotId).toBe(wrong.lotId);
    await testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, now: END }));
    const [order] = await testDb().select().from(workOrder).where(eq(workOrder.id, id));
    // 자재 400×4,000 + 100×1,000 + 200×500 = 1,800,000, 가공비 480분 × 15,000/시간 = 120,000, ÷ 양품 196
    expect(order).toMatchObject({ materialCost: "1800000.00", laborCost: "120000.00", unitCost: "9795.92" });
    expect(await available("FG-001")).toBe("316.000");
    expect(await available("RM-001")).toBe("100.000");
    const [analysis] = await getResultAnalysis({ from: TODAY, to: TODAY });
    expect(analysis).toMatchObject({ goodQty: "196.000", defectQty: "4.000" });
    expect(analysis.variances.find((v) => v.code === "RM-001")).toMatchObject({ actual: "400.000", variance: "0.000" });

    // 완료된 지시의 실적은 취소할 수 없다(재고 조정으로)
    await expect(testDb().transaction((tx) => cancelProductionResult(tx, { actor: planner, resultId: right.resultId, reason: "[테스트]", now: END }))).rejects.toThrow(/완료 상태의 생산지시라 실적을 취소할 수 없습니다/);
  });

  it("실적을 모두 취소한 작업 중 지시는 취소할 수 있다", async () => {
    const id = await started("10", [pad.actingEmployeeId]);
    const r = await register(await resultInput(id, { goodQty: "1.000", defectQty: "0.000", defectReason: null, a: "2", b: "0.5", pk: "1" }));
    await testDb().transaction((tx) => cancelProductionResult(tx, { actor: planner, resultId: r.resultId, reason: "[테스트] 잘못 입력", now: END }));
    const view = (await getWorkOrder(id, TODAY))!;
    await testDb().transaction((tx) => cancelWorkOrder(tx, { actor: planner, input: { id, version: view.version, reason: "[테스트] 지시도 취소" }, now: END }));
    const [order] = await testDb().select().from(workOrder).where(eq(workOrder.id, id));
    expect(order.status).toBe("cancelled");
  });

  it("완료되지 않은 생산지시의 격리 LOT 은 재고 화면에서 출고 가능으로 바꿀 수 없다(보류·부적합은 된다). 해제는 완료 처리 한 길뿐이다", async () => {
    const id = await started();
    const first = await register(await resultInput(id, { goodQty: "100.000", defectQty: "0.000", defectReason: null, a: "205", b: "0", pk: "0" }));
    const lotId = first.lotId!;
    const statusOf = async () => (await testDb().select().from(lot).where(eq(lot.id, lotId)))[0].status;
    expect(await statusOf()).toBe("quarantine");
    const change = (status: "released" | "hold" | "rejected") =>
      testDb().transaction((tx) => changeLotStatus(tx, { actor: planner, lotId, status, reason: "[테스트] 상태 변경", now: NOW }));

    // 부적합 기록이 아직 없어도 완료 전에는 풀 수 없다. 가용재고와 생산예정이 같은 물량을 두 번 세지 않는다.
    await expect(change("released")).rejects.toThrow(/생산지시가 완료되지 않은 LOT/);
    expect(await statusOf()).toBe("quarantine");
    expect(await available("FG-001")).toBe("120.000");
    expect((await getScheduledProductionQty([items["FG-001"]])).get(items["FG-001"])).toBe("200.000");

    // 보류로 돌린 뒤에도 완료 전에는 풀 수 없다(격리 → 보류 → 해제 우회 차단).
    await change("hold");
    await expect(change("released")).rejects.toThrow(/생산지시가 완료되지 않은 LOT/);
    expect(await statusOf()).toBe("hold");

    // 완료하면 사람이 보류한 LOT 은 그대로 보류로 남고, 그 뒤에는 재고 화면에서 풀 수 있다.
    const done = await testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, now: END }));
    expect(done.lots).toEqual([expect.objectContaining({ lotId, status: "hold" })]);
    await testDb().transaction((tx) => changeLotStatus(tx, { actor: planner, lotId, status: "released", reason: "[테스트] 완료 뒤 해제", now: END }));
    expect(await available("FG-001")).toBe("220.000");
  });

  it("격리 LOT 은 완료 처리가 풀어 준다(완료 중인 지시의 LOT 만 예외)", async () => {
    const id = await started();
    const made = await register(await resultInput(id));
    const done = await testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, now: END }));
    expect(done.lots).toEqual([expect.objectContaining({ lotId: made.lotId, status: "released" })]);
    // 다른 지시의 id 를 넘겨도 완료되지 않은 지시의 LOT 은 풀리지 않는다.
    const other = await started("10", [pad.actingEmployeeId]);
    const otherLot = (await register(await resultInput(other, { goodQty: "5.000", defectQty: "0.000", defectReason: null, a: "10", b: "0", pk: "0" }))).lotId!;
    await expect(
      testDb().transaction((tx) => changeLotStatus(tx, { actor: planner, lotId: otherLot, status: "released", reason: "[테스트]", now: END, completingWorkOrderId: id })),
    ).rejects.toThrow(/생산지시가 완료되지 않은 LOT/);
  });

  it("품질: 필수 항목 없이는 완료할 수 없고, 미해결 부적합이 있으면 LOT 이 보류돼 가용에서 빠진다", async () => {
    const id = await started();
    await register(await resultInput(id));
    const checks = await testDb().select().from(qcCheck).orderBy(qcCheck.sortOrder, qcCheck.id);
    const range = checks.find((c) => c.checkType === "range")!;
    const yesNo = checks.find((c) => c.checkType === "yes_no")!;
    await testDb().update(qcCheck).set({ isRequired: true }).where(eq(qcCheck.id, range.id));

    await expect(testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, now: END }))).rejects.toThrow(new RegExp(`필수 품질 점검을 먼저 기록해 주세요: .*${range.label.replace(/[[\]]/g, "\\$&")}`));
    const record = (entries: { qcCheckId: number; value: string }[]) => testDb().transaction((tx) => recordQcChecks(tx, { actor: pad, workOrderId: id, entries, now: NOW }));
    await expect(record([{ qcCheckId: range.id, value: "abc" }])).rejects.toThrow(/숫자로 입력/);
    await expect(record([{ qcCheckId: yesNo.id, value: "maybe" }])).rejects.toThrow(/예 또는 아니오/);
    await expect(record([{ qcCheckId: range.id, value: "1" }, { qcCheckId: range.id, value: "2" }])).rejects.toThrow(/두 번/);

    // 범위 0~10 밖의 값 = 부적합
    const recorded = await record([{ qcCheckId: range.id, value: "12.5" }, { qcCheckId: yesNo.id, value: "yes" }]);
    expect(recorded).toMatchObject({ recorded: 2, failed: 1, failedLabels: [range.label] });
    expect(await countOpenNonconformances()).toBe(1);
    expect((await listQcRecords("all")).length).toBe(2);
    expect((await listQcRecords("fail")).map((r) => [r.value, r.isPass, r.woNo !== null])).toEqual([["12.5", false, true]]);

    const done = await testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, now: END }));
    expect(done.openNonconformances).toBe(1);
    expect(done.lots[0].status).toBe("hold");
    // 보류 LOT 은 가용재고가 아니다(재고는 원장에 있다).
    expect(await available("FG-001")).toBe("120.000");
    const [made] = await testDb().select().from(lot).where(eq(lot.workOrderId, id));
    expect(made.status).toBe("hold");
    expect(await listLotsWithOpenNonconformance([made.id, (await firstLot("RM-001")).lotId])).toEqual(new Set([made.id]));
    // 미해결 부적합이 남은 LOT 은 재고 화면에서도 출고 가능으로 바꿀 수 없다(부적합 처리는 된다).
    await expect(
      testDb().transaction((tx) => changeLotStatus(tx, { actor: planner, lotId: made.id, status: "released", reason: "[테스트] 확인 없이 해제", now: END })),
    ).rejects.toThrow(/확인하지 않은 품질 부적합/);
    expect((await testDb().select().from(lot).where(eq(lot.id, made.id)))[0].status).toBe("hold");

    // 부서장 확인: 부적합은 조치 내용이 있어야 한다. 확인 뒤에는 미해결이 아니다.
    const [open] = await listQcRecords("open");
    await expect(testDb().transaction((tx) => verifyQcRecord(tx, { actor: planner, id: open.id, actionNote: " ", now: END }))).rejects.toThrow(/조치 내용/);
    await testDb().transaction((tx) => verifyQcRecord(tx, { actor: planner, id: open.id, actionNote: "[테스트] 재검사 후 적합", now: END }));
    await expect(testDb().transaction((tx) => verifyQcRecord(tx, { actor: planner, id: open.id, actionNote: "다시", now: END }))).rejects.toThrow(/이미 확인/);
    expect(await countOpenNonconformances()).toBe(0);
    expect(await listQcRecords("open")).toHaveLength(0);
    expect(await listLotsWithOpenNonconformance([made.id])).toEqual(new Set());
    const [verified] = await listQcRecords("fail");
    expect(verified.actionNote).toBe("[테스트] 재검사 후 적합");
    expect(verified.verifiedAt?.getTime()).toBe(END.getTime());
    // LOT 해제는 재고 화면의 일이다. 확인만으로는 풀리지 않는다.
    expect((await testDb().select().from(lot).where(eq(lot.id, made.id)))[0].status).toBe("hold");
    await testDb().transaction((tx) => changeLotStatus(tx, { actor: planner, lotId: made.id, status: "released", reason: "[테스트] 조치 완료", now: END }));
    expect(await available("FG-001")).toBe("316.000");
  });

  it("양품 0 으로 완료: LOT 이 없고 단위원가는 비며 자재는 빠져 있다", async () => {
    await setSetting(testDb(), LABOR_RATE_KEY, "15000");
    const id = await started("10", [pad.actingEmployeeId]);
    const before = await ledgerCount();
    const registered = await register(await resultInput(id, { goodQty: "0.000", defectQty: "6.000", lossQty: "4.000", lossReason: "설비 문제", warehouseId: null, a: "20", b: "5", pk: "10" }));
    expect(registered).toMatchObject({ lotId: null, lotNo: null });
    expect(await ledgerCount()).toBe(before + 3);
    const [saved] = await testDb().select().from(productionResult).where(eq(productionResult.id, registered.resultId));
    expect(saved).toMatchObject({ lotId: null, warehouseId: null, goodQty: "0.000" });

    // 작업자가 고친 작업시간(90분)
    const done = await testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, workMinutes: [{ employeeId: pad.actingEmployeeId, minutes: 90 }], now: END }));
    expect(done).toMatchObject({ goodQty: "0.000", laborMinutes: 90, lots: [] });
    const [order] = await testDb().select().from(workOrder).where(eq(workOrder.id, id));
    expect(order).toMatchObject({ status: "completed", materialCost: "90000.00", laborCost: "22500.00", unitCost: null });
    expect(await testDb().select().from(lot).where(eq(lot.workOrderId, id))).toHaveLength(0);
    expect(await available("FG-001")).toBe("120.000");
    expect(await available("RM-001")).toBe("480.000");
    const [row] = await getResultAnalysis({ from: TODAY, to: TODAY });
    expect(row).toMatchObject({ achievementPct: "0.0", defectPct: "60.0", lossPct: "40.0" });
    // 자재 차이의 표준은 실제 생산량(양품 + 불량 + 로스 = 10) 기준이다.
    expect(row.variances.find((v) => v.code === "RM-001")).toMatchObject({ standard: "20.000", actual: "20.000", variance: "0.000" });
  });

  it("완료 검사: 실적 없는 지시는 완료할 수 없고, 다른 사람의 작업시간은 받지 않으며, 시계가 멈춰 있어도 1분으로 닫힌다", async () => {
    const id = await started("10", [pad.actingEmployeeId]);
    await expect(testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, now: END }))).rejects.toThrow(/실적을 먼저 입력/);
    await register(await resultInput(id, { goodQty: "10.000", defectQty: "0.000", defectReason: null, a: "20", b: "5", pk: "10" }));
    await expect(testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, workMinutes: [{ employeeId: worker2, minutes: 10 }], now: END }))).rejects.toThrow(/이 지시의 작업자가 아닌/);
    // 가공비 단가가 없으면 0 원으로 계산한다.
    const done = await testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, now: NOW }));
    expect(done.laborMinutes).toBe(1);
    const [w] = await testDb().select().from(productionWorker).where(eq(productionWorker.workOrderId, id));
    expect(w).toMatchObject({ workMinutes: 1, endedAt: null });
    const [order] = await testDb().select().from(workOrder).where(eq(workOrder.id, id));
    // (20×4,000 + 5×1,000 + 10×500) ÷ 10 = 9,000
    expect(order).toMatchObject({ materialCost: "90000.00", laborCost: "0.00", unitCost: "9000.00" });
  });

  it("단가 없는 투입 LOT 은 0 원으로 계산하고 감사 기록에 남긴다", async () => {
    const id = await started("10", [pad.actingEmployeeId]);
    const [noCost] = await testDb().transaction((tx) =>
      receiveStock(tx, { actor: planner, kind: "opening", lines: [{ itemId: items["PK-001"], warehouseId: warehouses["WH-A"], qty: "10", note: "[테스트] 단가 없음" }], today: TODAY, now: NOW }),
    );
    const base = await resultInput(id, { goodQty: "10.000", defectQty: "0.000", defectReason: null, a: "20", b: "5", pk: "0" });
    await register({ ...base, consumptions: [...base.consumptions, { lotId: noCost.lotId, warehouseId: warehouses["WH-A"], qty: "10.000" }] });
    await testDb().transaction((tx) => completeWorkOrder(tx, { actor: pad, workOrderId: id, now: END }));
    const [order] = await testDb().select().from(workOrder).where(eq(workOrder.id, id));
    expect(order.materialCost).toBe("85000.00");
    const audits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "work_order"), eq(auditLog.entityId, String(id)), eq(auditLog.action, "status")));
    const last = audits[audits.length - 1].after as { uncostedLotIds: number[] };
    expect(last.uncostedLotIds).toEqual([noCost.lotId]);
    // 화면 표시용 파생값: 금액 권한자에게만, 감사 기록에서 읽는다. 뒤에 LOT 단가가 채워져도 표시는 남는다(확정 원가는 다시 계산하지 않는다).
    const [noCostLot] = await testDb().select().from(lot).where(eq(lot.id, noCost.lotId));
    expect((await getWorkOrderExecution(id, { includeAmount: true }))!.cost).toEqual({ materialCost: "85000.00", laborCost: order.laborCost, unitCost: order.unitCost, hasUncostedMaterial: true, uncostedLotNos: [noCostLot.lotNo] });
    expect((await getWorkOrderExecution(id, { includeAmount: false }))!.cost).toBeNull();
    await testDb().update(lot).set({ unitCost: "500.00" }).where(eq(lot.id, noCost.lotId));
    expect((await getWorkOrderExecution(id, { includeAmount: true }))!.cost).toMatchObject({ materialCost: "85000.00", hasUncostedMaterial: true });
  });

  it("점검 항목 관리와 표준 가공비 단가", async () => {
    const parsed = qcCheckSchema.parse({ label: "[테스트] 중심 온도", checkType: "range", minValue: "75", maxValue: "", unit: "℃", isRequired: "on", sortOrder: "5", itemId: String(items["FG-001"]) });
    expect(parsed).toMatchObject({ minValue: "75.000", maxValue: null, isRequired: true, itemId: items["FG-001"] });
    expect(qcCheckSchema.safeParse({ label: "x", checkType: "range", minValue: "", maxValue: "" }).success).toBe(false);
    expect(qcCheckSchema.safeParse({ label: "x", checkType: "range", minValue: "10", maxValue: "5" }).success).toBe(false);

    const checkId = await testDb().transaction((tx) => saveQcCheck(tx, { actor: planner, input: parsed, now: NOW }));
    // 다른 품목 전용 항목은 이 지시에 기록할 수 없다.
    const otherId = await testDb().transaction((tx) => saveQcCheck(tx, { actor: planner, input: { ...parsed, id: undefined, itemId: items["FG-002"], label: "[테스트] 제품 2 전용" }, now: NOW }));
    const id = await started("10", [pad.actingEmployeeId]);
    const detail = (await getFloorWorkOrder(id, TODAY))!;
    expect(detail.checks.some((c) => c.id === checkId && c.isRequired)).toBe(true);
    expect(detail.checks.some((c) => c.id === otherId)).toBe(false);
    await expect(testDb().transaction((tx) => recordQcChecks(tx, { actor: pad, workOrderId: id, entries: [{ qcCheckId: otherId, value: "80" }], now: NOW }))).rejects.toThrow(/이 품목의 점검 항목이 아닙니다/);
    const ok = await testDb().transaction((tx) => recordQcChecks(tx, { actor: pad, workOrderId: id, entries: [{ qcCheckId: checkId, value: "80" }], now: NOW }));
    expect(ok.failed).toBe(0);
    expect((await testDb().select().from(qcRecord).where(eq(qcRecord.qcCheckId, checkId)))[0]).toMatchObject({ value: "80", isPass: true, recordedByEmployeeId: pad.actingEmployeeId });

    // 기록이 있는 항목은 유형을 바꿀 수 없고, 사용 중지하면 패드에 나오지 않는다.
    await expect(testDb().transaction((tx) => saveQcCheck(tx, { actor: planner, input: { ...parsed, id: checkId, checkType: "text" }, now: NOW }))).rejects.toThrow(/유형을 바꿀 수 없습니다/);
    await testDb().transaction((tx) => saveQcCheck(tx, { actor: planner, input: { ...parsed, id: checkId, label: "[테스트] 중심 온도(개정)" }, now: NOW }));
    await testDb().transaction((tx) => setQcCheckActive(tx, { actor: planner, id: checkId, isActive: false, now: NOW }));
    expect((await getFloorWorkOrder(id, TODAY))!.checks.some((c) => c.id === checkId)).toBe(false);
    await expect(testDb().transaction((tx) => recordQcChecks(tx, { actor: pad, workOrderId: id, entries: [{ qcCheckId: checkId, value: "80" }], now: NOW }))).rejects.toThrow(/사용하지 않는 점검 항목/);

    expect(await getLaborRate()).toBe("0.00");
    expect(await testDb().transaction((tx) => saveLaborRate(tx, { actor: planner, rate: "15000" }))).toEqual({ changed: true });
    expect(await testDb().transaction((tx) => saveLaborRate(tx, { actor: planner, rate: "15000.00" }))).toEqual({ changed: false });
    expect(await getLaborRate()).toBe("15000.00");
    expect(await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "app_setting"), eq(auditLog.entityId, LABOR_RATE_KEY)))).toHaveLength(1);
  });
});
