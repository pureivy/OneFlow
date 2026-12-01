import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 재고 원장(stock_ledger)에 쓰는 코드는 src/modules/inventory/service.ts 의 postMovement 하나뿐이어야 한다.
 * 소스를 훑어 그 밖의 파일에 원장 INSERT(drizzle·raw SQL)가 있으면 실패한다. UPDATE·DELETE 는 DB 트리거가 막는다.
 * 이 검사는 소스 문자열 검사라 한계가 있다(문자열을 조립한 SQL, 이름을 바꿔 import 한 테이블은 찾지 못한다).
 * 그래서 DB 에도 방어선을 둔다: 잔고를 음수로 만드는 INSERT 는 0004 의 트리거가 거부한다(tests/integration/schema-constraints.test.ts).
 */
const ROOT = path.resolve(__dirname, "../..");
const SCAN_DIRS = ["src", "scripts"];
const WRITER = "src/modules/inventory/service.ts";

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx|mts|js|mjs|sql)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** 주석을 지운 소스에서 원장에 쓰는 문장을 찾는다. */
function ledgerWrites(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const patterns = [
    /\.insert\(\s*stockLedger\s*\)/g,
    /\.update\(\s*stockLedger\s*\)/g,
    /\.delete\(\s*stockLedger\s*\)/g,
    /insert\s+into\s+"?(?:public"?\.)?"?stock_ledger\b/gi,
    /update\s+"?(?:public"?\.)?"?stock_ledger"?\s+set\b/gi,
    /delete\s+from\s+"?(?:public"?\.)?"?stock_ledger\b/gi,
    /copy\s+"?stock_ledger\b/gi,
  ];
  return patterns.flatMap((p) => code.match(p) ?? []);
}

describe("재고 원장의 쓰기 경로", () => {
  const files = SCAN_DIRS.flatMap((d) => walk(path.join(ROOT, d))).map((f) => path.relative(ROOT, f).split(path.sep).join("/"));

  it("검사기가 원장 쓰기를 실제로 잡아낸다", () => {
    expect(ledgerWrites("await tx.insert(stockLedger).values(rows)")).toHaveLength(1);
    expect(ledgerWrites("await tx\n  .insert( stockLedger )\n  .values(rows)")).toHaveLength(1);
    expect(ledgerWrites("sql`INSERT INTO stock_ledger (item_id) values (1)`")).toHaveLength(1);
    expect(ledgerWrites('insert into "public"."stock_ledger" (qty) values (1)')).toHaveLength(1);
    expect(ledgerWrites("update stock_ledger set qty = 1")).toHaveLength(1);
    expect(ledgerWrites("delete from stock_ledger where id = 1")).toHaveLength(1);
    expect(ledgerWrites("// tx.insert(stockLedger)\nawait tx.select().from(stockLedger)")).toHaveLength(0);
  });

  it("service.ts 의 postMovement 에만 INSERT 가 있고 한 군데뿐이다", () => {
    expect(files).toContain(WRITER);
    const source = readFileSync(path.join(ROOT, WRITER), "utf8");
    expect(ledgerWrites(source)).toEqual([".insert(stockLedger)"]);
    const start = source.indexOf("export async function postMovement(");
    const end = source.indexOf("\nexport ", start + 1);
    expect(start).toBeGreaterThan(-1);
    expect(source.slice(start, end)).toContain(".insert(stockLedger)");
  });

  it("그 밖의 소스(src, scripts)에는 원장에 쓰는 코드가 없다", () => {
    expect(files.length).toBeGreaterThan(50);
    const offenders = files
      .filter((f) => f !== WRITER)
      .map((f) => ({ file: f, writes: ledgerWrites(readFileSync(path.join(ROOT, f), "utf8")) }))
      .filter((r) => r.writes.length > 0);
    expect(offenders).toEqual([]);
  });
});
