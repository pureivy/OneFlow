import { config } from "dotenv";
import { assertExactDatabase } from "@/lib/db-guard";
import { currentLane, laneDatabaseName, laneDatabaseUrl } from "@/lib/lane";

config({ path: ".env.local", quiet: true });

function harnessDatabaseUrl(envKey: "TEST_DATABASE_URL" | "E2E_DATABASE_URL", baseName: string): string {
  const base = process.env[envKey];
  if (!base) throw new Error(`${envKey} 이 설정되지 않았습니다(.env.local 확인).`);
  assertExactDatabase(base, baseName);
  const lane = currentLane();
  const url = laneDatabaseUrl(base, lane);
  assertExactDatabase(url, laneDatabaseName(baseName, lane));
  return url;
}

/**
 * 통합 테스트용 DB URL. TEST_DATABASE_URL 이 없으면 실패한다(DATABASE_URL 로 대신하지 않는다).
 * .env.local 의 이름이 정확히 oneflow_test 여야 하고, OF_LANE=a|b|c 면 oneflow_test_<갈래> 로 바꿔 돌려준다.
 */
export function testDatabaseUrl(): string {
  return harnessDatabaseUrl("TEST_DATABASE_URL", "oneflow_test");
}

/** E2E 용 DB URL. 이름이 정확히 oneflow_e2e(갈래면 oneflow_e2e_<갈래>)일 때만 통과한다. */
export function e2eDatabaseUrl(): string {
  return harnessDatabaseUrl("E2E_DATABASE_URL", "oneflow_e2e");
}
