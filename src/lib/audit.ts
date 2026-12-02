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
 * 비밀 필드를 지우고 Date 는 ISO 문자열로 바꾼 JSON 값을 만든다.
 * `entityTable`을 주면 그 테이블의 제외 키(AUDIT_EXCLUDED)도 함께 지운다.
 */
export function sanitizeForAudit(value: unknown, entityTable?: string): unknown {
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
    reason: AUDIT_EXCLUDED[entry.entityTable]?.dropReason ? null : (entry.reason ?? null),
  };
}

/** 변경과 같은 트랜잭션에서 감사 로그 1건을 쓴다. */
export async function writeAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values(buildAuditRow(entry));
}
