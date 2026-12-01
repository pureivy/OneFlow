import type { NextConfig } from "next";

/** 같은 와이파이의 태블릿·폰으로 dev 서버에 접속할 때 허용할 호스트명(.env.local 의 DEV_ALLOWED_ORIGINS) */
const devOrigins = (process.env.DEV_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  // Cache Components(및 partialPrefetching)는 끈다. 모든 화면이 로그인 세션에 따라 달라지는 업무 시스템이라
  // 얻는 것이 없고, 켜 두면 인증 리다이렉트가 스트림 안에서 처리되어 로그인 흐름이 깨졌다(CLAUDE.md 참고).
  cacheComponents: false,
  allowedDevOrigins: devOrigins,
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
