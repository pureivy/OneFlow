import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { today } from "@/lib/clock";
import { contentDisposition } from "@/lib/file-types";
import { getBrochureData, loadBrochureImages } from "@/modules/company/brochure";
import { renderCompanyProfilePdf } from "@/pdf/CompanyProfile";

/**
 * 회사소개서 PDF. 저장본이 없다: 요청할 때마다 현재 DB 로 새로 렌더한다.
 * - 확장자가 있는 경로라 proxy 를 거치지 않는다. 여기서 직접 401/403 을 돌려준다.
 * - company.view(사무 전원). 수출 실적의 금액은 view_amount 권한자의 PDF 에만 들어간다.
 * - `?download=1` 이면 내려받기(attachment), 아니면 브라우저 안에서 보기(inline).
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return new Response(null, { status: 401 });
  if (user.mustChangePassword || !can(user, "company.view")) return new Response(null, { status: 403 });

  const asOf = await today();
  const data = await getBrochureData({ asOf, canViewAmount: can(user, "view_amount") });
  const pdf = await renderCompanyProfilePdf(data, await loadBrochureImages(data));

  const download = new URL(request.url).searchParams.get("download") === "1";
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": contentDisposition(download ? "attachment" : "inline", "company-profile.pdf", `${data.companyName} 회사소개서 ${asOf}.pdf`),
      "Content-Length": String(pdf.length),
      "Cache-Control": "no-store",
    },
  });
}
