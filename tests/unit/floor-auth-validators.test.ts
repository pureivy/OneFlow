import { describe, expect, it } from "vitest";
import { FLOOR_PIN_LENGTH, floorWorkerPinSchema } from "@/modules/org/floor-auth-validators";

describe("현장 작업자 PIN 입력 검증", () => {
  it("숫자 4자리와 양의 정수 직원 id 만 받는다", () => {
    expect(FLOOR_PIN_LENGTH).toBe(4);
    expect(floorWorkerPinSchema.parse({ employeeId: "12", pin: "0420" })).toEqual({ employeeId: 12, pin: "0420" });
    for (const pin of ["", "123", "12345", "12a4", " 1234", "１２３４"]) {
      expect(floorWorkerPinSchema.safeParse({ employeeId: "1", pin }).success, pin).toBe(false);
    }
    for (const employeeId of ["", "0", "-1", "1.5", "abc"]) {
      expect(floorWorkerPinSchema.safeParse({ employeeId, pin: "1234" }).success, employeeId).toBe(false);
    }
  });
});
