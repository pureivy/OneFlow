import { resetDatabase } from "@/db/migrate";
import { testDatabaseUrl } from "../helpers/env";

/** 통합 테스트 시작 전 1회: oneflow_test(OF_LANE 이 있으면 oneflow_test_<갈래>)를 비우고 마이그레이션 전체 적용 */
export default async function globalSetup(): Promise<void> {
  await resetDatabase(testDatabaseUrl());
}
