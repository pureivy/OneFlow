import { getCurrentUser } from "@/lib/auth";
import { systemNow } from "@/lib/clock";
import { getDb } from "@/lib/db";
import { contentDisposition } from "@/lib/file-types";
import { runLedgerExport } from "@/modules/hr/payroll-export";

/**
 * 급여대장 CSV(M14). **POST 이고 현재 비밀번호를 다시 받는다**(쿠키만으로, 주소를 여는 것만으로 반출되지 않게).
 * 본문은 JSON `{ month: "YYYY-MM", password }`. 본체는 `modules/hr/payroll-export.ts`의 `runLedgerExport`.
 * - 순서: 로그인(401. 쿠키가 없으면 proxy 가 먼저 401) → 비밀번호 변경 대상·현장 단말(403) → 급여 권한자가 아니면 **404**
 *   (403 이 아니다 — 시스템 관리자·관리 부서장에게도 이 경로는 없는 것으로 보인다) → 본문 오류(400) → 비밀번호 틀림·잠김(403 + 사유)
 *   → 그 달의 확정본 없음(404) → CSV.
 * - 비밀번호 실패는 로그인과 같은 칸에 세고 5회에 5분 잠근다(실제 시각 기준). 반출하면 감사 기록(금액 없음)이 남는다.
 */
const NO_STORE = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } as const;

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  let month: string | null = null;
  let password: string | null = null;
  try {
    const body: unknown = JSON.parse(await request.text());
    if (typeof body === "object" && body !== null) {
      const b = body as Record<string, unknown>;
      month = typeof b.month === "string" ? b.month : null;
      password = typeof b.password === "string" && b.password.length <= 200 ? b.password : null;
    }
  } catch {
    // 본문이 비었거나 JSON 이 아니다 — 권한 확인 뒤 400 으로 답한다
  }
  const result = await runLedgerExport(getDb(), user, { month, password }, systemNow());
  if (result.status === 403 && result.reason !== "account") {
    return Response.json({ error: result.reason === "locked" ? "비밀번호를 여러 번 틀려 잠겼습니다. 5분 뒤에 다시 시도해 주세요." : "비밀번호가 맞지 않습니다." }, { status: 403, headers: NO_STORE });
  }
  if (result.status !== 200) return new Response(null, { status: result.status, headers: NO_STORE });
  return new Response(result.csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": contentDisposition("attachment", result.asciiName, result.fileName), ...NO_STORE },
  });
}
