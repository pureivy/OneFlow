import { auditLog } from "@/db/schema";
import type { Tx } from "./db";

/** 감사 로그에 절대 남기지 않는 필드 */
const SECRET_KEYS = new Set(["passwordHash", "password_hash", "pinHash", "pin_hash", "tokenHash", "token_hash", "password", "pin"]);

/** 비밀 필드를 지우고 Date 는 ISO 문자열로 바꾼 JSON 값을 만든다. */
export function sanitizeForAudit(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(sanitizeForAudit);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEYS.has(k)) continue;
      out[k] = sanitizeForAudit(v);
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

/** 변경과 같은 트랜잭션에서 감사 로그 1건을 쓴다. */
export async function writeAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  await tx.insert(auditLog).values({
    userId: entry.actor?.id ?? null,
    actingEmployeeId: entry.actor?.actingEmployeeId ?? null,
    action: entry.action,
    entityTable: entry.entityTable,
    entityId: entry.entityId === undefined || entry.entityId === null ? null : String(entry.entityId),
    before: entry.before === undefined ? null : sanitizeForAudit(entry.before),
    after: entry.after === undefined ? null : sanitizeForAudit(entry.after),
    reason: entry.reason ?? null,
  });
}
