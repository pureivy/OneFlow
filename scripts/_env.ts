import { config } from "dotenv";
import { currentLane, laneDatabaseUrl } from "@/lib/lane";

/** 스크립트 공용: .env.local 을 읽는다(이미 설정된 환경변수는 덮지 않는다). */
config({ path: ".env.local", quiet: true });

export const TARGETS = {
  dev: "DATABASE_URL",
  test: "TEST_DATABASE_URL",
  e2e: "E2E_DATABASE_URL",
} as const;
export type Target = keyof typeof TARGETS;

/**
 * 대상의 접속 URL. test·e2e 는 OF_LANE=a|b|c 면 갈래 DB(oneflow_test_a …)로 바뀐다. dev 는 갈래와 무관하다.
 */
export function targetUrl(target: Target): string {
  const url = process.env[TARGETS[target]];
  if (!url) throw new Error(`${TARGETS[target]} 이 설정되지 않았습니다(.env.local 확인).`);
  return target === "dev" ? url : laneDatabaseUrl(url, currentLane());
}

/**
 * 대상 DB 를 고른다. `--target dev|test|e2e`(기본 dev). test·e2e 는 OF_LANE 을 따른다.
 * 고른 URL 을 DATABASE_URL 에도 넣어 lib/db 의 getDb() 가 같은 DB 를 보게 한다.
 */
export function resolveTarget(argv: string[] = process.argv.slice(2)): { target: Target; url: string } {
  const index = argv.indexOf("--target");
  const inline = argv.find((a) => a.startsWith("--target="));
  const raw = inline ? inline.slice("--target=".length) : index >= 0 ? argv[index + 1] : "dev";
  if (!raw || !(raw in TARGETS)) {
    throw new Error(`--target 은 dev, test, e2e 중 하나여야 합니다(받은 값: ${raw ?? "없음"}).`);
  }
  const target = raw as Target;
  const url = targetUrl(target);
  process.env.DATABASE_URL = url;
  return { target, url };
}

export function seedOptionsFromEnv(startedOn: string) {
  return { password: process.env.SEED_PASSWORD ?? "", pin: process.env.SEED_PIN ?? "", startedOn };
}

/** 스크립트 본문 실행기: 오류를 한 줄로 찍고 종료 코드를 정한다. */
export function run(main: () => Promise<void>): void {
  main().then(
    () => process.exit(0),
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}
