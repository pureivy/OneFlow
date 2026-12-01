import path from "node:path";
import { defineConfig } from "vitest/config";

const alias = { "@": path.resolve(import.meta.dirname, "src") };

/**
 * - unit: tests/unit — DB 없이 도는 순수 로직. DATABASE_URL 을 지워 실수로 DB 에 닿지 못하게 한다.
 * - integration: tests/integration — 실제 PostgreSQL(oneflow_test, OF_LANE=a|b|c 면 oneflow_test_<갈래>).
 *   시작할 때 DB 를 비우고 마이그레이션을 전부 적용한 뒤 파일 단위로 직렬 실행한다.
 */
export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          environment: "node",
          include: ["tests/unit/**/*.test.ts"],
          setupFiles: ["tests/unit/setup.ts"],
        },
      },
      {
        resolve: { alias },
        test: {
          name: "integration",
          environment: "node",
          include: ["tests/integration/**/*.test.ts"],
          globalSetup: ["tests/integration/global-setup.ts"],
          setupFiles: ["tests/integration/setup.ts"],
          fileParallelism: false,
          maxWorkers: 1,
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
