import { defineConfig, devices } from "@playwright/test";
import { config as loadEnv } from "dotenv";
import { currentLane, laneDatabaseUrl, laneDistDir, laneE2ePort, laneTestResultsDir } from "./src/lib/lane";

loadEnv({ path: ".env.local", quiet: true });

const lane = currentLane();
const PORT = Number(process.env.E2E_PORT ?? laneE2ePort(lane));
const baseE2eDatabaseUrl = process.env.E2E_DATABASE_URL;
if (!baseE2eDatabaseUrl) throw new Error("E2E_DATABASE_URL 이 설정되지 않았습니다(.env.local 확인).");
const e2eDatabaseUrl = laneDatabaseUrl(baseE2eDatabaseUrl, lane);

/**
 * E2E 는 전용 포트(3100)에 E2E=1, DATABASE_URL=E2E_DATABASE_URL 로 띄운 운영 빌드에서 돈다.
 * 서버를 띄우기 전에 scripts/e2e-prepare.ts 가 oneflow_e2e 를 비우고 마이그레이션·시연 시드·시계 고정을 한다.
 *
 * 병렬 작업 갈래: OF_LANE=a|b|c 면 DB(oneflow_e2e_<갈래>)·포트(3101~3103)·빌드 폴더(.next-e2e-<갈래>)·
 * 결과 폴더(test-results-<갈래>)가 갈래별로 나뉜다(src/lib/lane.ts). 갈래끼리 동시에 돌려도 서로 닿지 않는다.
 *
 * 파일 이름으로 대상 폭을 정한다.
 *   *.phone.spec.ts   → 390        (현황판 등 폰 흐름)
 *   *.tablet.spec.ts  → 1024 와 1280×853 둘 다(현장 패드 흐름. 기준은 1280×853, 배율이 다른 단말을 위해 1024 도 본다)
 *   *.floor.spec.ts   → 1280×853   (현장 기준 폭에서만 볼 것)
 *   *.desktop.spec.ts → 1440       (사무 흐름)
 *   *.all.spec.ts     → 네 폭 모두(넘침 스모크처럼 폭마다 봐야 하는 것만)
 *   full-flow.spec.ts → 종단 시나리오(docs/plan.md 5절). 시드 재고를 실제로 쓰므로 위 네 프로젝트가 모두 끝난 뒤 한 번만 돈다
 *                       (프로젝트 dependencies). 1440 으로 시작하고 패드 구간에서는 스펙이 1280×853 으로 바꾼다.
 *                       이 스펙만 다시 돌릴 때는 `pnpm test:e2e --project=full-flow --no-deps`.
 */
export default defineConfig({
  testDir: "tests/e2e",
  outputDir: laneTestResultsDir(lane),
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
      // 현장 기준: 삼성 갤럭시 북 10.6(Windows, 1920×1280, 배율 150%)의 브라우저 폭. docs/devices.md
      name: "floor-1280",
      testMatch: /\.(floor|tablet|all)\.spec\.ts$/,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 853 }, hasTouch: true },
    },
    {
      name: "desktop-1440",
      testMatch: /\.(desktop|all)\.spec\.ts$/,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
    {
      name: "full-flow",
      testMatch: /full-flow\.spec\.ts$/,
      dependencies: ["phone-390", "tablet-1024", "floor-1280", "desktop-1440"],
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 }, hasTouch: true },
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
      // AI 는 항상 모의 어댑터(M12). .env.local 에 AI_MODE=cli 가 있어도 E2E 가 구독 CLI 를 부르지 않게 고정한다.
      AI_MODE: "fake",
      DATABASE_URL: e2eDatabaseUrl,
      PORT: String(PORT),
      // 갈래가 있으면 전용 빌드 폴더(next.config.ts 가 읽는다). 없으면 기본 .next.
      ...(lane ? { NEXT_DIST_DIR: laneDistDir(lane) } : {}),
    },
  },
});
