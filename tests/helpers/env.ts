import { config } from "dotenv";
import { assertExactDatabase } from "@/lib/db-guard";

config({ path: ".env.local", quiet: true });

/**
 * 통합 테스트용 DB URL. TEST_DATABASE_URL 이 없으면 실패한다(DATABASE_URL 로 대신하지 않는다).
 * 이름이 정확히 oneflow_test 일 때만 통과한다.
 */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL 이 설정되지 않았습니다(.env.local 확인).");
  assertExactDatabase(url, "oneflow_test");
  return url;
}

/** E2E 용 DB URL. 이름이 정확히 oneflow_e2e 일 때만 통과한다. */
export function e2eDatabaseUrl(): string {
  const url = process.env.E2E_DATABASE_URL;
  if (!url) throw new Error("E2E_DATABASE_URL 이 설정되지 않았습니다(.env.local 확인).");
  assertExactDatabase(url, "oneflow_e2e");
  return url;
}
