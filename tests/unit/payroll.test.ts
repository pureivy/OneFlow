import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { blockedOwnSlip, canPayroll, isPayrollOwner, parseOfficerIds } from "@/modules/hr/payroll-access";
import { attendanceLines, isPayMonth, visibleRevision } from "@/modules/hr/payroll-labels";

/**
 * 급여(M14)의 순수 규칙: 권한(명시적 지정), 직원이 보는 차수, 그리고 "급여 명세를 읽는 코드는 급여 파일뿐"이라는 경계.
 */
describe("급여 권한 — 대표와 대표가 지정한 담당자만", () => {
  const ceo = { id: 1, role: "ceo" as const };
  const admin = { id: 2, role: "manager" as const, isAdmin: true };
  const head = { id: 3, role: "manager" as const };
  const staff = { id: 4, role: "staff" as const };
  const floor = { id: 5, role: "floor" as const };

  it("대표는 항상, 지정된 계정만 통과한다. 시스템 관리자는 지정 없이는 통과하지 못한다", () => {
    expect(canPayroll(ceo, [])).toBe(true);
    expect(canPayroll(admin, [])).toBe(false);
    expect(canPayroll(head, [])).toBe(false);
    expect(canPayroll(staff, [4])).toBe(true);
    expect(canPayroll(staff, [3])).toBe(false);
    expect(canPayroll(admin, [2])).toBe(true);
  });

  it("현장 단말·비밀번호 변경 대상·비로그인은 지정돼 있어도 거부한다", () => {
    expect(canPayroll(floor, [5])).toBe(false);
    expect(canPayroll({ ...ceo, mustChangePassword: true }, [])).toBe(false);
    expect(canPayroll({ ...staff, mustChangePassword: true }, [4])).toBe(false);
    expect(canPayroll(null, [1])).toBe(false);
    expect(canPayroll(undefined, [])).toBe(false);
  });

  it("지정 목록은 양의 정수 배열만 읽는다(그 밖의 값은 빈 목록)", () => {
    expect(parseOfficerIds([3, 4])).toEqual([3, 4]);
    expect(parseOfficerIds([3, "4", -1, 1.5, null, 3])).toEqual([3]);
    expect(parseOfficerIds("3,4")).toEqual([]);
    expect(parseOfficerIds({ 0: 3 })).toEqual([]);
    expect(parseOfficerIds(null)).toEqual([]);
  });

  it("마감 해제·담당자 지정은 대표만이고, 담당자 본인의 명세는 대표가 아니면 막힌다", () => {
    expect(isPayrollOwner(ceo)).toBe(true);
    expect(isPayrollOwner(admin)).toBe(false);
    expect(isPayrollOwner(staff)).toBe(false);
    expect(blockedOwnSlip({ ...staff, employeeId: 40 }, 40)).toBe(true);
    expect(blockedOwnSlip({ ...staff, employeeId: 40 }, 41)).toBe(false);
    expect(blockedOwnSlip({ ...ceo, employeeId: 10 }, 10)).toBe(false);
    expect(blockedOwnSlip({ ...staff, employeeId: null }, 40)).toBe(false);
  });
});

describe("직원이 보는 차수(급여 월 단위)", () => {
  it("확정이면 그 차수, 입력 중이면 직전 차수, 1차 초안이면 없다", () => {
    expect(visibleRevision({ status: "confirmed", revision: 1 })).toBe(1);
    expect(visibleRevision({ status: "confirmed", revision: 3 })).toBe(3);
    expect(visibleRevision({ status: "draft", revision: 2 })).toBe(1);
    expect(visibleRevision({ status: "draft", revision: 1 })).toBeNull();
  });

  it("급여 월 형식과 근태 요약 줄", () => {
    expect(isPayMonth("2026-11")).toBe(true);
    expect(isPayMonth("2026-13")).toBe(false);
    expect(isPayMonth("2026-11-01")).toBe(false);
    const zero = { workDays: 20, regular: 0, withinLegal: 0, overtime: 0, night: 0, holiday: 0, holidayOver: 0, worked: 9605, paidLeaveDays: 0, unpaidLeaveDays: 0, absentDays: 0, lateCount: 0, lateMinutes: 0, earlyCount: 0, earlyMinutes: 0, shortfall: 0, missingOutCount: 0, overMaxShiftCount: 0, crossMidnightCount: 0, correctedCount: 0, workedOnLeaveCount: 0 };
    expect(attendanceLines(zero)).toEqual([["근로일수", "20일"], ["실근로 시간", "160:05"]]);
    expect(attendanceLines({ ...zero, overtime: 90, absentDays: 1 })).toEqual([["근로일수", "20일"], ["실근로 시간", "160:05"], ["연장 근로", "1:30"], ["결근", "1일"]]);
  });
});

