/**
 * 파괴적 DB 작업(drop, truncate, 테스트 하네스) 공용 가드.
 * 접속 호스트가 localhost 이고 DB 이름이 oneflow_ 로 시작할 때만 통과한다.
 * drop·truncate 를 하는 모든 코드는 실행 직전에 이 함수를 부른다.
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** URL 본문의 호스트·DB 를 덮어쓸 수 있는 쿼리 파라미터. 있으면 거부한다. */
const OVERRIDE_PARAMS = ["host", "hostaddr", "port", "dbname", "database", "db", "service", "options"];

export type SafeDatabase = { host: string; database: string };

export class UnsafeDatabaseError extends Error {
  constructor(reason: string) {
    super(`안전하지 않은 DB 대상이라 실행하지 않습니다: ${reason}`);
    this.name = "UnsafeDatabaseError";
  }
}

export function assertSafeDatabaseUrl(url: string | undefined | null): SafeDatabase {
  if (!url || url.trim() === "") throw new UnsafeDatabaseError("접속 URL 이 비어 있음");

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UnsafeDatabaseError("접속 URL 을 해석할 수 없음");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new UnsafeDatabaseError(`지원하지 않는 프로토콜 ${parsed.protocol}`);
  }
  for (const key of parsed.searchParams.keys()) {
    if (OVERRIDE_PARAMS.includes(key.toLowerCase())) {
      throw new UnsafeDatabaseError(`쿼리 파라미터 ${key} 로 접속 대상을 바꿀 수 없음`);
    }
  }

  const host = parsed.hostname.toLowerCase();
  if (!LOCAL_HOSTS.has(host)) {
    throw new UnsafeDatabaseError(`호스트가 localhost 가 아님(${host || "빈 값"})`);
  }

  let database: string;
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    throw new UnsafeDatabaseError("DB 이름을 해석할 수 없음");
  }
  if (!/^oneflow_[a-z0-9_]+$/.test(database)) {
    throw new UnsafeDatabaseError(`DB 이름이 oneflow_ 로 시작하지 않음(${database || "빈 값"})`);
  }
  return { host, database };
}

/** 테스트 하네스용: 이름이 정확히 일치해야 한다(oneflow_dev 를 테스트가 지우지 못하게). */
export function assertExactDatabase(url: string | undefined | null, expected: string): SafeDatabase {
  const safe = assertSafeDatabaseUrl(url);
  if (safe.database !== expected) {
    throw new UnsafeDatabaseError(`DB 이름이 ${expected} 가 아님(${safe.database})`);
  }
  return safe;
}
