import { defineConfig, devices } from "@playwright/test";
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", quiet: true });

const PORT = Number(process.env.E2E_PORT ?? 3100);
const e2eDatabaseUrl = process.env.E2E_DATABASE_URL;
if (!e2eDatabaseUrl) throw new Error("E2E_DATABASE_URL 이 설정되지 않았습니다(.env.local 확인).");

/**
 * E2E 는 전용 포트(3100)에 E2E=1, DATABASE_URL=E2E_DATABASE_URL 로 띄운 운영 빌드에서 돈다.
 * 서버를 띄우기 전에 scripts/e2e-prepare.ts 가 oneflow_e2e 를 비우고 마이그레이션·시연 시드·시계 고정을 한다.
 *
 * 파일 이름으로 대상 폭을 정한다.
 *   *.phone.spec.ts   → 390   (현황판 등 폰 흐름)
 *   *.tablet.spec.ts  → 1024  (현장 패드 흐름)
 *   *.desktop.spec.ts → 1440  (사무 흐름)
 *   *.all.spec.ts     → 세 폭 모두(넘침 스모크처럼 폭마다 봐야 하는 것만)
 */
export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "test-results",
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 30_000,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: "ko-KR",
    timezoneId: "Asia/Seoul",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "phone-390",
      testMatch: /\.(phone|all)\.spec\.ts$/,
      use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    },
    {
      name: "tablet-1024",
      testMatch: /\.(tablet|all)\.spec\.ts$/,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1024, height: 768 }, hasTouch: true },
    },
    {
      name: "desktop-1440",
      testMatch: /\.(desktop|all)\.spec\.ts$/,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command: `pnpm exec tsx scripts/e2e-prepare.ts && pnpm exec next build && pnpm exec next start -p ${PORT}`,
    url: `http://localhost:${PORT}/login`,
    reuseExistingServer: false,
    timeout: 240_000,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      E2E: "1",
      DATABASE_URL: e2eDatabaseUrl,
      PORT: String(PORT),
    },
  },
});
