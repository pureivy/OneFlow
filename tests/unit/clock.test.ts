import { afterEach, describe, expect, it } from "vitest";
import {
  addDays,
  dayOfWeek,
  diffDays,
  formatKoreanDate,
  isDateString,
  now,
  seoulDate,
  seoulStartOfDay,
  setTestClock,
  today,
} from "@/lib/clock";

afterEach(() => {
  setTestClock(null);
  delete process.env.E2E;
});

describe("clock", () => {
  it("주입한 시각을 돌려준다", async () => {
    setTestClock("2026-12-01T09:00:00+09:00");
    expect((await now()).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(await today()).toBe("2026-12-01");
  });

  it("오늘은 서울 기준이다(UTC 로는 전날이어도)", async () => {
    setTestClock("2026-12-08T15:30:00Z"); // 서울 12-09 00:30
    expect(await today()).toBe("2026-12-09");
    setTestClock("2026-12-08T14:59:59Z"); // 서울 12-08 23:59
    expect(await today()).toBe("2026-12-08");
  });

  it("함수 시계를 주입하면 호출할 때마다 평가한다", async () => {
    let tick = 0;
    setTestClock(() => new Date(Date.UTC(2026, 11, 1 + tick++)));
    expect(await today()).toBe("2026-12-01");
    expect(await today()).toBe("2026-12-02");
  });

  it("주입이 없고 E2E 가 아니면 DB 를 읽지 않고 실제 시각을 쓴다", async () => {
    // 단위 테스트는 DATABASE_URL 이 없으므로 DB 를 읽으려 하면 여기서 던진다.
    const before = Date.now();
    const value = (await now()).getTime();
    expect(value).toBeGreaterThanOrEqual(before);
    expect(value).toBeLessThanOrEqual(Date.now());
  });

  it("E2E=1 이면 app_setting.test_now 를 읽으려 한다", async () => {
    process.env.E2E = "1";
    await expect(now()).rejects.toThrow(/DATABASE_URL/);
  });

  it("잘못된 주입 값은 거부한다", () => {
    expect(() => setTestClock("not-a-date")).toThrow();
  });

  it("날짜 계산", () => {
    expect(seoulDate(new Date("2026-12-31T15:00:00Z"))).toBe("2027-01-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
    expect(diffDays("2026-12-01", "2026-12-08")).toBe(7);
    expect(diffDays("2026-12-09", "2026-12-08")).toBe(-1);
    expect(dayOfWeek("2026-12-01")).toBe(2); // 화요일
    expect(formatKoreanDate("2026-12-01")).toBe("2026년 12월 1일 (화)");
    expect(seoulStartOfDay("2026-12-01").toISOString()).toBe("2026-11-30T15:00:00.000Z");
  });

  it("날짜 문자열 검증", () => {
    expect(isDateString("2026-12-01")).toBe(true);
    expect(isDateString("2026-02-30")).toBe(false);
    expect(isDateString("2026-12-1")).toBe(false);
    expect(isDateString(20261201)).toBe(false);
    expect(() => addDays("2026-13-01", 1)).toThrow();
  });
});
