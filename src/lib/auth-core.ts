import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { and, eq, lt, ne } from "drizzle-orm";
import { appUser, department, employee, session, type DepartmentFunction, type Role } from "@/db/schema";
import type { AuthUser } from "./authz";
import type { DbOrTx } from "./db";

/**
 * 인증의 순수 코어(Next 와 무관, 통합 테스트 대상).
 * 쿠키·redirect 가 필요한 래퍼는 lib/auth.ts 에 있다.
 */

// ── 비밀번호·PIN 해시(scrypt) ───────────────────────────────────────────────
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

function scrypt(secret: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(secret.normalize("NFKC"), salt, KEY_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/** 형식: scrypt$N$r$p$salt(base64)$hash(base64) */
export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(secret, salt);
  return ["scrypt", SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifySecret(secret: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  if (Number(n) !== SCRYPT_N || Number(r) !== SCRYPT_R || Number(p) !== SCRYPT_P) return false;
  const expected = Buffer.from(hashB64, "base64");
  if (expected.length !== KEY_LEN) return false;
  const actual = await scrypt(secret, Buffer.from(saltB64, "base64"));
  return timingSafeEqual(actual, expected);
}

// ── 세션 ────────────────────────────────────────────────────────────────────
export const SESSION_COOKIE = "oneflow_session";
/** 사무 계정 세션 수명 */
export const OFFICE_SESSION_DAYS = 7;
/** 현장 단말 계정은 장기 로그인 */
export const FLOOR_SESSION_DAYS = 90;

export function sessionDaysFor(role: Role): number {
  return role === "floor" ? FLOOR_SESSION_DAYS : OFFICE_SESSION_DAYS;
}

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET 이 없거나 너무 짧습니다(.env.local 확인, 16자 이상).");
  }
  return secret;
}

/** 쿠키에 담는 불투명 토큰의 DB 저장용 해시 */
export function hashToken(token: string): string {
  return createHmac("sha256", sessionSecret()).update(token).digest("hex");
}

export type SessionUser = AuthUser & {
  sessionId: number;
  loginId: string;
  /** 직원 이름 또는 계정 표시 이름 */
  name: string;
  employeeId: number | null;
  departmentId: number | null;
  departmentName: string | null;
  mustChangePassword: boolean;
  /** 패드에서 PIN 으로 선택한 작업자 */
  actingEmployeeId: number | null;
};

export async function createSession(
  db: DbOrTx,
  input: { userId: number; role: Role; now: Date },
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(input.now.getTime() + sessionDaysFor(input.role) * 86_400_000);
  await db.insert(session).values({
    tokenHash: hashToken(token),
    userId: input.userId,
    expiresAt,
    createdAt: input.now,
  });
  return { token, expiresAt };
}

/**
 * 토큰으로 사용자를 찾는다. 만료된 세션, 비활성 계정, 퇴사한 직원이면 null.
 * 매 요청 DB 를 조회하므로 비활성 처리·세션 삭제가 즉시 반영된다.
 */
export async function getSessionUser(db: DbOrTx, token: string | undefined | null, now: Date): Promise<SessionUser | null> {
  if (!token) return null;
  const rows = await db
    .select({
      sessionId: session.id,
      expiresAt: session.expiresAt,
      actingEmployeeId: session.actingEmployeeId,
      id: appUser.id,
      loginId: appUser.loginId,
      displayName: appUser.displayName,
      role: appUser.role,
      isAdmin: appUser.isAdmin,
      isActive: appUser.isActive,
      mustChangePassword: appUser.mustChangePassword,
      employeeId: appUser.employeeId,
      employeeName: employee.name,
      employeeStatus: employee.status,
      departmentId: employee.departmentId,
      departmentName: department.name,
      departmentFunction: department.function,
    })
    .from(session)
    .innerJoin(appUser, eq(session.userId, appUser.id))
    .leftJoin(employee, eq(appUser.employeeId, employee.id))
    .leftJoin(department, eq(employee.departmentId, department.id))
    .where(eq(session.tokenHash, hashToken(token)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.expiresAt.getTime() <= now.getTime()) return null;
  if (!row.isActive) return null;
  if (row.employeeStatus === "resigned") return null;
  return {
    sessionId: row.sessionId,
    id: row.id,
    loginId: row.loginId,
    name: row.employeeName ?? row.displayName ?? row.loginId,
    role: row.role,
    isAdmin: row.isAdmin,
    employeeId: row.employeeId,
    departmentId: row.departmentId,
    departmentName: row.departmentName,
    departmentFunction: (row.departmentFunction as DepartmentFunction | null) ?? null,
    mustChangePassword: row.mustChangePassword,
    actingEmployeeId: row.actingEmployeeId,
  };
}

export async function deleteSessionByToken(db: DbOrTx, token: string | undefined | null): Promise<void> {
  if (!token) return;
  await db.delete(session).where(eq(session.tokenHash, hashToken(token)));
}

/** 한 사용자의 세션을 모두 지운다(비활성·퇴사 처리, 비밀번호 초기화). exceptSessionId 는 남긴다. */
export async function deleteUserSessions(db: DbOrTx, userId: number, exceptSessionId?: number): Promise<void> {
  await db
    .delete(session)
    .where(
      exceptSessionId === undefined
        ? eq(session.userId, userId)
        : and(eq(session.userId, userId), ne(session.id, exceptSessionId)),
    );
}

export async function deleteExpiredSessions(db: DbOrTx, now: Date): Promise<void> {
  await db.delete(session).where(lt(session.expiresAt, now));
}
