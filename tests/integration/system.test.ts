import { beforeEach, describe, expect, it } from "vitest";
import { auditLog, docSequence } from "@/db/schema";
import { writeAudit } from "@/lib/audit";
import { setTestClock, today } from "@/lib/clock";
import { nextDocNo } from "@/lib/docno";
import { getSetting, setSetting } from "@/lib/settings";
import { createTestUser, resetData, testDb } from "../helpers/db";

beforeEach(async () => {
  await resetData();
  setTestClock(null);
  delete process.env.E2E;
});

describe("문서번호 채번", () => {
  it("접두-YYMM-0001 형식으로 1씩 늘고 달이 바뀌면 다시 1부터", async () => {
    const db = testDb();
    const numbers = await db.transaction(async (tx) => [
      await nextDocNo(tx, "SO", "2026-12-01"),
      await nextDocNo(tx, "SO", "2026-12-31"),
      await nextDocNo(tx, "WO", "2026-12-01"),
      await nextDocNo(tx, "SO", "2027-01-02"),
    ]);
    expect(numbers).toEqual(["SO-2612-0001", "SO-2612-0002", "WO-2612-0001", "SO-2701-0001"]);
  });

  it("동시에 20건을 채번해도 겹치지 않는다", async () => {
    const db = testDb();
    const numbers = await Promise.all(
      Array.from({ length: 20 }, () => db.transaction((tx) => nextDocNo(tx, "SO", "2026-12-01"))),
    );
    expect(new Set(numbers).size).toBe(20);
    expect([...numbers].sort().at(-1)).toBe("SO-2612-0020");
    const rows = await db.select().from(docSequence);
    expect(rows).toEqual([{ prefix: "SO", period: "2612", lastNo: 20 }]);
  });

  it("롤백된 트랜잭션은 번호를 쓰지 않는다", async () => {
    const db = testDb();
    await expect(
      db.transaction(async (tx) => {
        await nextDocNo(tx, "SO", "2026-12-01");
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await db.transaction((tx) => nextDocNo(tx, "SO", "2026-12-01"))).toBe("SO-2612-0001");
  });
});

describe("감사 로그", () => {
  it("변경 전·후 값을 남기되 password_hash·pin_hash 는 빼고 쓴다", async () => {
    const db = testDb();
    const { userId } = await createTestUser();
    await db.transaction((tx) =>
      writeAudit(tx, {
        actor: { id: userId },
        action: "update",
        entityTable: "employee",
        entityId: 7,
        before: { name: "[테스트] 전", pinHash: "scrypt$secret", pin_hash: "scrypt$secret" },
        after: { name: "[테스트] 후", passwordHash: "scrypt$secret", hiredOn: new Date("2026-12-01T00:00:00Z") },
        reason: "이름 정정",
      }),
    );
    const [log] = await db.select().from(auditLog);
    expect(log).toMatchObject({
      userId,
      action: "update",
      entityTable: "employee",
      entityId: "7",
      before: { name: "[테스트] 전" },
      after: { name: "[테스트] 후", hiredOn: "2026-12-01T00:00:00.000Z" },
      reason: "이름 정정",
    });
    expect(JSON.stringify(log)).not.toMatch(/scrypt/);
  });

  it("같은 트랜잭션이 롤백되면 로그도 남지 않는다", async () => {
    const db = testDb();
    await expect(
      db.transaction(async (tx) => {
        await writeAudit(tx, { actor: null, action: "create", entityTable: "item", entityId: 1 });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });
});

describe("시계와 app_setting.test_now", () => {
  it("E2E=1 일 때만 test_now 를 읽는다", async () => {
    const db = testDb();
    await setSetting(db, "test_now", "2020-01-15T09:00:00+09:00");

    expect(await today()).not.toBe("2020-01-15"); // E2E 가 아니면 무시(실제 오늘)

    process.env.E2E = "1";
    expect(await today()).toBe("2020-01-15");

    await setSetting(db, "test_now", "2020-12-31T23:30:00+09:00");
    expect(await today()).toBe("2020-12-31");
  });

  it("E2E=1 이어도 값이 없거나 깨졌으면 실제 시각을 쓴다", async () => {
    process.env.E2E = "1";
    const before = Date.now();
    expect((await (await import("@/lib/clock")).now()).getTime()).toBeGreaterThanOrEqual(before);
    await setSetting(testDb(), "test_now", "not-a-date");
    expect((await (await import("@/lib/clock")).now()).getTime()).toBeGreaterThanOrEqual(before);
  });

  it("설정 값을 넣고 고쳐 읽는다", async () => {
    const db = testDb();
    expect(await getSetting("nothing", db)).toBeNull();
    await setSetting(db, "k", { a: 1 });
    await setSetting(db, "k", { a: 2 });
    expect(await getSetting("k", db)).toEqual({ a: 2 });
  });
});
