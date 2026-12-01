import { describe, expect, it } from "vitest";
import {
  describeRecurrence,
  lastDayOfMonth,
  monthEndOf,
  monthStartOf,
  occurrenceDates,
  occursOn,
  shiftMonth,
  weekStartOf,
  type RecurrenceRule,
} from "@/modules/work/recurrence";

const base: RecurrenceRule = { frequency: "daily", weekday: null, monthDay: null, skipWeekends: false, startOn: "2026-01-01", endOn: null };

describe("정기업무 반복 규칙", () => {
  it("매일: 2026년 12월은 31건, 주말 제외면 23건(토 4 + 일 4 제외)", () => {
    expect(occurrenceDates(base, "2026-12-01", "2026-12-31")).toHaveLength(31);
    const weekdays = occurrenceDates({ ...base, skipWeekends: true }, "2026-12-01", "2026-12-31");
    expect(weekdays).toHaveLength(23);
    expect(weekdays).not.toContain("2026-12-05"); // 토
    expect(weekdays).not.toContain("2026-12-06"); // 일
    expect(weekdays).toContain("2026-12-07");
  });

  it("매주 화요일: 2026년 12월은 1·8·15·22·29일 5건", () => {
    const rule: RecurrenceRule = { ...base, frequency: "weekly", weekday: 2 };
    expect(occurrenceDates(rule, "2026-12-01", "2026-12-31")).toEqual(["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22", "2026-12-29"]);
    expect(occursOn(rule, "2026-12-02")).toBe(false);
  });

  it("매월: 그 달에 없는 날은 말일로 옮긴다(31일 → 2월 28일·윤년 29일·4월 30일). 달마다 정확히 1건", () => {
    const rule: RecurrenceRule = { ...base, frequency: "monthly", monthDay: 31 };
    expect(occurrenceDates(rule, "2027-01-01", "2027-04-30")).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
    expect(occurrenceDates(rule, "2028-02-01", "2028-02-29")).toEqual(["2028-02-29"]);
    expect(occurrenceDates({ ...rule, monthDay: 30 }, "2027-02-01", "2027-03-31")).toEqual(["2027-02-28", "2027-03-30"]);
    // 말일로 옮긴 달에 원래 날짜(28일)가 따로 생기지 않는다.
    expect(occurrenceDates({ ...rule, monthDay: 29 }, "2027-02-01", "2027-02-28")).toEqual(["2027-02-28"]);
    expect(occurrenceDates({ ...rule, monthDay: 1 }, "2026-12-01", "2026-12-31")).toEqual(["2026-12-01"]);
    for (let month = 1; month <= 12; month++) {
      const from = `2027-${String(month).padStart(2, "0")}-01`;
      expect(occurrenceDates(rule, from, monthEndOf(from)), from).toHaveLength(1);
    }
  });

  it("시작일 전·종료일 뒤에는 생기지 않는다(양 끝 포함)", () => {
    const rule: RecurrenceRule = { ...base, startOn: "2026-12-10", endOn: "2026-12-12" };
    expect(occurrenceDates(rule, "2026-12-01", "2026-12-31")).toEqual(["2026-12-10", "2026-12-11", "2026-12-12"]);
    expect(occurrenceDates(rule, "2026-12-13", "2026-12-12")).toEqual([]);
    expect(occursOn(rule, "2026-12-09")).toBe(false);
    expect(occursOn(rule, "2026-12-13")).toBe(false);
  });

  it("말일·주 시작·달 이동", () => {
    expect(lastDayOfMonth(2026, 12)).toBe(31);
    expect(lastDayOfMonth(2027, 2)).toBe(28);
    expect(lastDayOfMonth(2028, 2)).toBe(29);
    expect(weekStartOf("2026-12-01")).toBe("2026-11-30"); // 화 → 그 주 월요일
    expect(weekStartOf("2026-12-06")).toBe("2026-11-30"); // 일요일은 그 주의 마지막 날
    expect(weekStartOf("2026-12-07")).toBe("2026-12-07");
    expect(monthStartOf("2026-12-17")).toBe("2026-12-01");
    expect(monthEndOf("2027-02-10")).toBe("2027-02-28");
    expect(shiftMonth("2026-12-17", 1)).toBe("2027-01-01");
    expect(shiftMonth("2026-01-31", -1)).toBe("2025-12-01");
  });

  it("표시 문구", () => {
    expect(describeRecurrence({ frequency: "daily", weekday: null, monthDay: null, skipWeekends: true })).toBe("매일(주말 제외)");
    expect(describeRecurrence({ frequency: "weekly", weekday: 2, monthDay: null, skipWeekends: false })).toBe("매주 화요일");
    expect(describeRecurrence({ frequency: "monthly", weekday: null, monthDay: 31, skipWeekends: false })).toBe("매월 31일(없는 달은 말일)");
    expect(describeRecurrence({ frequency: "monthly", weekday: null, monthDay: 1, skipWeekends: false })).toBe("매월 1일");
  });
});
