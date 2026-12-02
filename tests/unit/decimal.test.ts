import { describe, expect, it } from "vitest";
import { cmp, dec, formatAmount, formatQty, formatWon, isZero, maxDec, parseDecimal, sum, toAmount, toQty } from "@/lib/decimal";

describe("decimal", () => {
  it("문자열 numeric 을 오차 없이 계산한다", () => {
    expect(toQty(dec("0.1").plus("0.2"))).toBe("0.300");
    expect(toAmount(dec("30000").times("200").times("1.1"))).toBe("6600000.00");
    expect(toAmount(sum(["0.10", "0.20", "0.30"]))).toBe("0.60");
  });

  it("DB 자리수에 맞춰 사사오입한다", () => {
    expect(toQty("1.0005")).toBe("1.001");
    expect(toQty("1.0004")).toBe("1.000");
    expect(toAmount("2.005")).toBe("2.01");
    expect(toAmount("-2.005")).toBe("-2.01");
    expect(toAmount(dec("10").div("3"))).toBe("3.33");
  });

  it("천 단위 구분 기호가 있는 입력을 받는다", () => {
    expect(toQty("1,200.5")).toBe("1200.500");
  });

  it("숫자가 아닌 값은 거부한다", () => {
    expect(() => dec("abc")).toThrow();
    expect(() => dec("")).toThrow();
    expect(() => dec("1e5")).toThrow();
    expect(() => dec(Number.NaN)).toThrow();
    expect(parseDecimal("12.5")?.toString()).toBe("12.5");
    expect(parseDecimal("12.5kg")).toBeNull();
    expect(parseDecimal(undefined)).toBeNull();
  });

  it("비교와 0 판정", () => {
    expect(cmp("1.000", "1")).toBe(0);
    expect(cmp("0.999", "1")).toBe(-1);
    expect(cmp("10", "9.999")).toBe(1);
    expect(isZero("0.000")).toBe(true);
    expect(maxDec("0", "-180").toString()).toBe("0");
  });

  it("화면 표시 형식", () => {
    expect(formatQty("1200.500")).toBe("1,200.5");
    expect(formatQty("120.000")).toBe("120");
    expect(formatQty("0.000")).toBe("0");
    expect(formatQty("-1500.250")).toBe("-1,500.25");
    expect(formatQty(null)).toBe("");
    expect(formatAmount("6600000.00")).toBe("6,600,000");
    expect(formatAmount("1234.50")).toBe("1,234.50");
    expect(formatAmount("-3828000")).toBe("-3,828,000");
  });

  it("formatWon: 원 단위로 반올림해 보여 준다(보고 화면용)", () => {
    expect(formatWon("287755.20")).toBe("287,755");
    expect(formatWon("1784082.50")).toBe("1,784,083");
    expect(formatWon("-1784082.50")).toBe("-1,784,083");
    expect(formatWon("6600000.00")).toBe("6,600,000");
    expect(formatWon("-0.40")).toBe("0");
    expect(formatWon("0.49")).toBe("0");
    expect(formatWon(null)).toBe("");
  });
});
