import { afterAll } from "vitest";
import { setTestClock } from "@/lib/clock";
import { closeDb } from "@/lib/db";
import { testDatabaseUrl } from "../helpers/env";

// lib/db 의 getDb() 가 통합 테스트 DB(oneflow_test 또는 갈래 DB)만 보게 한다(풀은 지연 생성이라 여기서 바꾸면 충분하다).
process.env.DATABASE_URL = testDatabaseUrl();
process.env.SESSION_SECRET ??= "integration-test-session-secret-0123456789";
delete process.env.E2E;

afterAll(async () => {
  setTestClock(null);
  await closeDb();
});
