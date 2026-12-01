/**
 * 권한 매트릭스 기대표(정본). 역할 4종(+부서 기능별) + 비로그인 × 모든 페이지·Route Handler·Server Action.
 *
 * - 이 파일은 순수 데이터다(`@/` import 없음). Vitest 와 Playwright 가 함께 읽는다.
 * - 페이지·Route Handler·Server Action 을 새로 만들면 여기에 줄을 추가해야 한다. 빠뜨리면
 *   tests/unit/permission-matrix.test.ts 가 "표에 없음"으로 실패한다(목록은 파일 시스템에서 수집).
 * - 검증: 페이지·Route Handler 는 tests/e2e/permissions.desktop.spec.ts(샘플 계정으로 실제 요청),
 *   Server Action 은 tests/integration/permission-matrix.test.ts(역할별 세션으로 함수를 직접 호출).
 */

export type ActorDef = {
  role: "ceo" | "manager" | "staff" | "floor";
  /** 소속 부서의 function */
  departmentFunction: "sales" | "production" | "logistics" | "admin" | null;
  isAdmin: boolean;
  /** 현장 단말 세션에서 PIN 으로 작업자를 확인한 상태 */
  withWorker?: boolean;
  /** E2E 에서 쓰는 기본 시드 계정(docs/sample-accounts.md). 없으면 통합 테스트(Server Action)에서만 쓰는 배우다. */
  seedLoginId?: string;
};

/** null = 비로그인 */
export const ACTORS = {
  anon: null,
  ceo: { role: "ceo", departmentFunction: null, isAdmin: false, seedLoginId: "S0001" },
  "manager:sales": { role: "manager", departmentFunction: "sales", isAdmin: false, seedLoginId: "S1001" },
  "manager:production": { role: "manager", departmentFunction: "production", isAdmin: false, seedLoginId: "S2001" },
  "manager:logistics": { role: "manager", departmentFunction: "logistics", isAdmin: false, seedLoginId: "S3001" },
  "manager:admin": { role: "manager", departmentFunction: "admin", isAdmin: true, seedLoginId: "S4001" },
  /** 시스템 관리자가 아닌 관리 부서장. 시드 계정이 없어 Server Action 표에서만 구분된다(부서 기능 규칙과 is_admin 을 가려낸다). */
  "manager:admin(일반)": { role: "manager", departmentFunction: "admin", isAdmin: false },
  "staff:sales": { role: "staff", departmentFunction: "sales", isAdmin: false, seedLoginId: "S1002" },
  "staff:production": { role: "staff", departmentFunction: "production", isAdmin: false, seedLoginId: "S2002" },
  "staff:logistics": { role: "staff", departmentFunction: "logistics", isAdmin: false, seedLoginId: "S3002" },
  "staff:admin": { role: "staff", departmentFunction: "admin", isAdmin: false, seedLoginId: "S4002" },
  floor: { role: "floor", departmentFunction: null, isAdmin: false, seedLoginId: "PAD01" },
  "floor+worker": { role: "floor", departmentFunction: null, isAdmin: false, withWorker: true, seedLoginId: "PAD01" },
} as const satisfies Record<string, ActorDef | null>;

export type Actor = keyof typeof ACTORS;
export const ACTOR_KEYS = Object.keys(ACTORS) as Actor[];

const MANAGERS = ["manager:sales", "manager:production", "manager:logistics", "manager:admin", "manager:admin(일반)"] as const;
const STAFF = ["staff:sales", "staff:production", "staff:logistics", "staff:admin"] as const;
const OFFICE = ["ceo", ...MANAGERS, ...STAFF] as const;
const FLOOR = ["floor", "floor+worker"] as const;

/**
 * 한 칸의 기대값.
 * - 페이지: "ok"(그 화면이 열림) / "forbidden"(권한 없음 화면) / "→/경로"(그 경로로 보내짐)
 * - Server Action: "pass"(인증·권한을 통과) / "forbidden"(권한 없음 응답) / "→/경로"(redirect)
 */
export type PageOutcome = "ok" | "forbidden" | `→/${string}`;
export type ActionOutcome = "pass" | "forbidden" | `→/${string}`;

type Groups<T> = { anon: T; office: T; floor: T } & Partial<Record<Actor, T>>;

/** 묶음(비로그인·사무·현장)으로 적고, 다른 칸만 배우 이름으로 덮어쓴다. 결과는 배우 전원의 값. */
function row<T>(groups: Groups<T>): Record<Actor, T> {
  const out = {} as Record<Actor, T>;
  out.anon = groups.anon;
  for (const actor of OFFICE) out[actor] = groups.office;
  for (const actor of FLOOR) out[actor] = groups.floor;
  for (const actor of ACTOR_KEYS) {
    const override = groups[actor];
    if (override !== undefined) out[actor] = override;
  }
  return out;
}

// ── 페이지 ──────────────────────────────────────────────────────────────────
export type PageRule = {
  /** 동적 구간(`[id]`)이 있는 경로는 실제로 열어 볼 주소를 적는다 */
  sample?: string;
  expect: Record<Actor, PageOutcome>;
};

