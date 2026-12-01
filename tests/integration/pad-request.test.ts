import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { item, padRequest, warehouse } from "@/db/schema";
import { newPadRequestId, withPadRequest } from "@/modules/inventory/pad-request";
import { receiveStock, scrapStock } from "@/modules/inventory/service";
import { createFieldWorker, createTestUser, resetData, testDb } from "../helpers/db";

/** 패드 요청 멱등: 같은 request_id 가 다시 오면 업무 처리를 다시 하지 않고 저장된 결과를 돌려준다. */
const NOW = new Date("2026-12-01T09:00:00+09:00");

describe("withPadRequest", () => {
  beforeEach(async () => {
    await resetData();
  });

  it("재전송이면 fn 을 다시 실행하지 않고 저장된 결과를 돌려준다", async () => {
    const db = testDb();
    const requestId = newPadRequestId();
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    let runs = 0;
    const fn = async () => ({ ledgerId: 11 + runs++, note: "첫 결과" });
    const first = await db.transaction((tx) => withPadRequest(tx, requestId, "receive", fn));
    const second = await db.transaction((tx) => withPadRequest(tx, requestId, "receive", fn));
    const third = await db.transaction((tx) => withPadRequest(tx, requestId, "receive", fn));
    expect(runs).toBe(1);
    expect(first).toEqual({ result: { ledgerId: 11, note: "첫 결과" }, replayed: false });
    expect(second).toEqual({ result: { ledgerId: 11, note: "첫 결과" }, replayed: true });
    expect(third).toEqual(second);
    expect(await db.select().from(padRequest)).toHaveLength(1);
    // 다른 번호는 따로 실행된다
    await db.transaction((tx) => withPadRequest(tx, newPadRequestId(), "receive", fn));
    expect(runs).toBe(2);
  });

  it("결과가 없는(undefined·null) 작업도 재전송을 구분한다", async () => {
    const db = testDb();
    const requestId = newPadRequestId();
    let runs = 0;
    const first = await db.transaction((tx) => withPadRequest(tx, requestId, "lock", async () => void runs++));
    const second = await db.transaction((tx) => withPadRequest(tx, requestId, "lock", async () => void runs++));
    expect(runs).toBe(1);
    expect(first.replayed).toBe(false);
    expect(second).toEqual({ result: null, replayed: true });
  });

  it("누가 보냈는지 함께 남기고, 번호 형식이 틀리거나 다른 종류로 다시 쓰면 거부한다", async () => {
    const db = testDb();
    const user = await createTestUser({ role: "floor" });
    const worker = await createFieldWorker();
    const requestId = newPadRequestId();
    await db.transaction((tx) => withPadRequest(tx, requestId, "production_result", async () => 1, { userId: user.userId, actingEmployeeId: worker.employeeId }));
    const [row] = await db.select().from(padRequest).where(eq(padRequest.requestId, requestId));
    expect(row).toMatchObject({ kind: "production_result", userId: user.userId, actingEmployeeId: worker.employeeId, result: { value: 1 } });
    await expect(db.transaction((tx) => withPadRequest(tx, requestId, "ship_scan", async () => 2))).rejects.toThrow(/다른 작업에 쓰인/);
    for (const bad of ["", "abc", "1234", `${requestId}x`]) {
      await expect(db.transaction((tx) => withPadRequest(tx, bad, "receive", async () => 1))).rejects.toThrow(/요청 번호가 올바르지 않습니다/);
    }
    expect(await db.select().from(padRequest)).toHaveLength(1);
  });

  it("fn 이 실패하면 선점도 함께 롤백되어 같은 번호로 다시 시도할 수 있다", async () => {
    const db = testDb();
    const requestId = newPadRequestId();
    await expect(
      db.transaction((tx) =>
        withPadRequest(tx, requestId, "receive", async () => {
          throw new Error("처리 실패");
        }),
      ),
    ).rejects.toThrow("처리 실패");
    expect(await db.select().from(padRequest)).toHaveLength(0);
    const retry = await db.transaction((tx) => withPadRequest(tx, requestId, "receive", async () => "성공"));
    expect(retry).toEqual({ result: "성공", replayed: false });
  });

  it("같은 번호가 동시에 여러 건 와도 재고는 한 번만 움직인다", async () => {
    const db = testDb();
    const user = await createTestUser({ role: "manager", departmentFunction: "logistics" });
    const [product] = await db.insert(item).values({ code: "T-01", name: "[테스트] 품목", itemType: "finished", unit: "박스" }).returning({ id: item.id });
    const [wh] = await db.insert(warehouse).values({ code: "W1", name: "[테스트] 창고", storageCondition: "ambient" }).returning({ id: warehouse.id });
    const [received] = await db.transaction((tx) =>
      receiveStock(tx, { actor: { id: user.userId }, kind: "opening", lines: [{ itemId: product.id, warehouseId: wh.id, qty: "100" }], today: "2026-12-01", now: NOW }),
    );
    const requestId = newPadRequestId();
    let runs = 0;
    const send = () =>
      db.transaction((tx) =>
        withPadRequest(tx, requestId, "scrap", async () => {
          runs += 1;
          const posted = await scrapStock(tx, { actor: { id: user.userId }, lotId: received.lotId, warehouseId: wh.id, qty: "30", reason: "파손", now: NOW });
          await new Promise((resolve) => setTimeout(resolve, 20));
          return { ledgerId: posted.id };
        }),
      );
    const results = await Promise.all([send(), send(), send(), send()]);
    expect(runs).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(new Set(results.map((r) => r.result.ledgerId)).size).toBe(1);
    const sum = await db.execute<{ total: string; n: number }>(sql`select sum(qty)::text as total, count(*)::int as n from stock_ledger`);
    expect(sum.rows[0]).toEqual({ total: "70.000", n: 2 });
  });
});
