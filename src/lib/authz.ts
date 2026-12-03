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
  | "company.view" // 회사정보 조회·회사소개서 PDF 내려받기
  | "company.edit" // 기본현황·연혁·인증·특허·전시회·수출 실적·소개서 노출 설정
  // M2 조직·직무·매뉴얼·인계
  | "duty.view"
  // 직무·업무분장·담당자 배정·인계 확정. 부서장은 자기 부서만(canForDepartment 로 대상 부서를 검사).
  // 퇴사 처리는 master.edit + 계정이 있으면 user.manage.
  | "duty.edit"
  | "manual.edit" // 매뉴얼 작성·개정·보관. 부서장은 자기 부서만(canForDepartment)
  | "handover.write" // 인계 메모 작성(현재 담당자 본인 — 본인 여부는 service 가 검사)·인수 확인
  // M3 업무
  | "task.view"
  | "task.do" // 내 업무 추가·완료·업무일지·주간/월간 계획 메모
  | "task.assign" // 업무지시·정기업무 템플릿(대표·부서장. 부서 제한 없음)
  // M4 재고
  | "inventory.view"
  | "inventory.opening" // 기초재고 등록
  | "inventory.edit" // 입고·이동(M8)
  | "inventory.adjust" // 조정·폐기·LOT 보류/해제
  | "bom.edit"
  | "label.print"
  // M5 발주·영업 진행
  | "order.view" // 발주 현황 보드·발주 상세(사무 전원. 현장 단말 불가). 금액은 view_amount 가 따로 가른다
  | "order.edit" // 발주 등록·변경·취소, 거래처별 판매 단가
  | "lead.view" // 영업 진행 조회(예상 금액이 있어 view_amount 와 같은 범위)
  | "lead.edit" // 영업 진행 등록·수정
  // M6~M7 생산
  | "production.view" // 생산계획·지시·실적·품질기록 조회(사무 전원)
  | "production.plan" // 생산계획·지시 등록·변경·취소·완료
  | "production.record" // 생산 실적·투입·작업시간·품질 점검 기록 등록(생산 사무 + 현장 단말의 작업자 서브세션)
  | "qc.verify" // 품질 기록 확인(부서장)·품질 보류 LOT 해제·점검 항목 관리
  // M8 재고 운영(현장)
  | "floor.inventory" // 패드의 입고·이동·조정·폐기 등록(현장 단말의 작업자 서브세션 + 물류·생산 사무)
  | "inventory.scrap.approve" // 폐기 승인(부서장 이상). 패드 폐기는 승인자의 PIN 확인이 있어야 기록된다
  // M9 출고·물류
  | "shipment.view" // 출고계획·출고 내역·배송 조회(사무 전원)
  | "shipment.plan" // 출고계획 등록·변경·취소·확정, 배송 정보
  | "shipment.scan" // 출고 스캔·패드 확정(현장 단말의 작업자 서브세션 + 물류 사무)
  | "return.manage" // 반품·교환 접수·입고·검수
  // M10 재무·구매
  | "finance.view" // /finance 조회: 매출·매입·입금·지급·거래처 잔액(view_amount 와 같은 범위)
  | "finance.edit" // 입금·지급·기타비용 등록, 단가 미입력 입고의 단가 입력(관리 부서장·직원)
  | "purchase.view" // 구매발주 조회(사무 전원). 금액은 view_amount 가 따로 가른다
  | "purchase.edit" // 구매발주 등록·변경·취소·종결(관리·생산·물류 부서장·직원)
  // M11 수익성·손익·내보내기·가져오기
  | "report.view" // 생산원가·수익성·월 손익·자금 현황(view_amount 와 같은 범위)
  | "export.run" // 내보내기(금액이 담기므로 view_amount 와 같은 범위)
  | "import.run" // 가져오기(기준정보를 바꾸므로 master.edit 와 같은 범위)
  // M13 근태·휴가
  | "attendance.punch" // 출근·퇴근 기록(사무 전원 + 현장 단말의 작업자 서브세션). 사무 액션은 단말을 거부하고 본인 것만 찍는다
  | "hr.self" // /hr 진입, 내 근태, 내 휴가 신청·취소, 내 연차(사무 전원)
  | "attendance.team" // 부서 근태 조회, 휴가 등록·승인·반려. 부서장은 자기 부서만(canForDepartment)
  | "hr.manage" // 전 직원 근태 조회·정정, 근무 형태, 회사 휴일, 연차 부여, 휴가 등록, 월 근태 집계표·CSV(관리 부서장·직원)
  | "hr.settings" // 근태 설정 편집(시간 집계를 바꾸는 값이라 관리 부서장만. 직원 제외)
  // M14 급여 기록
  // /payroll 진입과 "내 명세"(사무 전원). **급여 금액을 보는 권한이 아니다** — 급여대장·입력·확정은 이 표의 파생 규칙이 아니라
  // 명시적 지정(대표 + 대표가 지정한 담당자. modules/hr/payroll-access.ts 의 canPayroll)으로 가른다. is_admin 은 그 지정을 통과하지 못한다.
  | "payroll.view"
  // 현장 패드
  | "floor.use";

