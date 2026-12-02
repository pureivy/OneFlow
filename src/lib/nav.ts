import { can, type Action, type AuthUser } from "./authz";

/**
 * 내비게이션 정의(사무 셸·현장 셸 공용 원본).
 *
 * 등록 방법
 * 1. 라우트를 실제로 만든 마일스톤에서 해당 항목의 `enabled` 를 true 로 바꾼다. 없는 경로를 노출하지 않는다.
 * 2. `permission` 에 그 화면을 볼 수 있는 권한(lib/authz.ts 의 Action)을 적는다. 없으면 사무 역할 전체("dashboard.view").
 * 3. 아이콘은 components/shell/nav-icon.tsx 의 ICONS 에 이름을 추가해 쓴다.
 * 폰 하단 탭에는 `primary` 가 true 이고 보이는 항목 중 앞의 4개가 나오고, 나머지는 "전체" 메뉴에 나온다.
 */
export type NavIconName =
  | "dashboard"
  | "today"
  | "tasks"
  | "duties"
  | "company"
  | "master"
  | "orders"
  | "production"
  | "inventory"
  | "shipments"
  | "finance"
  | "reports"
  | "labels"
  | "hr"
  | "payroll"
  | "settings"
  | "receive"
  | "stock";

export type NavItem = {
  href: string;
  label: string;
  icon: NavIconName;
  /** 이 메뉴가 구현되는 마일스톤 */
  milestone: string;
  /** 라우트가 구현되어 노출해도 되는가 */
  enabled: boolean;
  permission?: Action;
  /** 폰 하단 탭 후보 */
  primary?: boolean;
};

export const OFFICE_NAV: readonly NavItem[] = [
  { href: "/dashboard", label: "현황판", icon: "dashboard", milestone: "M0", enabled: true, permission: "dashboard.view", primary: true },
  { href: "/today", label: "오늘 업무", icon: "today", milestone: "M3", enabled: true, permission: "task.do", primary: true },
  { href: "/tasks", label: "업무", icon: "tasks", milestone: "M3", enabled: true, permission: "task.view" },
  { href: "/duties", label: "조직·직무", icon: "duties", milestone: "M2", enabled: true, permission: "duty.view" },
  { href: "/hr", label: "근태·휴가", icon: "hr", milestone: "M13", enabled: true, permission: "hr.self" },
  { href: "/payroll", label: "급여", icon: "payroll", milestone: "M14", enabled: true, permission: "payroll.view" },
  { href: "/orders", label: "발주", icon: "orders", milestone: "M5", enabled: true, permission: "order.view", primary: true },
  { href: "/production", label: "생산", icon: "production", milestone: "M6", enabled: true, permission: "production.view" },
  { href: "/inventory", label: "재고", icon: "inventory", milestone: "M4", enabled: true, permission: "inventory.view", primary: true },
  { href: "/shipments", label: "출고", icon: "shipments", milestone: "M9", enabled: true, permission: "shipment.view" },
  { href: "/finance", label: "구매·재무", icon: "finance", milestone: "M10", enabled: true, permission: "purchase.view" },
  { href: "/reports", label: "보고", icon: "reports", milestone: "M11", enabled: true, permission: "report.view" },
  { href: "/company", label: "회사정보", icon: "company", milestone: "M1", enabled: true, permission: "company.view" },
  { href: "/master", label: "기준정보", icon: "master", milestone: "M0", enabled: true, permission: "master.view", primary: true },
  { href: "/labels", label: "라벨", icon: "labels", milestone: "M8", enabled: true, permission: "label.print" },
  { href: "/settings", label: "설정", icon: "settings", milestone: "M0", enabled: true, permission: "settings.password", primary: true },
];

/** 현장 패드 홈의 큰 타일 */
export const FLOOR_NAV: readonly NavItem[] = [
  { href: "/floor/production", label: "생산", icon: "production", milestone: "M7", enabled: true, permission: "floor.use" },
  { href: "/floor/receive", label: "입고", icon: "receive", milestone: "M8", enabled: true, permission: "floor.use" },
  { href: "/floor/ship", label: "출고", icon: "shipments", milestone: "M9", enabled: true, permission: "floor.use" },
  { href: "/floor/stock", label: "재고 조회", icon: "stock", milestone: "M8", enabled: true, permission: "floor.use" },
];

/** 클라이언트 컴포넌트로 넘기는 최소 형태 */
export type NavLink = Pick<NavItem, "href" | "label" | "icon" | "primary">;

export function visibleNav(items: readonly NavItem[], user: AuthUser): NavLink[] {
  return items
    .filter((item) => item.enabled && can(user, item.permission ?? "dashboard.view"))
    .map(({ href, label, icon, primary }) => ({ href, label, icon, primary }));
}
