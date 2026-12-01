import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FLOOR_NAV, OFFICE_NAV, visibleNav, type NavItem } from "@/lib/nav";

const APP = path.resolve(__dirname, "../../src/app");

function pageExists(group: string, href: string): boolean {
  return existsSync(path.join(APP, group, href, "page.tsx"));
}

describe("내비게이션 정의", () => {
  it("노출하는 사무 메뉴는 라우트가 실제로 있다", () => {
    for (const item of OFFICE_NAV.filter((i) => i.enabled)) {
      expect(pageExists("(office)", item.href), item.href).toBe(true);
    }
  });

  it("라우트가 있는 사무 메뉴는 노출 상태다(등록 누락 방지)", () => {
    for (const item of OFFICE_NAV.filter((i) => !i.enabled)) {
      expect(pageExists("(office)", item.href), `${item.href} 는 구현됐는데 enabled 가 false`).toBe(false);
    }
  });

  it("현장 타일도 같은 규칙을 따른다", () => {
    for (const item of FLOOR_NAV) {
      expect(pageExists("(floor)", item.href), item.href).toBe(item.enabled);
    }
  });

  it("경로가 겹치지 않는다", () => {
    const hrefs = [...OFFICE_NAV, ...FLOOR_NAV].map((i) => i.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  it("visibleNav 는 enabled 와 권한으로 거른다", () => {
    const items: NavItem[] = [
      { href: "/a", label: "권한 미지정", icon: "dashboard", milestone: "M0", enabled: true },
      { href: "/b", label: "꺼짐", icon: "dashboard", milestone: "M9", enabled: false },
      { href: "/c", label: "금액", icon: "finance", milestone: "M0", enabled: true, permission: "view_amount" },
      { href: "/d", label: "현장", icon: "stock", milestone: "M0", enabled: true, permission: "floor.use", primary: true },
    ];
    const productionStaff = { id: 1, role: "staff" as const, isAdmin: false, departmentFunction: "production" as const };
    const salesStaff = { id: 2, role: "staff" as const, isAdmin: false, departmentFunction: "sales" as const };
    const floor = { id: 3, role: "floor" as const, isAdmin: false, departmentFunction: null };
    expect(visibleNav(items, productionStaff).map((i) => i.href)).toEqual(["/a"]);
    expect(visibleNav(items, salesStaff).map((i) => i.href)).toEqual(["/a", "/c"]);
    // 권한을 적지 않은 항목은 사무 역할 전체에게만 보인다(현장 단말 제외).
    expect(visibleNav(items, floor)).toEqual([{ href: "/d", label: "현장", icon: "stock", primary: true }]);
  });

  it("현장 타일은 모두 floor.use 권한을 요구한다", () => {
    for (const item of FLOOR_NAV) expect(item.permission, item.href).toBe("floor.use");
  });
});