type Rule = {
  /** 허용 역할. ceo 와 is_admin 은 floor 전용 규칙이 아닌 한 항상 허용된다. */
  roles: readonly Role[];
  /** manager·staff 에게 요구하는 부서 function(기본 기능만. 합친 기능은 `grantedFunctions`가 푼다). 없으면 부서 무관. */
  functions?: readonly BaseDepartmentFunction[];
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
  "company.edit": { roles: LEADERS, functions: ["admin"] },

  "duty.view": { roles: OFFICE },
  "duty.edit": { roles: LEADERS },
  "manual.edit": { roles: LEADERS },
  "handover.write": { roles: OFFICE },

  "task.view": { roles: OFFICE },
  "task.do": { roles: OFFICE },
  "task.assign": { roles: LEADERS },

  "inventory.view": { roles: ["ceo", "manager", "staff", "floor"] },
  "inventory.opening": { roles: LEADERS, functions: ["logistics", "production", "admin"] },
  "inventory.edit": { roles: ["manager", "staff", "floor"], functions: ["logistics", "production", "admin"] },
  "inventory.adjust": { roles: LEADERS, functions: ["logistics", "production", "admin"] },
  "bom.edit": { roles: LEADERS, functions: ["production", "admin"] },
  "label.print": { roles: ["ceo", "manager", "staff", "floor"] },

  "order.view": { roles: OFFICE },
  "order.edit": { roles: OFFICE, functions: ["sales"] },
  "lead.view": { roles: OFFICE, functions: ["sales", "admin"] },
  "lead.edit": { roles: OFFICE, functions: ["sales"] },

  "production.view": { roles: OFFICE },
  "production.plan": { roles: OFFICE, functions: ["production"] },
  "production.record": { roles: ["manager", "staff", "floor"], functions: ["production"] },
  "qc.verify": { roles: LEADERS, functions: ["production", "admin"] },

  "floor.inventory": { roles: ["manager", "staff", "floor"], functions: ["logistics", "production"] },
  "inventory.scrap.approve": { roles: LEADERS, functions: ["logistics", "production", "admin"] },

  "shipment.view": { roles: OFFICE },
  "shipment.plan": { roles: OFFICE, functions: ["logistics"] },
  "shipment.scan": { roles: ["manager", "staff", "floor"], functions: ["logistics"] },
  "return.manage": { roles: OFFICE, functions: ["logistics", "sales"] },

  "finance.view": { roles: OFFICE, functions: ["admin", "sales"] },
  "finance.edit": { roles: OFFICE, functions: ["admin"] },
  "purchase.view": { roles: OFFICE },
  "purchase.edit": { roles: OFFICE, functions: ["admin", "production", "logistics"] },

  "report.view": { roles: OFFICE, functions: ["admin", "sales"] },
  "export.run": { roles: OFFICE, functions: ["admin", "sales"] },
  "import.run": { roles: LEADERS, functions: ["admin"] },

  "attendance.punch": { roles: ["ceo", "manager", "staff", "floor"] },
  "hr.self": { roles: OFFICE },
  "attendance.team": { roles: LEADERS },
  "hr.manage": { roles: OFFICE, functions: ["admin"] },
  "hr.settings": { roles: LEADERS, functions: ["admin"] },

  "payroll.view": { roles: OFFICE },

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
  const required = rule.functions;
  return user.departmentFunction !== null && grantedFunctions(user.departmentFunction).some((fn) => required.includes(fn));
}

