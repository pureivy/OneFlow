import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { auditLog, item, lot, stockLedger, warehouse } from "@/db/schema";
import { setTestClock } from "@/lib/clock";
import { dec, toQty } from "@/lib/decimal";
import { UserError } from "@/lib/errors";
import { getStockOverview } from "@/modules/inventory/queries";
import type { ReservationReader } from "@/modules/inventory/reservation";
import {
  adjustStock,
  changeLotStatus,
  createLot,
  postMovement,
  receiveStock,
  saveItem,
  scrapStock,
  transferStock,
  type MovementLine,
} from "@/modules/inventory/service";
import { itemSchema } from "@/modules/inventory/validators";
import { createTestUser, resetData, testDb } from "../helpers/db";
import { countLockWaiters, holdLock, waitForLockWaiters } from "../helpers/locks";

/**
 * M4 재고 원장 코어: postMovement(유일한 쓰기 경로)의 불변식.
 * 실제 PostgreSQL 에서 커넥션 여러 개로 확인한다.
 */
const TODAY = "2026-12-01";
const NOW = new Date("2026-12-01T09:00:00+09:00");

type Fixture = { actor: { id: number }; items: number[]; warehouses: number[] };

async function fixture(itemCount = 2): Promise<Fixture> {
  const db = testDb();
  const user = await createTestUser({ role: "manager", departmentFunction: "logistics" });
  const items = await db
    .insert(item)
    .values(Array.from({ length: itemCount }, (_, i) => ({ code: `T-${String(i + 1).padStart(2, "0")}`, name: `[테스트] 품목 ${i + 1}`, itemType: "finished" as const, unit: "박스", shelfLifeDays: 30 })))
    .returning({ id: item.id });
  const warehouses = await db
    .insert(warehouse)
    .values([
      { code: "W1", name: "[테스트] 창고 1", storageCondition: "ambient" as const },
      { code: "W2", name: "[테스트] 창고 2", storageCondition: "chilled" as const },
    ])
    .returning({ id: warehouse.id });
  return { actor: { id: user.userId }, items: items.map((i) => i.id), warehouses: warehouses.map((w) => w.id) };
}

/** 기초재고 한 줄을 넣고 LOT id 를 돌려준다. */
async function open(f: Fixture, itemId: number, warehouseId: number, qty: string, extra: { manufacturedOn?: string | null; expiresOn?: string | null } = {}): Promise<number> {
  const [received] = await testDb().transaction((tx) =>
    receiveStock(tx, { actor: f.actor, kind: "opening", lines: [{ itemId, warehouseId, qty, manufacturedOn: TODAY, ...extra }], today: TODAY, now: NOW }),
  );
  return received.lotId;
}

async function ledgerSum(lotId: number, warehouseId?: number): Promise<string> {
  const result = await testDb().execute<{ total: string }>(
    warehouseId === undefined
      ? sql`select coalesce(sum(qty), 0)::text as total from stock_ledger where lot_id = ${lotId}`
      : sql`select coalesce(sum(qty), 0)::text as total from stock_ledger where lot_id = ${lotId} and warehouse_id = ${warehouseId}`,
  );
  return toQty(result.rows[0].total);
}

async function ledgerCount(): Promise<number> {
  const result = await testDb().execute<{ n: number }>(sql`select count(*)::int as n from stock_ledger`);
  return result.rows[0].n;
}

