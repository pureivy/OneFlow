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
  "/company": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  // M4 재고: inventory.view 는 사무 전원. 현장 단말은 사무 화면 대신 /floor 로 간다.
  "/inventory": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  "/settings": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  // M5 발주: order.view 는 사무 전원(현장 단말 불가). "영업 진행" 탭과 금액 열은 화면 안에서 lead.view·view_amount 로 가른다.
  "/orders": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  // M6 생산계획·지시: production.view 는 사무 전원. 등록·수정 버튼은 화면 안에서 production.plan 으로 가른다.
  "/production": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  // M2 조직·직무: duty.view(사무 전원). 동적 구간의 sample 은 기본 시드의 첫 직무·첫 매뉴얼이다.
  "/duties": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  "/duties/[id]": { sample: "/duties/1", expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  "/duties/manuals/[id]": { sample: "/duties/manuals/1", expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  // M3 업무: /today = task.do, /tasks = task.view(둘 다 사무 전원). 보이는 범위(내 직무·부서·전체)는 화면이 역할로 좁힌다.
  "/today": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  "/tasks": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  "/floor": { expect: row<PageOutcome>({ anon: "→/login", office: "→/dashboard", floor: "ok" }) },
  // M8 재고 운영: 패드 화면은 PIN 으로 확인된 작업자만(작업자가 없으면 작업자 선택 화면 /floor 로). 라벨은 label.print(사무 전원).
  "/floor/receive": { expect: row<PageOutcome>({ anon: "→/login", office: "→/dashboard", floor: "→/floor", "floor+worker": "ok" }) },
  "/floor/stock": { expect: row<PageOutcome>({ anon: "→/login", office: "→/dashboard", floor: "→/floor", "floor+worker": "ok" }) },
  // M7 패드 생산: PIN 으로 확인된 작업자만(작업자가 없으면 작업자 선택 화면 /floor 로).
  "/floor/production": { expect: row<PageOutcome>({ anon: "→/login", office: "→/dashboard", floor: "→/floor", "floor+worker": "ok" }) },
  "/labels": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  // M9 출고·물류: shipment.view 는 사무 전원. 계획·반품 버튼은 화면 안에서 shipment.plan·return.manage 로 가른다. 패드 출고는 PIN 작업자만.
  "/shipments": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  "/floor/ship": { expect: row<PageOutcome>({ anon: "→/login", office: "→/dashboard", floor: "→/floor", "floor+worker": "ok" }) },
  // M10 구매·재무: 화면은 purchase.view(사무 전원 — 구매발주 탭). 매출·매입·입금·지급·잔액 탭은 화면 안에서 finance.view 로 가른다.
  "/finance": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  // M11 보고(월 손익·수익성·생산원가·자금 현황): report.view + view_amount(대표, 관리·영업). 생산·물류는 권한 없음 화면.
  "/reports": {
    expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor", "manager:production": "forbidden", "manager:logistics": "forbidden", "staff:production": "forbidden", "staff:logistics": "forbidden" }),
  },
  // M13 근태·휴가: hr.self(사무 전원). 부서 근태·월 집계표·설정 탭은 화면 안에서 attendance.team·hr.manage·hr.settings 로 가른다.
  "/hr": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
  // M14 급여: payroll.view(사무 전원 — "내 명세"). 급여 입력·급여대장 탭은 대표와 대표가 지정한 급여 담당자(canPayroll),
  // 담당자 지정 탭은 대표에게만 나온다. **이 표는 진입 권한만 본다** — 탭·조회·액션 안의 권한은 tests/integration/payroll.test.ts 가 고정한다.
  "/payroll": { expect: row<PageOutcome>({ anon: "→/login", office: "ok", floor: "→/floor" }) },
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
  // 회사소개서 PDF: company.view(사무 전원). 확장자가 있어 proxy 를 거치지 않고 핸들러가 401 을 돌려준다.
  "GET /api/company/profile.pdf": { expect: row<number>({ anon: 401, office: 200, floor: 403 }) },
  // 첨부 파일 서빙. 표에서는 없는 키로 요청한다(로그인 401 → 첨부 없음 404).
  // 첨부별 조회 권한(owner_table)과 실제 파일 응답은 tests/integration/company.test.ts 가 확인한다.
  // 거래명세서 PDF: view_amount(대표, 관리·영업). 표에서는 없는 출고로 요청한다(401 → 403 → 404). 실제 PDF 는 E2E(ship.floor)와 통합 테스트가 본다.
  "GET /api/shipments/[id]/statement.pdf": {
    sample: "/api/shipments/999999999/statement.pdf",
    expect: row<number>({ anon: 401, office: 404, floor: 403, "manager:production": 403, "manager:logistics": 403, "staff:production": 403, "staff:logistics": 403 }),
  },
  // M11 내보내기(CSV): 표에서는 금액 데이터셋(sales)으로 요청한다 — export.run + view_amount(대표, 관리·영업).
  // 확장자가 없는 /api 경로라 쿠키가 없으면 proxy 가 401 을 돌려준다. 금액이 없는 ledger(inventory.view)와 없는 데이터셋(404)은
  // tests/integration/reports.test.ts(runExport)와 tests/e2e/reports.desktop.spec.ts 가 따로 본다.
  "GET /api/export/[dataset]": {
    sample: "/api/export/sales",
    expect: row<number>({ anon: 401, office: 200, floor: 403, "manager:production": 403, "manager:logistics": 403, "staff:production": 403, "staff:logistics": 403 }),
  },
  // 이카운트 올리기 자료의 "머리글 포함 내려받기"(CSV): export.run + view_amount(대표, 관리·영업). 기간 없이 요청하면 이번 달이다.
  // 없는 종류(404)·전표 9,999건 초과(400)는 tests/integration/ecount.test.ts(runEcountDownload)가 따로 본다.
  "GET /api/export/ecount/[kind]": {
    sample: "/api/export/ecount/sales",
    expect: row<number>({ anon: 401, office: 200, floor: 403, "manager:production": 403, "manager:logistics": 403, "staff:production": 403, "staff:logistics": 403 }),
  },
  // M12 경영 질의응답: report.view + view_amount(대표, 관리·영업). 표에서는 본문 없이 POST 한다 — 권한을 통과하면 본문 오류 400
  // (모델을 부르지 않는다). 순서는 401 → 403 → 400. 실제 문답은 tests/e2e/ai-report.desktop.spec.ts 가 fake 어댑터로 본다.
  "POST /api/ai/chat": {
    expect: row<number>({ anon: 401, office: 400, floor: 403, "manager:production": 403, "manager:logistics": 403, "staff:production": 403, "staff:logistics": 403 }),
  },
  // M13 월 근태 집계표 CSV: hr.manage(대표, 관리 부서장·직원). 표의 E2E DB 에는 근태 설정이 없어 권한을 통과하면 409
  // ("설정 필요" — 0 으로 채운 표를 내주지 않는다). 순서는 401 → 403 → 409. 실제 CSV 는 tests/integration/hr.test.ts(runAttendanceExport)와
  // tests/e2e/hr.desktop.spec.ts 가 본다.
  "GET /api/hr/summary": {
    expect: row<number>({ anon: 401, office: 403, floor: 403, ceo: 409, "manager:admin": 409, "manager:admin(일반)": 409, "staff:admin": 409 }),
  },
  // M14 급여명세서 PDF: 본인의 확정된 명세이거나 급여 권한자(대표 + 지정 담당자)일 때만 열린다. 표에서는 없는 id 로 요청한다.
  // **순서가 다른 핸들러와 다르다: 401 → 비밀번호 변경 대상·현장 단말 403 → 그 밖은 전부 404**(권한이 없는 것과 없는 id 를 구분하지 않는다 —
  // 남의 명세 id 가 있는지 알려 주지 않으려는 것이다). 실제 PDF·남의 명세 404 는 tests/integration/payroll.test.ts 와 tests/e2e/payroll.desktop.spec.ts 가 본다.
  "GET /api/payroll/slips/[id]/payslip.pdf": { sample: "/api/payroll/slips/999999999/payslip.pdf", expect: row<number>({ anon: 401, office: 404, floor: 403 }) },
  // M14 급여대장 CSV(POST + 현재 비밀번호 재입력). 표에서는 본문 없이 POST 한다. 순서: 401 → 현장 단말 403 → **급여 권한자가 아니면 404**
  // (시스템 관리자인 관리팀장도 404 — E2E DB 에는 지정된 담당자가 없다) → 본문 오류 400(대표). 비밀번호 확인·CSV 는 통합 테스트와 payroll.desktop.spec.ts.
  "POST /api/payroll/ledger": { expect: row<number>({ anon: 401, office: 404, floor: 403, ceo: 400 }) },
  "GET /api/files/[...key]": { sample: "/api/files/none/00000000-0000-4000-8000-000000000000.png", expect: row<number>({ anon: 401, office: 404, floor: 404 }) },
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

/** inventory.opening / inventory.adjust = 대표, 물류·생산·관리 부서장(+시스템 관리자) */
const STOCK_LEADERS = row<ActionOutcome>({
  anon: "→/login",
  office: "forbidden",
  floor: "forbidden",
  ceo: "pass",
  "manager:production": "pass",
  "manager:logistics": "pass",
  "manager:admin": "pass",
  "manager:admin(일반)": "pass",
});

/** company.edit = 대표, 관리 부서장(+시스템 관리자). 규칙이 master.edit 와 같아 기대값도 같다. */
const COMPANY_EDIT = MASTER_EDIT;

/** duty.edit / manual.edit 의 진입 권한 = 대표·부서장(부서 무관). "자기 부서만"은 service 가 검사한다(tests/integration/duties.test.ts). */
const LEADER_ENTRY = row<ActionOutcome>({
  anon: "→/login",
  office: "pass",
  floor: "forbidden",
  "staff:sales": "forbidden",
  "staff:production": "forbidden",
  "staff:logistics": "forbidden",
  "staff:admin": "forbidden",
});
/** handover.write 의 진입 권한 = 사무 전원. "담당자 본인만"은 service 가 검사한다(tests/integration/duties.test.ts). */
const OFFICE_ENTRY = row<ActionOutcome>({ anon: "→/login", office: "pass", floor: "forbidden" });

/** order.edit / lead.edit = 대표, 영업 부서장·직원(+시스템 관리자). 관리 부서장도 시스템 관리자가 아니면 못 한다. */
const SALES_EDIT = row<ActionOutcome>({
  anon: "→/login",
  office: "forbidden",
  floor: "forbidden",
  ceo: "pass",
  "manager:sales": "pass",
  "staff:sales": "pass",
  "manager:admin": "pass",
});

/** production.plan = 대표, 생산 부서장·직원(+시스템 관리자). 현장 단말은 계획을 만들지 못한다. */
const PRODUCTION_PLAN = row<ActionOutcome>({
  anon: "→/login",
  office: "forbidden",
  floor: "forbidden",
  ceo: "pass",
  "manager:production": "pass",
  "staff:production": "pass",
  "manager:admin": "pass",
});

const PURCHASE_EDIT = row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:admin": "pass", "manager:admin(일반)": "pass", "staff:admin": "pass", "manager:production": "pass", "staff:production": "pass", "manager:logistics": "pass", "staff:logistics": "pass" });
const FINANCE_EDIT = row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:admin": "pass", "manager:admin(일반)": "pass", "staff:admin": "pass" });

/** AI 보고 생성(M12) = report.view + view_amount: 대표, 관리·영업 부서장·직원(+시스템 관리자). 빈 입력이면 zod 에서 끝나 모델을 부르지 않는다. */
const AI_REPORT = row<ActionOutcome>({ anon: "→/login", office: "pass", floor: "forbidden", "manager:production": "forbidden", "manager:logistics": "forbidden", "staff:production": "forbidden", "staff:logistics": "forbidden" });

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
  // M1 회사정보: 기본현황·연혁·인증·특허·전시회·수출 실적 저장·삭제, 로고·인증서 사본·제품 사진 올리기 = company.edit(대표, 관리 부서장, 시스템 관리자)
  "src/modules/company/actions.ts#saveCompanyProfileAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#saveHistoryAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#saveCertificationAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#saveIntellectualPropertyAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#saveExhibitionAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#saveExportRecordAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#deleteHistoryAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#deleteCertificationAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#deleteIntellectualPropertyAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#deleteExhibitionAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#deleteExportRecordAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#saveBrochureOptionsAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#uploadCompanyLogoAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#removeCompanyLogoAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#uploadCertificateAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#removeCertificateAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#uploadItemPhotoAction": { expect: COMPANY_EDIT },
  "src/modules/company/actions.ts#removeItemPhotoAction": { expect: COMPANY_EDIT },
  "src/modules/inventory/actions.ts#saveItemAction": { expect: MASTER_EDIT },
  "src/modules/inventory/actions.ts#setItemActiveAction": { expect: MASTER_EDIT },
  "src/modules/inventory/actions.ts#saveWarehouseAction": { expect: MASTER_EDIT },
  "src/modules/inventory/actions.ts#setWarehouseActiveAction": { expect: MASTER_EDIT },
  // M4 재고. 기초재고·조정·폐기·LOT 상태 = inventory.opening / inventory.adjust(대표, 물류·생산·관리 부서장, 시스템 관리자)
  "src/modules/inventory/actions.ts#registerOpeningStockAction": { expect: STOCK_LEADERS },
  "src/modules/inventory/actions.ts#adjustStockAction": { expect: STOCK_LEADERS },
  "src/modules/inventory/actions.ts#scrapStockAction": { expect: STOCK_LEADERS },
  "src/modules/inventory/actions.ts#changeLotStatusAction": { expect: STOCK_LEADERS },
  "src/modules/inventory/actions.ts#transferStockAction": {
    note: "inventory.edit(물류·생산·관리 부서장·직원). 현장 단말도 이 권한을 갖지만 사무용 액션은 막는다 — 단말의 이동은 PIN 작업자가 필요한 패드 액션(M8)으로만 한다",
    expect: row<ActionOutcome>({
      anon: "→/login",
      office: "pass",
      floor: "forbidden",
      "manager:sales": "forbidden",
      "staff:sales": "forbidden",
    }),
  },
  "src/modules/inventory/actions.ts#saveBomAction": {
    note: "bom.edit = 대표, 생산·관리 부서장(+시스템 관리자)",
    expect: row<ActionOutcome>({
      anon: "→/login",
      office: "forbidden",
      floor: "forbidden",
      ceo: "pass",
      "manager:production": "pass",
      "manager:admin": "pass",
      "manager:admin(일반)": "pass",
    }),
  },
  // M8 재고 운영(사무): 구매 입고 = inventory.edit(현장 단말은 거부), 실사 조정·재고 기준 일수 = inventory.adjust
  "src/modules/inventory/actions.ts#registerPurchaseReceiptAction": {
    note: "inventory.edit(물류·생산·관리 부서장·직원). 현장 단말의 입고는 PIN 작업자가 필요한 패드 액션(floorReceiveAction)으로만 한다",
    expect: row<ActionOutcome>({
      anon: "→/login",
      office: "pass",
      floor: "forbidden",
      "manager:sales": "forbidden",
      "staff:sales": "forbidden",
    }),
  },
  "src/modules/inventory/actions.ts#stocktakeAction": { expect: STOCK_LEADERS },
  // 구매 입고 취소(2026-12-04) = inventory.adjust
  "src/modules/inventory/actions.ts#cancelPurchaseReceiptAction": { expect: STOCK_LEADERS },
  "src/modules/inventory/actions.ts#saveInventorySettingsAction": { expect: STOCK_LEADERS },
  // M8 재고 운영(패드): requireFloorWorker — 단말 계정 + PIN 으로 확인된 작업자만. 폐기의 승인자 PIN 은 service 통합 테스트가 본다.
  "src/modules/inventory/floor-actions.ts#floorReceiveAction": {
    expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }),
  },
  "src/modules/inventory/floor-actions.ts#floorTransferAction": {
    expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }),
  },
  "src/modules/inventory/floor-actions.ts#floorAdjustAction": {
    expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }),
  },
  "src/modules/inventory/floor-actions.ts#floorScrapAction": {
    expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }),
  },
  // M7 생산 실적(패드): requireFloorWorker + production.record — 단말 계정 + PIN 으로 확인된 작업자만. 사무 계정은 패드 액션을 쓰지 못한다.
  "src/modules/production/floor-actions.ts#floorStartWorkOrderAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }) },
  "src/modules/production/floor-actions.ts#floorRegisterResultAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }) },
  "src/modules/production/floor-actions.ts#floorRecordQcAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }) },
  "src/modules/production/floor-actions.ts#floorCompleteWorkOrderAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }) },
  "src/modules/production/floor-actions.ts#floorScanMaterialAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }) },
  // M7 품질 확인·점검 항목 관리: qc.verify = 대표, 생산·관리 부서장(+시스템 관리자)
  "src/modules/production/result-actions.ts#verifyQcRecordAction": {
    expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:production": "pass", "manager:admin": "pass", "manager:admin(일반)": "pass" }),
  },
  "src/modules/production/result-actions.ts#saveQcCheckAction": {
    expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:production": "pass", "manager:admin": "pass", "manager:admin(일반)": "pass" }),
  },
  "src/modules/production/result-actions.ts#setQcCheckActiveAction": {
    expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:production": "pass", "manager:admin": "pass", "manager:admin(일반)": "pass" }),
  },
  "src/modules/production/result-actions.ts#saveLaborRateAction": {
    note: "표준 가공비 단가는 금액이라 view_amount(대표, 관리·영업 부서의 사무 계정)",
    expect: row<ActionOutcome>({
      anon: "→/login",
      office: "forbidden",
      floor: "forbidden",
      ceo: "pass",
      "manager:sales": "pass",
      "staff:sales": "pass",
      "manager:admin": "pass",
      "manager:admin(일반)": "pass",
      "staff:admin": "pass",
    }),
  },
  // M7 현장 단말 계정 관리: user.manage = 대표(+시스템 관리자)
  "src/modules/org/terminal-actions.ts#createTerminalAction": { expect: USER_MANAGE },
  "src/modules/org/terminal-actions.ts#setTerminalActiveAction": { expect: USER_MANAGE },
  "src/modules/org/terminal-actions.ts#revokeTerminalSessionsAction": { expect: USER_MANAGE },
  "src/modules/org/terminal-actions.ts#resetTerminalPasswordAction": { expect: USER_MANAGE },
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
  // M2 조직·직무: 직무·담당자 지정·인계 확정 = duty.edit, 인계 작성·인수 확인 = handover.write, 업무분장 = duty.edit, 매뉴얼 = manual.edit
  "src/modules/org/actions.ts#reinstateEmployeeAction": {
    note: "퇴사 되돌리기(재직으로). 계정 재활성은 updateAccountAction(user.manage)",
    expect: MASTER_EDIT,
  },
  "src/modules/org/position-actions.ts#savePositionAction": { expect: LEADER_ENTRY },
  "src/modules/org/position-actions.ts#setPositionActiveAction": { expect: LEADER_ENTRY },
  "src/modules/org/position-actions.ts#assignPositionAction": {
    note: "부서장 직무는 user.manage 가 더 필요하다(service 가 검사)",
    expect: LEADER_ENTRY,
  },
  "src/modules/org/position-actions.ts#confirmHandoverAction": {
    note: "부서장 직무는 user.manage 가 더 필요하다(service 가 검사)",
    expect: LEADER_ENTRY,
  },
  "src/modules/org/position-actions.ts#saveHandoverDraftAction": { expect: OFFICE_ENTRY },
  "src/modules/org/position-actions.ts#cancelHandoverDraftAction": { expect: OFFICE_ENTRY },
  "src/modules/org/position-actions.ts#acknowledgeHandoverAction": { expect: OFFICE_ENTRY },
  "src/modules/work/actions.ts#savePositionDutyAction": { expect: LEADER_ENTRY },
  "src/modules/work/actions.ts#setPositionDutyActiveAction": { expect: LEADER_ENTRY },
  "src/modules/work/actions.ts#saveManualAction": { expect: LEADER_ENTRY },
  "src/modules/work/actions.ts#setManualActiveAction": { expect: LEADER_ENTRY },
  // M3 업무: 내 업무 추가·완료·삭제·업무일지·주간/월간 메모 = task.do(사무 전원), 업무지시·정기업무 템플릿 = task.assign(대표·부서장).
  // "내가 맡은 직무만"·"자기 부서만"은 service 가 검사한다(tests/integration/tasks.test.ts).
  "src/modules/work/task-actions.ts#addTaskAction": { expect: OFFICE_ENTRY },
  "src/modules/work/task-actions.ts#toggleTaskAction": { expect: OFFICE_ENTRY },
  "src/modules/work/task-actions.ts#deleteTaskAction": { expect: OFFICE_ENTRY },
  "src/modules/work/task-actions.ts#saveDailyReportAction": { expect: OFFICE_ENTRY },
  "src/modules/work/task-actions.ts#savePeriodPlanAction": { expect: OFFICE_ENTRY },
  "src/modules/work/task-actions.ts#createDirectiveAction": { expect: LEADER_ENTRY },
  "src/modules/work/task-actions.ts#saveRecurringTemplateAction": { expect: LEADER_ENTRY },
  "src/modules/work/task-actions.ts#setRecurringTemplateActiveAction": { expect: LEADER_ENTRY },
  // 알림 읽음 처리 = dashboard.view(사무 전원). 자기 알림만 바뀐다(service 가 recipient_user_id 로 좁힌다).
  "src/modules/notification/actions.ts#markNotificationReadAction": { expect: OFFICE_ENTRY },
  "src/modules/notification/actions.ts#markAllNotificationsReadAction": { expect: OFFICE_ENTRY },
  // M5 발주: 등록·변경·취소 = order.edit, 영업 진행 = lead.edit (둘 다 영업 부서장·직원 + 대표·시스템 관리자). 조회(order.view)는 사무 전원.
  "src/modules/orders/actions.ts#createOrderAction": { expect: SALES_EDIT },
  "src/modules/orders/actions.ts#updateOrderAction": { expect: SALES_EDIT },
  "src/modules/orders/actions.ts#cancelOrderAction": { expect: SALES_EDIT },
  "src/modules/orders/actions.ts#saveLeadAction": { expect: SALES_EDIT },
  // M6 생산계획·지시: 등록·수정·확정·취소 모두 production.plan
  "src/modules/production/actions.ts#createWorkOrderAction": { expect: PRODUCTION_PLAN },
  // 생산 실적 취소(2026-12-04): 작업 중인 지시에서만 — service 가 검사
  "src/modules/production/result-actions.ts#cancelProductionResultAction": { expect: PRODUCTION_PLAN },
  "src/modules/production/actions.ts#updateWorkOrderAction": { expect: PRODUCTION_PLAN },
  "src/modules/production/actions.ts#releaseWorkOrderAction": { expect: PRODUCTION_PLAN },
  "src/modules/production/actions.ts#cancelWorkOrderAction": { expect: PRODUCTION_PLAN },
  // M9 출고·물류(사무): 출고계획 등록·정보·다시 할당·취소 = shipment.plan(물류 부서장·직원 + 대표·시스템 관리자). 확정은 패드(스캔) 또는 사무 확정(officeConfirmShipmentAction, 사유 필수, 2026-12-04).
  "src/modules/shipping/actions.ts#createShipmentAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:admin": "pass", "manager:logistics": "pass", "staff:logistics": "pass" }) },
  "src/modules/shipping/actions.ts#saveShipmentInfoAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:admin": "pass", "manager:logistics": "pass", "staff:logistics": "pass" }) },
  "src/modules/shipping/actions.ts#reallocateShipmentAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:admin": "pass", "manager:logistics": "pass", "staff:logistics": "pass" }) },
  "src/modules/shipping/actions.ts#cancelShipmentAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:admin": "pass", "manager:logistics": "pass", "staff:logistics": "pass" }) },
  // 사무 PC 출고 확정(2026-12-04) = shipment.plan, 현장 단말 거부
  "src/modules/shipping/actions.ts#officeConfirmShipmentAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:admin": "pass", "manager:logistics": "pass", "staff:logistics": "pass" }) },
  // 반품·교환 접수·입고 확인·검수 = return.manage(물류·영업 부서장·직원 + 대표·시스템 관리자)
  "src/modules/shipping/actions.ts#createReturnAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:admin": "pass", "manager:logistics": "pass", "staff:logistics": "pass", "manager:sales": "pass", "staff:sales": "pass" }) },
  "src/modules/shipping/actions.ts#receiveReturnAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:admin": "pass", "manager:logistics": "pass", "staff:logistics": "pass", "manager:sales": "pass", "staff:sales": "pass" }) },
  "src/modules/shipping/actions.ts#inspectReturnAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", ceo: "pass", "manager:admin": "pass", "manager:logistics": "pass", "staff:logistics": "pass", "manager:sales": "pass", "staff:sales": "pass" }) },
  // M9 패드 출고: requireFloorWorker + shipment.scan — 단말 계정 + PIN 으로 확인된 작업자만. 물류 사무 계정도 패드 액션은 쓰지 못한다.
  "src/modules/shipping/floor-actions.ts#floorResolveShipScanAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }) },
  "src/modules/shipping/floor-actions.ts#floorPickAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }) },
  "src/modules/shipping/floor-actions.ts#floorResetPickAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }) },
  "src/modules/shipping/floor-actions.ts#floorConfirmShipmentAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }) },
  // M10 재무: 구매발주 등록·수정·취소·종결 = purchase.edit(관리·생산·물류 부서장·직원 + 대표·시스템 관리자). 단가는 service 가 view_amount 권한자의 것만 받는다.
  "src/modules/finance/actions.ts#savePurchaseOrderAction": { expect: PURCHASE_EDIT },
  "src/modules/finance/actions.ts#cancelPurchaseOrderAction": { expect: PURCHASE_EDIT },
  "src/modules/finance/actions.ts#closePurchaseOrderAction": { expect: PURCHASE_EDIT },
  // 입금·지급 등록·삭제, 단가 미입력 입고의 단가 입력 = finance.edit(관리 부서장·직원 + 대표·시스템 관리자)
  "src/modules/finance/actions.ts#createPaymentAction": { expect: FINANCE_EDIT },
  "src/modules/finance/actions.ts#deletePaymentAction": { expect: FINANCE_EDIT },
  "src/modules/finance/actions.ts#setReceiptPriceAction": { expect: FINANCE_EDIT },
  // 입고 단가 정정(2026-12-04) = finance.edit + view_amount
  "src/modules/finance/actions.ts#correctReceiptPriceAction": { expect: FINANCE_EDIT },
  // 매출 취소(2026-12-04) = finance.edit + view_amount
  "src/modules/finance/actions.ts#cancelSaleAction": { expect: FINANCE_EDIT },
  // M11 월 손익의 기타비용 입력·삭제 = finance.edit
  "src/modules/reports/actions.ts#savePeriodCostAction": { expect: FINANCE_EDIT },
  "src/modules/reports/actions.ts#deletePeriodCostAction": { expect: FINANCE_EDIT },
  // 이카운트 올리기 자료의 설정(서식 열 구성·공통 코드): finance.edit + view_amount. 자료 만들기는 조회라 액션이 없다.
  "src/modules/reports/actions.ts#saveEcountColumnsAction": { expect: FINANCE_EDIT },
  "src/modules/reports/actions.ts#resetEcountColumnsAction": { expect: FINANCE_EDIT },
  "src/modules/reports/actions.ts#saveEcountCommonAction": { expect: FINANCE_EDIT },
  "src/modules/ai/actions.ts#generateAiReportAction": { expect: AI_REPORT },
  // M11 가져오기(품목·거래처·기초재고 CSV) = import.run(대표, 관리 부서장, 시스템 관리자 — master.edit 와 같은 범위)
  "src/modules/master/import-actions.ts#importCsvAction": { expect: MASTER_EDIT },
  // M13 근태·휴가. 사무 출퇴근 = attendance.punch 뒤 현장 단말 거부(단말은 아래 패드 액션). 휴가 신청·등록·승인·취소 = hr.self 로 들어오고
  // "누가 누구 것을"(본인 것 금지, 부서장은 자기 부서)은 service 가 가른다 — tests/integration/hr.test.ts 가 고정한다.
  "src/modules/hr/actions.ts#clockInAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/actions.ts#clockOutAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/actions.ts#requestLeaveAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/actions.ts#registerLeaveAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/actions.ts#decideLeaveAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/actions.ts#cancelLeaveAction": { expect: OFFICE_ENTRY },
  // 정정·근무 형태·회사 휴일·연차 부여 = hr.manage(대표, 관리 부서장·직원 — finance.edit 와 같은 범위)
  "src/modules/hr/actions.ts#correctAttendanceAction": { expect: FINANCE_EDIT },
  "src/modules/hr/actions.ts#deleteAttendanceAction": { expect: FINANCE_EDIT },
  "src/modules/hr/actions.ts#grantLeaveAction": { expect: FINANCE_EDIT },
  "src/modules/hr/actions.ts#deleteLeaveGrantAction": { expect: FINANCE_EDIT },
  "src/modules/hr/actions.ts#saveWorkTermAction": { expect: FINANCE_EDIT },
  "src/modules/hr/actions.ts#deleteWorkTermAction": { expect: FINANCE_EDIT },
  "src/modules/hr/actions.ts#saveCompanyHolidayAction": { expect: FINANCE_EDIT },
  "src/modules/hr/actions.ts#deleteCompanyHolidayAction": { expect: FINANCE_EDIT },
  // 근태 설정 = hr.settings(대표, 관리 부서장 — master.edit 와 같은 범위. 관리 직원 제외)
  "src/modules/hr/actions.ts#saveAttendanceSettingsAction": { expect: MASTER_EDIT },
  // 패드 출근·퇴근: PIN 으로 확인된 작업자만
  // M14 급여. 진입은 payroll.view(사무 전원)이고 **표는 이 진입 권한만 본다**. 실제 권한 — 대표 + 대표가 지정한 급여 담당자(canPayroll),
  // 마감 해제·담당자 지정은 대표만, 담당자 본인 명세는 대표만 — 은 service 가 DB 의 지정 목록으로 가른다(시스템 관리자·관리 부서장도 거부).
  // tests/integration/payroll.test.ts 가 고정한다.
  "src/modules/hr/payroll-actions.ts#createPayrollRunAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/payroll-actions.ts#savePayrollRunInfoAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/payroll-actions.ts#deletePayrollRunAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/payroll-actions.ts#savePayrollSlipAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/payroll-actions.ts#deletePayrollSlipAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/payroll-actions.ts#importPayrollCsvAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/payroll-actions.ts#confirmPayrollRunAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/payroll-actions.ts#unlockPayrollRunAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/payroll-actions.ts#setPayrollOfficerAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/payroll-actions.ts#releaseSlipHoldAction": { expect: OFFICE_ENTRY },
  "src/modules/hr/floor-actions.ts#floorClockInAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }) },
  "src/modules/hr/floor-actions.ts#floorClockOutAction": { expect: row<ActionOutcome>({ anon: "→/login", office: "forbidden", floor: "forbidden", "floor+worker": "pass" }) },
};
