import { describe, expect, it } from "vitest";
import type { DepartmentFunction, Role } from "@/db/schema";
import { assertCan, can, ForbiddenError, homePathFor, PERMISSIONS, type Action, type AuthUser } from "@/lib/authz";

function user(role: Role, departmentFunction: DepartmentFunction | null = null, isAdmin = false): AuthUser {
  return { id: 1, role, isAdmin, departmentFunction };
}

const ceo = user("ceo");
const floor = user("floor");
const ACTIONS = Object.keys(PERMISSIONS) as Action[];

describe("can", () => {
  it("로그인하지 않았으면 모두 거부", () => {
    for (const action of ACTIONS) expect(can(null, action)).toBe(false);
  });

  it("대표는 현장 단말 전용을 뺀 모든 권한을 가진다", () => {
    for (const action of ACTIONS) {
      expect(can(ceo, action), action).toBe(action !== "floor.use");
    }
  });

  it("is_admin 은 부서와 무관하게 사무 권한 전체를 가진다", () => {
    const admin = user("staff", "other", true);
    for (const action of ACTIONS) {
      expect(can(admin, action), action).toBe(action !== "floor.use");
    }
  });

  it("현장 단말은 명시된 권한만 가진다", () => {
    const allowed = ACTIONS.filter((a) => can(floor, a)).sort();
    expect(allowed).toEqual(["floor.use", "inventory.edit", "inventory.view", "label.print", "settings.password"]);
    expect(can(floor, "dashboard.view")).toBe(false);
    expect(can(floor, "master.view")).toBe(false);
    expect(can(floor, "view_amount")).toBe(false);
  });

  it("is_admin 이어도 현장 단말 계정은 사무 권한을 얻지 못한다", () => {
    expect(can(user("floor", null, true), "master.view")).toBe(false);
  });

  it("금액 조회(view_amount)는 대표·관리·영업만", () => {
    expect(can(ceo, "view_amount")).toBe(true);
    expect(can(user("manager", "admin"), "view_amount")).toBe(true);
    expect(can(user("staff", "admin"), "view_amount")).toBe(true);
    expect(can(user("staff", "sales"), "view_amount")).toBe(true);
    expect(can(user("manager", "production"), "view_amount")).toBe(false);
    expect(can(user("staff", "logistics"), "view_amount")).toBe(false);
    expect(can(user("staff", null), "view_amount")).toBe(false);
  });

  it("기준정보: 보기는 사무 전원, 수정은 대표·관리 부서장, 계정 관리는 대표·시스템 관리자", () => {
    expect(can(user("staff", "production"), "master.view")).toBe(true);
    expect(can(user("manager", "admin"), "master.edit")).toBe(true);
    expect(can(user("staff", "admin"), "master.edit")).toBe(false);
    expect(can(user("manager", "sales"), "master.edit")).toBe(false);
    expect(can(user("staff", "sales"), "master.edit")).toBe(false);
    expect(can(user("manager", "production"), "master.edit")).toBe(false);
    expect(can(user("manager", "admin"), "user.manage")).toBe(false);
    expect(can(user("manager", "admin", true), "user.manage")).toBe(true);
  });

  it("회사정보 수정은 직원 불가", () => {
    expect(can(user("staff", "admin"), "company.edit")).toBe(false);
    expect(can(user("manager", "admin"), "company.edit")).toBe(true);
    expect(can(user("staff", "admin"), "company.view")).toBe(true);
  });

  it("assertCan 은 권한이 없으면 ForbiddenError", () => {
    expect(() => assertCan(user("staff", "production"), "user.manage")).toThrow(ForbiddenError);
    expect(() => assertCan(ceo, "user.manage")).not.toThrow();
  });

  it("역할별 첫 화면", () => {
    expect(homePathFor("ceo")).toBe("/dashboard");
    expect(homePathFor("staff")).toBe("/dashboard");
    expect(homePathFor("floor")).toBe("/floor");
  });
});
