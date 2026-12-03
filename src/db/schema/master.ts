import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/** 공통 컬럼. 시각은 timestamptz, 업무일자는 date(문자열 모드 "YYYY-MM-DD"). */
export const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/** 수량 numeric(14,3) */
export const qty = (name: string) => numeric(name, { precision: 14, scale: 3 });
/** 금액 numeric(16,2) */
export const amount = (name: string) => numeric(name, { precision: 16, scale: 2 });

/**
 * 부서 기능. `sales_logistics`(영업·물류)는 영업과 물류의 권한을 함께 갖는다(2026-12-03 사용자 결정: 실제 조직에 물류 부서가 없고
 * 영업관리 온라인팀이 물류를 맡는다). 권한 규칙(`lib/authz.ts`의 `PERMISSIONS`)에는 이 값을 쓰지 않고 `grantedFunctions`가 풀어서 본다.
 */
export const DEPARTMENT_FUNCTIONS = ["sales", "production", "logistics", "admin", "other", "sales_logistics"] as const;
export type DepartmentFunction = (typeof DEPARTMENT_FUNCTIONS)[number];

export const ROLES = ["ceo", "manager", "staff", "floor"] as const;
export type Role = (typeof ROLES)[number];

export const EMPLOYEE_STATUSES = ["active", "on_leave", "resigned"] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

export const PARTNER_REGIONS = ["domestic", "overseas"] as const;
export type PartnerRegion = (typeof PARTNER_REGIONS)[number];

export const ITEM_TYPES = ["raw", "sub", "packaging", "semi", "finished"] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const STORAGE_CONDITIONS = ["ambient", "chilled", "frozen"] as const;
export type StorageCondition = (typeof STORAGE_CONDITIONS)[number];

/** 직무 배정 구분. primary = 담당자(직무당 현재 1명), backup = 부담당(조회만, 여러 명 가능). */
export const ASSIGNMENT_ROLES = ["primary", "backup"] as const;
export type AssignmentRole = (typeof ASSIGNMENT_ROLES)[number];

export const department = pgTable(
  "department",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    /** 권한 판정에 쓰는 부서 기능 */
    function: text("function").$type<DepartmentFunction>().notNull().default("other"),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    check(
      "department_function_check",
      sql`${t.function} in ('sales','production','logistics','admin','other','sales_logistics')`,
    ),
  ],
);

export const employee = pgTable(
  "employee",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /** 사번. 로그인 ID 로도 쓴다. */
    employeeNo: text("employee_no").notNull().unique(),
    name: text("name").notNull(),
    departmentId: integer("department_id").references(() => department.id),
    /** 직급(표시용). 직무는 position. */
    jobTitle: text("job_title"),
    status: text("status").$type<EmployeeStatus>().notNull().default("active"),
    hiredOn: date("hired_on", { mode: "string" }),
    resignedOn: date("resigned_on", { mode: "string" }),
    phone: text("phone"),
    email: text("email"),
    /** 현장 패드의 작업자 타일에 나오는 직원 */
    isFieldWorker: boolean("is_field_worker").notNull().default(false),
    /** 패드 PIN(scrypt). 조회 결과·감사 로그에 내보내지 않는다. */
    pinHash: text("pin_hash"),
    pinFailedCount: integer("pin_failed_count").notNull().default(0),
    pinLockedUntil: timestamp("pin_locked_until", { withTimezone: true }),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    check("employee_status_check", sql`${t.status} in ('active','on_leave','resigned')`),
    check(
      "employee_resigned_on_check",
      sql`${t.status} <> 'resigned' or ${t.resignedOn} is not null`,
    ),
    index("employee_department_idx").on(t.departmentId),
  ],
);

/** 직무. 업무·정기업무·매뉴얼이 사람이 아니라 여기에 붙는다. */
export const position = pgTable(
  "position",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    code: text("code").notNull().unique(),
    departmentId: integer("department_id")
      .notNull()
      .references(() => department.id),
    name: text("name").notNull(),
    summary: text("summary"),
    /** 부서장 직무. 부서당 1개. */
    isHead: boolean("is_head").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("position_head_per_department_uq")
      .on(t.departmentId)
      .where(sql`${t.isHead}`),
    index("position_department_idx").on(t.departmentId),
  ],
);