/**
 * 부서 단위 권한("해당 부서장"). `can(user, action)` 을 통과하고, 대표·시스템 관리자이거나 대상이 자기 부서일 때만 true.
 * duty.edit / manual.edit 처럼 "부서장은 자기 부서만"인 권한에 쓴다.
 *
 * - Server Action 은 먼저 `requireActionUser("duty.edit")` 로 들어오고, 대상 부서를 알게 된 뒤(service 안에서)
 *   `assertCanForDepartment(actor, "duty.edit", departmentId)` 를 부른다(권한 매트릭스는 진입 권한만 본다).
 * - 화면의 버튼 노출도 같은 함수로 정한다.
 * - departmentId 가 null(부서 없는 대상)이면 대표·시스템 관리자만 통과한다.
 */
export function canForDepartment(
  user: (AuthUser & { departmentId: number | null }) | null | undefined,
  action: Action,
  departmentId: number | null,
): boolean {
  if (!user || !can(user, action)) return false;
  if (user.role === "ceo" || user.isAdmin) return true;
  return departmentId !== null && user.departmentId === departmentId;
}

export function assertCanForDepartment(
  user: (AuthUser & { departmentId: number | null }) | null | undefined,
  action: Action,
  departmentId: number | null,
): void {
  if (!canForDepartment(user, action, departmentId)) {
    throw new ForbiddenError("자기 부서의 항목만 처리할 수 있습니다.");
  }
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
  sales_logistics: "영업·물류",
};

/** 권한 규칙(`PERMISSIONS`)에 쓰는 기본 부서 기능. 합친 기능(`sales_logistics`)은 규칙에 직접 쓰지 않는다. */
export type BaseDepartmentFunction = Exclude<DepartmentFunction, "sales_logistics">;

/**
 * 부서 기능이 권한에서 갖는 기본 기능. `sales_logistics`(영업·물류)는 영업과 물류 둘 다다(2026-12-03 사용자 결정 — 영업관리 온라인팀이 물류를 맡는다).
 * 규칙의 `functions` 중 하나라도 겹치면 통과하므로, 합친 기능의 권한은 영업 권한과 물류 권한의 합집합이다.
 */
export function grantedFunctions(fn: DepartmentFunction): readonly BaseDepartmentFunction[] {
  return fn === "sales_logistics" ? ["sales", "logistics"] : [fn];
}

/** 이 기본 기능을 갖는 부서 기능 전부. SQL 에서 "물류 부서"처럼 기능으로 부서를 찾을 때 `inArray(department.function, …)`로 쓴다. */
export function functionsGranting(base: BaseDepartmentFunction): DepartmentFunction[] {
  return (Object.keys(FUNCTION_LABELS) as DepartmentFunction[]).filter((fn) => grantedFunctions(fn).includes(base));
}

export class ForbiddenError extends Error {
  constructor(message = "이 작업을 할 권한이 없습니다.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export function assertCan(user: AuthUser | null | undefined, action: Action): void {
  if (!can(user, action)) throw new ForbiddenError();
}
