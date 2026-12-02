import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 근태·휴가의 날짜가 걸린 쓰기는 모두 `hr/period-lock.ts`의 `assertAttendanceOpen`을 부른다(M14 의 급여 마감 훅).
 * `src/modules/hr/*-service.ts`에서 내보내는 "tx 를 첫 인자로 받는 async 함수"가 전부 그 호출을 갖는지 소스로 확인한다.
 * 소스 문자열 검사라 한계가 있다(호출이 조건문 안에만 있는지, 인자가 맞는지는 보지 못한다).
 */
const DIR = path.resolve(__dirname, "../../src/modules/hr");
/** 쓰지 않는 읽기 도우미(service 파일에 있지만 DB 를 바꾸지 않는다) */
const READ_ONLY = new Set(["loadLeaveLedger"]);

function exportedTxFunctions(source: string): { name: string; body: string }[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const out: { name: string; body: string }[] = [];
  const pattern = /export async function (\w+)\(\s*(\w+): (Tx|DbOrTx)\b/g;
  const matches = [...code.matchAll(pattern)];
  matches.forEach((m, i) => {
    const start = m.index ?? 0;
    const next = code.indexOf("\nexport ", start + 1);
    const end = i + 1 < matches.length ? Math.min(matches[i + 1].index ?? code.length, next === -1 ? code.length : next) : next === -1 ? code.length : next;
    out.push({ name: m[1], body: code.slice(start, end) });
  });
  return out;
}

describe("근태 마감 훅(assertAttendanceOpen)", () => {
  // 급여 쓰기(`payroll-service.ts`)는 근태 쓰기가 아니다 — 확정·해제가 같은 키의 exclusive 잠금을 잡는 쪽이다
  const files = readdirSync(DIR).filter((f) => f.endsWith("-service.ts") && !f.startsWith("payroll-"));

  it("검사기가 호출 유무를 가른다", () => {
    const sample = `export async function a(tx: Tx, x: number) {\n  await assertAttendanceOpen(tx, [x]);\n}\n\nexport async function b(tx: Tx) {\n  return 1;\n}\n`;
    const found = exportedTxFunctions(sample);
    expect(found.map((f) => f.name)).toEqual(["a", "b"]);
    expect(found.map((f) => f.body.includes("assertAttendanceOpen("))).toEqual([true, false]);
  });

  it("hr 의 service 파일이 셋이다", () => {
    expect(files.sort()).toEqual(["attendance-service.ts", "leave-service.ts", "setup-service.ts"]);
  });

  it("모든 쓰기 함수가 assertAttendanceOpen 을 부른다", () => {
    const missing: string[] = [];
    let count = 0;
    for (const file of files) {
      for (const fn of exportedTxFunctions(readFileSync(path.join(DIR, file), "utf8"))) {
        if (READ_ONLY.has(fn.name)) continue;
        count += 1;
        if (!/await assertAttendanceOpen\(tx, /.test(fn.body)) missing.push(`${file}:${fn.name}`);
      }
    }
    expect(missing).toEqual([]);
    expect(count).toBe(15);
  });

  it("급여 마감 잠금(shared)을 다른 잠금보다 먼저 잡는다", () => {
    // 마감 해제는 exclusive 잠금을 쥔 채 명세 줄을 복사하고(직원 행에 FOR KEY SHARE), 직원 행을 쥔 근태 쓰기가 뒤늦게
    // shared 잠금을 기다리면 교착한다. 그래서 모든 쓰기 함수에서 assertAttendanceOpen 이 행 잠금보다 앞에 있어야 한다.
    const late: string[] = [];
    for (const file of files) {
      for (const fn of exportedTxFunctions(readFileSync(path.join(DIR, file), "utf8"))) {
        if (READ_ONLY.has(fn.name)) continue;
        const first = fn.body.indexOf("await assertAttendanceOpen(tx, ");
        const locks = [/\.for\("update"\)/, /lockEmployee\(/, /lockTarget\(/, /lockLeave\(/].map((p) => fn.body.search(p)).filter((i) => i >= 0);
        if (locks.length > 0 && first > Math.min(...locks)) late.push(`${file}:${fn.name}`);
      }
    }
    expect(late).toEqual([]);
  });

  it("hr 테이블에 쓰는 코드는 service 파일에만 있다", () => {
    const tables = ["attendanceRecord", "leaveRequest", "leaveGrant", "workTerm", "companyHoliday"];
    const pattern = new RegExp(`\\.(insert|update|delete)\\(\\s*(${tables.join("|")})\\s*\\)`);
    const src = path.resolve(DIR, "../..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name) && pattern.test(readFileSync(full, "utf8")) && !(full.startsWith(DIR) && entry.name.endsWith("-service.ts"))) offenders.push(path.relative(src, full));
      }
    };
    walk(src);
    expect(offenders).toEqual([]);
  });
});