/**
 * 직무 담당자 이력. `assignment_role = 'primary'` 이고 ended_on 이 비어 있는 행이 현재 담당자(직무당 1명).
 * 현재 담당자 행이 없는 직무가 공석이다(그 직무의 업무는 부서장 → 대표 순으로 보인다).
 *
 * 인수인계(2상태: 작성 → 확정)
 * - 작성: 현재 담당자 행에 handover_note 를 적고, 후임이 정해졌으면 handover_to_employee_id 를 적는다(비우면 공석 예정).
 * - 확정(즉시 적용): 그 행의 ended_on 을 채우고, 후임이 있으면 새 primary 행을 만든다(인계 메모는 전임자 행에만 남고 새 행에는 적지 않는다).
 * - 인수 확인: 새 담당자가 확인하면 새 행의 handover_confirmed_at 을 채운다.
 */
export const positionAssignment = pgTable(
  "position_assignment",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    positionId: integer("position_id")
      .notNull()
      .references(() => position.id),
    employeeId: integer("employee_id")
      .notNull()
      .references(() => employee.id),
    assignmentRole: text("assignment_role").$type<AssignmentRole>().notNull().default("primary"),
    startedOn: date("started_on", { mode: "string" }).notNull(),
    endedOn: date("ended_on", { mode: "string" }),
    endReason: text("end_reason"),
    /**
     * 이 담당자가 넘겨주며 쓴 인계 메모. 작성 중에도 확정 뒤에도 쓴 사람(전임자)의 행에만 있다.
     * 후임자가 "받은 인계 메모"는 새 행에 옮겨 적지 않고 전임자 행에서 읽는다.
     */
    handoverNote: text("handover_note"),
    /** 인계 작성 단계에서 정한 후임(확정 전). 비어 있으면 후임 미정. 확정 뒤에는 실제 후임(공석이면 비어 있음). */
    handoverToEmployeeId: integer("handover_to_employee_id").references(() => employee.id),
    /**
     * 인계 작성(초안) 시각. 현재 담당자 행에 값이 있으면 "인계 작성 중"이다(메모·후임이 비어 있어도 초안이다).
     * 작성을 취소하면 비운다. 확정된 행에는 작성했던 시각이 그대로 남고, 작성 없이 바로 확정한 행은 비어 있다.
     */
    handoverDraftedAt: timestamp("handover_drafted_at", { withTimezone: true }),
    /** 인수 확인 시각(후임자 행). 값이 있으면 새 담당자가 인수를 확인했다. */
    handoverConfirmedAt: timestamp("handover_confirmed_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("position_assignment_current_uq")
      .on(t.positionId)
      .where(sql`${t.endedOn} is null and ${t.assignmentRole} = 'primary'`),
    check("position_assignment_role_check", sql`${t.assignmentRole} in ('primary','backup')`),
    check(
      "position_assignment_period_check",
      sql`${t.endedOn} is null or ${t.endedOn} >= ${t.startedOn}`,
    ),
    index("position_assignment_employee_idx").on(t.employeeId),
  ],
);

export const appUser = pgTable(
  "app_user",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /** 로그인 ID. 직원 계정은 사번과 같다. */
    loginId: text("login_id").notNull().unique(),
    /** 현장 단말 계정은 직원이 없다. */
    employeeId: integer("employee_id")
      .unique()
      .references(() => employee.id),
    /** 직원이 없는 계정의 표시 이름 */
    displayName: text("display_name"),
    passwordHash: text("password_hash").notNull(),
    role: text("role").$type<Role>().notNull(),
    isAdmin: boolean("is_admin").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    mustChangePassword: boolean("must_change_password").notNull().default(true),
    failedLoginCount: integer("failed_login_count").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [check("app_user_role_check", sql`${t.role} in ('ceo','manager','staff','floor')`)],
);

