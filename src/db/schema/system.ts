import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { appUser, employee } from "./master";

/** 첨부 파일. 어느 행의 첨부인지는 (owner_table, owner_id) 로 가리킨다. */
export const attachment = pgTable(
  "attachment",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    ownerTable: text("owner_table").notNull(),
    ownerId: integer("owner_id").notNull(),
    /** 같은 행에 종류가 다른 첨부를 둘 때 구분(예: logo, photo) */
    kind: text("kind"),
    /** 저장소 안의 상대 경로. /api/files/[...key] 로 서빙한다. */
    storageKey: text("storage_key").notNull().unique(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdBy: integer("created_by").references(() => appUser.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("attachment_owner_idx").on(t.ownerTable, t.ownerId)],
);

/** 변경 감사 로그(추가만). lib/audit.ts 의 writeAudit 로만 쓴다. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    userId: integer("user_id").references(() => appUser.id),
    /** 패드에서 작업자 서브세션으로 한 일이면 그 작업자 */
    actingEmployeeId: integer("acting_employee_id").references(() => employee.id),
    /** create / update / delete / status / login 등 */
    action: text("action").notNull(),
    entityTable: text("entity_table").notNull(),
    entityId: text("entity_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    reason: text("reason"),
  },
  (t) => [
    index("audit_log_entity_idx").on(t.entityTable, t.entityId),
    index("audit_log_at_idx").on(t.at),
  ],
);

/** 사건형 알림(업무지시, 발주 변경, 인계)만 저장한다. 조건형 알림은 조회 시 계산. */
export const notification = pgTable(
  "notification",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    recipientUserId: integer("recipient_user_id")
      .notNull()
      .references(() => appUser.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    link: text("link"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notification_recipient_idx").on(t.recipientUserId, t.readAt)],
);

/** 키-값 설정. 예: company_name, test_now(E2E 전용 시계) */
export const appSetting = pgTable("app_setting", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** 문서번호 채번. lib/docno.ts 의 nextDocNo 로만 쓴다. */
export const docSequence = pgTable(
  "doc_sequence",
  {
    prefix: text("prefix").notNull(),
    /** YYMM */
    period: text("period").notNull(),
    lastNo: integer("last_no").notNull(),
  },
  (t) => [primaryKey({ columns: [t.prefix, t.period] })],
);

/** AI 보고의 종류. dashboard 는 현황판 "AI 요약". */
export const AI_REPORT_KINDS = ["daily", "weekly", "monthly", "dashboard"] as const;
export type AiReportKind = (typeof AI_REPORT_KINDS)[number];

/** 서술의 출처. template = 모델 호출에 실패해 스냅샷 숫자로 만든 기본 양식. */
export const AI_REPORT_SOURCES = ["ai", "template"] as const;
export type AiReportSource = (typeof AI_REPORT_SOURCES)[number];

/**
 * AI 보고(M12). (종류, 기간 시작일)당 1행이고 다시 생성하면 그 행을 갱신한다(이력은 audit_log).
 * - period_start: daily·dashboard = 그 날짜, weekly = 그 주 월요일, monthly = 그 달 1일.
 * - snapshot: 숫자의 원본. 화면의 숫자 표는 모델 출력이 아니라 이것으로 그린다.
 * - narrative: 서술(순수 텍스트). source = 'ai' 면 모델이 쓴 것, 'template' 이면 코드가 만든 기본 양식.
 * - failure_reason: template 일 때만, 그리고 반드시 있다(화면에 사유를 보여 준다).
 * - model: 호출한(시도한) 모델 이름. ai 면 필수.
 */
export const aiReport = pgTable(
  "ai_report",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    kind: text("kind").$type<AiReportKind>().notNull(),
    periodStart: date("period_start", { mode: "string" }).notNull(),
    snapshot: jsonb("snapshot").notNull(),
    narrative: text("narrative").notNull(),
    source: text("source").$type<AiReportSource>().notNull(),
    failureReason: text("failure_reason"),
    model: text("model"),
    generatedBy: integer("generated_by")
      .notNull()
      .references(() => appUser.id),
    generatedAt: timestamp("generated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("ai_report_kind_period_uq").on(t.kind, t.periodStart),
    check("ai_report_kind_check", sql`${t.kind} in ('daily','weekly','monthly','dashboard')`),
    check("ai_report_source_check", sql`${t.source} in ('ai','template')`),
    check(
      "ai_report_period_start_check",
      sql`(${t.kind} <> 'weekly' or extract(isodow from ${t.periodStart}) = 1) and (${t.kind} <> 'monthly' or extract(day from ${t.periodStart}) = 1)`,
    ),
    check("ai_report_snapshot_check", sql`jsonb_typeof(${t.snapshot}) = 'object'`),
    check("ai_report_narrative_check", sql`btrim(${t.narrative}) <> ''`),
    check(
      "ai_report_failure_check",
      sql`(${t.source} = 'ai' and ${t.failureReason} is null and ${t.model} is not null) or (${t.source} = 'template' and ${t.failureReason} is not null and btrim(${t.failureReason}) <> '')`,
    ),
  ],
);
