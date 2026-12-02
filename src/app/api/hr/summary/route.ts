import { getCurrentUser } from "@/lib/auth";
import { now, today } from "@/lib/clock";
import { contentDisposition } from "@/lib/file-types";
import { runAttendanceExport } from "@/modules/hr/export";

/**
 * 월 근태 집계표 CSV(M13). 본체는 `modules/hr/export.ts`의 `runAttendanceExport`.
 * 순서: 로그인(401) → 비밀번호 변경 대상·현장 단말(403) → hr.manage 아니면 403 → `month`(YYYY-MM, 없으면 이번 달) 형식 400
 * → 근태 설정이 빠졌으면 409(빠진 항목을 적은 글) → CSV. 금액은 없다. 요청할 때마다 현재 DB 로 만든다.
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  const params = new URL(request.url).searchParams;
  const month = params.get("month");
  // table=weekly 면 주별 근로시간 표(M14 — 시급제 직원의 주휴 판단 자료). 그 밖에는 월 집계표
  const result = await runAttendanceExport(user, month, { today: await today(), now: await now() }, undefined, params.get("table") === "weekly" ? "weekly" : "summary");
  if (result.status === 409) {
    // 주소로 직접 온 사람이 빈 화면을 보지 않게 무엇이 빠졌는지 글로 알려 준다(상태는 409 그대로)
    const body = `월 근태 집계표를 만들 수 없습니다. 근태 설정이 빠져 있습니다: ${result.missing.join(", ")}\n근태·휴가 › 설정에서 입력한 뒤 다시 내려받아 주세요.`;
    return new Response(body, { status: 409, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  }
  if (result.status !== 200) return new Response(null, { status: result.status });
  return new Response(result.csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": contentDisposition("attachment", result.asciiName, result.fileName),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
