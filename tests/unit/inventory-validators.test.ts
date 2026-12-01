import { describe, expect, it } from "vitest";
import { adjustStockSchema } from "@/modules/inventory/validators";

/** 재고 조정 입력: 증감(delta) 0 은 어떤 표기로 와도 거부하고, 실사(counted) 0 은 받는다(재고를 0 으로 맞추는 조정). */
describe("adjustStockSchema", () => {
  const base = { lotId: "1", warehouseId: "1", reason: "실사 차이" };
  const parse = (mode: string, qty: string) => adjustStockSchema.safeParse({ ...base, mode, qty });

  it("증감 수량 0 은 표기와 상관없이 거부한다", () => {
    for (const zero of ["0", "0.0", "0.000", "-0", "-0.000", "00"]) {
      const result = parse("delta", zero);
      expect(result.success, zero).toBe(false);
      if (!result.success) expect(result.error.issues.map((i) => i.message), zero).toContain("증감 수량은 0 일 수 없습니다.");
    }
  });

  it("0 이 아닌 증감과 실사 수량 0 은 받는다. 실사 수량은 음수일 수 없다", () => {
    expect(parse("delta", "0.001").success).toBe(true);
    expect(parse("delta", "-0.001").success).toBe(true);
    expect(parse("delta", "-5").success).toBe(true);
    expect(parse("counted", "0").success).toBe(true);
    expect(parse("counted", "12.5").success).toBe(true);
    const negative = parse("counted", "-1");
    expect(negative.success).toBe(false);
    if (!negative.success) expect(negative.error.issues.map((i) => i.message)).toContain("실사 수량은 0 이상이어야 합니다.");
  });
});
