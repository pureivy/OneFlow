import { and, asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appUser, auditLog, employee, item, lot, padRequest, partner, purchaseReceipt, session, stockLedger, warehouse } from "@/db/schema";
import { createSession, hashSecret, hashToken } from "@/lib/auth-core";
import { addDays, setTestClock, today } from "@/lib/clock";
import { UserError } from "@/lib/errors";
import { applyStocktake, receivePurchase, saveInventorySettings, scrapOnPad } from "@/modules/inventory/operations";
import { getLabelLots, getLastSupplierId, getLotDetail, getStockSummary, getWarehouseStock, listItemLots, listPurchaseReceipts, listRecentLots, listStocktakeRows } from "@/modules/inventory/ops-queries";
import { newPadRequestId, withPadRequest } from "@/modules/inventory/pad-request";
import { allocateFefo, getAvailableQty, getStockAlerts, listBelowSafetyStock, listExpiryAlerts, listFefoCandidates, listLongTermStock, listScrapDue } from "@/modules/inventory/queries";
import { lotLabelValue } from "@/modules/inventory/scan";
import { changeLotStatus, scrapStock, transferStock } from "@/modules/inventory/service";
import { listApprovers } from "@/modules/org/approver-pin";
import { listFloorWorkers } from "@/modules/org/floor-auth";
import { saveEmployee, setEmployeePin } from "@/modules/org/service";
import { employeeSchema } from "@/modules/org/validators";
import { createFieldWorker, createTestUser, resetAndSeed, TEST_PIN, testDb } from "../helpers/db";
import { waitForLockWaiters } from "../helpers/locks";
import { setRequestToken } from "../helpers/next-context";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", async () => (await import("../helpers/next-context")).headersMock);
vi.mock("next/navigation", async () => (await import("../helpers/next-context")).navigationMock);
vi.mock("next/cache", async () => (await import("../helpers/next-context")).cacheMock);

/**
 * M8 재고 운영: 구매 입고, 선입선출, 임박·만료·장기 분류, 안전재고 부족, 실사 조정, 패드 폐기 승인, 창고 이동.
 * 기본 시드(docs/plan.md 5절 시작 상태, 기준일 2026-12-01) 위에서 실제 PostgreSQL 로 확인한다.
 */
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T09:00:00+09:00");
const APPROVER_PIN = "8642";

type Ids = { items: Record<string, number>; warehouses: Record<string, number>; partners: Record<string, number> };

async function ids(): Promise<Ids> {
  const db = testDb();
  const items = Object.fromEntries((await db.select({ id: item.id, code: item.code }).from(item)).map((i) => [i.code, i.id]));
  const warehouses = Object.fromEntries((await db.select({ id: warehouse.id, code: warehouse.code }).from(warehouse)).map((w) => [w.code, w.id]));
  const partners = Object.fromEntries((await db.select({ id: partner.id, code: partner.code }).from(partner)).map((p) => [p.code, p.id]));
  return { items, warehouses, partners };
}

async function ledgerRows(lotId?: number) {
  const db = testDb();
  return lotId === undefined ? db.select().from(stockLedger).orderBy(asc(stockLedger.id)) : db.select().from(stockLedger).where(eq(stockLedger.lotId, lotId)).orderBy(asc(stockLedger.id));
}

async function balance(lotId: number, warehouseId?: number): Promise<string> {
  const result = await testDb().execute<{ total: string }>(
    warehouseId === undefined
      ? sql`select coalesce(sum(qty), 0)::numeric(14,3)::text as total from stock_ledger where lot_id = ${lotId}`
      : sql`select coalesce(sum(qty), 0)::numeric(14,3)::text as total from stock_ledger where lot_id = ${lotId} and warehouse_id = ${warehouseId}`,
  );
  return result.rows[0].total;
}

async function seedLot(code: string) {
  const [row] = await testDb().select({ id: lot.id, itemId: lot.itemId }).from(lot).innerJoin(item, eq(item.id, lot.itemId)).where(eq(item.code, code)).orderBy(asc(lot.id)).limit(1);
  return row;
}

/** 폐기를 승인할 수 있는 사람: 계정이 있는 부서장 + PIN */
async function createApprover(options: { role?: "manager" | "staff" | "ceo"; departmentFunction?: "logistics" | "production" | "admin" | "sales"; pin?: string | null } = {}) {
  const created = await createTestUser({ role: options.role ?? "manager", departmentFunction: options.departmentFunction ?? "logistics" });
  const pin = options.pin === undefined ? APPROVER_PIN : options.pin;
  if (pin !== null) await testDb().update(employee).set({ isFieldWorker: true, pinHash: await hashSecret(pin) }).where(eq(employee.id, created.employeeId!));
  return { employeeId: created.employeeId!, userId: created.userId };
}