/**
 * 급여 명세(`payroll_slip`)를 읽고 쓰는 코드는 `src/modules/hr/payroll-*.ts`뿐이어야 한다(재고 원장의 단일 쓰기 경로와 같은 방식의 소스 검사).
 * AI 스냅샷·현황판·월 손익·공용 내보내기·패드·알림이 급여 금액에 닿지 않게 하려는 것이다. 그 파일들을 import 하는 곳도
 * 급여 화면·급여 핸들러·시연 시드·스키마로 한정한다. 소스 문자열 검사라 한계가 있다(이름을 바꿔 import 하면 못 찾는다) —
 * AI 스냅샷·내보내기에 급여가 없다는 것은 tests/integration/payroll.test.ts 가 값으로 다시 확인한다.
 */
describe("급여 명세의 읽기 경로", () => {
  const ROOT = path.resolve(__dirname, "../..");
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : /\.(ts|tsx|mts|js|mjs)$/.test(entry.name) ? [full] : [];
    });
  const files = ["src", "scripts"].flatMap((d) => walk(path.join(ROOT, d))).map((f) => path.relative(ROOT, f).split(path.sep).join("/"));
  const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const touchesSlip = (source: string) => /\bpayrollSlip\b|\bpayroll_slip\b/.test(strip(source));

  const PAYROLL_MODULE = /^src\/modules\/hr\/payroll-[a-z]+\.ts$/;
  /** 테이블 이름이 나와도 되는 그 밖의 파일: 스키마 정의, 감사 기록의 허용 키 목록 */
  const NAME_ONLY = ["src/db/schema/hr.ts", "src/lib/audit.ts"];
  /** 급여 조회·쓰기 모듈을 import 해도 되는 곳 */
  const MAY_IMPORT = [/^src\/modules\/hr\/payroll-[a-z]+\.ts$/, /^src\/modules\/hr\/components\/payroll-forms\.tsx$/, /^src\/app\/\(office\)\/payroll\//, /^src\/app\/api\/payroll\//, /^src\/db\/seed\/demo-payroll\.ts$/];
  /** 금액이 없는 급여 파일(권한·지정·용어)은 어디서나 import 해도 된다. `payroll-queries`는 /hr 의 잠김 표시(`isMonthLocked`)만 예외로 둔다 */
  const SENSITIVE = /from "(?:@\/modules\/hr|\.\.?(?:\/\.\.)*)\/(payroll-(?:queries|service|import|export))"/g;

  it("검사기가 명세 접근을 잡아낸다", () => {
    expect(touchesSlip("await db.select().from(payrollSlip)")).toBe(true);
    expect(touchesSlip("sql`select net_amount from payroll_slip`")).toBe(true);
    expect(touchesSlip("// payrollSlip 은 읽지 않는다\nconst x = 1;")).toBe(false);
    expect(touchesSlip("/* payroll_slip */ const payrollSlipCount = 1;")).toBe(false);
  });

  it("payroll_slip 을 만지는 코드는 modules/hr/payroll-*.ts 뿐이다", () => {
    const offenders = files.filter((f) => !PAYROLL_MODULE.test(f) && !NAME_ONLY.includes(f) && touchesSlip(readFileSync(path.join(ROOT, f), "utf8")));
    expect(offenders).toEqual([]);
    expect(files.filter((f) => PAYROLL_MODULE.test(f)).length).toBeGreaterThanOrEqual(6);
  });

  it("급여 조회·쓰기 모듈을 import 하는 곳은 급여 화면·급여 핸들러·시연 시드뿐이다(/hr 의 잠김 표시 하나 예외)", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const source = strip(readFileSync(path.join(ROOT, file), "utf8"));
      const imports = [...source.matchAll(SENSITIVE)].map((m) => m[1]);
      if (imports.length === 0 || MAY_IMPORT.some((p) => p.test(file))) continue;
      if (file === "src/app/(office)/hr/page.tsx" && imports.join() === "payroll-queries" && /import \{ isMonthLocked \} from "@\/modules\/hr\/payroll-queries"/.test(source)) continue;
      if (file === "src/db/seed/demo.ts") continue; // 단계 등록(함수 참조)뿐이다 — 아래에서 따로 본다
      offenders.push(`${file}: ${imports.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  it("AI·현황판·보고·알림·패드 쪽 파일에는 급여라는 이름이 없다", () => {
    const zones = [/^src\/modules\/ai\//, /^src\/modules\/dashboard\//, /^src\/modules\/reports\/(?!components\/period-cost-form\.tsx)/, /^src\/app\/\(floor\)\//, /^src\/app\/api\/(?:export|ai)\//, /^src\/lib\/ai\.ts$/];
    const offenders = files.filter((f) => zones.some((z) => z.test(f)) && /payroll/i.test(strip(readFileSync(path.join(ROOT, f), "utf8"))));
    expect(offenders).toEqual([]);
  });

  it("/payroll 화면에는 자동 갱신이 없다", () => {
    const page = readFileSync(path.join(ROOT, "src/app/(office)/payroll/page.tsx"), "utf8");
    expect(strip(page)).not.toMatch(/<AutoRefresh|use-auto-refresh/);
  });
});
