import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * 파일 시스템에서 페이지·Route Handler·Server Action 목록을 수집한다.
 * 기대표(matrix.ts)와 이 목록이 다르면 단위 테스트가 실패한다.
 */

const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs)$/;
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out.sort();
}

/** app 폴더 안의 상대 폴더 → URL 경로. 라우트 그룹 `(x)` 와 병렬 슬롯 `@x` 는 주소에 나오지 않는다. */
export function routePathOf(relativeDir: string): string {
  const segments = relativeDir
    .split(path.sep)
    .filter((segment) => segment !== "" && segment !== "." && !/^\(.*\)$/.test(segment) && !segment.startsWith("@"));
  return `/${segments.join("/")}`;
}

/** page.tsx 가 있는 모든 경로(동적 구간은 `[id]` 그대로) */
export function discoverPages(appDir: string): string[] {
  return walk(appDir)
    .filter((file) => /^page\.(tsx|ts|jsx|js)$/.test(path.basename(file)))
    .map((file) => routePathOf(path.relative(appDir, path.dirname(file))))
    .sort();
}

/** route.ts 가 내보내는 HTTP 메서드별 "METHOD /경로" */
export function discoverRouteHandlers(appDir: string): string[] {
  const out: string[] = [];
  for (const file of walk(appDir)) {
    if (!/^route\.(ts|tsx|js)$/.test(path.basename(file))) continue;
    const source = readFileSync(file, "utf8");
    const route = routePathOf(path.relative(appDir, path.dirname(file)));
    const methods = HTTP_METHODS.filter((method) =>
      new RegExp(`^export\\s+(?:async\\s+function\\s+${method}\\b|function\\s+${method}\\b|const\\s+${method}\\b)`, "m").test(source),
    );
    // 메서드를 찾지 못한 route 파일(예: `export { GET }`)도 목록에 넣어 표에서 반드시 다루게 한다.
    if (methods.length === 0) out.push(`? ${route}`);
    for (const method of methods) out.push(`${method} ${route}`);
  }
  return out.sort();
}

function stripLeadingComments(source: string): string {
  let rest = source.replace(/^﻿/, "");
  for (;;) {
    const trimmed = rest.trimStart();
    if (trimmed.startsWith("//")) rest = trimmed.slice(trimmed.indexOf("\n") + 1 || trimmed.length);
    else if (trimmed.startsWith("/*")) rest = trimmed.slice(trimmed.indexOf("*/") + 2);
    else return trimmed;
  }
}

function isUseServerModule(source: string): boolean {
  return /^["']use server["']/.test(stripLeadingComments(source));
}

export type ServerActionScan = {
  /** "src/…/actions.ts#exportName" */
  actions: string[];
  /** 이 수집기가 다루지 못하는 형태(함수 안의 "use server", `export { … }` 재내보내기). 비어 있어야 한다. */
  unsupported: string[];
};

/** 첫 줄이 "use server" 인 모든 모듈의 export 를 Server Action 으로 수집한다. */
export function discoverServerActions(projectRoot: string, sourceDir = "src"): ServerActionScan {
  const actions: string[] = [];
  const unsupported: string[] = [];
  for (const file of walk(path.join(projectRoot, sourceDir))) {
    if (!SOURCE_EXT.test(file)) continue;
    const source = readFileSync(file, "utf8");
    const rel = path.relative(projectRoot, file).split(path.sep).join("/");
    if (!isUseServerModule(source)) {
      if (/^\s+["']use server["'];?\s*$/m.test(source)) unsupported.push(`${rel}: 함수 안의 "use server"`);
      continue;
    }
    if (/^export\s*(\{|\*)/m.test(source)) unsupported.push(`${rel}: export { … } / export * 재내보내기`);
    if (/^export\s+default\b/m.test(source)) actions.push(`${rel}#default`);
    for (const match of source.matchAll(/^export\s+(?:async\s+)?function\s+([A-Za-z0-9_$]+)/gm)) actions.push(`${rel}#${match[1]}`);
    for (const match of source.matchAll(/^export\s+(?:const|let|var)\s+([A-Za-z0-9_$]+)/gm)) actions.push(`${rel}#${match[1]}`);
  }
  return { actions: actions.sort(), unsupported };
}
