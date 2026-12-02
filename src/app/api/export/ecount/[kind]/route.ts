import { getCurrentUser } from "@/lib/auth";
import { today } from "@/lib/clock";
import { contentDisposition } from "@/lib/file-types";
import { runEcountDownload } from "@/modules/reports/ecount-queries";

/**
 * 이카운트 올리기 자료의 "머리글 포함 내려받기"(CSV). 본체는 `modules/reports/ecount-queries.ts` 의 `runEcountDownload`.
 * - `kind` = `sales`(판매) | `purchases`(구매). 주소의 `from`·`to`(YYYY-MM-DD), 없으면 이번 달 1일 ~ 오늘.
 * - 순서: 로그인(401. 쿠키가 없으면 proxy 가 먼저 401) → 종류(404) → export.run + view_amount(403) → CSV.
 *   전표가 9,999건을 넘으면 400(기간을 나누라는 문구).
 * - 엑셀에서 열어 서식과 대조하는 용도다. 이카운트에 붙여넣는 글은 화면(/reports?tab=ecount)의 글상자에 있다.
 */
export async function GET(request: Request, { params }: RouteContext<"/api/export/ecount/[kind]">): Promise<Response> {
  const user = await getCurrentUser();
  const { kind } = await params;
  const query = new URL(request.url).searchParams;
  const result = await runEcountDownload(user, kind, { from: query.get("from"), to: query.get("to") }, await today());
  if (result.status === 400) return new Response(result.error, { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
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
