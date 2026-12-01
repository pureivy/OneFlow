/**
 * 병렬 작업 갈래(lane). 같은 작업 폴더에서 여러 작업이 통합 테스트·E2E 를 동시에 돌릴 때
 * 환경변수 `OF_LANE=a|b|c` 로 DB·포트·빌드 폴더·결과 폴더를 갈래별로 나눈다.
 *
 *   OF_LANE   통합 테스트 DB    E2E DB           E2E 포트   E2E 빌드 폴더   Playwright 결과
 *   (없음)    oneflow_test      oneflow_e2e      3100       .next           test-results
 *   a         oneflow_test_a    oneflow_e2e_a    3101       .next-e2e-a     test-results-a
 *   b         oneflow_test_b    oneflow_e2e_b    3102       .next-e2e-b     test-results-b
 *   c         oneflow_test_c    oneflow_e2e_c    3103       .next-e2e-c     test-results-c
 *
 * 이 파일은 순수 함수만 둔다(vitest·스크립트·playwright.config.ts 가 함께 읽는다. `@/` import 금지).
 * 갈래 DB 의 URL 은 .env.local 의 TEST_DATABASE_URL / E2E_DATABASE_URL 에서 DB 이름만 바꿔 만든다.
 */
export const LANES = ["a", "b", "c"] as const;
export type Lane = (typeof LANES)[number];

export const BASE_E2E_PORT = 3100;

export class InvalidLaneError extends Error {
  constructor(value: string) {
    super(`OF_LANE 은 ${LANES.join(", ")} 중 하나여야 합니다(받은 값: "${value}"). 갈래 없이 돌리려면 변수를 지우세요.`);
    this.name = "InvalidLaneError";
  }
}

/** OF_LANE 을 읽는다. 없거나 빈 값이면 null. 그 밖의 값은 공용 DB 로 떨어지지 않게 오류로 멈춘다. */
export function currentLane(env: Record<string, string | undefined> = process.env): Lane | null {
  const raw = env.OF_LANE;
  if (raw === undefined || raw === "") return null;
  if (!(LANES as readonly string[]).includes(raw)) throw new InvalidLaneError(raw);
  return raw as Lane;
}

/** "oneflow_test" + 갈래 a → "oneflow_test_a" */
export function laneDatabaseName(baseName: string, lane: Lane | null): string {
  return lane ? `${baseName}_${lane}` : baseName;
}

/** 접속 URL 에서 DB 이름만 갈래용으로 바꾼다(호스트·계정·포트는 그대로). */
export function laneDatabaseUrl(baseUrl: string, lane: Lane | null): string {
  if (!lane) return baseUrl;
  const url = new URL(baseUrl);
  const baseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  url.pathname = `/${laneDatabaseName(baseName, lane)}`;
  return url.toString();
}

export function laneE2ePort(lane: Lane | null): number {
  return lane ? BASE_E2E_PORT + 1 + LANES.indexOf(lane) : BASE_E2E_PORT;
}

/** E2E 서버의 Next 빌드 폴더(next.config.ts 가 NEXT_DIST_DIR 로 받는다). 갈래가 없으면 기본 `.next`. */
export function laneDistDir(lane: Lane | null): string {
  return lane ? `.next-e2e-${lane}` : ".next";
}

/** Playwright outputDir. 실행을 시작할 때 폴더를 비우므로 갈래마다 따로 둔다. */
export function laneTestResultsDir(lane: Lane | null): string {
  return lane ? `test-results-${lane}` : "test-results";
}
