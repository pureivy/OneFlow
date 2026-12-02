import { getCurrentUser } from "@/lib/auth";
import { today } from "@/lib/clock";
import { contentDisposition } from "@/lib/file-types";
import { runExport } from "@/modules/reports/export";

/**
 * 내보내기(CSV). 본체는 `modules/reports/export.ts` 의 `runExport` 이고 여기서는 로그인 사용자·기준일을 읽어 넘기기만 한다.
 * - 순서: 로그인(401. 쿠키가 아예 없으면 proxy 가 먼저 401) → 데이터셋 이름(404) → 권한(403) → CSV.
 * - 금액이 담기는 데이터셋은 export.run + view_amount, 입출고 내역(ledger)만 inventory.view.
 * - 주소의 `from`·`to`(YYYY-MM-DD), 월 손익은 `month`(YYYY-MM). 없으면 이번 달 1일 ~ 오늘.
 * - UTF-8 BOM 으로 시작하는 CSV 라 엑셀에서 한글이 깨지지 않는다. 요청할 때마다 현재 DB 로 만든다(저장본 없음).
 */
export async function GET(request: Request, { params }: RouteContext<"/api/export/[dataset]">): Promise<Response> {
  const user = await getCurrentUser();
  const { dataset } = await params;
  const query = new URL(request.url).searchParams;
  const result = await runExport(user, dataset, { from: query.get("from"), to: query.get("to"), month: query.get("month") }, await today());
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
