import type { NextConfig } from "next";

/** 같은 와이파이의 태블릿·폰으로 dev 서버에 접속할 때 허용할 호스트명(.env.local 의 DEV_ALLOWED_ORIGINS) */
const devOrigins = (process.env.DEV_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

/**
 * E2E 서버의 빌드 폴더. 병렬 작업 갈래(OF_LANE)의 E2E 는 playwright.config.ts 가 NEXT_DIST_DIR=.next-e2e-<갈래> 를 넘겨
 * 갈래끼리, 그리고 `pnpm build`·`pnpm dev`·`pnpm typecheck`(모두 기본 `.next`)와 빌드 산출물이 섞이지 않게 한다.
 * 허용하는 값은 `.next-e2e-a|b|c` 뿐이다(Next 가 이 폴더를 통째로 지우므로 아무 경로나 받지 않는다).
 *
 * `next build` 는 distDir 이 바뀌면 tsconfig 의 include 와 next-env.d.ts 를 그 폴더에 맞게 고쳐 쓴다(실제로 확인).
 * 공유 파일인 tsconfig.json 을 건드리지 않게 갈래 빌드는 자기 tsconfig(tsconfig.e2e-<갈래>.json)를 쓰고,
 * 갈래 빌드끼리 next-env.d.ts 를 번갈아 덮어써도 빌드가 흔들리지 않게 빌드 중 타입 검사는 끈다
 * (타입 검사는 `pnpm typecheck` 와 갈래 없는 기본 빌드가 한다).
 */
function laneBuildFromEnv(): Pick<NextConfig, "distDir" | "typescript"> {
  const raw = process.env.NEXT_DIST_DIR;
  if (!raw) return {};
  const lane = /^\.next-e2e-([abc])$/.exec(raw)?.[1];
  if (!lane) throw new Error(`NEXT_DIST_DIR 은 .next-e2e-a|b|c 만 쓸 수 있습니다(받은 값: ${raw}).`);
  return { distDir: raw, typescript: { tsconfigPath: `tsconfig.e2e-${lane}.json`, ignoreBuildErrors: true } };
}

const nextConfig: NextConfig = {
  ...laneBuildFromEnv(),
  // Cache Components(및 partialPrefetching)는 끈다. 모든 화면이 로그인 세션에 따라 달라지는 업무 시스템이라
  // 얻는 것이 없고, 켜 두면 인증 리다이렉트가 스트림 안에서 처리되어 로그인 흐름이 깨졌다(CLAUDE.md 참고).
  cacheComponents: false,
  allowedDevOrigins: devOrigins,
  experimental: {
    serverActions: {
      // 파일 올리기(Server Action 의 FormData). 기본 1MB 로는 인증서 사본 PDF 가 올라가지 않는다.
      // lib/file-types.ts 의 MAX_UPLOAD_BYTES(5MB) + multipart 머리글 여유. 두 값을 함께 바꾼다.
      bodySizeLimit: "6mb",
    },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
