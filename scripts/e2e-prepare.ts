import { resetDatabase } from "@/db/migrate";
import { seedDemo } from "@/db/seed/demo";
import { TEST_NOW_KEY } from "@/lib/clock";
import { closeDb, getDb } from "@/lib/db";
import { assertExactDatabase } from "@/lib/db-guard";
import { currentLane, laneDatabaseName } from "@/lib/lane";
import { setSetting } from "@/lib/settings";
import { run, seedOptionsFromEnv, targetUrl } from "./_env";

/** E2E 시작 시각. docs/plan.md 5절 종단 시나리오의 시작일. */
export const E2E_START_NOW = "2026-12-01T09:00:00+09:00";

/**
 * E2E 서버를 띄우기 전에 실행한다(playwright.config.ts 의 webServer).
 * oneflow_e2e(OF_LANE 이 있으면 oneflow_e2e_<갈래>)를 비우고 → 마이그레이션 → 시연 시드 → app_setting.test_now 고정.
 */
run(async () => {
  assertExactDatabase(process.env.E2E_DATABASE_URL, "oneflow_e2e");
  const database = laneDatabaseName("oneflow_e2e", currentLane());
  const url = targetUrl("e2e");
  assertExactDatabase(url, database);
  process.env.DATABASE_URL = url;
  await resetDatabase(url);
  try {
    // 최근 30일 이력(demo-history.ts)은 넣지 않는다: E2E 는 docs/plan.md 5절의 시작 재고에서 출발한다.
    await seedDemo(getDb(), seedOptionsFromEnv(E2E_START_NOW.slice(0, 10)), { history: false });
    await setSetting(getDb(), TEST_NOW_KEY, E2E_START_NOW);
  } finally {
    await closeDb();
  }
  console.log(`E2E 준비 완료: ${database}`);
});
