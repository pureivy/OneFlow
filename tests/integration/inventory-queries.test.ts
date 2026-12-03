import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auditLog, bom, bomLine, item, lot, warehouse } from "@/db/schema";
import { SEED_OPENING_STOCK } from "@/db/seed/inventory";
import { addDays, setTestClock } from "@/lib/clock";
import { setSetting } from "@/lib/settings";
import {
  allocateFefo,
  compareFefo,
  explodeBom,
  EXPIRY_WARNING_DAYS_KEY,
  getAvailableQty,
  getInventorySettings,
  getStockAlerts,
  getStockOverview,
  isLotAvailable,
  listBelowSafetyStock,
  listBomItems,
  listExpiryAlerts,
  listFefoCandidates,
  listLongTermStock,
  countMovements,
  listMovements,
  LONG_TERM_DAYS_KEY,
  planFefo,
  resolveScan,
} from "@/modules/inventory/queries";
import { LOT_STATE_LABELS } from "@/modules/inventory/labels";
import type { ReservationReader } from "@/modules/inventory/reservation";
import { lotLabelValue } from "@/modules/inventory/scan";
import { changeLotStatus, postMovement, receiveStock, saveBom, scrapStock, transferStock } from "@/modules/inventory/service";
import { createTestUser, resetAndSeed, testDb } from "../helpers/db";

/** 재고 조회(asOf)·선입선출·주의 재고·BOM. 기본 시드(docs/plan.md 5절 시작 상태, 기준일 2026-12-01) 위에서 확인한다. */
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T09:00:00+09:00");

async function ids() {
  const db = testDb();
  const items = Object.fromEntries((await db.select({ id: item.id, code: item.code }).from(item)).map((i) => [i.code, i.id]));
  const warehouses = Object.fromEntries((await db.select({ id: warehouse.id, code: warehouse.code }).from(warehouse)).map((w) => [w.code, w.id]));
  return { items, warehouses };
}

async function lotByNote(note: string) {
  const [row] = await testDb().select().from(lot).where(eq(lot.note, note));
  return row;
}

