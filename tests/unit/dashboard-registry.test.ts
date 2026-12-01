import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/** 현황판 패널 등록부: 패널 파일과 등록부가 어긋나지 않고, 첫 화면에는 "주의 필요"와 숫자만 있다. */
describe("현황판 패널 등록부", () => {
  it("panels/ 의 파일마다 패널이 하나씩 등록돼 있고 key 가 겹치지 않는다", async () => {
    const { DASHBOARD_PANELS } = await import("@/modules/dashboard/registry");
    const files = readdirSync(path.resolve(__dirname, "../../src/modules/dashboard/panels"))
      .filter((name) => name.endsWith(".tsx"))
      .map((name) => name.replace(/\.tsx$/, ""))
      .sort();
    const keys = DASHBOARD_PANELS.map((panel) => panel.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(files);
  });

  it("첫 화면(zone top)은 주의 필요와 숫자 패널뿐이고 주의 필요가 맨 위다", async () => {
    const { DASHBOARD_PANELS } = await import("@/modules/dashboard/registry");
    expect(DASHBOARD_PANELS.filter((panel) => panel.zone === "top").map((panel) => panel.key)).toEqual(["attention", "task-numbers"]);
    expect(DASHBOARD_PANELS[0].key).toBe("attention");
  });

  it("범위: 대표·시스템 관리자는 전체, 부서장은 자기 부서, 직원은 본인. 직원에게는 담당자 없는 직무 패널을 그리지 않는다", async () => {
    const { scopeFor } = await import("@/modules/dashboard/queries");
    const { DASHBOARD_PANELS } = await import("@/modules/dashboard/registry");
    expect(scopeFor({ role: "ceo", isAdmin: false, departmentId: null, employeeId: 1 })).toEqual({ kind: "all" });
    expect(scopeFor({ role: "manager", isAdmin: true, departmentId: 4, employeeId: 2 })).toEqual({ kind: "all" });
    expect(scopeFor({ role: "manager", isAdmin: false, departmentId: 4, employeeId: 2 })).toEqual({ kind: "department", departmentId: 4 });
    expect(scopeFor({ role: "staff", isAdmin: false, departmentId: 4, employeeId: 3 })).toEqual({ kind: "employee", employeeId: 3 });
    expect(scopeFor({ role: "staff", isAdmin: false, departmentId: null, employeeId: null })).toEqual({ kind: "none" });

    const vacant = DASHBOARD_PANELS.find((panel) => panel.key === "vacant-positions")!;
    const ctx = (kind: "all" | "employee") =>
      ({ user: {}, asOf: "2026-12-01", scope: kind === "all" ? { kind } : { kind, employeeId: 3 } }) as never;
    expect(vacant.visible?.(ctx("all"))).toBe(true);
    expect(vacant.visible?.(ctx("employee"))).toBe(false);
  });
});
