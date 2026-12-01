import { describe, expect, it } from "vitest";
import type { DepartmentFunction, Role } from "@/db/schema";
import {
  assertCan,
  assertCanForDepartment,
  can,
  canForDepartment,
  ForbiddenError,
  homePathFor,
  PERMISSIONS,
  type Action,
  type AuthUser,
} from "@/lib/authz";

function user(role: Role, departmentFunction: DepartmentFunction | null = null, isAdmin = false): AuthUser {
  return { id: 1, role, isAdmin, departmentFunction };
}

const FUNCTIONS: DepartmentFunction[] = ["sales", "production", "logistics", "admin", "other"];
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
    expect(can(floor, "inventory.opening")).toBe(false);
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

  it("회사정보: 보기는 사무 전원, 편집은 대표·시스템 관리자·관리 부서장", () => {
    for (const fn of FUNCTIONS) {
      expect(can(user("staff", fn), "company.view"), fn).toBe(true);
      expect(can(user("staff", fn), "company.edit"), fn).toBe(false);
      expect(can(user("manager", fn), "company.edit"), fn).toBe(fn === "admin");
    }
    expect(can(ceo, "company.edit")).toBe(true);
    expect(can(user("staff", "production", true), "company.edit")).toBe(true);
    expect(can(floor, "company.view")).toBe(false);
  });

  it("조직·직무·매뉴얼: 보기는 사무 전원, 편집은 대표·시스템 관리자·부서장(부서 무관하게 진입), 직원 불가", () => {
    for (const fn of FUNCTIONS) {
      expect(can(user("staff", fn), "duty.view"), fn).toBe(true);
      for (const action of ["duty.edit", "manual.edit"] as const) {
        expect(can(user("manager", fn), action), `${action} ${fn}`).toBe(true);
        expect(can(user("staff", fn), action), `${action} ${fn}`).toBe(false);
      }
      // 인계 메모는 담당자 본인이 쓰므로 사무 전원이 진입할 수 있다(본인 여부는 service 가 검사).
      expect(can(user("staff", fn), "handover.write"), fn).toBe(true);
    }
    expect(can(floor, "duty.view")).toBe(false);
    expect(can(floor, "handover.write")).toBe(false);
  });

  it("업무: 내 업무·일지는 사무 전원, 업무지시는 대표·부서장", () => {
    for (const fn of FUNCTIONS) {
      for (const action of ["task.view", "task.do"] as const) {
        expect(can(user("manager", fn), action), `${action} ${fn}`).toBe(true);
        expect(can(user("staff", fn), action), `${action} ${fn}`).toBe(true);
      }
      expect(can(user("manager", fn), "task.assign"), fn).toBe(true);
      expect(can(user("staff", fn), "task.assign"), fn).toBe(false);
    }
    expect(can(ceo, "task.assign")).toBe(true);
    expect(can(user("staff", null), "task.do")).toBe(true);
    for (const action of ["task.view", "task.do", "task.assign"] as const) expect(can(floor, action), action).toBe(false);
  });

  it("재고: 조회는 사무 전원, 기초재고·조정은 대표·시스템 관리자·물류/생산/관리 부서장", () => {
    for (const fn of FUNCTIONS) {
      expect(can(user("manager", fn), "inventory.view"), fn).toBe(true);
      expect(can(user("staff", fn), "inventory.view"), fn).toBe(true);
      const stockFunction = fn === "logistics" || fn === "production" || fn === "admin";
      for (const action of ["inventory.opening", "inventory.adjust"] as const) {
        expect(can(user("manager", fn), action), `${action} ${fn}`).toBe(stockFunction);
        expect(can(user("staff", fn), action), `${action} ${fn}`).toBe(false);
        expect(can(floor, action), action).toBe(false);
      }
      expect(can(user("manager", fn), "bom.edit"), fn).toBe(fn === "production" || fn === "admin");
      expect(can(user("staff", fn), "bom.edit"), fn).toBe(false);
    }
    expect(can(user("staff", null), "inventory.view")).toBe(true);
    expect(can(ceo, "inventory.opening")).toBe(true);
    expect(can(user("staff", "sales", true), "inventory.adjust")).toBe(true);
  });

  it("부서 단위 권한(canForDepartment): 부서장은 자기 부서만, 대표·시스템 관리자는 모든 부서", () => {
    const scoped = (role: Role, fn: DepartmentFunction | null, departmentId: number | null, isAdmin = false) => ({
      ...user(role, fn, isAdmin),
      departmentId,
    });
    const productionManager = scoped("manager", "production", 20);
    for (const action of ["duty.edit", "manual.edit"] as const) {
      expect(canForDepartment(productionManager, action, 20), action).toBe(true);
      expect(canForDepartment(productionManager, action, 10), action).toBe(false);
      expect(canForDepartment(productionManager, action, null), action).toBe(false);
      expect(canForDepartment(scoped("ceo", null, null), action, 10), action).toBe(true);
      expect(canForDepartment(scoped("ceo", null, null), action, null), action).toBe(true);
      expect(canForDepartment(scoped("staff", "admin", 40, true), action, 10), action).toBe(true);
      // 권한 자체가 없으면 자기 부서여도 거부
      expect(canForDepartment(scoped("staff", "production", 20), action, 20), action).toBe(false);
      expect(canForDepartment(scoped("floor", null, null, true), action, 20), action).toBe(false);
      expect(canForDepartment(null, action, 20), action).toBe(false);
    }
    // 관리 부서장이어도 시스템 관리자가 아니면 다른 부서의 직무는 고치지 못한다.
    expect(canForDepartment(scoped("manager", "admin", 40), "duty.edit", 20)).toBe(false);
    expect(() => assertCanForDepartment(productionManager, "duty.edit", 10)).toThrow(ForbiddenError);
    expect(() => assertCanForDepartment(productionManager, "duty.edit", 20)).not.toThrow();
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
