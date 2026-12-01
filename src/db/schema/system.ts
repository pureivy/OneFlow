import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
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
