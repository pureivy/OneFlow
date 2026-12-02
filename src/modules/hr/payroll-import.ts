import { and, eq, gte, isNull, lte, or } from "drizzle-orm";
import { employee, payrollRun } from "@/db/schema";
import { ForbiddenError } from "@/lib/authz";
import { parseCsv } from "@/lib/csv";
import type { Db, Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { monthRange } from "./calc";
import { blockedOwnSlip, canPayroll } from "./payroll-access";
import { MAX_PAYROLL_IMPORT_CHARS, MAX_PAYROLL_IMPORT_ROWS, OWN_SLIP_MESSAGE, PAYROLL_FORBIDDEN_MESSAGE, PAYROLL_IMPORT_HEADER, PAYROLL_IMPORT_NET_KIND, RUN_CONFIRMED_MESSAGE, RUN_STALE_MESSAGE } from "./payroll-labels";
import { getPayrollOfficerIds } from "./payroll-officers";
import { normalizeSlipItems, replaceDraftSlips, type PayrollActor, type ReplaceSlipInput, type SlipItemInput } from "./payroll-service";

/** 양식 견본의 예시 사번(없는 사번). 지우지 않고 올리면 그 줄이 오류가 된다 */
export const PAYROLL_IMPORT_SAMPLE_NO = "S0000";

/**
 * 급여 CSV 가져오기(M14): 세무사·노무사 사무실이 준 급여대장을 고정 양식(사번, 구분, 항목, 금액, 계산방법)으로 옮겨 올린다.
 *
 * - 미리보기와 확정이 **같은 함수**다(`commit`만 다르다 — M11 가져오기와 같은 방식). 한 트랜잭션에서 줄마다 검증하고 실제로 쓴 뒤,
 *   미리보기이거나 오류가 한 줄이라도 있으면 통째로 되돌린다. 그래서 미리보기가 통과한 파일은 확정에서도 같은 검사를 거친다.
 * - 올리면 그 급여 월의 **초안 줄을 통째로 바꾼다**(파일에 없는 직원의 초안 줄은 지워진다). 담당자가 올릴 때 담당자 본인의 줄은
 *   그대로 두고, 파일에 본인 사번이 있으면 그 줄을 오류로 돌려준다(본인 명세는 대표만 쓴다).
 * - 구분: `지급`·`공제`, 그리고 선택으로 `실지급`(대조용 — 그 직원의 지급 − 공제와 다르면 오류. 저장하지 않는다).
 * - 시스템은 금액을 계산·검증하지 않는다. 합계만 항목에서 맞춘다. **결과(줄 번호·표시·오류 문구)에 금액을 싣지 않는다.**
 */
export type PayrollImportRow = { line: number; label: string; errors: string[] };
export type PayrollImportResult = { total: number; okCount: number; errorCount: number; employeeCount: number; fileErrors: string[]; rows: PayrollImportRow[]; committed: boolean };

export type PayrollImportArgs = { actor: PayrollActor; runId: number; text: string; commit: boolean; now: Date };

class RollbackImport extends Error {
  constructor(readonly result: PayrollImportResult) {
    super("급여 가져오기를 되돌립니다");
  }
}

export async function importPayrollCsv(db: Db, args: PayrollImportArgs): Promise<PayrollImportResult> {
  try {
    return await db.transaction(async (tx) => {
      const result = await runImport(tx, args);
      if (!args.commit || result.errorCount > 0 || result.fileErrors.length > 0 || result.total === 0) throw new RollbackImport(result);
      return { ...result, committed: true };
    });
  } catch (error) {
    if (error instanceof RollbackImport) return error.result;
    throw error;
  }
}

const KIND_OF: Record<string, "pay" | "deduction" | "net"> = { 지급: "pay", 공제: "deduction", [PAYROLL_IMPORT_NET_KIND]: "net" };

async function runImport(tx: Tx, args: PayrollImportArgs): Promise<PayrollImportResult> {
  const { actor } = args;
  if (!canPayroll(actor, await getPayrollOfficerIds(tx))) throw new ForbiddenError(PAYROLL_FORBIDDEN_MESSAGE);
  const empty = (fileErrors: string[]): PayrollImportResult => ({ total: 0, okCount: 0, errorCount: 0, employeeCount: 0, fileErrors, rows: [], committed: false });
  const [run] = await tx.select().from(payrollRun).where(eq(payrollRun.id, args.runId)).limit(1);
  if (!run) throw new UserError(RUN_STALE_MESSAGE);
  if (run.status !== "draft") throw new UserError(RUN_CONFIRMED_MESSAGE);
  if (args.text.length > MAX_PAYROLL_IMPORT_CHARS) return empty(["파일이 너무 큽니다. 나눠서 올릴 수는 없으니(올릴 때마다 초안 전체가 바뀝니다) 불필요한 줄을 지워 주세요."]);
  const table = parseCsv(args.text);
  if (table === null) return empty(["CSV 를 읽을 수 없습니다(큰따옴표가 닫히지 않았습니다)."]);
  if (table.length === 0) return empty(["파일이 비어 있습니다."]);
  const header = PAYROLL_IMPORT_HEADER;
  const first = table[0].map((c) => c.trim());
  while (first.length > header.length && first[first.length - 1] === "") first.pop();
  if (first.length !== header.length || first.some((c, i) => c !== header[i])) return empty([`첫 줄(머리글)이 급여 양식과 다릅니다. 양식을 내려받아 그 열 순서대로 채워 주세요: ${header.join(", ")}`]);
  const body = table.slice(1);
  if (body.length === 0) return empty(["머리글 아래에 자료가 한 줄도 없습니다."]);
  if (body.length > MAX_PAYROLL_IMPORT_ROWS) return empty([`한 번에 ${MAX_PAYROLL_IMPORT_ROWS}줄까지 가져올 수 있습니다(지금 ${body.length}줄).`]);

  const month = run.payMonth.slice(0, 7);
  const { from, to } = monthRange(month);
  const eligible = await tx
    .select({ id: employee.id, employeeNo: employee.employeeNo, name: employee.name })
    .from(employee)
    .where(and(or(isNull(employee.hiredOn), lte(employee.hiredOn, to)), or(isNull(employee.resignedOn), gte(employee.resignedOn, from))));
  const byNo = new Map(eligible.map((e) => [e.employeeNo.toUpperCase(), e]));

  type Group = { employeeId: number; firstRow: PayrollImportRow; items: SlipItemInput[]; expectedNet: string | null; netRows: number; broken: boolean };
  const groups = new Map<number, Group>();
  const rows: PayrollImportRow[] = body.map((cells, index) => {
    const [employeeNo, kindText, label, amount, basis] = header.map((_, i) => (cells[i] ?? "").trim());
    // 표시에는 사번·구분·항목 이름만 쓴다(금액 없음)
    const row: PayrollImportRow = { line: index + 2, label: [employeeNo, kindText, label].filter(Boolean).join(" · "), errors: [] };
    if (cells.length > header.length && cells.slice(header.length).some((c) => c.trim() !== "")) row.errors.push(`칸이 ${header.length}개보다 많습니다.`);
    const target = byNo.get(employeeNo.toUpperCase());
    const kind = KIND_OF[kindText];
    if (employeeNo === "") row.errors.push("사번이 비어 있습니다.");
    else if (!target) row.errors.push(employeeNo.toUpperCase() === PAYROLL_IMPORT_SAMPLE_NO ? `사번 ${employeeNo} 은(는) 양식의 예시 줄입니다. 예시 줄을 지우고 실제 사번(위 직원 표의 이름 옆 괄호 안)으로 채워 주세요.` : `사번 ${employeeNo} 은(는) 그 달에 재직한 직원이 아닙니다. 사번은 위 직원 표의 이름 옆 괄호 안에 있습니다.`);
    else if (blockedOwnSlip(actor, target.id)) row.errors.push(OWN_SLIP_MESSAGE);
    if (!kind) row.errors.push(`구분 "${kindText}" 은(는) 지급·공제·${PAYROLL_IMPORT_NET_KIND} 중 하나여야 합니다.`);
    if (target && !blockedOwnSlip(actor, target.id)) {
      let group = groups.get(target.id);
      if (!group) {
        group = { employeeId: target.id, firstRow: row, items: [], expectedNet: null, netRows: 0, broken: false };
        groups.set(target.id, group);
      }
      if (row.errors.length > 0) group.broken = true;
      else if (kind === "net") {
        group.netRows += 1;
        if (group.netRows > 1) row.errors.push(`${PAYROLL_IMPORT_NET_KIND} 줄은 직원마다 한 줄만 넣을 수 있습니다.`);
        else if (amount === "") row.errors.push("금액을 숫자로 입력해 주세요.");
        else group.expectedNet = amount;
        if (row.errors.length > 0) group.broken = true;
      } else {
        // 한 줄씩 먼저 검사해 오류를 그 줄에 단다(합계 검사는 아래에서 직원 단위로)
        try {
          normalizeSlipItems([{ kind, label, amount, basis }]);
        } catch (error) {
          if (!(error instanceof UserError)) throw error;
          // 한 줄만 넣었을 때의 "공제가 지급보다 크다"는 줄의 오류가 아니다
          if (kind === "pay" || !error.message.startsWith("공제 합계")) {
            row.errors.push(error.message.replace(/^1번째 항목(\([^)]*\))?: /, ""));
            group.broken = true;
          }
        }
        group.items.push({ kind, label, amount, basis });
      }
    }
    return row;
  });

  const slips: ReplaceSlipInput[] = [];
  for (const group of groups.values()) {
    if (group.broken) continue;
    try {
      slips.push({ employeeId: group.employeeId, slip: normalizeSlipItems(group.items, group.expectedNet) });
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      group.firstRow.errors.push(error.message);
    }
  }
  const errorCount = rows.filter((r) => r.errors.length > 0).length;
  if (errorCount === 0) await replaceDraftSlips(tx, { actor, runId: run.id, slips, now: args.now });
  return { total: rows.length, okCount: rows.length - errorCount, errorCount, employeeCount: groups.size, fileErrors: [], rows, committed: false };
}

/** 양식 견본(머리글 + 설명용 한 줄씩. 금액은 0 — 실제 숫자를 넣지 않는다) */
export const PAYROLL_IMPORT_SAMPLE_ROWS: readonly (readonly string[])[] = [
  [PAYROLL_IMPORT_SAMPLE_NO, "지급", "기본급", "0", "계산방법을 적는 칸(선택)"],
  [PAYROLL_IMPORT_SAMPLE_NO, "공제", "공제 항목 이름", "0", ""],
  [PAYROLL_IMPORT_SAMPLE_NO, PAYROLL_IMPORT_NET_KIND, "", "0", "대조용(선택) — 지급 − 공제와 다르면 오류"],
];
