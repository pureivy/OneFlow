import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { discoverPages, discoverRouteHandlers, discoverServerActions, routePathOf } from "../permissions/discover";
import { ACTION_MATRIX, ACTOR_KEYS, HANDLER_MATRIX, PAGE_MATRIX } from "../permissions/matrix";

const ROOT = path.resolve(__dirname, "../..");
const APP = path.join(ROOT, "src/app");

const HOW_TO_FIX = "tests/permissions/matrix.ts 에 역할별 기대값을 추가(또는 삭제)해 주세요.";

describe("권한 매트릭스: 기대표가 실제 라우트·액션 전부를 다룬다", () => {
  it("모든 페이지가 표에 있다(표에만 있는 경로도 없다)", () => {
    expect(Object.keys(PAGE_MATRIX).sort(), HOW_TO_FIX).toEqual(discoverPages(APP));
  });

  it("모든 Route Handler 가 표에 있다", () => {
    expect(Object.keys(HANDLER_MATRIX).sort(), HOW_TO_FIX).toEqual(discoverRouteHandlers(APP));
  });

  it("모든 Server Action 이 표에 있다", () => {
    const scan = discoverServerActions(ROOT);
    expect(scan.unsupported, '수집할 수 없는 형태입니다. "use server" 로 시작하는 파일에 `export async function` 으로 두세요.').toEqual([]);
    expect(Object.keys(ACTION_MATRIX).sort(), HOW_TO_FIX).toEqual(scan.actions);
  });

  it("모든 줄이 배우 전원의 기대값을 갖는다", () => {
    const rules = [...Object.entries(PAGE_MATRIX), ...Object.entries(HANDLER_MATRIX), ...Object.entries(ACTION_MATRIX)];
    for (const [key, rule] of rules) {
      expect(Object.keys(rule.expect).sort(), key).toEqual([...ACTOR_KEYS].sort());
    }
  });

  it("동적 구간이 있는 경로는 실제로 열어 볼 주소(sample)를 갖는다", () => {
    const rules = [...Object.entries(PAGE_MATRIX), ...Object.entries(HANDLER_MATRIX)];
    for (const [key, rule] of rules) {
      if (key.includes("[")) expect(rule.sample, `${key} 의 sample`).toMatch(/^\/[^[\]]*$/);
    }
  });
});

describe("권한 매트릭스: 수집기", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "oneflow-matrix-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  function put(rel: string, content: string) {
    const file = path.join(tmp, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  put("src/app/page.tsx", "export default function P() { return null; }");
  put("src/app/(office)/orders/page.tsx", "export default function P() { return null; }");
  put("src/app/(office)/orders/[id]/page.tsx", "export default function P() { return null; }");
  put("src/app/(office)/orders/_components/panel.tsx", "export function Panel() { return null; }");
  put("src/app/api/export/[dataset]/route.ts", "export async function GET() {}\nexport const POST = async () => {};");
  put("src/app/api/odd/route.ts", "const GET = () => {};\nexport { GET };");
  put("src/modules/x/actions.ts", '// 설명\n"use server";\nexport async function saveAction() {}\nexport const removeAction = async () => {};');
  put("src/modules/x/service.ts", "export async function save() {}");
  put("src/modules/y/inline.tsx", 'export default function P() {\n  async function go() {\n    "use server";\n  }\n  return null;\n}');
  put("src/modules/z/actions.ts", "'use server'\nexport { a } from './b';");

  it("라우트 그룹과 병렬 슬롯은 주소에서 빠진다", () => {
    expect(routePathOf("")).toBe("/");
    expect(routePathOf(path.join("(office)", "orders", "[id]"))).toBe("/orders/[id]");
    expect(routePathOf(path.join("(floor)", "floor", "@modal", "ship"))).toBe("/floor/ship");
  });

  it("page 파일만 페이지로 센다", () => {
    expect(discoverPages(path.join(tmp, "src/app"))).toEqual(["/", "/orders", "/orders/[id]"]);
  });

  it("route 파일의 메서드를 찾고, 못 찾은 파일도 목록에 남긴다", () => {
    expect(discoverRouteHandlers(path.join(tmp, "src/app"))).toEqual(["? /api/odd", "GET /api/export/[dataset]", "POST /api/export/[dataset]"]);
  });

  it('"use server" 모듈의 export 를 모으고, 다루지 못하는 형태를 알린다', () => {
    const scan = discoverServerActions(tmp);
    expect(scan.actions).toEqual(["src/modules/x/actions.ts#removeAction", "src/modules/x/actions.ts#saveAction"]);
    expect(scan.unsupported).toHaveLength(2);
    expect(scan.unsupported.join("\n")).toContain("src/modules/y/inline.tsx");
    expect(scan.unsupported.join("\n")).toContain("src/modules/z/actions.ts");
  });
});
