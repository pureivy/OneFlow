import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { DepartmentFunction, Role } from "@/db/schema";
import { can, type AuthUser } from "@/lib/authz";
import { partnerSchema } from "@/modules/company/validators";
import { itemSchema, warehouseSchema } from "@/modules/inventory/validators";
import { firstParam, idParam, pickParam } from "@/modules/master/filters";
import { setActiveSchema } from "@/modules/master/validators";
import { departmentSchema, employeeSchema, issueAccountSchema, pinSchema, resignSchema } from "@/modules/org/validators";

function user(role: Role, departmentFunction: DepartmentFunction | null = null, isAdmin = false): AuthUser {
  return { id: 1, role, isAdmin, departmentFunction };
}

function fieldErrors(schema: z.ZodType, input: unknown): Record<string, string[]> {
  const result = schema.safeParse(input);
  if (result.success) throw new Error("검증이 통과했습니다(실패를 기대).");
  return z.flattenError(result.error).fieldErrors as Record<string, string[]>;
}

describe("기준정보 권한", () => {
  it("조회는 사무 역할 전체, 현장 단말은 불가", () => {
    for (const fn of ["sales", "production", "logistics", "admin", "other"] as const) {
      expect(can(user("staff", fn), "master.view")).toBe(true);
      expect(can(user("manager", fn), "master.view")).toBe(true);
    }
    expect(can(user("floor"), "master.view")).toBe(false);
  });

  it("수정은 대표·시스템 관리자·관리 부서장만", () => {
    expect(can(user("ceo"), "master.edit")).toBe(true);
    expect(can(user("staff", "production", true), "master.edit")).toBe(true);
    expect(can(user("manager", "admin"), "master.edit")).toBe(true);

    expect(can(user("staff", "admin"), "master.edit")).toBe(false);
    for (const fn of ["sales", "production", "logistics", "other"] as const) {
      expect(can(user("manager", fn), "master.edit"), fn).toBe(false);
      expect(can(user("staff", fn), "master.edit"), fn).toBe(false);
    }
    expect(can(user("manager", null), "master.edit")).toBe(false);
    expect(can(user("floor"), "master.edit")).toBe(false);
    expect(can(user("floor", null, true), "master.edit")).toBe(false);
  });

  it("계정 발급·역할 변경은 대표와 시스템 관리자만(관리 부서장이라도 불가)", () => {
    expect(can(user("ceo"), "user.manage")).toBe(true);
    expect(can(user("manager", "admin", true), "user.manage")).toBe(true);
    expect(can(user("manager", "admin"), "user.manage")).toBe(false);
  });
});

