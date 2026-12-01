import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { item, lot, stockLedger, warehouse } from "@/db/schema";
import { setTestClock } from "@/lib/clock";
import { createSession } from "@/lib/auth-core";
import { createTestUser, resetAndSeed, testDb } from "../helpers/db";
import { setRequestToken } from "../helpers/next-context";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", async () => (await import("../helpers/next-context")).headersMock);
vi.mock("next/navigation", async () => (await import("../helpers/next-context")).navigationMock);
vi.mock("next/cache", async () => (await import("../helpers/next-context")).cacheMock);

type Role = "ceo" | "manager" | "staff" | "floor";
async function actAs(input: { role: Role; departmentFunction?: "sales" | "production" | "logistics" | "admin" }): Promise<void> {
  const created = await createTestUser(input);
  const { token } = await createSession(testDb(), { userId: created.userId, role: input.role, now: new Date() });
  setRequestToken(token);
}

/** 재고 Server Action: 기초재고의 단가는 금액 권한이 있을 때만 저장되고, 사무용 창고 이동은 현장 단말에 열리지 않는다. */
describe("재고 액션", () => {
  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetAndSeed();
  });

  async function openingForm(unitCost: string): Promise<FormData> {
    const db = testDb();
    const [sf] = await db.select({ id: item.id }).from(item).where(eq(item.code, "SF-001"));
    const [wh] = await db.select({ id: warehouse.id }).from(warehouse).where(eq(warehouse.code, "WH-C"));
    const form = new FormData();
    form.set("lines", JSON.stringify([{ itemId: String(sf.id), warehouseId: String(wh.id), qty: "7.5", manufacturedOn: "2026-11-30", expiresOn: "", unitCost }]));
    return form;
  }

  async function newestLot() {
    const rows = await testDb().select().from(lot).orderBy(lot.id);
    const row = rows[rows.length - 1];
    return row;
  }

  it("기초재고 등록: 금액 권한이 없는 부서장이 보낸 단가는 버리고, 권한이 있으면 저장한다", async () => {
    const { registerOpeningStockAction } = await import("@/modules/inventory/actions");
    const before = (await testDb().select().from(stockLedger)).length;

    await actAs(({ role: "manager", departmentFunction: "logistics" }));
    expect(await registerOpeningStockAction(null, await openingForm("1234"))).toMatchObject({ ok: true });
    const first = await newestLot();
    expect(first).toMatchObject({ lotNo: "SF-001-261130-01", unitCost: null, origin: "opening", status: "released" });

    await actAs(({ role: "manager", departmentFunction: "admin" }));
    expect(await registerOpeningStockAction(null, await openingForm("1234"))).toMatchObject({ ok: true });
    expect(await newestLot()).toMatchObject({ lotNo: "SF-001-261130-02", unitCost: "1234.00" });
    expect((await testDb().select().from(stockLedger)).length).toBe(before + 2);

    // 틀린 줄은 몇 번째 줄인지 알려 주고 아무것도 쓰지 않는다
    const bad = await openingForm("1");
    bad.set("lines", JSON.stringify([...JSON.parse(String(bad.get("lines"))), { itemId: "", warehouseId: "1", qty: "1" }]));
    const result = await registerOpeningStockAction(null, bad);
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain("2번째 줄: 품목을 선택해 주세요.");
    expect((await testDb().select().from(stockLedger)).length).toBe(before + 2);
  });

  it("기초재고 등록: 소비기한이 이미 지난 줄이 있으면 등록은 하되 가용재고에 들어가지 않는다고 알려 준다", async () => {
    const { registerOpeningStockAction } = await import("@/modules/inventory/actions");
    const db = testDb();
    const [sf] = await db.select({ id: item.id }).from(item).where(eq(item.code, "SF-001"));
    const [wh] = await db.select({ id: warehouse.id }).from(warehouse).where(eq(warehouse.code, "WH-C"));
    await db.update(item).set({ shelfLifeDays: 7 }).where(eq(item.id, sf.id));
    const line = (manufacturedOn: string, expiresOn = "") => ({ itemId: String(sf.id), warehouseId: String(wh.id), qty: "5", manufacturedOn, expiresOn, unitCost: "" });
    const submit = (lines: unknown[]) => {
      const form = new FormData();
      form.set("lines", JSON.stringify(lines));
      return registerOpeningStockAction(null, form);
    };
    await actAs({ role: "manager", departmentFunction: "logistics" });

    // 제조 11-20 + 7일 = 11-27: 오늘(12-01)에는 이미 지났다. 11-30 제조분과 기한을 직접 넣은 줄은 유효하다.
    expect(await submit([line("2026-11-20"), line("2026-11-30"), line("2026-11-20", "2026-12-01")])).toEqual({
      ok: true,
      message: "기초재고 3건을 등록했습니다. 이 중 1건은 소비기한이 이미 지나 가용재고에 들어가지 않습니다.",
    });
    const lots = (await db.select().from(lot).where(eq(lot.itemId, sf.id)).orderBy(lot.id)).slice(-3);
    expect(lots.map((l) => l.expiresOn)).toEqual(["2026-11-27", "2026-12-07", "2026-12-01"]);
    // 지난 줄이 없으면 덧붙이지 않는다.
    expect(await submit([line("2026-11-30")])).toEqual({ ok: true, message: "기초재고 1건을 등록했습니다." });
  });

  it("사무용 창고 이동은 현장 단말 계정에 거부된다(작업자를 확인한 상태여도)", async () => {
    const { transferStockAction } = await import("@/modules/inventory/actions");
    const db = testDb();
    const [target] = await db.select().from(lot).where(eq(lot.lotNo, "FG-001-261110-01"));
    const warehouses = Object.fromEntries((await db.select().from(warehouse)).map((w) => [w.code, w.id]));
    const form = new FormData();
    form.set("lotId", String(target.id));
    form.set("fromWarehouseId", String(warehouses["WH-F"]));
    form.set("toWarehouseId", String(warehouses["WH-C"]));
    form.set("qty", "5");
    form.set("reason", "테스트 이동");
    const before = (await db.select().from(stockLedger)).length;

    await actAs(({ role: "floor" }));
    expect(await transferStockAction(null, form)).toMatchObject({ ok: false });
    expect((await db.select().from(stockLedger)).length).toBe(before);

    await actAs(({ role: "staff", departmentFunction: "logistics" }));
    expect(await transferStockAction(null, form)).toMatchObject({ ok: true });
    expect((await db.select().from(stockLedger)).length).toBe(before + 2);
  });
});
