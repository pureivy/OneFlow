import { auditLog } from "@/db/schema";
import type { Tx } from "./db";

/** 감사 로그에 절대 남기지 않는 필드 */
const SECRET_KEYS = new Set(["passwordHash", "password_hash", "pinHash", "pin_hash", "tokenHash", "token_hash", "password", "pin"]);

/**
 * 테이블별로 감사 로그에 남기지 않는 것(개인정보. M13 근태·휴가).
 * - keys: before/after 에서 지우는 필드(drizzle 행의 camelCase 와 raw 행의 snake_case 둘 다. 중첩·배열 포함).
 * - dropReason: true 면 `audit_log.reason` 칸도 비운다. 휴가의 사유·반려 사유는 그 자체가 개인정보라
 *   service 가 실수로 `reason`에 넘겨도 남지 않는다. 근태 정정의 사유(왜 고쳤는가)는 업무 기록이라 남긴다.
 * service 가 스스로 빼는 것에 기대지 않고 `writeAudit`이 `entityTable`로 강제한다(`tests/unit/audit.test.ts`).
 */
export const AUDIT_EXCLUDED: Readonly<Record<string, { keys: readonly string[]; dropReason?: boolean }>> = {
  leave_request: { keys: ["reason", "decideNote", "decide_note"], dropReason: true },
  attendance_record: { keys: ["note"] },
};

/**
 * 급여 테이블(M14)의 감사 기록에 남길 수 있는 키. **허용 목록**이다 — 여기 없는 키는 전부 버린다.
 * 금액(gross·deduction·net)·항목(items)·근태 요약(attendance)·메모(note)·사유는 어떤 이름으로 넘겨도 남지 않는다.
 * 무엇이 바뀌었는지는 값이 아니라 이름으로 남긴다(`changedFields: ["grossAmount", "items"]`), 무슨 일이었는지는 `kind`(짧은 코드)로 남긴다.
 * snake_case 는 raw 행을 그대로 넘겼을 때를 위한 것이다.
 */
export const PAYROLL_AUDIT_KEYS = [
  "id",
  "runId",
  "run_id",
  "employeeId",
  "employee_id",
  "payMonth",
  "pay_month",
  "revision",
  "status",
  "slipCount",
  "slip_count",
  "changedFields",
  "changed_fields",
  "kind",
] as const;

/**
 * 허용 목록으로 감사 기록을 만드는 테이블(제외 목록 AUDIT_EXCLUDED 와 반대 방향 — 새 컬럼이 생겨도 저절로 새지 않는다).
 * 이 테이블들은 `audit_log.reason`도 항상 비운다(사유 글에 금액·개인 사정이 적힐 수 있다).
 */
export const AUDIT_ALLOWED: Readonly<Record<string, readonly string[]>> = {
  payroll_run: PAYROLL_AUDIT_KEYS,
  payroll_slip: PAYROLL_AUDIT_KEYS,
};

/** 정수 값만 받는 허용 키(금액처럼 소수가 있는 숫자·글은 버린다) */
const ALLOWED_INTEGER_KEYS = new Set(["id", "runId", "run_id", "employeeId", "employee_id", "revision", "slipCount", "slip_count"]);
/** 글 목록을 받는 허용 키 */
const ALLOWED_LIST_KEYS = new Set(["changedFields", "changed_fields"]);
/** 허용 키의 글 값은 짧은 코드·이름·날짜 모양만 받는다(공백·한글·쉼표가 든 문장, 긴 글은 버린다 — 금액이나 사유를 글로 끼워 넣지 못하게) */
const ALLOWED_TOKEN = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$|^\d{4}-\d{2}(-\d{2})?$/;

function allowedToken(value: unknown): value is string {
  return typeof value === "string" && ALLOWED_TOKEN.test(value);
}

/**
 * 허용 목록 방식의 정리(급여 테이블). 닫힌 쪽으로 실패한다:
 * - 객체(또는 객체의 배열)만 받는다. 그 밖의 값은 null.
 * - 허용 키만, 그리고 값이 정해진 모양일 때만 남긴다(정수 / 짧은 코드·날짜 글 / 그런 글의 배열). 중첩 객체는 남기지 않는다.
 */
function allowlist(value: unknown, allowed: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.filter((v) => v !== null && typeof v === "object" && !Array.isArray(v)).map((v) => allowlist(v, allowed));
  if (value === null || typeof value !== "object" || value instanceof Date) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!allowed.has(k)) continue;
    if (ALLOWED_INTEGER_KEYS.has(k)) {
      if (typeof v === "number" && Number.isSafeInteger(v)) out[k] = v;
    } else if (ALLOWED_LIST_KEYS.has(k)) {
      if (Array.isArray(v)) out[k] = v.filter(allowedToken);
    } else if (allowedToken(v)) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * 비밀 필드를 지우고 Date 는 ISO 문자열로 바꾼 JSON 값을 만든다.
 * `entityTable`을 주면 그 테이블의 제외 키(AUDIT_EXCLUDED)도 함께 지운다.
 * 허용 목록 테이블(AUDIT_ALLOWED — 급여)이면 허용 키만 남긴다.
 */
export function sanitizeForAudit(value: unknown, entityTable?: string): unknown {
  const allowed = entityTable ? AUDIT_ALLOWED[entityTable] : undefined;
  if (allowed) return value === null || value === undefined ? null : allowlist(value, new Set(allowed));
  const excluded = entityTable ? AUDIT_EXCLUDED[entityTable]?.keys : undefined;
  return sanitize(value, excluded && excluded.length > 0 ? new Set(excluded) : null);
}

function sanitize(value: unknown, excluded: ReadonlySet<string> | null): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((v) => sanitize(v, excluded));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEYS.has(k) || excluded?.has(k)) continue;
      out[k] = sanitize(v, excluded);
    }
    return out;
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

export type AuditActor = { id: number; actingEmployeeId?: number | null } | null;

export type AuditEntry = {
  /** 행위자. 시스템 작업(시드 등)은 null */
  actor: AuditActor;
  /** create / update / delete / status / login / logout / password 등 */
  action: string;
  entityTable: string;
  entityId?: string | number | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
};

/** audit_log 에 실제로 들어갈 행(제외 키·비밀 필드를 지운 뒤). 순수 함수 — 단위 테스트가 이것으로 제외 규칙을 고정한다. */
export function buildAuditRow(entry: AuditEntry) {
  return {
    userId: entry.actor?.id ?? null,
    actingEmployeeId: entry.actor?.actingEmployeeId ?? null,
    action: entry.action,
    entityTable: entry.entityTable,
    entityId: entry.entityId === undefined || entry.entityId === null ? null : String(entry.entityId),
    before: entry.before === undefined ? null : sanitizeForAudit(entry.before, entry.entityTable),
    after: entry.after === undefined ? null : sanitizeForAudit(entry.after, entry.entityTable),
    reason: AUDIT_EXCLUDED[entry.entityTable]?.dropReason || AUDIT_ALLOWED[entry.entityTable] ? null : (entry.reason ?? null),
  };
}

/** 변경과 같은 트랜잭션에서 감사 로그 1건을 쓴다. */
export async function writeAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values(buildAuditRow(entry));
}
