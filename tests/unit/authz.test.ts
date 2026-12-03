import { describe, expect, it } from "vitest";
import type { DepartmentFunction, Role } from "@/db/schema";
import {
  assertCan,
  assertCanForDepartment,
  can,
  canForDepartment,
  ForbiddenError,
  functionsGranting,
  grantedFunctions,
  homePathFor,
  PERMISSIONS,
  type Action,
  type AuthUser,
} from "@/lib/authz";

function user(role: Role, departmentFunction: DepartmentFunction | null = null, isAdmin = false): AuthUser {
  return { id: 1, role, isAdmin, departmentFunction };
}

/** 기본 부서 기능(아래 표들의 기대값이 이것을 기준으로 쓴다). 합친 기능 `sales_logistics`는 "영업·물류 합친 기능" 블록이 따로 본다. */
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
    expect(allowed).toEqual([
      "attendance.punch",
      "floor.inventory",
      "floor.use",
      "inventory.edit",
      "inventory.view",
      "label.print",
      "production.record",
      "settings.password",
      "shipment.scan",
    ]);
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

  // ── M5~M9 (스키마 차선에서 미리 등록) ──
  const MANAGER_AND_STAFF = ["manager", "staff"] as const;

  it("발주: 조회는 사무 전원(현장 단말 불가), 등록·변경은 대표·시스템 관리자·영업 부서장/직원", () => {
    for (const fn of FUNCTIONS) {
      for (const role of MANAGER_AND_STAFF) {
        expect(can(user(role, fn), "order.view"), `${role} ${fn}`).toBe(true);
        expect(can(user(role, fn), "order.edit"), `${role} ${fn}`).toBe(fn === "sales");
      }
    }
    expect(can(user("staff", null), "order.view")).toBe(true);
    expect(can(user("staff", null), "order.edit")).toBe(false);
    expect(can(ceo, "order.edit")).toBe(true);
    expect(can(user("staff", "logistics", true), "order.edit")).toBe(true);
    expect(can(floor, "order.view")).toBe(false);
    expect(can(floor, "order.edit")).toBe(false);
  });

  it("영업 진행: 등록·수정은 영업, 조회는 금액 조회 범위(영업·관리)와 같다", () => {
    for (const fn of FUNCTIONS) {
      for (const role of MANAGER_AND_STAFF) {
        expect(can(user(role, fn), "lead.edit"), `${role} ${fn}`).toBe(fn === "sales");
        expect(can(user(role, fn), "lead.view"), `${role} ${fn}`).toBe(can(user(role, fn), "view_amount"));
      }
    }
    expect(can(ceo, "lead.edit")).toBe(true);
    expect(can(floor, "lead.view")).toBe(false);
    expect(can(floor, "lead.edit")).toBe(false);
  });

  it("생산: 조회는 사무 전원, 계획·지시는 대표·생산 부서장/직원, 실적 등록은 생산 사무와 현장 단말", () => {
    for (const fn of FUNCTIONS) {
      for (const role of MANAGER_AND_STAFF) {
        expect(can(user(role, fn), "production.view"), `${role} ${fn}`).toBe(true);
        expect(can(user(role, fn), "production.plan"), `${role} ${fn}`).toBe(fn === "production");
        expect(can(user(role, fn), "production.record"), `${role} ${fn}`).toBe(fn === "production");
      }
    }
    expect(can(ceo, "production.plan")).toBe(true);
    expect(can(ceo, "production.record")).toBe(true);
    expect(can(floor, "production.record")).toBe(true);
    expect(can(floor, "production.plan")).toBe(false);
    expect(can(floor, "production.view")).toBe(false);
  });

  it("품질 기록 확인·LOT 보류 해제: 생산·관리 부서장 이상", () => {
    for (const fn of FUNCTIONS) {
      expect(can(user("manager", fn), "qc.verify"), fn).toBe(fn === "production" || fn === "admin");
      expect(can(user("staff", fn), "qc.verify"), fn).toBe(false);
    }
    expect(can(ceo, "qc.verify")).toBe(true);
    expect(can(user("staff", "sales", true), "qc.verify")).toBe(true);
    expect(can(floor, "qc.verify")).toBe(false);
  });

  it("현장 재고(입고·이동·조정·폐기 등록): 현장 단말과 물류·생산 사무. 폐기 승인은 물류·생산·관리 부서장 이상", () => {
    for (const fn of FUNCTIONS) {
      const field = fn === "logistics" || fn === "production";
      for (const role of MANAGER_AND_STAFF) {
        expect(can(user(role, fn), "floor.inventory"), `${role} ${fn}`).toBe(field);
      }
      expect(can(user("manager", fn), "inventory.scrap.approve"), fn).toBe(field || fn === "admin");
      expect(can(user("staff", fn), "inventory.scrap.approve"), fn).toBe(false);
      // 폐기 승인자는 사무의 조정·폐기 권한자와 같다.
      for (const role of MANAGER_AND_STAFF) {
        expect(can(user(role, fn), "inventory.scrap.approve"), `${role} ${fn}`).toBe(can(user(role, fn), "inventory.adjust"));
      }
    }
    expect(can(floor, "floor.inventory")).toBe(true);
    expect(can(ceo, "floor.inventory")).toBe(true);
    // 현장 단말은 폐기를 등록할 수 있을 뿐 스스로 승인하지 못한다.
    expect(can(floor, "inventory.scrap.approve")).toBe(false);
    expect(can(user("floor", null, true), "inventory.scrap.approve")).toBe(false);
    expect(can(ceo, "inventory.scrap.approve")).toBe(true);
  });

  it("출고: 조회는 사무 전원, 계획·확정은 대표·물류 부서장/직원, 스캔은 물류 사무와 현장 단말", () => {
    for (const fn of FUNCTIONS) {
      for (const role of MANAGER_AND_STAFF) {
        expect(can(user(role, fn), "shipment.view"), `${role} ${fn}`).toBe(true);
        expect(can(user(role, fn), "shipment.plan"), `${role} ${fn}`).toBe(fn === "logistics");
        expect(can(user(role, fn), "shipment.scan"), `${role} ${fn}`).toBe(fn === "logistics");
      }
    }
    expect(can(ceo, "shipment.plan")).toBe(true);
    expect(can(floor, "shipment.scan")).toBe(true);
    expect(can(floor, "shipment.plan")).toBe(false);
    expect(can(floor, "shipment.view")).toBe(false);
  });

  it("반품 처리는 물류·영업. 거래명세서 열람(view_amount)과 현장 단말 계정 관리(user.manage)는 기존 권한을 그대로 쓴다", () => {
    for (const fn of FUNCTIONS) {
      for (const role of MANAGER_AND_STAFF) {
        expect(can(user(role, fn), "return.manage"), `${role} ${fn}`).toBe(fn === "logistics" || fn === "sales");
      }
    }
    expect(can(ceo, "return.manage")).toBe(true);
    expect(can(floor, "return.manage")).toBe(false);
    // 명세서·단말 관리를 위한 별도 권한 이름은 만들지 않는다(같은 규칙이 두 군데에서 어긋나지 않게).
    expect(ACTIONS.filter((a) => /statement|terminal|device/.test(a))).toEqual([]);
    // 출고를 확정하는 물류 직원도 명세서(금액)는 보지 못한다.
    expect(can(user("staff", "logistics"), "shipment.plan")).toBe(true);
    expect(can(user("staff", "logistics"), "view_amount")).toBe(false);
    expect(can(user("manager", "logistics"), "user.manage")).toBe(false);
    expect(can(ceo, "user.manage")).toBe(true);
  });

  it("재무: 조회는 금액 조회 범위(영업·관리), 입금·지급·기타비용·단가 입력은 대표·시스템 관리자·관리 부서장/직원", () => {
    for (const role of ["manager", "staff"] as const) {
      for (const fn of FUNCTIONS) {
        expect(can(user(role, fn), "finance.view"), `${role}/${fn}`).toBe(can(user(role, fn), "view_amount"));
        expect(can(user(role, fn), "finance.edit"), `${role}/${fn}`).toBe(fn === "admin");
      }
    }
    expect(can(user("staff", "sales"), "finance.view")).toBe(true);
    expect(can(user("manager", "sales"), "finance.edit")).toBe(false);
    expect(can(user("staff", null), "finance.view")).toBe(false);
    for (const action of ["finance.view", "finance.edit"] as const) {
      expect(can(ceo, action), action).toBe(true);
      expect(can(user("staff", "other", true), action), action).toBe(true);
      expect(can(floor, action), action).toBe(false);
    }
  });

  it("구매발주: 조회는 사무 전원(현장 단말 불가), 등록은 대표·시스템 관리자·관리/생산/물류 부서장·직원", () => {
    for (const role of ["manager", "staff"] as const) {
      for (const fn of FUNCTIONS) {
        expect(can(user(role, fn), "purchase.view"), `${role}/${fn}`).toBe(true);
        expect(can(user(role, fn), "purchase.edit"), `${role}/${fn}`).toBe(["admin", "production", "logistics"].includes(fn));
      }
    }
    expect(can(user("staff", null), "purchase.view")).toBe(true);
    expect(can(user("staff", null), "purchase.edit")).toBe(false);
    // 구매발주를 등록하는 생산·물류는 금액을 보지 못한다(단가는 비워 두고 금액 권한자가 채운다).
    expect(can(user("manager", "production"), "view_amount")).toBe(false);
    for (const action of ["purchase.view", "purchase.edit"] as const) {
      expect(can(ceo, action), action).toBe(true);
      expect(can(floor, action), action).toBe(false);
    }
  });

  it("수익성·손익·내보내기는 금액 조회 범위, 가져오기는 기준정보 수정 범위와 같다", () => {
    for (const role of ["manager", "staff"] as const) {
      for (const fn of [...FUNCTIONS, null]) {
        const who = user(role, fn);
        expect(can(who, "report.view"), `${role}/${fn}`).toBe(can(who, "view_amount"));
        expect(can(who, "export.run"), `${role}/${fn}`).toBe(can(who, "view_amount"));
        expect(can(who, "import.run"), `${role}/${fn}`).toBe(can(who, "master.edit"));
      }
    }
    expect(can(user("manager", "admin"), "import.run")).toBe(true);
    expect(can(user("staff", "admin"), "import.run")).toBe(false);
    expect(can(user("staff", "sales"), "export.run")).toBe(true);
    expect(can(user("manager", "logistics"), "report.view")).toBe(false);
    for (const action of ["report.view", "export.run", "import.run"] as const) {
      expect(can(ceo, action), action).toBe(true);
      expect(can(user("staff", "other", true), action), action).toBe(true);
      expect(can(floor, action), action).toBe(false);
    }
  });

  it("M13 근태·휴가: 출퇴근은 사무 전원과 현장 단말, 관리는 관리 부서, 설정은 관리 부서장만", () => {
    for (const fn of [...FUNCTIONS, null]) {
      for (const role of ["manager", "staff"] as const) {
        const who = user(role, fn);
        expect(can(who, "attendance.punch"), `${role}/${fn}`).toBe(true);
        expect(can(who, "hr.self"), `${role}/${fn}`).toBe(true);
        expect(can(who, "attendance.team"), `${role}/${fn}`).toBe(role === "manager");
        expect(can(who, "hr.manage"), `${role}/${fn}`).toBe(fn === "admin");
        expect(can(who, "hr.settings"), `${role}/${fn}`).toBe(role === "manager" && fn === "admin");
      }
    }
    for (const action of ["attendance.punch", "hr.self", "attendance.team", "hr.manage", "hr.settings"] as const) {
      expect(can(ceo, action), action).toBe(true);
      expect(can(user("staff", "other", true), action), action).toBe(true);
      // 현장 단말은 출퇴근만(패드 액션이 requireFloorWorker 로 PIN 작업자를 확인한다)
      expect(can(floor, action), action).toBe(action === "attendance.punch");
    }
    // attendance.team 의 부서 범위: 부서장은 자기 부서만(전 직원 범위는 hr.manage 가 따로 준다).
    const productionManager = { ...user("manager", "production"), departmentId: 20 };
    expect(canForDepartment(productionManager, "attendance.team", 20)).toBe(true);
    expect(canForDepartment(productionManager, "attendance.team", 10)).toBe(false);
    expect(canForDepartment({ ...user("staff", "production"), departmentId: 20 }, "attendance.team", 20)).toBe(false);
    expect(canForDepartment({ ...user("ceo", null), departmentId: null }, "attendance.team", 10)).toBe(true);
  });

  it("M14 급여: payroll.view 는 진입 권한일 뿐이다(사무 전원, 현장 단말 불가). 금액 권한은 이 표에 없다", () => {
    for (const fn of [...FUNCTIONS, null]) {
      for (const role of ["manager", "staff"] as const) {
        expect(can(user(role, fn), "payroll.view"), `${role}/${fn}`).toBe(true);
      }
    }
    expect(can(ceo, "payroll.view")).toBe(true);
    expect(can(user("staff", "other", true), "payroll.view")).toBe(true);
    expect(can(floor, "payroll.view")).toBe(false);
    // 급여대장·입력·확정·담당자 지정은 PERMISSIONS 의 규칙으로 만들지 않는다(대표 + 지정 담당자 — canPayroll).
    // 규칙으로 두면 대표·시스템 관리자가 자동으로 통과하는데, 시스템 관리자는 급여 금액을 보면 안 된다.
    expect(Object.keys(PERMISSIONS).filter((name) => name.startsWith("payroll."))).toEqual(["payroll.view"]);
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

  describe("영업·물류 합친 기능(sales_logistics — 영업관리 온라인팀이 물류를 맡는다)", () => {
    it("모든 권한에서 영업 권한과 물류 권한의 합집합이고, 그 밖의 것은 없다", () => {
      for (const role of ["manager", "staff"] as const) {
        for (const action of ACTIONS) {
          const expected = can(user(role, "sales"), action) || can(user(role, "logistics"), action);
          expect(can(user(role, "sales_logistics"), action), `${role} ${action}`).toBe(expected);
        }
      }
    });

    it("발주 입력·금액 조회와 출고계획·출고 스캔·재고 입고를 함께 갖는다", () => {
      const staff = user("staff", "sales_logistics");
      for (const action of ["order.edit", "view_amount", "finance.view", "shipment.plan", "shipment.scan", "inventory.edit", "floor.inventory", "return.manage"] as const) {
        expect(can(staff, action), action).toBe(true);
      }
      // 관리·생산의 것은 없다
      for (const action of ["master.edit", "finance.edit", "production.plan", "hr.manage", "user.manage", "floor.use"] as const) {
        expect(can(staff, action), action).toBe(false);
      }
      // 부서장 전용(재고 조정·폐기 승인)은 부서장만
      expect(can(staff, "inventory.adjust")).toBe(false);
      expect(can(user("manager", "sales_logistics"), "inventory.adjust")).toBe(true);
    });

    it("기능 풀기와 역방향 찾기", () => {
      expect(grantedFunctions("sales_logistics")).toEqual(["sales", "logistics"]);
      for (const fn of FUNCTIONS) expect(grantedFunctions(fn)).toEqual([fn]);
      expect(functionsGranting("logistics").sort()).toEqual(["logistics", "sales_logistics"]);
      expect(functionsGranting("sales").sort()).toEqual(["sales", "sales_logistics"]);
      expect(functionsGranting("production")).toEqual(["production"]);
    });

    it("권한 규칙은 합친 기능을 직접 쓰지 않는다", () => {
      for (const action of ACTIONS) {
        expect((PERMISSIONS[action].functions ?? []) as readonly string[], action).not.toContain("sales_logistics");
      }
    });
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
