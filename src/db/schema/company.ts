import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, pgTable, smallint, text } from "drizzle-orm/pg-core";
import { amount, item, partner, timestamps, type PartnerRegion } from "./master";

/**
 * M1 회사정보·회사소개서.
 *
 * - 회사명은 여기에 두지 않는다. 원본은 `app_setting.company_name`(`lib/settings.ts` 의 getCompanyName / setSetting) 하나다.
 * - 로고·인증서 사본 같은 파일은 컬럼이 아니라 `attachment` 로 둔다.
 *   로고: owner_table = 'company_profile', owner_id = 1, kind = 'logo'
 *   인증서 사본: owner_table = 'certification', owner_id = certification.id, kind = 'certificate'
 * - 소개서 노출 여부는 행마다 show_in_brochure. 소개서는 저장본 없이 요청 때마다 현재 DB 로 만든다.
 * - 날짜·번호 컬럼을 nullable 로 둔 것은 시드 때문이다([샘플] 행에는 사실처럼 보이는 연도·번호를 넣지 않는다).
 *   화면 입력에서 필수로 받을지는 validators 가 정한다.
 */

export const DATE_PRECISIONS = ["year", "month", "day"] as const;
export type DatePrecision = (typeof DATE_PRECISIONS)[number];

export const IP_TYPES = ["patent", "trademark", "design", "utility_model"] as const;
export type IpType = (typeof IP_TYPES)[number];

export const IP_STATUSES = ["applied", "registered", "expired", "abandoned"] as const;
export type IpStatus = (typeof IP_STATUSES)[number];

/** 회사 기본현황(싱글턴: id = 1 한 행만). */
export const companyProfile = pgTable(
  "company_profile",
  {
    id: smallint("id").primaryKey().default(1),
    nameEn: text("name_en"),
    bizRegNo: text("biz_reg_no"),
    ceoName: text("ceo_name"),
    foundedOn: date("founded_on", { mode: "string" }),
    address: text("address"),
    phone: text("phone"),
    fax: text("fax"),
    email: text("email"),
    website: text("website"),
    /** 업종·주요 사업 한 줄 */
    businessType: text("business_type"),
    /** 사업 소개(소개서 본문) */
    businessSummary: text("business_summary"),
    vision: text("vision"),
    ...timestamps,
  },
  (t) => [check("company_profile_singleton_check", sql`${t.id} = 1`)],
);

/** 연혁. event_date 는 그 해·그 달의 1일로 저장하고 date_precision 으로 표시 단위를 정한다. */
export const companyHistory = pgTable(
  "company_history",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    eventDate: date("event_date", { mode: "string" }),
    datePrecision: text("date_precision").$type<DatePrecision>().notNull().default("month"),
    title: text("title").notNull(),
    description: text("description"),
    showInBrochure: boolean("show_in_brochure").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    check("company_history_date_precision_check", sql`${t.datePrecision} in ('year','month','day')`),
    index("company_history_event_date_idx").on(t.eventDate),
  ],
);

/** 인증(HACCP 등). 유효·만료 임박·만료는 저장하지 않고 expires_on 과 asOf 로 계산한다. */
export const certification = pgTable(
  "certification",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    name: text("name").notNull(),
    /** 분류(자유 입력. 예: 식품안전, 품질) */
    category: text("category"),
    certNo: text("cert_no"),
    issuer: text("issuer"),
    issuedOn: date("issued_on", { mode: "string" }),
    expiresOn: date("expires_on", { mode: "string" }),
    /** 인증 범위 */
    scope: text("scope"),
    showInBrochure: boolean("show_in_brochure").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    check(
      "certification_period_check",
      sql`${t.issuedOn} is null or ${t.expiresOn} is null or ${t.expiresOn} >= ${t.issuedOn}`,
    ),
    index("certification_expires_on_idx").on(t.expiresOn),
  ],
);

/** 특허·상표·디자인·실용신안. */
export const intellectualProperty = pgTable(
  "intellectual_property",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ipType: text("ip_type").$type<IpType>().notNull(),
    title: text("title").notNull(),
    applicationNo: text("application_no"),
    registrationNo: text("registration_no"),
    country: text("country"),
    appliedOn: date("applied_on", { mode: "string" }),
    registeredOn: date("registered_on", { mode: "string" }),
    expiresOn: date("expires_on", { mode: "string" }),
    status: text("status").$type<IpStatus>().notNull().default("applied"),
    showInBrochure: boolean("show_in_brochure").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    check(
      "intellectual_property_type_check",
      sql`${t.ipType} in ('patent','trademark','design','utility_model')`,
    ),
    check(
      "intellectual_property_status_check",
      sql`${t.status} in ('applied','registered','expired','abandoned')`,
    ),
  ],
);

/** 국내외 전시회 참가. */
export const exhibition = pgTable(
  "exhibition",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    name: text("name").notNull(),
    region: text("region").$type<PartnerRegion>().notNull().default("domestic"),
    country: text("country"),
    city: text("city"),
    startOn: date("start_on", { mode: "string" }),
    endOn: date("end_on", { mode: "string" }),
    /** 참가 결과 요약 */
    resultSummary: text("result_summary"),
    showInBrochure: boolean("show_in_brochure").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    check("exhibition_region_check", sql`${t.region} in ('domestic','overseas')`),
    check(
      "exhibition_period_check",
      sql`${t.startOn} is null or ${t.endOn} is null or ${t.endOn} >= ${t.startOn}`,
    ),
  ],
);

/**
 * 수출 실적(수기 입력). 연 단위 또는 월 단위 한 줄.
 * 금액은 view_amount 권한자에게만 조회 함수가 반환한다.
 */
export const exportRecord = pgTable(
  "export_record",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    year: integer("year").notNull(),
    /** 1~12. 비우면 연간 실적 */
    month: integer("month"),
    country: text("country"),
    partnerId: integer("partner_id").references(() => partner.id),
    itemId: integer("item_id").references(() => item.id),
    /** 품목 마스터에 없는 제품·품목군 설명 */
    productDesc: text("product_desc"),
    amount: amount("amount"),
    /** ISO 4217 통화 코드 */
    currency: text("currency").notNull().default("USD"),
    /** 원화 환산 금액 */
    amountKrw: amount("amount_krw"),
    showInBrochure: boolean("show_in_brochure").notNull().default(true),
    note: text("note"),
    ...timestamps,
  },
  (t) => [
    check("export_record_year_check", sql`${t.year} between 1900 and 2999`),
    check("export_record_month_check", sql`${t.month} is null or ${t.month} between 1 and 12`),
    check("export_record_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("export_record_amount_check", sql`${t.amount} is null or ${t.amount} >= 0`),
    check("export_record_amount_krw_check", sql`${t.amountKrw} is null or ${t.amountKrw} >= 0`),
    index("export_record_year_idx").on(t.year, t.month),
  ],
);