describe("기준정보 입력 검증", () => {
  it("부서: 코드는 대문자로 바꾸고 빈 정렬 순서는 0", () => {
    const parsed = departmentSchema.parse({ code: " d50 ", name: " 품질팀 ", function: "production", sortOrder: "" });
    expect(parsed).toEqual({ id: undefined, code: "D50", name: "품질팀", function: "production", sortOrder: 0 });
    expect(departmentSchema.parse({ id: "7", code: "D50", name: "품질팀", function: "other", sortOrder: "30" }).id).toBe(7);
  });

  it("부서: 빠진 값과 잘못된 값에 한국어 오류", () => {
    const errors = fieldErrors(departmentSchema, { code: "", name: "", function: "hr", sortOrder: "-1" });
    expect(errors.code?.[0]).toBe("부서 코드를 입력해 주세요.");
    expect(errors.name?.[0]).toBe("부서명을 입력해 주세요.");
    expect(errors.function?.[0]).toBe("부서 기능을 선택해 주세요.");
    expect(errors.sortOrder?.[0]).toBe("정렬 순서는 0 이상이어야 합니다.");
    expect(fieldErrors(departmentSchema, { code: "영업", name: "x", function: "sales", sortOrder: "0" }).code?.[0]).toBe(
      "영문·숫자·하이픈(-)·밑줄(_)만 쓸 수 있습니다.",
    );
  });

  it("직원: 빈 선택 값은 null, 체크박스는 없으면 false, 퇴사는 고를 수 없다", () => {
    const parsed = employeeSchema.parse({ employeeNo: "s5001", name: "홍길동", departmentId: "", hiredOn: "", email: "", phone: " " });
    expect(parsed).toMatchObject({
      employeeNo: "S5001",
      departmentId: null,
      jobTitle: null,
      status: "active",
      hiredOn: null,
      phone: null,
      email: null,
      isFieldWorker: false,
      note: null,
    });
    expect(employeeSchema.parse({ employeeNo: "S1", name: "a", departmentId: "3", isFieldWorker: "on" })).toMatchObject({
      departmentId: 3,
      isFieldWorker: true,
    });
    const errors = fieldErrors(employeeSchema, { employeeNo: "S1", name: "a", status: "resigned", hiredOn: "2026-02-30", email: "abc" });
    expect(errors.status?.[0]).toBe("재직 상태를 선택해 주세요.");
    expect(errors.hiredOn?.[0]).toBe("날짜 형식이 맞지 않습니다.");
    expect(errors.email?.[0]).toBe("이메일 형식이 맞지 않습니다.");
  });

  it("퇴사일·PIN·계정 역할", () => {
    expect(fieldErrors(resignSchema, { employeeId: "1", resignedOn: "" }).resignedOn?.[0]).toBe("퇴사일을 입력해 주세요.");
    expect(resignSchema.parse({ employeeId: "1", resignedOn: "2026-12-31" })).toEqual({ employeeId: 1, resignedOn: "2026-12-31" });
    expect(fieldErrors(pinSchema, { employeeId: "1", pin: "12a4" }).pin?.[0]).toBe("PIN은 숫자 4자리여야 합니다.");
    // 현장 단말 역할은 직원 계정에 줄 수 없다.
    expect(fieldErrors(issueAccountSchema, { employeeId: "1", role: "floor" }).role?.[0]).toBe("역할을 선택해 주세요.");
    expect(issueAccountSchema.parse({ employeeId: "1", role: "manager" })).toEqual({ employeeId: 1, role: "manager", isAdmin: false });
  });

  it("거래처: 통화는 영문 3자리, 매출처·매입처 중 하나는 필수", () => {
    const base = { code: "c100", name: "[샘플] 거래처", region: "domestic", currency: "krw" };
    expect(partnerSchema.parse({ ...base, isCustomer: "on" })).toMatchObject({
      code: "C100",
      currency: "KRW",
      isCustomer: true,
      isSupplier: false,
      showInBrochure: false,
      country: null,
    });
    expect(fieldErrors(partnerSchema, base).isCustomer?.[0]).toBe("매출처와 매입처 중 하나 이상을 선택해 주세요.");
    expect(fieldErrors(partnerSchema, { ...base, isSupplier: "on", currency: "원" }).currency?.[0]).toBe(
      "통화는 영문 3자리 코드로 입력해 주세요(예: KRW, USD).",
    );
  });

  it("품목: 안전재고는 numeric(14,3) 문자열, 바코드는 줄 단위로 나눠 중복을 합친다", () => {
    const parsed = itemSchema.parse({
      code: "fg-900",
      name: "[샘플] 품목",
      itemType: "finished",
      unit: "박스",
      storageCondition: "frozen",
      safetyStock: "1,250.5",
      shelfLifeDays: "365",
      showInBrochure: "on",
      brochureText: " 문구 ",
      barcodes: "8801234567890\n8801234567891, 8801234567890\n\n",
    });
    expect(parsed).toMatchObject({
      code: "FG-900",
      safetyStock: "1250.500",
      shelfLifeDays: 365,
      showInBrochure: true,
      brochureText: "문구",
      barcodes: ["8801234567890", "8801234567891"],
    });
    const empty = itemSchema.parse({ code: "A1", name: "a", itemType: "raw", unit: "kg", storageCondition: "ambient", safetyStock: "", shelfLifeDays: "" });
    expect(empty).toMatchObject({ safetyStock: "0.000", shelfLifeDays: null, barcodes: [], showInBrochure: false });
  });

  it("품목: 음수·소수 넷째 자리·문자 바코드·0일을 거부한다", () => {
    const base = { code: "A1", name: "a", itemType: "raw", unit: "kg", storageCondition: "ambient" };
    expect(fieldErrors(itemSchema, { ...base, safetyStock: "-1" }).safetyStock?.[0]).toBe("안전재고는 0 이상이어야 합니다.");
    expect(fieldErrors(itemSchema, { ...base, safetyStock: "1.2345" }).safetyStock?.[0]).toBe(
      "안전재고는 소수 셋째 자리까지 입력할 수 있습니다.",
    );
    expect(fieldErrors(itemSchema, { ...base, safetyStock: "많이" }).safetyStock?.[0]).toBe("안전재고를 숫자로 입력해 주세요.");
    expect(fieldErrors(itemSchema, { ...base, safetyStock: "1", shelfLifeDays: "0" }).shelfLifeDays?.[0]).toBe(
      "소비기한 기준일수는 1일 이상이어야 합니다.",
    );
    expect(fieldErrors(itemSchema, { ...base, safetyStock: "1", barcodes: "88-01" }).barcodes?.[0]).toBe(
      "바코드는 숫자만 30자리까지 입력할 수 있습니다.",
    );
    expect(fieldErrors(itemSchema, { ...base, itemType: "box", safetyStock: "1" }).itemType?.[0]).toBe("품목 유형을 선택해 주세요.");
  });

  it("창고·사용 전환", () => {
    expect(warehouseSchema.parse({ code: "wh-x", name: "창고", storageCondition: "chilled" })).toEqual({
      id: undefined,
      code: "WH-X",
      name: "창고",
      storageCondition: "chilled",
    });
    expect(fieldErrors(warehouseSchema, { code: "WH-X", name: "창고", storageCondition: "warm" }).storageCondition?.[0]).toBe(
      "보관 조건을 선택해 주세요.",
    );
    expect(setActiveSchema.parse({ id: "3", isActive: "false" })).toEqual({ id: 3, isActive: false });
    expect(setActiveSchema.safeParse({ id: "", isActive: "false" }).success).toBe(false);
    expect(setActiveSchema.safeParse({ id: "3", isActive: "maybe" }).success).toBe(false);
  });
});

describe("목록 필터 파라미터", () => {
  it("허용 목록 밖의 값은 기본값으로", () => {
    expect(pickParam("inactive", ["all", "active", "inactive"] as const, "all")).toBe("inactive");
    expect(pickParam("drop table", ["all", "active", "inactive"] as const, "all")).toBe("all");
    expect(pickParam(["active", "inactive"], ["all", "active", "inactive"] as const, "all")).toBe("active");
    expect(firstParam(undefined)).toBe("");
    expect(firstParam("  제품 ")).toBe("제품");
    expect(idParam("12")).toBe(12);
    expect(idParam("0")).toBeNull();
    expect(idParam("1; drop")).toBeNull();
  });
});
