import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { contentDisposition } from "@/lib/file-types";
import { getStatement } from "@/modules/shipping/ship-queries";
import { renderTradingStatementPdf } from "@/pdf/TradingStatement";

/**
 * 거래명세서 PDF. 출고 확정 때 얼려 둔 스냅샷을 요청할 때마다 렌더한다(저장본 없음).
 * - 확장자가 있는 경로라 proxy 를 거치지 않는다. 순서: 로그인(401) → view_amount(403) → 명세서(404).
 * - 금액 문서라 view_amount(대표, 관리·영업)만 본다. 출고를 확정하는 물류 직원·현장 단말도 보지 못한다.
 * - 취소된 출고의 명세서는 열리지 않는다(getStatement 가 확정 상태만 돌려준다).
 */
export async function GET(request: Request, { params }: RouteContext<"/api/shipments/[id]/statement.pdf">): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return new Response(null, { status: 401 });
  if (user.mustChangePassword || !can(user, "view_amount")) return new Response(null, { status: 403 });

  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) return new Response(null, { status: 404 });
  const statement = await getStatement(Number(id));
  if (!statement) return new Response(null, { status: 404 });

  const pdf = await renderTradingStatementPdf(statement.statementNo, statement.snapshot);
  const download = new URL(request.url).searchParams.get("download") === "1";
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": contentDisposition(download ? "attachment" : "inline", `${statement.statementNo}.pdf`, `거래명세서 ${statement.statementNo}.pdf`),
      "Content-Length": String(pdf.length),
      "Cache-Control": "no-store",
    },
  });
}