describe("M8 재고 운영", () => {
  let office: { id: number };
  let pad: { id: number; actingEmployeeId: number };
  let ref: Ids;

  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetAndSeed();
    office = { id: (await createTestUser({ role: "manager", departmentFunction: "logistics" })).userId };
    pad = { id: (await createTestUser({ role: "floor" })).userId, actingEmployeeId: (await createFieldWorker()).employeeId };
    ref = await ids();
  });

  const receive = (lines: Parameters<typeof receivePurchase>[1]["lines"], extra: Partial<Parameters<typeof receivePurchase>[1]> = {}) =>
    testDb().transaction((tx) => receivePurchase(tx, { actor: pad, partnerId: ref.partners["V001"], lines, canSetPrice: false, today: TODAY, now: NOW, ...extra }));

  // ───────────────────────── 구매 입고 ─────────────────────────

  it("구매 입고: purchase_receipt · LOT · 원장이 서로 맞고, 포장재는 날짜·공급처 LOT 없이도 LOT 이 자동으로 생긴다", async () => {
    const result = await receive([
      { itemId: ref.items["RM-001"], warehouseId: ref.warehouses["WH-C"], qty: "500", manufacturedOn: "2026-11-25", supplierLotNo: " SUP-7 ", unitPrice: "4000" },
      { itemId: ref.items["PK-001"], warehouseId: ref.warehouses["WH-A"], qty: "120.5" },
    ]);
    expect(result.receiptNo).toBe("RC-2612-0001");
    expect(result.lines).toHaveLength(2);

    const receipts = await testDb().select().from(purchaseReceipt).orderBy(asc(purchaseReceipt.id));
    expect(receipts).toHaveLength(2);
    for (const [index, line] of result.lines.entries()) {
      const receipt = receipts[index];
      const [lotRow] = await testDb().select().from(lot).where(eq(lot.id, line.lotId));
      const ledger = await ledgerRows(line.lotId);
      // 문서 ↔ LOT ↔ 원장: 같은 품목·창고·수량이고, 원장 줄의 원천 문서가 그 purchase_receipt 행이다
      expect(receipt).toMatchObject({ id: line.receiptId, receiptNo: "RC-2612-0001", partnerId: ref.partners["V001"], lotId: line.lotId, itemId: lotRow.itemId, receivedOn: TODAY, createdBy: pad.id, actingEmployeeId: pad.actingEmployeeId });
      expect(ledger).toHaveLength(1);
      expect(ledger[0]).toMatchObject({ moveType: "purchase_receipt", refTable: "purchase_receipt", refId: receipt.id, itemId: receipt.itemId, warehouseId: receipt.warehouseId, qty: receipt.qty, actorUserId: pad.id, actingEmployeeId: pad.actingEmployeeId });
      expect(lotRow).toMatchObject({ origin: "purchase", status: "released", lotNo: line.lotNo, labelBarcode: lotLabelValue(line.lotId) });
      expect(line.labelBarcode).toBe(lotRow.labelBarcode);
    }
    const [rawLot] = await testDb().select().from(lot).where(eq(lot.id, result.lines[0].lotId));
    // 소비기한은 제조일 + 품목 기준일수(원재료 A 90일)로 자동 제안된다. 공급처 LOT 은 문서와 LOT 양쪽에 남는다.
    expect(rawLot).toMatchObject({ lotNo: "RM-001-261125-01", manufacturedOn: "2026-11-25", expiresOn: "2027-02-23", supplierLotNo: "SUP-7" });
    expect(receipts[0]).toMatchObject({ qty: "500.000", supplierLotNo: "SUP-7" });
    // 금액 권한이 없는 입고(패드)의 단가는 버린다
    expect(receipts[0].unitPrice).toBeNull();
    expect(rawLot.unitCost).toBeNull();
    const [boxLot] = await testDb().select().from(lot).where(eq(lot.id, result.lines[1].lotId));
    // 제조일자가 없으면 LOT 번호의 날짜는 입고일이다. 같은 날 시드 LOT(-01)이 있어 -02 가 된다
    expect(boxLot).toMatchObject({ lotNo: "PK-001-261201-02", manufacturedOn: null, expiresOn: null, supplierLotNo: null });
    expect(receipts[1].qty).toBe("120.500");

    // 재고에 반영: 원재료 A 500 → 1,000
    expect((await getAvailableQty([ref.items["RM-001"], ref.items["PK-001"]], TODAY)).get(ref.items["RM-001"])).toBe("1000.000");
    const audits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "purchase_receipt"), eq(auditLog.action, "create")));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ userId: pad.id, actingEmployeeId: pad.actingEmployeeId, entityId: String(receipts[0].id) });
    expect(await getLastSupplierId()).toBe(ref.partners["V001"]);
  });

  it("구매 입고: 금액 권한자가 넣은 단가는 문서와 LOT 단가에 남고, 조회는 요청했을 때만 단가를 돌려준다", async () => {
    const result = await receive([{ itemId: ref.items["SM-001"], warehouseId: ref.warehouses["WH-A"], qty: "10", unitPrice: "1100.5" }], { actor: office, canSetPrice: true, note: " 긴급 " });
    const [receipt] = await testDb().select().from(purchaseReceipt);
    expect(receipt).toMatchObject({ unitPrice: "1100.50", note: "긴급", createdBy: office.id, actingEmployeeId: null });
    const [lotRow] = await testDb().select().from(lot).where(eq(lot.id, result.lines[0].lotId));
    expect(lotRow.unitCost).toBe("1100.50");
    expect((await listPurchaseReceipts({}, { includeCost: true }))[0]).toMatchObject({ receiptNo: "RC-2612-0001", unitPrice: "1100.50", lotNo: lotRow.lotNo, partnerName: "[샘플] 공급처 C" });
    expect((await listPurchaseReceipts())[0].unitPrice).toBeNull();
  });

  it("구매 입고 멱등: 같은 요청 번호가 다시 와도 문서·LOT·원장은 한 번만 생긴다", async () => {
    const requestId = newPadRequestId();
    const before = (await ledgerRows()).length;
    const lotsBefore = (await testDb().select({ id: lot.id }).from(lot)).length;
    const send = () =>
      testDb().transaction((tx) =>
        withPadRequest(tx, requestId, "floor.receive", () =>
          receivePurchase(tx, { actor: pad, partnerId: ref.partners["V001"], lines: [{ itemId: ref.items["SF-001"], warehouseId: ref.warehouses["WH-C"], qty: "7", manufacturedOn: TODAY }], canSetPrice: false, today: TODAY, now: NOW }),
        ),
      );
    const first = await send();
    const second = await send();
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.result).toEqual(first.result);
    expect(await testDb().select().from(purchaseReceipt)).toHaveLength(1);
    expect((await ledgerRows()).length).toBe(before + 1);
    expect((await testDb().select({ id: lot.id }).from(lot)).length).toBe(lotsBefore + 1);
    expect(await balance(first.result.lines[0].lotId)).toBe("7.000");

    // 두 커넥션이 같은 번호를 동시에 보내도 한 번만 처리된다
    const concurrentId = newPadRequestId();
    const both = await Promise.all(
      [1, 2].map(() =>
        testDb().transaction((tx) =>
          withPadRequest(tx, concurrentId, "floor.receive", () =>
            receivePurchase(tx, { actor: pad, partnerId: ref.partners["V001"], lines: [{ itemId: ref.items["SF-001"], warehouseId: ref.warehouses["WH-C"], qty: "3", manufacturedOn: TODAY }], canSetPrice: false, today: TODAY, now: NOW }),
          ),
        ),
      ),
    );
    expect(both.map((b) => b.replayed).sort()).toEqual([false, true]);
    expect(await testDb().select().from(purchaseReceipt)).toHaveLength(2);
    expect((await ledgerRows()).length).toBe(before + 2);
  });

  it("구매 입고 거부: 매입처가 아닌 거래처·사용 중지·미래 제조일·수량 0 은 아무것도 쓰지 않는다", async () => {
    const before = (await ledgerRows()).length;
    const line = { itemId: ref.items["RM-001"], warehouseId: ref.warehouses["WH-C"], qty: "5" };
    await expect(receive([line], { partnerId: ref.partners["C001"] })).rejects.toThrow("매입처로 등록된 거래처가 아닙니다");
    await testDb().update(partner).set({ isActive: false }).where(eq(partner.id, ref.partners["V001"]));
    await expect(receive([line])).rejects.toThrow("사용 중지된 거래처");
    await testDb().update(partner).set({ isActive: true }).where(eq(partner.id, ref.partners["V001"]));
    await expect(receive([{ ...line, manufacturedOn: "2026-12-02" }])).rejects.toThrow("제조일자는 오늘보다 늦을 수 없습니다");
    await expect(receive([{ ...line, qty: "0" }])).rejects.toThrow(UserError);
    await expect(receive([{ ...line, manufacturedOn: "2026-11-30", expiresOn: "2026-11-01" }])).rejects.toThrow("소비기한은 제조일자보다 빠를 수 없습니다");
    await expect(receive([])).rejects.toThrow("입고할 줄이 없습니다");
    expect(await testDb().select().from(purchaseReceipt)).toHaveLength(0);
    expect((await ledgerRows()).length).toBe(before);
    // 실패한 시도는 문서번호도 쓰지 않는다
    expect((await receive([line])).receiptNo).toBe("RC-2612-0001");
  });

  // ───────────────────────── 선입선출 ─────────────────────────

  it("선입선출은 소비기한 → 제조일자 순이다(입고로 만든 뒤집힌 LOT 쌍)", async () => {
    const itemId = ref.items["SF-001"];
    const wh = ref.warehouses["WH-C"];
    // A: 먼저 만들었지만 기한이 늦다 / B: 나중에 만들었지만 기한이 이르다 / C: A 와 기한이 같고 더 먼저 만들었다
    const { lines } = await receive([
      { itemId, warehouseId: wh, qty: "10", manufacturedOn: "2026-11-20", expiresOn: "2026-12-30" },
      { itemId, warehouseId: wh, qty: "10", manufacturedOn: "2026-11-25", expiresOn: "2026-12-10" },
      { itemId, warehouseId: wh, qty: "10", manufacturedOn: "2026-11-10", expiresOn: "2026-12-30" },
    ]);
    const [a, b, c] = lines.map((l) => l.lotId);
    expect((await listFefoCandidates(itemId, TODAY)).map((x) => x.lotId)).toEqual([b, c, a]);
    expect((await allocateFefo(itemId, "15", TODAY)).picks).toEqual([
      { lotId: b, lotNo: lines[1].lotNo, warehouseId: wh, qty: "10.000" },
      { lotId: c, lotNo: lines[2].lotNo, warehouseId: wh, qty: "5.000" },
    ]);
    // 패드에서 품목 바코드를 찍었을 때의 LOT 목록도 같은 순서다
    expect((await listItemLots(itemId, TODAY))!.lots.map((l) => l.lotId)).toEqual([b, c, a]);
    // B 의 기한이 지나면(12-11) 후보에서 빠진다. 당일(12-10)까지는 먼저 나간다.
    expect((await listFefoCandidates(itemId, "2026-12-10")).map((x) => x.lotId)).toEqual([b, c, a]);
    expect((await listFefoCandidates(itemId, "2026-12-11")).map((x) => x.lotId)).toEqual([c, a]);
  });

  // ───────────────────────── 임박·만료·장기 ─────────────────────────

  it("주입 시계 기준 분류: 임박 → 만료(폐기 예정) → 장기재고, 기준 일수는 설정에서 읽는다", async () => {
    const itemId = ref.items["SF-001"];
    const wh = ref.warehouses["WH-C"];
    const { lines } = await receive([
      { itemId, warehouseId: wh, qty: "4", manufacturedOn: "2026-11-30", expiresOn: "2026-12-20" },
      { itemId, warehouseId: wh, qty: "6", manufacturedOn: "2026-11-30", expiresOn: "2027-06-30" },
    ]);
    const [soon, far] = lines.map((l) => l.lotId);
    const mine = <T extends { lotId: number }>(rows: T[]) => rows.filter((r) => r.lotId === soon || r.lotId === far);

    // 오늘(12-01): 19일 남은 LOT 은 임박(기준 30일), 폐기 예정·장기재고는 아니다
    let asOf = await today();
    expect(asOf).toBe(TODAY);
    expect(mine(await listExpiryAlerts(asOf, 30)).map((r) => [r.lotId, r.daysToExpiry, r.expired])).toEqual([[soon, 19, false]]);
    expect(mine(await listScrapDue(asOf))).toEqual([]);
    expect(mine(await listLongTermStock(asOf, 90))).toEqual([]);

    // 시계를 소비기한 당일로: 아직 쓸 수 있다(임박 0일). 다음 날 0시 30분: 만료 → 폐기 예정, 가용재고에서 빠진다
    setTestClock("2026-12-20T23:50:00+09:00");
    asOf = await today();
    expect(mine(await listExpiryAlerts(asOf, 30)).map((r) => [r.lotId, r.daysToExpiry, r.expired])).toEqual([[soon, 0, false]]);
    expect(mine(await listScrapDue(asOf))).toEqual([]);
    expect((await getAvailableQty([itemId], asOf)).get(itemId)).toBe("10.000");
    setTestClock("2026-12-21T00:30:00+09:00");
    asOf = await today();
    expect(asOf).toBe("2026-12-21");
    expect(mine(await listScrapDue(asOf)).map((r) => [r.lotId, r.cause, r.state, r.daysOverdue])).toEqual([[soon, "expired", "expired", 1]]);
    expect((await getAvailableQty([itemId], asOf)).get(itemId)).toBe("6.000");

    // 부적합 LOT 은 기한이 남아 있어도 폐기 예정이다. 다 폐기하면 목록에서 빠진다
    await testDb().transaction((tx) => changeLotStatus(tx, { actor: office, lotId: far, status: "rejected", reason: "이물", now: NOW }));
    expect(mine(await listScrapDue(asOf)).map((r) => [r.lotId, r.cause])).toEqual([[soon, "expired"], [far, "rejected"]]);
    await testDb().transaction((tx) => scrapStock(tx, { actor: office, lotId: soon, warehouseId: wh, qty: "4", reason: "소비기한 경과", now: NOW }));
    expect(mine(await listScrapDue(asOf)).map((r) => r.lotId)).toEqual([far]);

    // 장기재고: 입고(12-01) 뒤 89일째에는 아니고 90일째부터. 기준 일수를 10일로 줄이면 12-11 부터 나온다
    setTestClock(`${addDays(TODAY, 89)}T09:00:00+09:00`);
    expect(mine(await listLongTermStock(await today(), 90))).toEqual([]);
    setTestClock(`${addDays(TODAY, 90)}T09:00:00+09:00`);
    expect(mine(await listLongTermStock(await today(), 90)).map((r) => [r.lotId, r.daysSinceFirstIn])).toEqual([[far, 90]]);

    await testDb().transaction((tx) => saveInventorySettings(tx, { actor: office, expiryWarningDays: 7, longTermDays: 10 }));
    setTestClock("2026-12-11T09:00:00+09:00");
    const alerts = await getStockAlerts(await today());
    expect(alerts.settings).toEqual({ expiryWarningDays: 7, longTermDays: 10 });
    expect(mine(alerts.longTerm).map((r) => r.lotId)).toEqual([far]);
    expect(mine(alerts.scrapDue).map((r) => r.lotId)).toEqual([far]);
    // 기준 7일: 제품 2 의 +20일 LOT(12-21)은 12-11 에 임박이 아니다
    expect(alerts.expiry.filter((r) => !r.expired)).toEqual([]);
    const [settingAudit] = await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "app_setting"));
    expect(settingAudit).toMatchObject({ action: "update", userId: office.id, before: { expiryWarningDays: 30, longTermDays: 90 }, after: { expiryWarningDays: 7, longTermDays: 10 } });
    await expect(testDb().transaction((tx) => saveInventorySettings(tx, { actor: office, expiryWarningDays: 0, longTermDays: 10 }))).rejects.toThrow(UserError);
  });

  // ───────────────────────── 안전재고 ─────────────────────────

  it("안전재고 미만 목록은 가용재고 기준이다: 보류·만료 LOT 은 재고가 있어도 세지 않는다", async () => {
    const itemId = ref.items["RM-001"]; // 안전재고 100, 시드 500kg(LOT 1개)
    const wh = ref.warehouses["WH-C"];
    const seeded = await seedLot("RM-001");
    expect(await listBelowSafetyStock(TODAY)).toEqual([]);

    // 500kg 전체를 보류하면 현재고는 500 이지만 가용은 0 → 부족 100
    await testDb().transaction((tx) => changeLotStatus(tx, { actor: office, lotId: seeded.id, status: "hold", reason: "검사 대기", now: NOW }));
    expect(await listBelowSafetyStock(TODAY)).toEqual([
      { itemId, code: "RM-001", name: "[샘플] 원재료 A", unit: "kg", safetyStock: "100.000", available: "0.000", total: "500.000", shortage: "100.000" },
    ]);

    // 곧 만료될 150kg 을 입고: 기한 안에는 가용 150 으로 부족이 풀리고, 기한이 지나면(12-06) 다시 부족
    await receive([{ itemId, warehouseId: wh, qty: "150", manufacturedOn: "2026-11-01", expiresOn: "2026-12-05" }]);
    expect(await listBelowSafetyStock("2026-12-05")).toEqual([]);
    expect((await listBelowSafetyStock("2026-12-06")).map((r) => [r.code, r.available, r.total, r.shortage])).toEqual([["RM-001", "0.000", "650.000", "100.000"]]);

    // 가용 60 이면 부족 40. 현황판 요약(원부자재)도 같은 기준이다
    await receive([{ itemId, warehouseId: wh, qty: "60", manufacturedOn: "2026-11-30" }]);
    expect((await listBelowSafetyStock("2026-12-06")).map((r) => [r.available, r.shortage])).toEqual([["60.000", "40.000"]]);
    const summary = await getStockSummary("2026-12-06");
    expect(summary.materials).toMatchObject({ itemCount: 3, inStockCount: 3, shortageCount: 1 });
    expect(summary.materials.topShortages).toEqual([{ itemId, code: "RM-001", name: "[샘플] 원재료 A", unit: "kg", available: "60.000", safetyStock: "100.000", shortage: "40.000" }]);
    expect(summary.products).toMatchObject({ itemCount: 3, inStockCount: 2, shortageCount: 0, topShortages: [] });
    // 보류를 풀면 부족이 없어진다
    await testDb().transaction((tx) => changeLotStatus(tx, { actor: office, lotId: seeded.id, status: "released", reason: "검사 통과", now: NOW }));
    expect(await listBelowSafetyStock("2026-12-06")).toEqual([]);
  });

  // ───────────────────────── 실사 조정 ─────────────────────────

  it("실사 조정은 저장 순간의 시스템 수량과 비교한다: 화면을 연 뒤 다른 출고가 끼어들어도 과다 조정하지 않는다", async () => {
    const wh = ref.warehouses["WH-C"];
    const raw = await seedLot("RM-001");
    // 화면을 열었을 때의 시스템 수량은 500
    const shown = (await listStocktakeRows({ warehouseId: wh }, TODAY)).find((r) => r.lotId === raw.id)!;
    expect(shown).toMatchObject({ qty: "500.000", itemCode: "RM-001", warehouseId: wh });

    // 세기 전에 다른 사람이 10kg 을 내보냈다(시스템 490). 세어 보니 490 → 조정할 것이 없다(옛 500 과 비교했다면 −10 이 한 번 더 들어간다)
    await testDb().transaction((tx) => scrapStock(tx, { actor: office, lotId: raw.id, warehouseId: wh, qty: "10", reason: "출고 대신", now: NOW }));
    const before = (await ledgerRows()).length;
    const none = await testDb().transaction((tx) => applyStocktake(tx, { actor: office, lines: [{ lotId: raw.id, warehouseId: wh, countedQty: "490" }], reason: "정기 실사", now: NOW }));
    expect(none).toEqual({ adjusted: [], unchanged: 1 });
    expect((await ledgerRows()).length).toBe(before);
    expect(await balance(raw.id)).toBe("490.000");

    // 여러 줄: 차이가 있는 줄만 조정 줄이 생긴다(−5, +2.5). 같은 줄은 건너뛴다
    const sub = await seedLot("SM-001");
    const box = await seedLot("PK-001");
    const result = await testDb().transaction((tx) =>
      applyStocktake(tx, {
        actor: office,
        lines: [
          { lotId: raw.id, warehouseId: wh, countedQty: "485" },
          { lotId: sub.id, warehouseId: ref.warehouses["WH-A"], countedQty: "202.5" },
          { lotId: box.id, warehouseId: ref.warehouses["WH-A"], countedQty: "1000" },
        ],
        reason: "정기 실사",
        now: NOW,
      }),
    );
    expect(result.unchanged).toBe(1);
    expect(result.adjusted.map((a) => [a.lotId, a.systemQty, a.countedQty, a.delta])).toEqual([
      [raw.id, "490.000", "485.000", "-5.000"],
      [sub.id, "200.000", "202.500", "2.500"],
    ]);
    const written = (await ledgerRows()).slice(before);
    expect(written.map((r) => [r.lotId, r.moveType, r.qty, r.reason, r.refTable])).toEqual([
      [raw.id, "adjust", "-5.000", "정기 실사", null],
      [sub.id, "adjust", "2.500", "정기 실사", null],
    ]);
    expect([await balance(raw.id), await balance(sub.id), await balance(box.id)]).toEqual(["485.000", "202.500", "1000.000"]);
    const [audit] = await testDb().select().from(auditLog).where(eq(auditLog.action, "stocktake"));
    expect(audit).toMatchObject({ userId: office.id, reason: "정기 실사" });

    // 입력 오류: 사유 없음, 음수, 같은 줄 두 번, 없는 LOT
    const run = (lines: { lotId: number; warehouseId: number; countedQty: string }[], reason = "실사") => testDb().transaction((tx) => applyStocktake(tx, { actor: office, lines, reason, now: NOW }));
    await expect(run([{ lotId: raw.id, warehouseId: wh, countedQty: "1" }], " ")).rejects.toThrow("사유를 입력해 주세요");
    await expect(run([{ lotId: raw.id, warehouseId: wh, countedQty: "-1" }])).rejects.toThrow("0 이상");
    await expect(run([{ lotId: raw.id, warehouseId: wh, countedQty: "1" }, { lotId: raw.id, warehouseId: wh, countedQty: "2" }])).rejects.toThrow("두 번");
    await expect(run([{ lotId: 999999, warehouseId: wh, countedQty: "1" }])).rejects.toThrow("LOT 을 찾을 수 없습니다");
    expect(await balance(raw.id)).toBe("485.000");
  });

  it("실사 조정이 품목 잠금을 기다리는 사이 커밋된 출고도 반영해 차이를 계산한다(실제 커넥션 경합)", async () => {
    const wh = ref.warehouses["WH-C"];
    const raw = await seedLot("RM-001");
    // 다른 커넥션이 품목을 잠그고 30kg 을 내보내는 중이다(아직 커밋 전)
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const holding = new Promise<void>((resolve) => (started = resolve));
    const issue = testDb().transaction(async (tx) => {
      await scrapStock(tx, { actor: office, lotId: raw.id, warehouseId: wh, qty: "30", reason: "끼어든 출고", now: NOW });
      started();
      await gate;
    });
    await holding;
    // 실사 저장이 시작된다: 세어 본 수량은 출고가 끝난 뒤의 실제 수량 470
    const stocktake = testDb().transaction((tx) => applyStocktake(tx, { actor: office, lines: [{ lotId: raw.id, warehouseId: wh, countedQty: "470" }], reason: "실사", now: NOW }));
    await waitForLockWaiters(1);
    release();
    await issue;
    // 잠금을 얻은 뒤 다시 읽은 시스템 수량이 470 이므로 조정이 없다(500 기준이었다면 −30 을 한 번 더 썼다)
    expect(await stocktake).toEqual({ adjusted: [], unchanged: 1 });
    expect(await balance(raw.id)).toBe("470.000");
  });

  // ───────────────────────── 패드 폐기(승인자 PIN) ─────────────────────────

  it("패드 폐기: 승인자 PIN 이 맞아야 폐기되고, 승인자·사유가 감사 로그에 action=override 로 남는다", async () => {
    const wh = ref.warehouses["WH-A"];
    const box = await seedLot("PK-001");
    const approver = await createApprover();
    const requestId = newPadRequestId();
    const scrap = (extra: Partial<Parameters<typeof scrapOnPad>[1]> = {}) =>
      testDb().transaction((tx) =>
        scrapOnPad(tx, { actor: pad, requestId, approverEmployeeId: approver.employeeId, approverPin: APPROVER_PIN, lotId: box.id, warehouseId: wh, qty: "12", reason: "파손", now: NOW, systemNow: new Date(), ...extra }),
      );

    // 틀린 PIN: 폐기하지 않고 실패 횟수만 남는다(던지지 않으므로 커밋된다). 요청 번호는 아직 쓰이지 않았다
    const wrong = await scrap({ approverPin: "0000" });
    expect(wrong).toEqual({ ok: false, pin: { ok: false, reason: "invalid", remainingAttempts: 4 } });
    expect(await balance(box.id)).toBe("1000.000");
    expect((await testDb().select().from(employee).where(eq(employee.id, approver.employeeId)))[0].pinFailedCount).toBe(1);
    expect(await testDb().select().from(padRequest).where(eq(padRequest.requestId, requestId))).toHaveLength(0);
    expect(await testDb().select().from(auditLog).where(eq(auditLog.action, "override"))).toHaveLength(0);

    // 맞는 PIN: 같은 요청 번호로 다시 보내면 폐기된다
    const ok = await scrap();
    expect(ok).toMatchObject({ ok: true, replayed: false });
    if (!ok.ok) throw new Error("폐기가 승인돼야 합니다");
    expect(await balance(box.id)).toBe("988.000");
    const [ledger] = (await ledgerRows(box.id)).slice(-1);
    expect(ledger).toMatchObject({ id: ok.ledgerId, moveType: "scrap", qty: "-12.000", reason: "파손", actorUserId: pad.id, actingEmployeeId: pad.actingEmployeeId, refTable: null });
    const overrides = await testDb().select().from(auditLog).where(eq(auditLog.action, "override"));
    expect(overrides).toHaveLength(1);
    expect(overrides[0]).toMatchObject({
      userId: pad.id,
      actingEmployeeId: pad.actingEmployeeId,
      entityTable: "stock_ledger",
      entityId: String(ok.ledgerId),
      reason: "파손",
      after: { kind: "scrap_approval", approverEmployeeId: approver.employeeId, approverUserId: approver.userId, lotId: box.id, warehouseId: wh, qty: "12" },
    });
    expect((await testDb().select().from(employee).where(eq(employee.id, approver.employeeId)))[0].pinFailedCount).toBe(0);

    // 재전송: 다시 폐기하지 않고 처음 결과를 돌려준다. override 기록도 1건 그대로다
    const again = await scrap();
    expect(again).toMatchObject({ ok: true, replayed: true, ledgerId: ok.ledgerId });
    expect(await balance(box.id)).toBe("988.000");
    expect(await testDb().select().from(auditLog).where(eq(auditLog.action, "override"))).toHaveLength(1);
  });

  it("패드 폐기: 등록하는 작업자 본인은 승인자가 될 수 없다(PIN 을 보기 전에 거부, 실패 횟수 그대로). 승인자 목록에서도 빠진다", async () => {
    const wh = ref.warehouses["WH-A"];
    const box = await seedLot("PK-001");
    // 부서장이 현장 작업자로 지정돼 PIN 으로 패드에 들어온 상황: 작업자 = 승인 권한자
    const head = await createApprover();
    const other = await createApprover({ departmentFunction: "production" });
    const self = { id: pad.id, actingEmployeeId: head.employeeId };
    const scrap = (approverEmployeeId: number, approverPin: string) =>
      testDb().transaction((tx) =>
        scrapOnPad(tx, { actor: self, requestId: newPadRequestId(), approverEmployeeId, approverPin, lotId: box.id, warehouseId: wh, qty: "3", reason: "파손", now: NOW, systemNow: new Date() }),
      );

    await expect(scrap(head.employeeId, APPROVER_PIN)).rejects.toThrow("본인이 등록한 폐기는 다른 승인자가 확인해야 합니다");
    // 틀린 PIN 으로 시도해도 PIN 검증 전에 막히므로 실패 횟수가 오르지 않는다.
    await expect(scrap(head.employeeId, "0000")).rejects.toThrow("본인이 등록한 폐기는 다른 승인자가 확인해야 합니다");
    expect((await testDb().select().from(employee).where(eq(employee.id, head.employeeId)))[0].pinFailedCount).toBe(0);
    expect(await balance(box.id)).toBe("1000.000");
    expect(await testDb().select().from(auditLog).where(eq(auditLog.action, "override"))).toHaveLength(0);

    // 다른 승인자의 PIN 으로는 된다.
    expect(await scrap(other.employeeId, APPROVER_PIN)).toMatchObject({ ok: true, replayed: false });
    expect(await balance(box.id)).toBe("997.000");

    // 승인자 타일: 현재 작업자는 빠진다.
    const all = (await listApprovers(testDb(), "inventory.scrap.approve")).map((a) => a.id);
    expect(all).toEqual(expect.arrayContaining([head.employeeId, other.employeeId]));
    const offered = (await listApprovers(testDb(), "inventory.scrap.approve", { excludeEmployeeId: head.employeeId })).map((a) => a.id);
    expect(offered).toContain(other.employeeId);
    expect(offered).not.toContain(head.employeeId);
  });

  it("패드 폐기: 승인 권한이 없는 사람의 PIN 으로는 폐기되지 않고, PIN 5회 실패는 승인자를 잠근다", async () => {
    const wh = ref.warehouses["WH-A"];
    const box = await seedLot("PK-001");
    const base = { actor: pad, lotId: box.id, warehouseId: wh, qty: "5", reason: "파손", now: NOW };
    const scrap = (approverEmployeeId: number, approverPin: string, systemNow = new Date("2026-12-01T10:00:00+09:00")) =>
      testDb().transaction((tx) => scrapOnPad(tx, { ...base, requestId: newPadRequestId(), approverEmployeeId, approverPin, systemNow }));

    // 등록하는 작업자 본인은 PIN 을 보기 전에 거부된다(두 사람 확인).
    await expect(scrap(pad.actingEmployeeId, TEST_PIN)).rejects.toThrow("본인이 등록한 폐기는 다른 승인자가 확인해야 합니다");
    // 다른 현장 작업자(계정 없음), 물류 직원(부서장 아님), 영업 부서장(재고 부서 아님)은 PIN 이 맞아도 승인할 수 없다
    const otherWorker = await createFieldWorker();
    expect(await scrap(otherWorker.employeeId, TEST_PIN)).toEqual({ ok: false, pin: { ok: false, reason: "not_allowed" } });
    const staff = await createApprover({ role: "staff", departmentFunction: "logistics" });
    expect(await scrap(staff.employeeId, APPROVER_PIN)).toEqual({ ok: false, pin: { ok: false, reason: "not_allowed" } });
    const salesHead = await createApprover({ role: "manager", departmentFunction: "sales" });
    expect(await scrap(salesHead.employeeId, APPROVER_PIN)).toEqual({ ok: false, pin: { ok: false, reason: "not_allowed" } });
    // PIN 이 없는 부서장, 없는 직원
    const noPin = await createApprover({ pin: null });
    expect(await scrap(noPin.employeeId, APPROVER_PIN)).toEqual({ ok: false, pin: { ok: false, reason: "invalid", remainingAttempts: null } });
    expect(await scrap(999999, APPROVER_PIN)).toEqual({ ok: false, pin: { ok: false, reason: "invalid", remainingAttempts: null } });
    expect(await balance(box.id)).toBe("1000.000");

    // 승인자 타일에는 승인할 수 있는 사람만 나온다
    const production = await createApprover({ departmentFunction: "production" });
    const admin = await createApprover({ departmentFunction: "admin" });
    expect((await listApprovers(testDb(), "inventory.scrap.approve")).map((a) => a.id).sort((x, y) => x - y)).toEqual([production.employeeId, admin.employeeId]);

    // 5번 틀리면 5분 잠긴다. 잠긴 동안에는 맞는 PIN 도 거부되고, 풀리면 승인된다
    const at = new Date("2026-12-01T10:00:00+09:00");
    for (const remaining of [4, 3, 2, 1]) {
      expect(await scrap(production.employeeId, "0000", at)).toEqual({ ok: false, pin: { ok: false, reason: "invalid", remainingAttempts: remaining } });
    }
    const locked = await scrap(production.employeeId, "0000", at);
    expect(locked).toMatchObject({ ok: false, pin: { reason: "locked" } });
    expect(await scrap(production.employeeId, APPROVER_PIN, new Date(at.getTime() + 4 * 60_000))).toMatchObject({ ok: false, pin: { reason: "locked" } });
    expect(await balance(box.id)).toBe("1000.000");
    expect(await testDb().select().from(auditLog).where(eq(auditLog.action, "pin_lock"))).toHaveLength(1);
    expect(await scrap(production.employeeId, APPROVER_PIN, new Date(at.getTime() + 5 * 60_000 + 1000))).toMatchObject({ ok: true, approverName: expect.any(String) });
    expect(await balance(box.id)).toBe("995.000");

    // PIN 은 맞았는데 재고가 부족하면 전체가 되돌려진다(override 기록도 없다)
    const overridesBefore = (await testDb().select().from(auditLog).where(eq(auditLog.action, "override"))).length;
    await expect(testDb().transaction((tx) => scrapOnPad(tx, { ...base, qty: "5000", requestId: newPadRequestId(), approverEmployeeId: admin.employeeId, approverPin: APPROVER_PIN, systemNow: at }))).rejects.toThrow("재고가 부족합니다");
    expect((await testDb().select().from(auditLog).where(eq(auditLog.action, "override"))).length).toBe(overridesBefore);
    expect(await balance(box.id)).toBe("995.000");
  });

  it("승인자 준비 절차: 부서장을 기준정보에서 현장 작업자로 지정하고 PIN 을 설정하면(실제 org service) 패드 폐기를 승인할 수 있다", async () => {
    const admin = await createTestUser({ role: "manager", departmentFunction: "admin", isAdmin: true });
    // 기본 시드의 물류 부서장(S3001): 처음에는 PIN 이 없어 승인자 목록에 없다
    const [head] = await testDb().select({ employee, userId: appUser.id }).from(appUser).innerJoin(employee, eq(employee.id, appUser.employeeId)).where(eq(appUser.loginId, "S3001"));
    expect(head.employee.pinHash).toBeNull();
    expect((await listApprovers(testDb(), "inventory.scrap.approve")).map((a) => a.id)).not.toContain(head.employee.id);
    // PIN 은 현장 작업자로 지정된 직원만 가질 수 있다
    await expect(testDb().transaction((tx) => setEmployeePin(tx, { actor: { id: admin.userId }, employeeId: head.employee.id, pin: APPROVER_PIN, now: NOW }))).rejects.toThrow("현장 작업자로 지정된 직원만");

    // /master 의 직원 수정(현장 작업자 체크) → PIN 설정
    const e = head.employee;
    const input = employeeSchema.parse({
      id: String(e.id),
      employeeNo: e.employeeNo,
      name: e.name,
      departmentId: e.departmentId === null ? "" : String(e.departmentId),
      jobTitle: e.jobTitle ?? "",
      status: e.status,
      hiredOn: e.hiredOn ?? "",
      phone: e.phone ?? "",
      email: e.email ?? "",
      isFieldWorker: "on",
      note: e.note ?? "",
    });
    await testDb().transaction((tx) => saveEmployee(tx, { actor: { id: admin.userId }, input, now: NOW }));
    await testDb().transaction((tx) => setEmployeePin(tx, { actor: { id: admin.userId }, employeeId: e.id, pin: APPROVER_PIN, now: NOW }));
    expect(await listApprovers(testDb(), "inventory.scrap.approve")).toEqual([{ id: e.id, name: e.name }]);
    // 부작용(문서에 적어 둔 것): 현장 작업자로 지정했으므로 패드의 작업자 선택 타일에도 나온다
    expect((await listFloorWorkers(testDb())).map((w) => w.id)).toContain(e.id);

    const box = await seedLot("PK-001");
    const result = await testDb().transaction((tx) =>
      scrapOnPad(tx, { actor: pad, requestId: newPadRequestId(), approverEmployeeId: e.id, approverPin: APPROVER_PIN, lotId: box.id, warehouseId: ref.warehouses["WH-A"], qty: "1", reason: "파손", now: NOW, systemNow: new Date() }),
    );
    expect(result).toMatchObject({ ok: true, replayed: false, approverName: e.name });
    expect(await balance(box.id)).toBe("999.000");
    const [override] = await testDb().select().from(auditLog).where(eq(auditLog.action, "override"));
    expect(override).toMatchObject({ actingEmployeeId: pad.actingEmployeeId, after: { approverEmployeeId: e.id, approverUserId: head.userId } });
  });

  // ───────────────────────── 창고 이동 ─────────────────────────

  it("창고 이동은 − / + 가 함께 기록되거나 함께 기록되지 않는다", async () => {
    const from = ref.warehouses["WH-C"];
    const to = ref.warehouses["WH-F"];
    const raw = await seedLot("RM-001");
    const before = (await ledgerRows()).length;
    const move = (qty: string, toWarehouseId = to) => testDb().transaction((tx) => transferStock(tx, { actor: pad, lotId: raw.id, fromWarehouseId: from, toWarehouseId, qty, reason: "보관 위치 변경", now: NOW }));

    // 성공: 두 줄, 합계 0, LOT 전체 수량은 그대로
    const moved = await move("120");
    expect(moved.map((m) => [m.moveType, m.warehouseId, m.qty])).toEqual([["transfer_out", from, "-120.000"], ["transfer_in", to, "120.000"]]);
    expect([await balance(raw.id, from), await balance(raw.id, to), await balance(raw.id)]).toEqual(["380.000", "120.000", "500.000"]);
    expect((await ledgerRows()).length).toBe(before + 2);

    // 실패(재고 부족, 사용 중지된 받는 창고): 한 줄도 남지 않는다
    await expect(move("381")).rejects.toThrow("재고가 부족합니다");
    await testDb().update(warehouse).set({ isActive: false }).where(eq(warehouse.id, ref.warehouses["WH-A"]));
    await expect(move("1", ref.warehouses["WH-A"])).rejects.toThrow("사용 중지된 창고");
    // 이동 뒤 같은 트랜잭션의 다른 단계가 실패해도 − 만 남지 않는다
    await expect(
      testDb().transaction(async (tx) => {
        await transferStock(tx, { actor: pad, lotId: raw.id, fromWarehouseId: from, toWarehouseId: to, qty: "10", reason: "보관 위치 변경", now: NOW });
        throw new Error("뒤 단계 실패");
      }),
    ).rejects.toThrow("뒤 단계 실패");
    expect((await ledgerRows()).length).toBe(before + 2);
    expect([await balance(raw.id, from), await balance(raw.id, to)]).toEqual(["380.000", "120.000"]);

    // 패드 재전송: 같은 요청 번호의 이동은 한 번만 기록된다
    const requestId = newPadRequestId();
    const send = () => testDb().transaction((tx) => withPadRequest(tx, requestId, "floor.transfer", async () => (await transferStock(tx, { actor: pad, lotId: raw.id, fromWarehouseId: from, toWarehouseId: to, qty: "30", reason: "생산 준비", now: NOW })).map((m) => m.id)));
    expect((await send()).replayed).toBe(false);
    expect((await send()).replayed).toBe(true);
    expect([await balance(raw.id, from), await balance(raw.id, to), await balance(raw.id)]).toEqual(["350.000", "150.000", "500.000"]);
    expect((await ledgerRows()).length).toBe(before + 4);

    // 창고별 재고·LOT 상세가 같은 값을 보여 준다. 냉동 창고에 둔 냉장 품목은 "보관 조건 다름"으로 표시된다
    const detail = await getLotDetail(raw.id, TODAY);
    expect(detail).toMatchObject({ qty: "500.000", itemCode: "RM-001", state: "released" });
    expect(detail!.warehouses.map((w) => [w.warehouseId, w.qty]).sort()).toEqual([[from, "350.000"], [to, "150.000"]].sort());
    const frozen = (await getWarehouseStock(TODAY)).find((w) => w.warehouseId === to)!;
    expect(frozen.storageCondition).toBe("frozen");
    expect(frozen.items.find((i) => i.code === "RM-001")).toMatchObject({ qty: "150.000", available: "150.000", lotCount: 1, conditionMismatch: true });
    expect(frozen.items.find((i) => i.code === "FG-001")).toMatchObject({ qty: "120.000", lotCount: 2, conditionMismatch: false });
  });

  // ───────────────────────── 라벨 ─────────────────────────

  it("라벨 대상: 최근 만든 LOT 이 최신순으로 나오고 출처로 좁힐 수 있다", async () => {
    const later = new Date("2026-12-01T10:00:00+09:00");
    const { lines } = await receive([{ itemId: ref.items["RM-001"], warehouseId: ref.warehouses["WH-C"], qty: "1", manufacturedOn: "2026-11-30" }], { now: later });
    const recent = await listRecentLots();
    expect(recent[0]).toMatchObject({ lotId: lines[0].lotId, lotNo: "RM-001-261130-01", labelBarcode: lines[0].labelBarcode, itemName: "[샘플] 원재료 A", origin: "purchase", manufacturedOn: "2026-11-30", expiresOn: "2027-02-28" });
    expect((await listRecentLots({ origin: "purchase" })).map((l) => l.lotId)).toEqual([lines[0].lotId]);
    expect((await listRecentLots({ origin: "opening" })).every((l) => l.origin === "opening")).toBe(true);
    expect(await listRecentLots({ origin: "production" })).toEqual([]);
    // 고른 순서를 지키고, 없는 id 는 빠진다
    const first = await seedLot("FG-001");
    expect((await getLabelLots([lines[0].lotId, 999999, first.id, lines[0].lotId])).map((l) => l.lotId)).toEqual([lines[0].lotId, first.id]);
  });

  // ───────────────────────── 패드 액션(세션의 작업자) ─────────────────────────

  it("패드 액션: 입고는 세션의 작업자로 기록되고, 폐기는 승인자 PIN 이 틀리면 거부·맞으면 기록된다", async () => {
    const { floorReceiveAction, floorScrapAction, floorAdjustAction, floorTransferAction } = await import("@/modules/inventory/floor-actions");
    const terminal = await createTestUser({ role: "floor" });
    const worker = await createFieldWorker();
    const at = new Date();
    const { token } = await createSession(testDb(), { userId: terminal.userId, role: "floor", now: at });
    await testDb().update(session).set({ actingEmployeeId: worker.employeeId, actingStartedAt: at }).where(eq(session.tokenHash, hashToken(token)));
    setRequestToken(token);

    const form = (values: Record<string, string | number>) => {
      const data = new FormData();
      for (const [key, value] of Object.entries(values)) data.set(key, String(value));
      return data;
    };

    // 입고: 요청 본문에 작업자를 넣어도 무시되고 세션의 작업자가 남는다
    const requestId = newPadRequestId();
    const receiveForm = () => form({ requestId, partnerId: ref.partners["V001"], itemId: ref.items["SF-001"], warehouseId: ref.warehouses["WH-C"], qty: "8", manufacturedOn: TODAY, expiresOn: "", supplierLotNo: "", actingEmployeeId: 1 });
    const received = await floorReceiveAction(null, receiveForm());
    expect(received).toMatchObject({ ok: true, data: { replayed: false, receiptNo: "RC-2612-0001", lotNo: "SF-001-261201-01" } });
    if (!received.ok || !received.data) throw new Error("입고가 성공해야 합니다");
    expect(received.data.nextRequestId).not.toBe(requestId);
    const [receipt] = await testDb().select().from(purchaseReceipt);
    expect(receipt).toMatchObject({ createdBy: terminal.userId, actingEmployeeId: worker.employeeId, unitPrice: null });
    // 같은 폼이 다시 오면 다시 입고하지 않는다
    expect(await floorReceiveAction(null, receiveForm())).toMatchObject({ ok: true, data: { replayed: true, lotNo: "SF-001-261201-01" } });
    expect(await testDb().select().from(purchaseReceipt)).toHaveLength(1);

    const lotId = receipt.lotId!;
    // 이동 → 조정(실사 수량) → 폐기
    expect(await floorTransferAction(null, form({ requestId: newPadRequestId(), lotId, fromWarehouseId: ref.warehouses["WH-C"], toWarehouseId: ref.warehouses["WH-F"], qty: "3", reason: "보관 위치 변경" }))).toMatchObject({ ok: true });
    expect(await floorAdjustAction(null, form({ requestId: newPadRequestId(), lotId, warehouseId: ref.warehouses["WH-C"], countedQty: "4.5", reason: "실사 차이" }))).toMatchObject({ ok: true });
    expect([await balance(lotId, ref.warehouses["WH-C"]), await balance(lotId, ref.warehouses["WH-F"])]).toEqual(["4.500", "3.000"]);

    const approver = await createApprover({ departmentFunction: "production" });
    const scrapId = newPadRequestId();
    const scrapForm = (approverPin: string) => form({ requestId: scrapId, lotId, warehouseId: ref.warehouses["WH-F"], qty: "3", reason: "오염", approverEmployeeId: approver.employeeId, approverPin });
    const denied = await floorScrapAction(null, scrapForm("1111"));
    expect(denied).toMatchObject({ ok: false });
    expect(JSON.stringify(denied)).toContain("승인자 PIN 이 맞지 않습니다. 4번 더 틀리면");
    expect(await balance(lotId, ref.warehouses["WH-F"])).toBe("3.000");
    expect((await testDb().select().from(employee).where(eq(employee.id, approver.employeeId)))[0].pinFailedCount).toBe(1);
    const approved = await floorScrapAction(null, scrapForm(APPROVER_PIN));
    expect(approved).toMatchObject({ ok: true, data: { replayed: false } });
    expect(await balance(lotId, ref.warehouses["WH-F"])).toBe("0.000");
    const moves = await ledgerRows(lotId);
    expect(moves.map((m) => m.moveType)).toEqual(["purchase_receipt", "transfer_out", "transfer_in", "adjust", "scrap"]);
    expect(moves.every((m) => m.actorUserId === terminal.userId && m.actingEmployeeId === worker.employeeId)).toBe(true);
    const [override] = await testDb().select().from(auditLog).where(eq(auditLog.action, "override"));
    expect(override).toMatchObject({ userId: terminal.userId, actingEmployeeId: worker.employeeId, reason: "오염", after: { approverEmployeeId: approver.employeeId } });
    // 모든 패드 변경은 감사 로그에 남는다(원장 쓰기마다 postMovement 가 기록한다): 입고·이동·조정·폐기 4건 + 입고 문서 1건
    const ledgerAudits = await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "stock_ledger"), eq(auditLog.action, "create"), eq(auditLog.userId, terminal.userId))).orderBy(auditLog.id);
    expect(ledgerAudits).toHaveLength(4);
    expect(ledgerAudits.every((a) => a.actingEmployeeId === worker.employeeId)).toBe(true);
    expect(ledgerAudits.map((a) => a.reason)).toEqual([null, "보관 위치 변경", "실사 차이", "오염"]);
    expect(await testDb().select().from(auditLog).where(and(eq(auditLog.entityTable, "purchase_receipt"), eq(auditLog.userId, terminal.userId)))).toHaveLength(1);

    // 승인자 PIN 없이는 입력 검증에서 막힌다
    expect(await floorScrapAction(null, form({ requestId: newPadRequestId(), lotId, warehouseId: ref.warehouses["WH-C"], qty: "1", reason: "오염", approverEmployeeId: approver.employeeId, approverPin: "" }))).toMatchObject({ ok: false });
    expect(await balance(lotId, ref.warehouses["WH-C"])).toBe("4.500");
  });

  it("사무 액션: 구매 입고는 금액 권한자만 단가를 남기고, 실사 조정은 차이만 쓴다", async () => {
    const { registerPurchaseReceiptAction, stocktakeAction, saveInventorySettingsAction } = await import("@/modules/inventory/actions");
    const actAs = async (departmentFunction: "logistics" | "admin", role: "manager" | "staff" = "manager") => {
      const created = await createTestUser({ role, departmentFunction });
      const { token } = await createSession(testDb(), { userId: created.userId, role, now: new Date() });
      setRequestToken(token);
      return created;
    };
    const receiptForm = (requestId: string) => {
      const data = new FormData();
      data.set("requestId", requestId);
      data.set("partnerId", String(ref.partners["V001"]));
      data.set("note", "");
      data.set("lines", JSON.stringify([{ itemId: String(ref.items["SF-001"]), warehouseId: String(ref.warehouses["WH-C"]), qty: "20", manufacturedOn: "2026-11-30", expiresOn: "", supplierLotNo: "L-1", unitPrice: "2500" }]));
      return data;
    };

    await actAs("logistics", "staff");
    const firstId = newPadRequestId();
    expect(await registerPurchaseReceiptAction(null, receiptForm(firstId))).toMatchObject({ ok: true, message: expect.stringContaining("RC-2612-0001: 1건을 입고했습니다.") });
    expect(await registerPurchaseReceiptAction(null, receiptForm(firstId))).toMatchObject({ ok: true });
    let receipts = await testDb().select().from(purchaseReceipt).orderBy(asc(purchaseReceipt.id));
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ unitPrice: null, supplierLotNo: "L-1" });

    await actAs("admin");
    expect(await registerPurchaseReceiptAction(null, receiptForm(newPadRequestId()))).toMatchObject({ ok: true });
    receipts = await testDb().select().from(purchaseReceipt).orderBy(asc(purchaseReceipt.id));
    expect(receipts[1]).toMatchObject({ receiptNo: "RC-2612-0002", unitPrice: "2500.00" });

    // 틀린 줄은 몇 번째 줄인지 알려 주고 아무것도 쓰지 않는다
    const bad = receiptForm(newPadRequestId());
    bad.set("lines", JSON.stringify([{ itemId: "", warehouseId: "1", qty: "1" }]));
    const badResult = await registerPurchaseReceiptAction(null, bad);
    expect(JSON.stringify(badResult)).toContain("1번째 줄: 품목을 선택해 주세요.");
    expect(await testDb().select().from(purchaseReceipt)).toHaveLength(2);

    // 실사: 20 → 18.5 는 조정, 같은 수량은 조정 없음
    const lotId = receipts[1].lotId!;
    const stocktakeForm = (countedQty: string) => {
      const data = new FormData();
      data.set("reason", "월말 실사");
      data.set("lines", JSON.stringify([{ lotId: String(lotId), warehouseId: String(ref.warehouses["WH-C"]), countedQty }]));
      return data;
    };
    expect(await stocktakeAction(null, stocktakeForm("18.5"))).toMatchObject({ ok: true, message: "1건을 조정했습니다." });
    expect(await stocktakeAction(null, stocktakeForm("18.5"))).toMatchObject({ ok: true, message: "입력한 1건 모두 시스템 수량과 같아 조정하지 않았습니다." });
    expect(await balance(lotId)).toBe("18.500");

    const settings = new FormData();
    settings.set("expiryWarningDays", "14");
    settings.set("longTermDays", "60");
    expect(await saveInventorySettingsAction(null, settings)).toMatchObject({ ok: true });
    expect((await getStockAlerts(TODAY)).settings).toEqual({ expiryWarningDays: 14, longTermDays: 60 });
    settings.set("longTermDays", "0");
    expect(await saveInventorySettingsAction(null, settings)).toMatchObject({ ok: false });
    expect((await getStockAlerts(TODAY)).settings).toEqual({ expiryWarningDays: 14, longTermDays: 60 });
  });
});
