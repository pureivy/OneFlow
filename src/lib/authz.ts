import type { DepartmentFunction, Role } from "@/db/schema";

/**
 * 권한의 원본은 app_user.role + is_admin + 소속 부서의 function 이다.
 * 권한 편집 화면·권한 테이블은 없다. 아래 정적 표(PERMISSIONS)가 전부다.
 *
 * 사용법
 * - 화면: `const user = await requireOfficeUser(); if (!can(user, "master.view")) return <Forbidden />;`
 * - Server Action: `const user = await requireActionUser("master.edit");`
 * - 금액: `can(user, "view_amount")` 가 false 면 조회 함수가 금액을 반환하지 않는다(화면에서 숨기는 것으로는 부족).
 *
 * 새 기능을 만들면 Action 에 이름을 추가하고 PERMISSIONS 에 규칙을 등록한다(없으면 타입 오류).
 */
export type AuthUser = {
  id: number;
  role: Role;
  isAdmin: boolean;
  /** 소속 부서의 function. 직원이 없거나 부서가 없으면 null */
  departmentFunction: DepartmentFunction | null;
};

export type Action =
  // 공통
  | "dashboard.view"
  | "settings.password"
  | "view_amount"
  // M0 공용 마스터
  | "master.view"
  // /master 화면의 등록·수정·사용 중지·퇴사 처리·PIN 설정(부서·직원·거래처·품목·창고 공통).
  // 탭별 세분 권한(거래처는 영업, 품목은 생산…)은 두지 않는다. 필요해지면 화면의 canEdit, 액션, 권한 매트릭스를 함께 나눈다.
  | "master.edit"
  | "user.manage" // 계정 생성·비활성·비밀번호 초기화·역할 변경, 로그인 계정이 있는 직원의 퇴사 처리
  // M1 회사정보·소개서
  | "company.view"
  | "company.edit"
  // M2 조직·직무·매뉴얼·인계
  | "duty.view"
  | "duty.edit" // 직무·업무분장·담당자 배정(퇴사 처리는 master.edit + 계정이 있으면 user.manage)
  | "manual.edit"
  | "handover.write"
  // M3 업무
  | "task.view"
  | "task.do" // 내 업무 완료·업무일지
  | "task.assign" // 업무지시·정기업무 템플릿
  // M4 재고
  | "inventory.view"
  | "inventory.edit" // 기초재고·입고·이동
  | "inventory.adjust" // 조정·폐기·LOT 보류/해제
  | "bom.edit"
  | "label.print"
  // 현장 패드
  | "floor.use";

type Rule = {
  /** 허용 역할. ceo 와 is_admin 은 floor 전용 규칙이 아닌 한 항상 허용된다. */
  roles: readonly Role[];
  /** manager·staff 에게 요구하는 부서 function. 없으면 부서 무관. */
  functions?: readonly DepartmentFunction[];
  /** true 면 ceo·is_admin 자동 허용을 끈다(현장 단말 전용 등). */
  exact?: boolean;
};

const OFFICE: readonly Role[] = ["ceo", "manager", "staff"];
const LEADERS: readonly Role[] = ["ceo", "manager"];

export const PERMISSIONS: Record<Action, Rule> = {
  "dashboard.view": { roles: OFFICE },
  "settings.password": { roles: ["ceo", "manager", "staff", "floor"], exact: true },
  view_amount: { roles: OFFICE, functions: ["admin", "sales"] },

  "master.view": { roles: OFFICE },
  "master.edit": { roles: LEADERS, functions: ["admin"] },
  "user.manage": { roles: ["ceo"] },

  "company.view": { roles: OFFICE },
  "company.edit": { roles: LEADERS, functions: ["admin", "sales"] },

  "duty.view": { roles: OFFICE },
  "duty.edit": { roles: LEADERS },
  "manual.edit": { roles: OFFICE },
  "handover.write": { roles: OFFICE },

  "task.view": { roles: OFFICE },
  "task.do": { roles: OFFICE },
  "task.assign": { roles: LEADERS },

  "inventory.view": { roles: ["ceo", "manager", "staff", "floor"] },
  "inventory.edit": { roles: ["manager", "staff", "floor"], functions: ["logistics", "production", "admin"] },
  "inventory.adjust": { roles: LEADERS, functions: ["logistics", "production", "admin"] },
  "bom.edit": { roles: LEADERS, functions: ["production", "admin"] },
  "label.print": { roles: ["ceo", "manager", "staff", "floor"] },

  "floor.use": { roles: ["floor"], exact: true },
};

export function can(user: AuthUser | null | undefined, action: Action): boolean {
  if (!user) return false;
  const rule = PERMISSIONS[action];
  if (rule.exact) return rule.roles.includes(user.role);
  // 현장 단말 계정은 규칙에 floor 가 명시된 경우에만 허용(부서 function 없음)
  if (user.role === "floor") return rule.roles.includes("floor");
  if (user.role === "ceo" || user.isAdmin) return true;
  if (!rule.roles.includes(user.role)) return false;
  if (!rule.functions) return true;
  return user.departmentFunction !== null && rule.functions.includes(user.departmentFunction);
}

export function isOfficeRole(role: Role): boolean {
  return role !== "floor";
}

/** 역할별 첫 화면 */
export function homePathFor(role: Role): string {
  return role === "floor" ? "/floor" : "/dashboard";
}

export const ROLE_LABELS: Record<Role, string> = {
  ceo: "대표",
  manager: "부서장",
  staff: "직원",
  floor: "현장 단말",
};

export const FUNCTION_LABELS: Record<DepartmentFunction, string> = {
  sales: "영업",
  production: "생산",
  logistics: "물류",
  admin: "관리",
  other: "기타",
};

export class ForbiddenError extends Error {
  constructor(message = "이 작업을 할 권한이 없습니다.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export function assertCan(user: AuthUser | null | undefined, action: Action): void {
  if (!can(user, action)) throw new ForbiddenError();
}