describe("재고 조회·선입선출·BOM", () => {
  let actor: { id: number };

  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetAndSeed();
    actor = { id: (await createTestUser({ role: "manager", departmentFunction: "production" })).userId };
  });

  it("현재고: 품목별 합계·LOT별·창고별, 단가는 요청했을 때만", async () => {
    const { items, warehouses } = await ids();
    const rows = await getStockOverview({}, TODAY, { includeCost: true });
    const byCode = Object.fromEntries(rows.map((r) => [r.code, r]));
    expect(Object.fromEntries(rows.map((r) => [r.code, `${r.total}/${r.available}/${r.lotCount}`]))).toEqual({
      "FG-001": "120.000/120.000/2",
      "FG-002": "20.000/20.000/2",
      "PK-001": "1000.000/1000.000/1",
      "RM-001": "500.000/500.000/1",
      "SF-001": "0.000/0.000/0",
      "SM-001": "200.000/200.000/1",
    });
    const product = byCode["FG-001"];
    expect(product.lots.map((l) => [l.lotNo, l.qty, l.manufacturedOn, l.expiresOn, l.unitCost, l.state])).toEqual([
      ["FG-001-261110-01", "80.000", "2026-11-10", "2027-11-10", "9500.00", "released"],
      ["FG-001-261120-01", "40.000", "2026-11-20", "2027-11-20", "9500.00", "released"],
    ]);
    expect(product.lots[0].warehouses).toEqual([{ warehouseId: warehouses["WH-F"], warehouseName: "[샘플] 냉동 창고", qty: "80.000" }]);
    expect(product.belowSafety).toBe(false);

    // 단가는 권한자에게만: includeCost 를 주지 않으면 어떤 LOT 에도 없다
    const hidden = await getStockOverview({}, TODAY);
    expect(hidden.flatMap((r) => r.lots).every((l) => l.unitCost === null)).toBe(true);

    // 유형·창고 필터
    expect((await getStockOverview({ itemType: "raw" }, TODAY)).map((r) => r.code)).toEqual(["RM-001"]);
    expect((await getStockOverview({ warehouseId: warehouses["WH-A"] }, TODAY)).map((r) => [r.code, r.total])).toEqual([["PK-001", "1000.000"], ["SM-001", "200.000"]]);

    // 창고를 나누면 LOT 은 하나지만 창고별 수량이 갈린다. 창고 필터는 그 창고 수량만 센다.
    const first = product.lots[0];
    await testDb().transaction((tx) => transferStock(tx, { actor, lotId: first.lotId, fromWarehouseId: warehouses["WH-F"], toWarehouseId: warehouses["WH-C"], qty: "30", reason: "분산", now: NOW }));
    const [after] = await getStockOverview({ itemIds: [items["FG-001"]] }, TODAY);
    expect(after.total).toBe("120.000");
    expect(after.lots[0].warehouses.map((w) => [w.warehouseName, w.qty])).toEqual([["[샘플] 냉동 창고", "50.000"], ["[샘플] 냉장 창고", "30.000"]]);
    const [chilled] = await getStockOverview({ itemIds: [items["FG-001"]], warehouseId: warehouses["WH-C"] }, TODAY);
    expect([chilled.total, chilled.lotCount]).toEqual(["30.000", 1]);
  });

  it("가용재고: 보류·부적합·격리·만료 LOT 은 빠지고, 만료는 asOf 로 계산한다", async () => {
    const { items } = await ids();
    const db = testDb();
    const available = async (asOf = TODAY) => (await getAvailableQty([items["FG-001"]], asOf)).get(items["FG-001"]);
    expect(await available()).toBe("120.000");
    expect((await getAvailableQty([items["SF-001"]], TODAY)).get(items["SF-001"])).toBe("0.000");

    const first = await lotByNote(SEED_OPENING_STOCK[0].note); // 80
    const second = await lotByNote(SEED_OPENING_STOCK[1].note); // 40
    await db.transaction((tx) => changeLotStatus(tx, { actor, lotId: first.id, status: "hold", reason: "검사 대기", now: NOW }));
    expect(await available()).toBe("40.000");
    let [row] = await getStockOverview({ itemIds: [items["FG-001"]] }, TODAY);
    expect([row.total, row.available, row.unavailable, row.belowSafety]).toEqual(["120.000", "40.000", "80.000", true]); // 안전재고 50
    expect(row.lots.map((l) => [l.state, l.available])).toEqual([["hold", false], ["released", true]]);

    await db.transaction((tx) => changeLotStatus(tx, { actor, lotId: first.id, status: "rejected", reason: "부적합", now: NOW }));
    expect(await available()).toBe("40.000");
    await db.transaction((tx) => changeLotStatus(tx, { actor, lotId: first.id, status: "released", reason: "재검 합격", now: NOW }));
    expect(await available()).toBe("120.000");
    await db.update(lot).set({ status: "quarantine" }).where(eq(lot.id, second.id));
    expect(await available()).toBe("80.000");
    await db.update(lot).set({ status: "released" }).where(eq(lot.id, second.id));

    // 만료: 소비기한 당일까지는 가용, 다음 날부터 제외(저장된 상태가 아니라 asOf 로 계산)
    expect(first.expiresOn).toBe("2027-11-10");
    expect(await available("2027-11-10")).toBe("120.000");
    expect(await available("2027-11-11")).toBe("40.000");
    expect(await available("2027-11-21")).toBe("0.000");
    [row] = await getStockOverview({ itemIds: [items["FG-001"]] }, "2027-11-11");
    expect(row.lots.map((l) => [l.state, l.available, l.daysToExpiry])).toEqual([["expired", false, -1], ["released", true, 9]]);
    expect([row.total, row.available]).toEqual(["120.000", "40.000"]);
  });

  it("선입선출은 소비기한 → 제조일자 → id 순이다(제조일과 소비기한 순서가 뒤집힌 LOT 쌍)", async () => {
    const { items, warehouses } = await ids();
    const earlyMade = await lotByNote(SEED_OPENING_STOCK[5].note); // 먼저 만들었지만 기한이 늦다
    const lateMade = await lotByNote(SEED_OPENING_STOCK[6].note); // 나중에 만들었지만 기한이 이르다
    expect(earlyMade.manufacturedOn! < lateMade.manufacturedOn!).toBe(true);
    expect(earlyMade.expiresOn! > lateMade.expiresOn!).toBe(true);
    expect(earlyMade.id).toBeLessThan(lateMade.id);

    const candidates = await listFefoCandidates(items["FG-002"], TODAY);
    // 제조일 순이나 id 순이었다면 earlyMade 가 먼저 나온다. 소비기한이 이른 lateMade 가 먼저여야 한다.
    expect(candidates.map((c) => c.lotId)).toEqual([lateMade.id, earlyMade.id]);

    const plan = await allocateFefo(items["FG-002"], "15", TODAY);
    expect(plan).toEqual({
      picks: [
        { lotId: lateMade.id, lotNo: lateMade.lotNo, warehouseId: warehouses["WH-C"], qty: "10.000" },
        { lotId: earlyMade.id, lotNo: earlyMade.lotNo, warehouseId: warehouses["WH-C"], qty: "5.000" },
      ],
      shortage: "0.000",
    });
    expect((await allocateFefo(items["FG-002"], "4", TODAY)).picks).toEqual([{ lotId: lateMade.id, lotNo: lateMade.lotNo, warehouseId: warehouses["WH-C"], qty: "4.000" }]);
    expect((await allocateFefo(items["FG-002"], "25.5", TODAY)).shortage).toBe("5.500");
    // 할당기는 읽기만 한다
    expect((await getStockOverview({ itemIds: [items["FG-002"]] }, TODAY))[0].total).toBe("20.000");

    // 소비기한이 같으면 제조일자, 그것도 같으면 id
    const db = testDb();
    const received = await db.transaction((tx) =>
      receiveStock(tx, {
        actor,
        kind: "opening",
        lines: [
          { itemId: items["SF-001"], warehouseId: warehouses["WH-C"], qty: "1", manufacturedOn: "2026-11-25", expiresOn: "2026-12-20" },
          { itemId: items["SF-001"], warehouseId: warehouses["WH-C"], qty: "1", manufacturedOn: "2026-11-20", expiresOn: "2026-12-20" },
          { itemId: items["SF-001"], warehouseId: warehouses["WH-C"], qty: "1", manufacturedOn: "2026-11-20", expiresOn: "2026-12-20" },
          { itemId: items["SF-001"], warehouseId: warehouses["WH-C"], qty: "1", manufacturedOn: null, expiresOn: null },
          { itemId: items["SF-001"], warehouseId: warehouses["WH-C"], qty: "1", manufacturedOn: "2026-11-01", expiresOn: "2026-12-10" },
        ],
        today: TODAY,
        now: NOW,
      }),
    );
    const [a, b, c, noDate, soonest] = received.map((r) => r.lotId);
    expect((await listFefoCandidates(items["SF-001"], TODAY)).map((x) => x.lotId)).toEqual([soonest, b, c, a, noDate]);

    // 만료·보류 LOT 은 후보가 아니다
    await db.transaction((tx) => changeLotStatus(tx, { actor, lotId: b, status: "hold", reason: "보류", now: NOW }));
    expect((await listFefoCandidates(items["SF-001"], "2026-12-11")).map((x) => x.lotId)).toEqual([c, a, noDate]);
    expect((await allocateFefo(items["SF-001"], "10", "2026-12-21")).picks.map((p) => p.lotId)).toEqual([noDate]);

    // 다른 미확정 출고에 잡힌 수량은 후보에서 빠진다(훅 주입)
    const reader: ReservationReader = async (_db, key) => (key.lotId === lateMade.id ? "8" : "0");
    const reserved = await allocateFefo(items["FG-002"], "5", TODAY, { reservedByOthers: reader });
    expect(reserved.picks.map((p) => [p.lotId, p.qty])).toEqual([[lateMade.id, "2.000"], [earlyMade.id, "3.000"]]);
  });

  it("순수 할당기 planFefo·정렬 비교 compareFefo", () => {
    const candidates = [
      { lotId: 1, lotNo: "A", warehouseId: 1, manufacturedOn: null, expiresOn: "2027-01-01", qty: "3.000" },
      { lotId: 2, lotNo: "B", warehouseId: 1, manufacturedOn: null, expiresOn: "2027-02-01", qty: "0.500" },
      { lotId: 3, lotNo: "C", warehouseId: 2, manufacturedOn: null, expiresOn: null, qty: "10.000" },
    ];
    expect(planFefo(candidates, "3.2")).toEqual({
      picks: [{ lotId: 1, lotNo: "A", warehouseId: 1, qty: "3.000" }, { lotId: 2, lotNo: "B", warehouseId: 1, qty: "0.200" }],
      shortage: "0.000",
    });
    expect(planFefo(candidates, "13.5")).toMatchObject({ shortage: "0.000" });
    expect(planFefo(candidates, "14")).toMatchObject({ shortage: "0.500" });
    expect(planFefo([], "1")).toEqual({ picks: [], shortage: "1.000" });
    expect(() => planFefo(candidates, "0")).toThrow();
    const sorted = [
      { lotId: 5, expiresOn: null, manufacturedOn: null },
      { lotId: 4, expiresOn: "2027-01-01", manufacturedOn: null },
      { lotId: 3, expiresOn: "2027-01-01", manufacturedOn: "2026-12-01" },
      { lotId: 2, expiresOn: "2027-01-01", manufacturedOn: "2026-11-01" },
      { lotId: 1, expiresOn: "2027-06-01", manufacturedOn: "2026-01-01" },
      { lotId: 6, expiresOn: "2026-12-31", manufacturedOn: "2026-12-30" },
    ].sort(compareFefo);
    expect(sorted.map((l) => l.lotId)).toEqual([6, 2, 3, 4, 1, 5]);
  });

  it("안전재고 미만 목록", async () => {
    const { items, warehouses } = await ids();
    expect(await listBelowSafetyStock(TODAY)).toEqual([]);
    const raw = await lotByNote(SEED_OPENING_STOCK[2].note); // 원재료 A 500, 안전재고 100
    await testDb().transaction((tx) => scrapStock(tx, { actor, lotId: raw.id, warehouseId: warehouses["WH-C"], qty: "410", reason: "테스트", now: NOW }));
    expect(await listBelowSafetyStock(TODAY)).toEqual([
      { itemId: items["RM-001"], code: "RM-001", name: "[샘플] 원재료 A", unit: "kg", safetyStock: "100.000", available: "90.000", total: "90.000", shortage: "10.000" },
    ]);
    // 딱 안전재고면 부족이 아니다
    await testDb().transaction((tx) => postMovement(tx, { actor, lines: [{ itemId: items["RM-001"], lotId: raw.id, warehouseId: warehouses["WH-C"], qty: "10", moveType: "adjust", reason: "실사" }], movedAt: NOW }));
    expect(await listBelowSafetyStock(TODAY)).toEqual([]);
    // 재고는 있어도 가용이 아니면(보류) 부족이다. 안전재고가 0 인 품목은 대상이 아니다.
    await testDb().transaction((tx) => changeLotStatus(tx, { actor, lotId: raw.id, status: "hold", reason: "보류", now: NOW }));
    expect((await listBelowSafetyStock(TODAY)).map((r) => [r.code, r.available, r.total, r.shortage])).toEqual([["RM-001", "0.000", "100.000", "100.000"]]);
  });

  it("소비기한 임박·만료와 장기재고, 기준 일수는 app_setting", async () => {
    const { items, warehouses } = await ids();
    const db = testDb();
    expect(await getInventorySettings()).toEqual({ expiryWarningDays: 30, longTermDays: 90 });

    // 기준일: 제품 2 의 기한은 +20, +40 일. 원재료 A 는 제조 −10 + 90 = +80 일.
    const soon = await lotByNote(SEED_OPENING_STOCK[6].note);
    const later = await lotByNote(SEED_OPENING_STOCK[5].note);
    expect((await listExpiryAlerts(TODAY, 30)).map((r) => [r.lotId, r.daysToExpiry, r.expired])).toEqual([[soon.id, 20, false]]);
    expect((await listExpiryAlerts(TODAY, 19)).map((r) => r.lotId)).toEqual([]);
    expect((await listExpiryAlerts(TODAY, 20)).map((r) => r.lotId)).toEqual([soon.id]);
    expect((await listExpiryAlerts(TODAY, 40)).map((r) => r.lotId)).toEqual([soon.id, later.id]);
    // 날짜가 지나면 만료로 바뀐다(당일은 아직 임박)
    expect((await listExpiryAlerts(addDays(TODAY, 20), 30)).map((r) => [r.lotId, r.daysToExpiry, r.expired])).toEqual([[soon.id, 0, false], [later.id, 20, false]]);
    expect((await listExpiryAlerts(addDays(TODAY, 21), 30)).map((r) => [r.lotId, r.daysToExpiry, r.expired])).toEqual([[soon.id, -1, true], [later.id, 19, false]]);
    // 상태 표시는 가용재고와 같은 규칙이다: 저장된 상태가 "출고 가능"이어도 기한이 지났으면 "기한 지남"(가용에서 빠진다).
    expect((await listExpiryAlerts(addDays(TODAY, 20), 30)).map((r) => [r.status, r.state])).toEqual([["released", "released"], ["released", "released"]]);
    expect((await listExpiryAlerts(addDays(TODAY, 21), 30)).map((r) => [r.status, r.state])).toEqual([["released", "expired"], ["released", "released"]]);
    const expiredRow = (await listExpiryAlerts(addDays(TODAY, 21), 30))[0];
    expect(expiredRow.state === "released").toBe(isLotAvailable(expiredRow, addDays(TODAY, 21)));
    expect(LOT_STATE_LABELS[expiredRow.state]).toBe("기한 지남");
    // 재고가 0 이 된 LOT 은 목록에서 빠진다
    await db.transaction((tx) => scrapStock(tx, { actor, lotId: soon.id, warehouseId: warehouses["WH-C"], qty: "10", reason: "폐기", now: NOW }));
    expect((await listExpiryAlerts(addDays(TODAY, 21), 30)).map((r) => r.lotId)).toEqual([later.id]);

    // 장기재고: 시드 LOT 은 기준일(12-01)에 입고됐다. 89일 뒤에는 없고 90일 뒤부터 전부 나온다(소진된 LOT 제외).
    expect(await listLongTermStock(addDays(TODAY, 89), 90)).toEqual([]);
    const longTerm = await listLongTermStock(addDays(TODAY, 90), 90);
    expect(longTerm).toHaveLength(SEED_OPENING_STOCK.length - 1);
    expect(longTerm.every((r) => r.firstInOn === TODAY && r.daysSinceFirstIn === 90 && r.lastOutOn === null)).toBe(true);
    // 최근 N일 안에 출고(생산 투입·출고)가 있으면 장기재고가 아니다. 창고 이동·조정은 출고로 치지 않는다.
    const product = await lotByNote(SEED_OPENING_STOCK[0].note);
    const raw = await lotByNote(SEED_OPENING_STOCK[2].note);
    const at = (offset: number) => new Date(`${addDays(TODAY, offset)}T10:00:00+09:00`);
    await db.transaction((tx) => postMovement(tx, { actor, lines: [{ itemId: items["FG-001"], lotId: product.id, warehouseId: warehouses["WH-F"], qty: "-1", moveType: "shipment_issue", ref: { table: "shipment_pick", id: 1 } }], movedAt: at(50) }));
    await db.transaction((tx) => postMovement(tx, { actor, lines: [{ itemId: items["RM-001"], lotId: raw.id, warehouseId: warehouses["WH-C"], qty: "-1", moveType: "adjust", reason: "실사" }], movedAt: at(50) }));
    const after = await listLongTermStock(addDays(TODAY, 100), 90);
    expect(after.map((r) => r.lotId)).not.toContain(product.id);
    expect(after.map((r) => r.lotId)).toContain(raw.id);
    // 그 출고에서 다시 90일이 지나면 장기재고로 돌아온다
    expect((await listLongTermStock(addDays(TODAY, 139), 90)).map((r) => r.lotId)).not.toContain(product.id);
    const back = (await listLongTermStock(addDays(TODAY, 140), 90)).find((r) => r.lotId === product.id);
    expect(back).toMatchObject({ lastOutOn: addDays(TODAY, 50), qty: "79.000" });

    // 설정값을 바꾸면 "주의 재고" 한 벌이 그 기준을 쓴다. 잘못된 값은 기본값.
    await setSetting(db, EXPIRY_WARNING_DAYS_KEY, 45);
    await setSetting(db, LONG_TERM_DAYS_KEY, 10);
    expect(await getInventorySettings()).toEqual({ expiryWarningDays: 45, longTermDays: 10 });
    const alerts = await getStockAlerts(addDays(TODAY, 10));
    expect(alerts.settings).toEqual({ expiryWarningDays: 45, longTermDays: 10 });
    expect(alerts.expiry.map((r) => r.lotId)).toEqual([later.id]);
    // 소진된 LOT 1개와, 기준일 뒤(+50일)에 출고 기록이 있는 제품 1 LOT 은 빠진다
    expect(alerts.longTerm).toHaveLength(SEED_OPENING_STOCK.length - 2);
    expect(alerts.longTerm.map((r) => r.lotId)).not.toContain(product.id);
    expect(alerts.belowSafety).toEqual([]);
    await setSetting(db, LONG_TERM_DAYS_KEY, "많이");
    await setSetting(db, EXPIRY_WARNING_DAYS_KEY, 0);
    expect(await getInventorySettings()).toEqual({ expiryWarningDays: 30, longTermDays: 90 });
  });

  it("explodeBom: 200박스 → 원재료 A 400, 부재료 B 100, 포장재 200", async () => {
    const { items } = await ids();
    const exploded = await explodeBom(items["FG-001"], "200");
    expect(exploded?.versionNo).toBe(1);
    expect(exploded?.lines.map((l) => [l.componentName, l.qty, l.unit])).toEqual([
      ["[샘플] 원재료 A", "400.000", "kg"],
      ["[샘플] 부재료 B", "100.000", "kg"],
      ["[샘플] 포장재 박스", "200.000", "개"],
    ]);
    expect((await explodeBom(items["FG-001"], "1"))?.lines.map((l) => l.qty)).toEqual(["2.000", "0.500", "1.000"]);
    expect((await explodeBom(items["FG-001"], "0.5"))?.lines.map((l) => l.qty)).toEqual(["1.000", "0.250", "0.500"]);
    // BOM 이 없는 품목
    expect(await explodeBom(items["FG-002"], "10")).toBeNull();
    await expect(explodeBom(items["FG-001"], "0")).rejects.toThrow();
  });

  it("BOM 등록·수정은 새 버전을 만들고 지난 버전을 남긴다. 전개는 사용 중 버전과 기준 수량을 따른다", async () => {
    const { items } = await ids();
    const db = testDb();
    const save = (input: Parameters<typeof saveBom>[1]["input"]) => db.transaction((tx) => saveBom(tx, { actor, input, now: NOW }));

    // 제품 2: 처음 등록 → v1. 기준 수량 10박스당 반제품 25kg + 포장재 10개
    const first = await save({ itemId: items["FG-002"], baseQty: "10", note: "[샘플] 제품 2 BOM", lines: [{ componentItemId: items["SF-001"], qty: "25" }, { componentItemId: items["PK-001"], qty: "10" }] });
    expect(first.versionNo).toBe(1);
    expect((await explodeBom(items["FG-002"], "4"))?.lines.map((l) => [l.componentCode, l.qty])).toEqual([["SF-001", "10.000"], ["PK-001", "4.000"]]);
    // 나누어 떨어지지 않으면 소수 셋째 자리로 반올림
    await save({ itemId: items["SF-001"], baseQty: "3", lines: [{ componentItemId: items["RM-001"], qty: "1" }] });
    expect((await explodeBom(items["SF-001"], "2"))?.lines.map((l) => l.qty)).toEqual(["0.667"]);

    // 제품 1: 수정 → v2 가 사용 중, v1 은 남는다
    const second = await save({ itemId: items["FG-001"], baseQty: "1", lines: [{ componentItemId: items["RM-001"], qty: "2.1" }, { componentItemId: items["SM-001"], qty: "0.5" }, { componentItemId: items["PK-001"], qty: "1" }] });
    expect(second.versionNo).toBe(2);
    const heads = await db.select().from(bom).where(eq(bom.itemId, items["FG-001"])).orderBy(bom.versionNo);
    expect(heads.map((h) => [h.versionNo, h.isActive])).toEqual([[1, false], [2, true]]);
    const oldLines = await db.select().from(bomLine).where(eq(bomLine.bomId, heads[0].id));
    expect(oldLines.map((l) => l.qty).sort()).toEqual(["0.500", "1.000", "2.000"]);
    expect((await explodeBom(items["FG-001"], "200"))?.lines.map((l) => l.qty)).toEqual(["420.000", "100.000", "200.000"]);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.entityTable, "bom"), eq(auditLog.entityId, String(second.bomId))));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "update", userId: actor.id });

    const listed = await listBomItems();
    expect(listed.map((b) => [b.code, b.active?.versionNo ?? null, b.versions.length])).toEqual([["FG-001", 2, 2], ["FG-002", 1, 1], ["SF-001", 1, 1]]);
    expect(listed[0].active?.lines.map((l) => [l.componentCode, l.qty])).toEqual([["RM-001", "2.100"], ["SM-001", "0.500"], ["PK-001", "1.000"]]);

    // 거부: 바뀐 것 없음, 자재 없음, 같은 자재 두 번, 자기 자신, 순환, 원재료의 BOM, 수량 0
    const same = { itemId: items["FG-001"], baseQty: "1.000", lines: [{ componentItemId: items["RM-001"], qty: "2.100" }, { componentItemId: items["SM-001"], qty: "0.5" }, { componentItemId: items["PK-001"], qty: "1" }] };
    await expect(save(same)).rejects.toThrow(/바뀐 내용이 없습니다/);
    await expect(save({ itemId: items["FG-001"], baseQty: "1", lines: [] })).rejects.toThrow(/한 줄 이상/);
    await expect(save({ itemId: items["FG-001"], baseQty: "1", lines: [{ componentItemId: items["RM-001"], qty: "1" }, { componentItemId: items["RM-001"], qty: "2" }] })).rejects.toThrow(/두 번/);
    await expect(save({ itemId: items["FG-001"], baseQty: "1", lines: [{ componentItemId: items["FG-001"], qty: "1" }] })).rejects.toThrow(/자기 자신/);
    await expect(save({ itemId: items["SF-001"], baseQty: "1", lines: [{ componentItemId: items["FG-002"], qty: "1" }] })).rejects.toThrow(/순환/);
    await expect(save({ itemId: items["RM-001"], baseQty: "1", lines: [{ componentItemId: items["SM-001"], qty: "1" }] })).rejects.toThrow(/완제품·반제품만/);
    await expect(save({ itemId: items["FG-001"], baseQty: "0", lines: [{ componentItemId: items["RM-001"], qty: "1" }] })).rejects.toThrow(/기준 수량/);
    await expect(save({ itemId: items["FG-001"], baseQty: "1", lines: [{ componentItemId: items["RM-001"], qty: "0" }] })).rejects.toThrow(/소요량/);
    expect((await db.select().from(bom).where(eq(bom.itemId, items["FG-001"]))).length).toBe(2);
  });

  it("스캔 해석: LOT 라벨·품목 바코드를 DB 에서 찾고, 없으면 알 수 없음", async () => {
    const { items } = await ids();
    const product = await lotByNote(SEED_OPENING_STOCK[0].note);
    expect(product.labelBarcode).toBe(lotLabelValue(product.id));
    expect(await resolveScan(product.labelBarcode!)).toEqual({
      kind: "lot", barcode: product.labelBarcode, lotId: product.id, lotNo: "FG-001-261110-01", itemId: items["FG-001"], itemName: "[샘플] 제품 1", status: "released", expiresOn: "2027-11-10",
    });
    expect(await resolveScan("10000001")).toEqual({ kind: "item", barcode: "10000001", itemId: items["FG-001"], itemCode: "FG-001", itemName: "[샘플] 제품 1" });
    expect(await resolveScan(lotLabelValue(987_654))).toEqual({ kind: "unknown", raw: lotLabelValue(987_654) });
    expect(await resolveScan("77777777")).toEqual({ kind: "unknown", raw: "77777777" });
    expect((await resolveScan("LOT-1")).kind).toBe("unknown");
    // 시드 품목 바코드와 LOT 라벨은 겹치지 않는다
    const labels = (await testDb().select({ v: lot.labelBarcode }).from(lot)).map((r) => r.v);
    const barcodes = await testDb().execute<{ barcode: string }>(sql`select barcode from item_barcode`);
    expect(labels.filter((v) => barcodes.rows.some((b) => b.barcode === v))).toEqual([]);
  });

  it("입출고 내역은 최신순이고 행위자 이름이 붙는다", async () => {
    const { warehouses } = await ids();
    const product = await lotByNote(SEED_OPENING_STOCK[0].note);
    await testDb().transaction((tx) => scrapStock(tx, { actor, lotId: product.id, warehouseId: warehouses["WH-F"], qty: "2", reason: "파손", now: NOW }));
    const rows = await listMovements({ limit: 3 });
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ itemName: "[샘플] 제품 1", lotNo: "FG-001-261110-01", warehouseName: "[샘플] 냉동 창고", moveType: "scrap", qty: "-2.000", reason: "파손" });
    expect(rows[0].actorName).toMatch(/^\[테스트\] 직원/);
    expect(rows[1].actorName).toBeNull(); // 시드가 넣은 기초재고
    expect((await listMovements({ itemType: "packaging" })).map((r) => r.itemName)).toEqual(["[샘플] 포장재 박스"]);
  });

  it("입출고 내역의 건수·품목 검색·쪽 나누기(2026-12-04): 검색어의 % 는 글자 그대로, 건수는 목록과 같은 조건", async () => {
    const all = await listMovements({ limit: 1000 });
    expect(await countMovements({})).toBe(all.length);
    const product1 = all.filter((r) => r.itemName === "[샘플] 제품 1").length;
    expect(product1).toBeGreaterThan(1);
    expect(await countMovements({ q: "제품 1" })).toBe(product1);
    expect(await countMovements({ q: "fg-001" })).toBe(product1);
    expect(await countMovements({ q: "%" })).toBe(0);
    expect(await countMovements({ itemType: "packaging", q: "제품" })).toBe(0);
    expect(await countMovements({ to: "2000-01-01" })).toBe(0);
    expect((await listMovements({ limit: 1, offset: 1 })).map((r) => r.id)).toEqual([all[1].id]);
  });
});