const post = (f: Fixture, lines: MovementLine[], reservedByOthers?: ReservationReader) =>
  testDb().transaction((tx) => postMovement(tx, { actor: f.actor, lines, movedAt: NOW, reservedByOthers }));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("재고 원장: postMovement", () => {
  beforeEach(async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    await resetData();
  });

  it("입고 → 현재고가 원장 합계와 같고, 행위자·시각·감사 로그가 남는다", async () => {
    const f = await fixture();
    const lotId = await open(f, f.items[0], f.warehouses[0], "100");
    expect(await ledgerSum(lotId)).toBe("100.000");
    const [row] = await testDb().select().from(stockLedger);
    expect(row).toMatchObject({ itemId: f.items[0], lotId, warehouseId: f.warehouses[0], qty: "100.000", moveType: "opening", refTable: null, refId: null, actorUserId: f.actor.id });
    expect(row.movedAt.toISOString()).toBe(NOW.toISOString());
    const audits = await testDb().select().from(auditLog).where(eq(auditLog.entityTable, "stock_ledger"));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ userId: f.actor.id, action: "create", entityId: String(row.id) });
  });

  it("음수 이동 거부: 현재고보다 많이 빼려 하면 UserError 이고 아무것도 기록되지 않는다", async () => {
    const f = await fixture();
    const lotId = await open(f, f.items[0], f.warehouses[0], "100");
    const base = { itemId: f.items[0], lotId, warehouseId: f.warehouses[0] };
    await expect(post(f, [{ ...base, qty: "-100.001", moveType: "scrap", reason: "테스트" }])).rejects.toThrow(/재고가 부족합니다/);
    await expect(post(f, [{ ...base, qty: "-100.001", moveType: "scrap", reason: "테스트" }])).rejects.toBeInstanceOf(UserError);
    // 재고가 없는 다른 창고에서 빼기
    await expect(post(f, [{ ...base, warehouseId: f.warehouses[1], qty: "-1", moveType: "adjust", reason: "테스트" }])).rejects.toThrow(/재고가 부족합니다/);
    // 한 호출 안에서 여러 줄의 합이 넘는 경우도 막는다(줄마다는 통과할 크기)
    await expect(
      post(f, [
        { ...base, qty: "-60", moveType: "scrap", reason: "테스트" },
        { ...base, qty: "-60", moveType: "adjust", reason: "테스트" },
      ]),
    ).rejects.toThrow(/재고가 부족합니다/);
    expect(await ledgerCount()).toBe(1);
    // 딱 맞게는 뺄 수 있다
    await post(f, [{ ...base, qty: "-100", moveType: "scrap", reason: "테스트" }]);
    expect(await ledgerSum(lotId)).toBe("0.000");
  });

  it("부호·수량 형식·사유 규칙을 검사한다", async () => {
    const f = await fixture();
    const lotId = await open(f, f.items[0], f.warehouses[0], "100");
    const base = { itemId: f.items[0], lotId, warehouseId: f.warehouses[0] };
    await expect(post(f, [{ ...base, qty: "-5", moveType: "opening" }])).rejects.toThrow(/입고 수량은 0 보다/);
    await expect(post(f, [{ ...base, qty: "5", moveType: "scrap", reason: "x" }])).rejects.toThrow(/출고 수량은 음수/);
    await expect(post(f, [{ ...base, qty: "5", moveType: "shipment_issue" }])).rejects.toThrow(/출고 수량은 음수/);
    await expect(post(f, [{ ...base, qty: "0", moveType: "adjust", reason: "x" }])).rejects.toThrow(/0 일 수 없습니다/);
    await expect(post(f, [{ ...base, qty: "1.0005", moveType: "adjust", reason: "x" }])).rejects.toThrow(/소수 셋째 자리/);
    await expect(post(f, [{ ...base, qty: "abc", moveType: "adjust", reason: "x" }])).rejects.toThrow(/숫자로/);
    await expect(post(f, [{ ...base, qty: "-1", moveType: "adjust" }])).rejects.toThrow(/사유를 입력/);
    await expect(post(f, [{ ...base, qty: "-1", moveType: "scrap", reason: "   " }])).rejects.toThrow(/사유를 입력/);
    await expect(post(f, [])).rejects.toThrow(/이동할 내용이 없습니다/);
    // 다른 품목의 LOT, 없는 LOT·창고·품목
    await expect(post(f, [{ ...base, itemId: f.items[1], qty: "1", moveType: "adjust", reason: "x" }])).rejects.toThrow(/다른 품목의 LOT/);
    await expect(post(f, [{ ...base, lotId: 999_999, qty: "1", moveType: "adjust", reason: "x" }])).rejects.toThrow(/LOT 을 찾을 수 없습니다/);
    await expect(post(f, [{ ...base, warehouseId: 999_999, qty: "1", moveType: "adjust", reason: "x" }])).rejects.toThrow(/창고를 찾을 수 없습니다/);
    await expect(post(f, [{ ...base, itemId: 999_999, qty: "1", moveType: "adjust", reason: "x" }])).rejects.toThrow(/품목을 찾을 수 없습니다/);
    expect(await ledgerCount()).toBe(1);
  });

  it("원장은 추가 전용: UPDATE·DELETE 는 거부되고 행은 그대로다", async () => {
    const f = await fixture();
    const lotId = await open(f, f.items[0], f.warehouses[0], "100");
    const db = testDb();
    const cause = async (promise: Promise<unknown>): Promise<string> => {
      try {
        await promise;
        return "성공함";
      } catch (error) {
        const e = error as { message: string; cause?: { message?: string } };
        return `${e.message} ${e.cause?.message ?? ""}`;
      }
    };
    expect(await cause(db.execute(sql`update stock_ledger set qty = 1 where lot_id = ${lotId}`))).toMatch(/append-only: UPDATE/);
    expect(await cause(db.execute(sql`delete from stock_ledger where lot_id = ${lotId}`))).toMatch(/append-only: DELETE/);
    expect(await cause(db.update(stockLedger).set({ reason: "고침" }).where(eq(stockLedger.lotId, lotId)))).toMatch(/append-only: UPDATE/);
    expect(await cause(db.delete(stockLedger).where(eq(stockLedger.lotId, lotId)))).toMatch(/append-only: DELETE/);
    expect(await ledgerSum(lotId)).toBe("100.000");
    expect(await ledgerCount()).toBe(1);
  });

  it("같은 원천 문서 줄을 두 번 보내면 원장은 1행이고 두 번째는 기존 결과를 돌려준다", async () => {
    const f = await fixture();
    const lotId = await open(f, f.items[0], f.warehouses[0], "100");
    const line: MovementLine = { itemId: f.items[0], lotId, warehouseId: f.warehouses[0], qty: "-100", moveType: "shipment_issue", ref: { table: "shipment_pick", id: 7 } };
    const [first] = await post(f, [line]);
    expect(first.replayed).toBe(false);
    // 재전송: 재고는 이미 0 이지만 "재고 부족"이 아니라 같은 행을 돌려준다.
    const [second] = await post(f, [line]);
    expect(second).toEqual({ ...first, replayed: true });
    expect(await ledgerCount()).toBe(2);
    expect(await ledgerSum(lotId)).toBe("0.000");
    // 같은 문서 줄인데 내용이 다르면 거부한다
    await expect(post(f, [{ ...line, qty: "-50" }])).rejects.toThrow(/다른 내용으로 이미/);
    // 유형이 다르면 다른 문서다(반품 재입고는 같은 id 를 쓸 수 있다)
    const [returned] = await post(f, [{ ...line, qty: "10", moveType: "sales_return", ref: { table: "sales_return_line", id: 7 } }]);
    expect(returned.replayed).toBe(false);
    expect(await ledgerCount()).toBe(3);
  });

  it("같은 원천 문서를 두 커넥션이 동시에 보내도 1행만 기록된다", async () => {
    const f = await fixture();
    const lotId = await open(f, f.items[0], f.warehouses[0], "100");
    const line: MovementLine = { itemId: f.items[0], lotId, warehouseId: f.warehouses[0], qty: "-30", moveType: "production_issue", ref: { table: "material_consumption", id: 1 } };
    const results = await Promise.all(Array.from({ length: 6 }, () => post(f, [line])));
    expect(results.filter(([r]) => !r.replayed)).toHaveLength(1);
    expect(new Set(results.map(([r]) => r.id)).size).toBe(1);
    expect(await ledgerSum(lotId)).toBe("70.000");
  });

  it("커넥션 2개 동시 차감: 합계는 재고를 넘지 않고 한쪽은 재고 부족이다", async () => {
    const f = await fixture();
    const db = testDb();
    for (let round = 0; round < 8; round++) {
      const lotId = await open(f, f.items[0], f.warehouses[0], "100");
      const take = () =>
        db.transaction(async (tx) => {
          const posted = await postMovement(tx, {
            actor: f.actor,
            lines: [{ itemId: f.items[0], lotId, warehouseId: f.warehouses[0], qty: "-80", moveType: "scrap", reason: "동시 차감" }],
            movedAt: NOW,
          });
          await sleep(30); // 커밋 전에 머물러 두 트랜잭션이 확실히 겹치게 한다
          return posted;
        });
      const settled = await Promise.allSettled([take(), take()]);
      const ok = settled.filter((s) => s.status === "fulfilled");
      const failed = settled.filter((s): s is PromiseRejectedResult => s.status === "rejected");
      expect(ok, `round ${round}`).toHaveLength(1);
      expect(failed).toHaveLength(1);
      expect(failed[0].reason).toBeInstanceOf(UserError);
      expect(String(failed[0].reason.message)).toMatch(/재고가 부족합니다/);
      expect(await ledgerSum(lotId)).toBe("20.000");
    }
  });

  it("커넥션 5개가 30씩 동시에 빼면 100 중 3건만 성공한다", async () => {
    const f = await fixture();
    const lotId = await open(f, f.items[0], f.warehouses[0], "100");
    const settled = await Promise.allSettled(
      Array.from({ length: 5 }, () => testDb().transaction((tx) => scrapStock(tx, { actor: f.actor, lotId, warehouseId: f.warehouses[0], qty: "30", reason: "동시", now: NOW }))),
    );
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(3);
    expect(await ledgerSum(lotId)).toBe("10.000");
  });

  it("교차 순서 다중 품목 동시 이동에서 교착이 없다", async () => {
    const f = await fixture(4);
    const lots: number[] = [];
    for (const itemId of f.items) lots.push(await open(f, itemId, f.warehouses[0], "1000"));
    const lineFor = (index: number): MovementLine => ({ itemId: f.items[index], lotId: lots[index], warehouseId: f.warehouses[0], qty: "-1", moveType: "scrap", reason: "교차" });
    const forward = [0, 1, 2, 3].map(lineFor);
    const backward = [3, 2, 1, 0].map(lineFor);
    const shuffled = [2, 0, 3, 1].map(lineFor);
    const db = testDb();
    const run = (lines: MovementLine[]) =>
      db.transaction(async (tx) => {
        const posted = await postMovement(tx, { actor: f.actor, lines, movedAt: NOW });
        await sleep(5);
        return posted;
      });
    const rounds = 15;
    const jobs: Promise<unknown>[] = [];
    for (let i = 0; i < rounds; i++) jobs.push(run(forward), run(backward), run(shuffled));
    const settled = await Promise.allSettled(jobs);
    const failures = settled.filter((s): s is PromiseRejectedResult => s.status === "rejected").map((s) => String(s.reason?.cause?.message ?? s.reason?.message));
    expect(failures).toEqual([]);
    for (const lotId of lots) expect(await ledgerSum(lotId)).toBe(toQty(1000 - rounds * 3));
  });

  it("같은 품목들의 기초재고를 서로 다른 순서로 동시에 등록해도 교착이 없고 LOT 번호가 겹치지 않는다", async () => {
    const f = await fixture(3);
    const db = testDb();
    const register = (order: number[]) =>
      db.transaction(async (tx) => {
        const received = await receiveStock(tx, {
          actor: f.actor,
          kind: "opening",
          lines: order.map((i) => ({ itemId: f.items[i], warehouseId: f.warehouses[0], qty: "5", manufacturedOn: TODAY })),
          today: TODAY,
          now: NOW,
        });
        await sleep(5);
        return received;
      });
    const settled = await Promise.allSettled([
      register([0, 1, 2]), register([2, 1, 0]), register([1, 2, 0]), register([2, 0, 1]),
      register([0, 1, 2]), register([2, 1, 0]), register([1, 0, 2]), register([0, 2, 1]),
    ]);
    const failures = settled.filter((s): s is PromiseRejectedResult => s.status === "rejected").map((s) => String(s.reason?.cause?.message ?? s.reason?.message));
    expect(failures).toEqual([]);
    const lots = await db.select({ itemId: lot.itemId, lotNo: lot.lotNo, labelBarcode: lot.labelBarcode }).from(lot);
    expect(lots).toHaveLength(24);
    expect(new Set(lots.map((l) => `${l.itemId}/${l.lotNo}`)).size).toBe(24);
    expect(new Set(lots.map((l) => l.labelBarcode)).size).toBe(24);
    // 품목마다 01~08 순번이 빠짐없이 매겨졌다
    for (const [index, itemId] of f.items.entries()) {
      const numbers = lots.filter((l) => l.itemId === itemId).map((l) => l.lotNo).sort();
      const code = `T-0${index + 1}`;
      expect(numbers).toEqual(Array.from({ length: 8 }, (_, n) => `${code}-261201-0${n + 1}`));
    }
  });

  it("다른 미확정 출고에 잡힌 수량은 침범하지 못한다(reservedByOthers 훅 주입)", async () => {
    const f = await fixture();
    const lotId = await open(f, f.items[0], f.warehouses[0], "50");
    // 출고 계획 A(shipment_pick 7)가 이 LOT 30 을 잡고 있다고 하자.
    const picks = [{ lotId, warehouseId: f.warehouses[0], qty: "30", ref: { table: "shipment_pick", id: 7 } }];
    const calls: unknown[] = [];
    const reader: ReservationReader = async (_db, key) => {
      calls.push(key);
      return picks
        .filter((p) => p.lotId === key.lotId && p.warehouseId === key.warehouseId)
        .filter((p) => !key.excludeRefs.some((r) => r.table === p.ref.table && r.id === p.ref.id))
        .reduce((acc, p) => acc.plus(p.qty), dec(0))
        .toString();
    };
    const base = { itemId: f.items[0], lotId, warehouseId: f.warehouses[0] };
    // 현재고 50 − 다른 출고 30 = 20 까지만 다른 경로가 쓸 수 있다.
    await expect(post(f, [{ ...base, qty: "-21", moveType: "scrap", reason: "폐기" }], reader)).rejects.toThrow(/다른 출고에 잡힌 재고입니다/);
    await expect(
      post(
        f,
        [
          { ...base, qty: "-25", moveType: "transfer_out", reason: "이동" },
          { ...base, warehouseId: f.warehouses[1], qty: "25", moveType: "transfer_in", reason: "이동" },
        ],
        reader,
      ),
    ).rejects.toThrow(/다른 출고에 잡힌 재고입니다/);
    await expect(post(f, [{ ...base, qty: "-21", moveType: "shipment_issue", ref: { table: "shipment_pick", id: 8 } }], reader)).rejects.toThrow(/다른 출고에 잡힌/);
    expect(await ledgerSum(lotId)).toBe("50.000");
    await post(f, [{ ...base, qty: "-20", moveType: "scrap", reason: "폐기" }], reader);
    // 입고(+)는 훅을 부르지 않는다
    const before = calls.length;
    await post(f, [{ ...base, qty: "1", moveType: "adjust", reason: "실사" }], reader);
    expect(calls.length).toBe(before);
    await post(f, [{ ...base, qty: "-1", moveType: "adjust", reason: "실사" }], reader);
    // 할당을 가진 출고 자신(pick 7)은 자기 몫 30 을 뺄 수 있다(자기 ref 는 excludeRefs 로 전달된다).
    await post(f, [{ ...base, qty: "-30", moveType: "shipment_issue", ref: { table: "shipment_pick", id: 7 } }], reader);
    expect(calls.at(-1)).toMatchObject({ itemId: f.items[0], lotId, warehouseId: f.warehouses[0], excludeRefs: [{ moveType: "shipment_issue", table: "shipment_pick", id: 7 }] });
    expect(await ledgerSum(lotId)).toBe("0.000");
    // 훅을 주지 않으면 기본값 0 이다(지금은 출고 테이블이 없다)
    const lot2 = await open(f, f.items[0], f.warehouses[0], "5");
    await post(f, [{ ...base, lotId: lot2, qty: "-5", moveType: "scrap", reason: "폐기" }]);
    expect(await ledgerSum(lot2)).toBe("0.000");
  });

  it("창고 간 이동은 같은 트랜잭션의 − / + 두 행이고 품목 합계는 그대로다", async () => {
    const f = await fixture();
    const lotId = await open(f, f.items[0], f.warehouses[0], "100");
    const db = testDb();
    const moved = await db.transaction((tx) => transferStock(tx, { actor: f.actor, lotId, fromWarehouseId: f.warehouses[0], toWarehouseId: f.warehouses[1], qty: "40", reason: "창고 정리", now: NOW }));
    expect(moved.map((m) => [m.moveType, m.warehouseId, m.qty])).toEqual([
      ["transfer_out", f.warehouses[0], "-40.000"],
      ["transfer_in", f.warehouses[1], "40.000"],
    ]);
    expect(await ledgerSum(lotId, f.warehouses[0])).toBe("60.000");
    expect(await ledgerSum(lotId, f.warehouses[1])).toBe("40.000");
    expect(await ledgerSum(lotId)).toBe("100.000");
    await expect(db.transaction((tx) => transferStock(tx, { actor: f.actor, lotId, fromWarehouseId: f.warehouses[0], toWarehouseId: f.warehouses[1], qty: "60.001", reason: "초과", now: NOW }))).rejects.toThrow(/재고가 부족합니다/);
    await expect(db.transaction((tx) => transferStock(tx, { actor: f.actor, lotId, fromWarehouseId: f.warehouses[0], toWarehouseId: f.warehouses[0], qty: "1", reason: "같은 창고", now: NOW }))).rejects.toThrow(/같습니다/);
    await expect(db.transaction((tx) => transferStock(tx, { actor: f.actor, lotId, fromWarehouseId: f.warehouses[0], toWarehouseId: f.warehouses[1], qty: "1", reason: "", now: NOW }))).rejects.toThrow(/사유를 입력/);
    // 실패한 이동은 한 행도 남기지 않는다(− 만 남는 일이 없다)
    expect(await ledgerCount()).toBe(3);
  });

  it("조정: 증감 또는 실사 수량(잠금 아래에서 현재고를 다시 읽어 차이만 기록), 사유 필수", async () => {
    const f = await fixture();
    const lotId = await open(f, f.items[0], f.warehouses[0], "100");
    const db = testDb();
    const adjust = (mode: "delta" | "counted", qty: string, reason = "실사 차이") =>
      db.transaction((tx) => adjustStock(tx, { actor: f.actor, lotId, warehouseId: f.warehouses[0], mode, qty, reason, now: NOW }));
    expect((await adjust("delta", "-5")).qty).toBe("-5.000");
    expect((await adjust("delta", "2.5")).qty).toBe("2.500");
    expect(await ledgerSum(lotId)).toBe("97.500");
    expect((await adjust("counted", "90")).qty).toBe("-7.500");
    expect((await adjust("counted", "91.25")).qty).toBe("1.250");
    expect(await ledgerSum(lotId)).toBe("91.250");
    await expect(adjust("counted", "91.25")).rejects.toThrow(/현재고와 같아/);
    await expect(adjust("counted", "-1")).rejects.toThrow(/0 이상/);
    await expect(adjust("delta", "0")).rejects.toThrow(/0 일 수 없습니다/);
    await expect(adjust("delta", "-92")).rejects.toThrow(/재고가 부족합니다/);
    await expect(adjust("delta", "-1", " ")).rejects.toThrow(/사유를 입력/);
    const [last] = await db.select().from(stockLedger).orderBy(sql`id desc`).limit(1);
    expect(last).toMatchObject({ moveType: "adjust", reason: "실사 차이", qty: "1.250" });
  });

  it("LOT 생성: 번호·라벨·소비기한 제안, 상태 변경은 사유와 감사 로그를 남긴다", async () => {
    const f = await fixture();
    const db = testDb();
    const make = (input: Partial<Parameters<typeof createLot>[1]["input"]> = {}) =>
      db.transaction((tx) => createLot(tx, { actor: f.actor, input: { itemId: f.items[0], status: "released", origin: "opening", manufacturedOn: "2026-11-10", ...input }, today: TODAY, now: NOW }));
    const first = await make();
    expect(first.lotNo).toBe("T-01-261110-01");
    expect(first.expiresOn).toBe("2026-12-10"); // 제조일 + 기준일수 30
    expect(first.labelBarcode).toMatch(/^[0-9]{10}$/);
    expect((await make()).lotNo).toBe("T-01-261110-02");
    expect((await make({ manufacturedOn: null })).lotNo).toBe("T-01-261201-01"); // 제조일을 모르면 입고일
    expect((await make({ manufacturedOn: null })).expiresOn).toBeNull();
    expect((await make({ expiresOn: "2027-01-01" })).expiresOn).toBe("2027-01-01");
    expect((await make({ expiresOn: null })).expiresOn).toBeNull();
    await expect(make({ expiresOn: "2026-11-09" })).rejects.toThrow(/소비기한은 제조일자보다/);
    await expect(make({ lotNo: "T-01-261110-01" })).rejects.toThrow(/이미 있습니다/);
    await expect(make({ unitCost: "-1" })).rejects.toThrow(/단가는 0 이상/);
    expect((await make({ lotNo: "수기-1", unitCost: "1,250.5" })).lotNo).toBe("수기-1");
    const [manual] = await db.select().from(lot).where(eq(lot.lotNo, "수기-1"));
    expect(manual).toMatchObject({ unitCost: "1250.50", status: "released", origin: "opening", createdBy: f.actor.id });
    // LOT 을 만든 것만으로는 재고가 생기지 않는다
    expect(await ledgerCount()).toBe(0);

    const change = (status: "released" | "hold" | "rejected" | "quarantine", reason: string) =>
      db.transaction((tx) => changeLotStatus(tx, { actor: f.actor, lotId: first.id, status, reason, now: NOW }));
    await expect(change("hold", "")).rejects.toThrow(/사유를 입력/);
    await expect(change("released", "해제")).rejects.toThrow(/이미 그 상태/);
    await expect(change("quarantine", "격리")).rejects.toThrow(/바꿀 수 없는 상태/);
    await change("hold", "이물 의심");
    await change("rejected", "검사 결과 부적합");
    const [after] = await db.select().from(lot).where(eq(lot.id, first.id));
    expect(after.status).toBe("rejected");
    const audits = await db.select().from(auditLog).where(sql`${auditLog.entityTable} = 'lot' and ${auditLog.entityId} = ${String(first.id)} and ${auditLog.action} = 'status'`).orderBy(auditLog.id);
    expect(audits.map((a) => [a.before, a.after, a.reason, a.userId])).toEqual([
      [{ status: "released" }, { status: "hold" }, "이물 의심", f.actor.id],
      [{ status: "hold" }, { status: "rejected" }, "검사 결과 부적합", f.actor.id],
    ]);
  });

  it("LOT 상태 변경은 품목 잠금 아래에서 한다(품목을 잠그고 후보를 고르는 할당과 직렬화된다)", async () => {
    const f = await fixture();
    const lotId = await open(f, f.items[0], f.warehouses[0], "10");
    const db = testDb();
    const statusOf = async () => (await db.select({ status: lot.status }).from(lot).where(eq(lot.id, lotId)))[0].status;

    // 다른 트랜잭션(할당기 역할)이 품목을 잠그고 출고 후보를 고르는 중이다.
    const allocator = await holdLock(sql`select id from item where id = ${f.items[0]} for update`);
    let settled = false;
    const hold = db
      .transaction((tx) => changeLotStatus(tx, { actor: f.actor, lotId, status: "hold", reason: "이물 의심", now: NOW }))
      .finally(() => (settled = true));
    // 보류는 그 잠금이 풀릴 때까지 기다린다. 기다리는 동안 LOT 은 아직 출고 가능이다.
    try {
      await waitForLockWaiters(1);
      expect(settled).toBe(false);
      expect(await statusOf()).toBe("released");
    } finally {
      await allocator.release();
    }
    await hold;
    expect(await statusOf()).toBe("hold");
    expect(await countLockWaiters()).toBe(0);

    // 다른 품목의 잠금은 기다리지 않는다.
    const other = await holdLock(sql`select id from item where id = ${f.items[1]} for update`);
    try {
      await db.transaction((tx) => changeLotStatus(tx, { actor: f.actor, lotId, status: "released", reason: "재검 합격", now: NOW }));
    } finally {
      await other.release();
    }
    expect(await statusOf()).toBe("released");
    await expect(db.transaction((tx) => changeLotStatus(tx, { actor: f.actor, lotId: 999999, status: "hold", reason: "없는 LOT", now: NOW }))).rejects.toThrow(/LOT 을 찾을 수 없습니다/);
  });

  it("입고는 사용 중지된 품목·창고를 거부하고, 구매 입고의 같은 문서 줄은 LOT 을 다시 만들지 않는다", async () => {
    const f = await fixture();
    const db = testDb();
    const receive = (lines: Parameters<typeof receiveStock>[1]["lines"], kind: "opening" | "purchase" = "opening") =>
      db.transaction((tx) => receiveStock(tx, { actor: f.actor, kind, lines, today: TODAY, now: NOW }));
    await expect(receive([])).rejects.toThrow(/등록할 줄이 없습니다/);
    await expect(receive([{ itemId: f.items[0], warehouseId: f.warehouses[0], qty: "0" }])).rejects.toThrow(/0 보다 큰/);
    await expect(receive([{ itemId: f.items[0], warehouseId: f.warehouses[0], qty: "-3" }])).rejects.toThrow(/0 보다 큰/);
    await db.update(item).set({ isActive: false }).where(eq(item.id, f.items[1]));
    await expect(receive([{ itemId: f.items[1], warehouseId: f.warehouses[0], qty: "1" }])).rejects.toThrow(/사용 중지된 품목/);
    await db.update(warehouse).set({ isActive: false }).where(eq(warehouse.id, f.warehouses[1]));
    await expect(receive([{ itemId: f.items[0], warehouseId: f.warehouses[1], qty: "1" }])).rejects.toThrow(/사용 중지된 창고/);
    // 여러 줄 중 하나가 틀리면 전체가 롤백된다
    await expect(
      receive([
        { itemId: f.items[0], warehouseId: f.warehouses[0], qty: "5" },
        { itemId: f.items[0], warehouseId: f.warehouses[0], qty: "x" },
      ]),
    ).rejects.toThrow(/0 보다 큰/);
    expect(await db.select().from(lot)).toHaveLength(0);

    const line = { itemId: f.items[0], warehouseId: f.warehouses[0], qty: "12", ref: { table: "purchase_receipt", id: 3 } };
    const [first] = await receive([line], "purchase");
    const [again] = await receive([line], "purchase");
    expect(first.replayed).toBe(false);
    expect(again).toMatchObject({ lotId: first.lotId, ledgerId: first.ledgerId, replayed: true });
    expect(await db.select().from(lot)).toHaveLength(1);
    const [row] = await db.select().from(stockLedger);
    expect(row).toMatchObject({ moveType: "purchase_receipt", refTable: "purchase_receipt", refId: 3, qty: "12.000" });
    const [made] = await db.select().from(lot);
    expect(made.origin).toBe("purchase");
  });

  it("품목 바코드로 숫자 10자리(LOT 라벨 전용)는 등록할 수 없다", async () => {
    const f = await fixture();
    const input = itemSchema.parse({ code: "T-BC", name: "[테스트] 바코드", itemType: "raw", unit: "kg", storageCondition: "ambient", safetyStock: "", barcodes: "1234567890" });
    await expect(testDb().transaction((tx) => saveItem(tx, { actor: f.actor, input, now: NOW }))).rejects.toThrow(/LOT 라벨 전용/);
    const ok = itemSchema.parse({ code: "T-BC", name: "[테스트] 바코드", itemType: "raw", unit: "kg", storageCondition: "ambient", safetyStock: "", barcodes: "123456789\n12345678901" });
    await expect(testDb().transaction((tx) => saveItem(tx, { actor: f.actor, input: ok, now: NOW }))).resolves.toBeGreaterThan(0);
  });

  it("재고 수량을 저장하는 컬럼·테이블이 없다(현재고는 stock_ledger.qty 의 합계뿐)", async () => {
    const db = testDb();
    // 품목·LOT·창고에 수량처럼 보이는 숫자 컬럼은 안전재고 하나뿐이다.
    const columns = await db.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' and table_name in ('item', 'lot', 'warehouse', 'item_barcode')
        and data_type in ('numeric', 'integer', 'bigint', 'smallint', 'real', 'double precision')
        and column_name ~ '(qty|quantity|balance|on_hand|onhand|stock|amount|count)'
      order by 1, 2`);
    expect(columns.rows.map((c) => `${c.table_name}.${c.column_name}`)).toEqual(["item.safety_stock"]);
    // 재고 모듈 테이블의 수량 컬럼은 원장 수량과 BOM 소요량뿐이다.
    const qtyColumns = await db.execute<{ table_name: string; column_name: string }>(sql`
      select table_name, column_name from information_schema.columns
      where table_schema = 'public' and table_name in ('lot', 'stock_ledger', 'bom', 'bom_line', 'pad_request')
        and data_type = 'numeric' order by 1, 2`);
    expect(qtyColumns.rows.map((c) => `${c.table_name}.${c.column_name}`)).toEqual(["bom.base_qty", "bom_line.qty", "lot.unit_cost", "stock_ledger.qty"]);
    // 잔고·집계 테이블이나 뷰가 없다.
    const relations = await db.execute<{ name: string }>(sql`
      select table_name as name from information_schema.tables where table_schema = 'public' and table_name ~ '(balance|on_hand|onhand|stock_summary|stock_snapshot|inventory)'
      union all select matviewname from pg_matviews where schemaname = 'public'
      union all select table_name from information_schema.views where table_schema = 'public'`);
    expect(relations.rows).toEqual([]);
  });

  it("무작위 이동 1,000건 뒤에도 현재고 = 원장 합계 = 독립 모델", { timeout: 180_000 }, async () => {
    const f = await fixture(3);
    const db = testDb();
    // 재현 가능한 난수(mulberry32)
    let seed = 20261201;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
    const amount = (max: number): string => (Math.floor(random() * max * 1000 + 1) / 1000).toFixed(3);

    // 테스트가 따로 들고 가는 모델: (LOT, 창고) → 수량. service 의 계산과 독립이다.
    const model = new Map<string, ReturnType<typeof dec>>();
    const lots: { lotId: number; itemId: number }[] = [];
    const key = (lotId: number, warehouseId: number) => `${lotId}:${warehouseId}`;
    const have = (lotId: number, warehouseId: number) => model.get(key(lotId, warehouseId)) ?? dec(0);
    const add = (lotId: number, warehouseId: number, delta: ReturnType<typeof dec>) => model.set(key(lotId, warehouseId), have(lotId, warehouseId).plus(delta));
    let expectedRows = 0;
    let rejected = 0;

    const receive = async () => {
      const itemId = pick(f.items);
      const warehouseId = pick(f.warehouses);
      const qty = amount(200);
      const [r] = await db.transaction((tx) => receiveStock(tx, { actor: f.actor, kind: "opening", lines: [{ itemId, warehouseId, qty, manufacturedOn: TODAY }], today: TODAY, now: NOW }));
      lots.push({ lotId: r.lotId, itemId });
      add(r.lotId, warehouseId, dec(qty));
      expectedRows += 1;
    };
    for (let i = 0; i < 6; i++) await receive();

    for (let step = 0; step < 1000; step++) {
      const roll = random();
      if (roll < 0.08) {
        await receive();
        continue;
      }
      const target = pick(lots);
      const warehouseId = pick(f.warehouses);
      const current = have(target.lotId, warehouseId);
      const qty = dec(amount(120));
      if (roll < 0.33) {
        // 폐기
        const run = db.transaction((tx) => scrapStock(tx, { actor: f.actor, lotId: target.lotId, warehouseId, qty: qty.toString(), reason: "무작위", now: NOW }));
        if (current.lt(qty)) {
          await expect(run).rejects.toThrow(/재고가 부족합니다/);
          rejected += 1;
        } else {
          await run;
          add(target.lotId, warehouseId, qty.times(-1));
          expectedRows += 1;
        }
      } else if (roll < 0.58) {
        // 창고 이동
        const to = f.warehouses.find((w) => w !== warehouseId)!;
        const run = db.transaction((tx) => transferStock(tx, { actor: f.actor, lotId: target.lotId, fromWarehouseId: warehouseId, toWarehouseId: to, qty: qty.toString(), reason: "무작위", now: NOW }));
        if (current.lt(qty)) {
          await expect(run).rejects.toThrow(/재고가 부족합니다/);
          rejected += 1;
        } else {
          await run;
          add(target.lotId, warehouseId, qty.times(-1));
          add(target.lotId, to, qty);
          expectedRows += 2;
        }
      } else if (roll < 0.9) {
        // 증감 조정(+/−)
        const delta = random() < 0.5 ? qty : qty.times(-1);
        const run = db.transaction((tx) => adjustStock(tx, { actor: f.actor, lotId: target.lotId, warehouseId, mode: "delta", qty: delta.toString(), reason: "무작위", now: NOW }));
        if (current.plus(delta).lt(0)) {
          await expect(run).rejects.toThrow(/재고가 부족합니다/);
          rejected += 1;
        } else {
          await run;
          add(target.lotId, warehouseId, delta);
          expectedRows += 1;
        }
      } else {
        // 실사 수량으로 맞추기
        const run = db.transaction((tx) => adjustStock(tx, { actor: f.actor, lotId: target.lotId, warehouseId, mode: "counted", qty: qty.toString(), reason: "무작위 실사", now: NOW }));
        if (current.eq(qty)) {
          await expect(run).rejects.toThrow(/현재고와 같아/);
        } else {
          await run;
          model.set(key(target.lotId, warehouseId), qty);
          expectedRows += 1;
        }
      }
    }

    // 거부도 성공도 충분히 섞였다(한쪽으로 쏠린 테스트가 아님)
    expect(rejected).toBeGreaterThan(50);
    expect(expectedRows).toBeGreaterThan(600);
    expect(await ledgerCount()).toBe(expectedRows);

    // ① 원장 합계(직접 SQL) = 모델
    const sums = await db.execute<{ lot_id: number; warehouse_id: number; total: string }>(
      sql`select lot_id, warehouse_id, sum(qty)::text as total from stock_ledger group by lot_id, warehouse_id`,
    );
    const fromLedger = new Map(sums.rows.map((r) => [key(r.lot_id, r.warehouse_id), toQty(r.total)]));
    for (const [k, v] of model) expect(fromLedger.get(k) ?? "0.000", k).toBe(toQty(v));
    expect([...fromLedger.values()].every((v) => dec(v).gte(0))).toBe(true);

    // ② 현재고 조회 함수 = 모델(품목별·LOT별·창고별)
    const overview = await getStockOverview({}, TODAY, {}, db);
    for (const itemId of f.items) {
      const row = overview.find((r) => r.itemId === itemId)!;
      const expectedTotal = lots.filter((l) => l.itemId === itemId).reduce((acc, l) => f.warehouses.reduce((a, w) => a.plus(have(l.lotId, w)), acc), dec(0));
      expect(row.total, `품목 ${itemId}`).toBe(toQty(expectedTotal));
      for (const l of row.lots) {
        expect(l.qty).toBe(toQty(f.warehouses.reduce((a, w) => a.plus(have(l.lotId, w)), dec(0))));
        for (const w of l.warehouses) expect(w.qty).toBe(toQty(have(l.lotId, w.warehouseId)));
      }
      // 모델에 재고가 남은 (LOT, 창고) 조합은 조회 결과에 빠짐없이 있다
      const listed = new Set(row.lots.flatMap((l) => l.warehouses.map((w) => key(l.lotId, w.warehouseId))));
      for (const l of lots.filter((x) => x.itemId === itemId)) {
        for (const w of f.warehouses) if (have(l.lotId, w).gt(0)) expect(listed.has(key(l.lotId, w)), key(l.lotId, w)).toBe(true);
      }
    }
  });
});