export const PAGE_MATRIX: Record<string, PageRule> = {
  "/": { expect: row<PageOutcome>({ anon: "→/login", office: "→/dashboard", floor: "→/floor" }) },
  "/login": { expect: row<PageOutcome>({ anon: "ok", office: "→/dashboard", floor: "→/floor" }) },
  "/change-password": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "ok" }) },
  "/dashboard": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  "/master": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  "/settings": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  "/floor": { expect: row<PageOutcome>({ anon: "→/login", office: "→/dashboard", floor: "ok" }) },
};

// ── Route Handler ───────────────────────────────────────────────────────────
export type HandlerRule = {
  /** 동적 구간이 있으면 실제로 요청할 주소 */
  sample?: string;
  /** 배우별 기대 HTTP 상태 */
  expect: Record<Actor, number>;
};

/** 키는 "METHOD /경로" (예: "GET /api/company/profile.pdf") */
export const HANDLER_MATRIX: Record<string, HandlerRule> = {
  // 개발용 한글 PDF 확인. 시스템 관리자(is_admin)만. 비로그인은 proxy 가 401 로 막는다.
  // E2E 서버(E2E=1)에서의 기대값이다. E2E=1 이 아닌 운영 빌드에서는 로그인한 누구에게나 404(tests/integration/auth-actions.test.ts).
  "GET /api/dev/pdf-spike": { expect: row<number>({ anon: 401, office: 403, floor: 403, "manager:admin": 200 }) },
};

// ── Server Action ───────────────────────────────────────────────────────────
export type ActionRule = { note?: string; expect: Record<Actor, ActionOutcome> };

/** 샘플 관리팀장(manager:admin)은 is_admin 이라 사무 권한을 모두 가진다. is_admin 이 아닌 관리 부서장은 master.edit 만 가진다. */
const MASTER_EDIT = row<ActionOutcome>({
  anon: "→/login",
  office: "forbidden",
  floor: "forbidden",
  ceo: "pass",
  "manager:admin": "pass",
  "manager:admin(일반)": "pass",
});
const USER_MANAGE = row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:admin": "pass" });

/** 키는 "프로젝트 루트 기준 파일 경로#함수 이름" */
export const ACTION_MATRIX: Record<string, ActionRule> = {
  "src/modules/auth/actions.ts#loginAction": {
    note: "로그인 전 호출. 누구나 통과(빈 입력은 입력 오류로 끝난다)",
    expect: row<ActionOutcome>({ anon: "pass", office: "pass", floor: "pass" }),
  },
  "src/modules/auth/actions.ts#logoutAction": {
    note: "누구나 호출 가능. 자기 세션만 지우고 항상 /login",
    expect: row<ActionOutcome>({ anon: "→/login", office: "→/login", floor: "→/login" }),
  },
  "src/modules/auth/actions.ts#changePasswordAction": {
    note: "본인 비밀번호만 바꾼다",
    expect: row<ActionOutcome>({ anon: "→/login", office: "pass", floor: "pass" }),
  },
  // /master 등록·수정·사용 중지: master.edit = 대표, 관리 부서장(+시스템 관리자)
  "src/modules/company/actions.ts#savePartnerAction": { expect: MASTER_EDIT },
  "src/modules/company/actions.ts#setPartnerActiveAction": { expect: MASTER_EDIT },
  "src/modules/inventory/actions.ts#saveItemAction": { expect: MASTER_EDIT },
  "src/modules/inventory/actions.ts#setItemActiveAction": { expect: MASTER_EDIT },
  "src/modules/inventory/actions.ts#saveWarehouseAction": { expect: MASTER_EDIT },
  "src/modules/inventory/actions.ts#setWarehouseActiveAction": { expect: MASTER_EDIT },
  "src/modules/org/actions.ts#saveDepartmentAction": { expect: MASTER_EDIT },
  "src/modules/org/actions.ts#setDepartmentActiveAction": { expect: MASTER_EDIT },
  "src/modules/org/actions.ts#saveEmployeeAction": { expect: MASTER_EDIT },
  "src/modules/org/actions.ts#resignEmployeeAction": {
    note: "여기는 진입 권한(master.edit)만 본다. 대상에게 로그인 계정이 있으면 user.manage 가 더 필요하고, 그 검사는 service 가 한다(tests/integration/auth-actions.test.ts, master.test.ts)",
    expect: MASTER_EDIT,
  },
  "src/modules/org/actions.ts#setEmployeePinAction": { expect: MASTER_EDIT },
  // 계정 발급·수정·비밀번호 재설정: user.manage = 대표(+시스템 관리자)
  "src/modules/org/actions.ts#issueAccountAction": { expect: USER_MANAGE },
  "src/modules/org/actions.ts#updateAccountAction": { expect: USER_MANAGE },
  "src/modules/org/actions.ts#resetPasswordAction": { expect: USER_MANAGE },
  "src/modules/org/floor-auth-actions.ts#selectFloorWorkerAction": {
    expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "pass" }),
  },
  "src/modules/org/floor-auth-actions.ts#lockFloorWorkerAction": {
    expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "pass" }),
  },
  "src/modules/org/floor-auth-actions.ts#touchFloorWorkerAction": {
    note: "PIN 으로 확인된 작업자가 있어야 한다(requireFloorWorker)",
    expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }),
  },
};