export const session = pgTable(
  "session",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    /** 쿠키 토큰의 HMAC-SHA256. 토큰 원문은 저장하지 않는다. */
    tokenHash: text("token_hash").notNull().unique(),
    userId: integer("user_id")
      .notNull()
      .references(() => appUser.id, { onDelete: "cascade" }),
    /** 패드에서 PIN 으로 선택한 작업자(서브세션) */
    actingEmployeeId: integer("acting_employee_id").references(() => employee.id),
    actingStartedAt: timestamp("acting_started_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("session_user_idx").on(t.userId)],
);

export const partner = pgTable(
  "partner",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    region: text("region").$type<PartnerRegion>().notNull().default("domestic"),
    /** 매출처 */
    isCustomer: boolean("is_customer").notNull().default(false),
    /** 매입처 */
    isSupplier: boolean("is_supplier").notNull().default(false),
    /** ISO 4217 통화 코드 */
    currency: text("currency").notNull().default("KRW"),
    country: text("country"),
    bizRegNo: text("biz_reg_no"),
    ceoName: text("ceo_name"),
    address: text("address"),
    contactName: text("contact_name"),
    phone: text("phone"),
    email: text("email"),
    /** 회사소개서 "주요 거래처"에 노출 */
    showInBrochure: boolean("show_in_brochure").notNull().default(false),
    note: text("note"),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    check("partner_region_check", sql`${t.region} in ('domestic','overseas')`),
    check("partner_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

export const item = pgTable(
  "item",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    /** 원재료·부재료·포장재·반제품·완제품 */
    itemType: text("item_type").$type<ItemType>().notNull(),
    /** 분류(자유 입력). 박스는 포장재의 분류. */
    category: text("category"),
    /** 재고 단위(kg, 박스, 개 …). 모든 수량은 이 단위로 저장한다. */
    unit: text("unit").notNull(),
    spec: text("spec"),
    storageCondition: text("storage_condition")
      .$type<StorageCondition>()
      .notNull()
      .default("ambient"),
    safetyStock: qty("safety_stock").notNull().default("0"),
    /** 소비기한 기준일수(제조일 + n일). 없으면 소비기한을 자동 계산하지 않는다. */
    shelfLifeDays: integer("shelf_life_days"),
    /**
     * 회사소개서 "제품 소개"에 노출. 문구는 brochure_text.
     * 사진은 컬럼이 아니라 attachment(owner_table = 'item', owner_id = item.id, kind = 'brochure_photo')로 둔다.
     */
    showInBrochure: boolean("show_in_brochure").notNull().default(false),
    brochureText: text("brochure_text"),
    note: text("note"),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    check(
      "item_type_check",
      sql`${t.itemType} in ('raw','sub','packaging','semi','finished')`,
    ),
    check(
      "item_storage_condition_check",
      sql`${t.storageCondition} in ('ambient','chilled','frozen')`,
    ),
    check("item_safety_stock_check", sql`${t.safetyStock} >= 0`),
    check(
      "item_shelf_life_days_check",
      sql`${t.shelfLifeDays} is null or ${t.shelfLifeDays} > 0`,
    ),
    index("item_type_idx").on(t.itemType),
  ],
);

/** 품목 식별용 바코드(숫자만). LOT 라벨 바코드는 M4 의 lot 에 둔다. */
export const itemBarcode = pgTable(
  "item_barcode",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    itemId: integer("item_id")
      .notNull()
      .references(() => item.id, { onDelete: "cascade" }),
    barcode: text("barcode").notNull().unique(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("item_barcode_digits_check", sql`${t.barcode} ~ '^[0-9]+$'`),
    index("item_barcode_item_idx").on(t.itemId),
  ],
);

/** 창고는 냉장·냉동·상온 구분만 둔다(세부 위치 없음). */
export const warehouse = pgTable(
  "warehouse",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    storageCondition: text("storage_condition").$type<StorageCondition>().notNull(),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    check(
      "warehouse_storage_condition_check",
      sql`${t.storageCondition} in ('ambient','chilled','frozen')`,
    ),
  ],
);
