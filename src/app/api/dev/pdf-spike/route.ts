import { getCurrentUser } from "@/lib/auth";
import { renderSpikePdf } from "@/pdf/SpikeDocument";

/**
 * 한글 PDF 스파이크 확인용(개발용). M1 에서 회사소개서 PDF(/api/company/profile.pdf)가 생기면 이 파일을 지운다.
 * - 운영 빌드(`next start`)에서는 404 다. 예외는 E2E 서버(E2E=1)뿐이다(권한 매트릭스 E2E 가 운영 빌드로 이 경로를 확인한다).
 * - 로그인한 시스템 관리자(is_admin)만 볼 수 있다. 업무 기능이 아니라 권한표(can)에 넣지 않았고,
 *   그래서 대표(ceo)도 is_admin 이 아니면 403 이다(의도한 동작).
 * - 요청할 때마다 서버에서 PDF 를 새로 렌더해 그대로 내려준다(저장하지 않는다).
 */
export async function GET(): Promise<Response> {
  if (process.env.NODE_ENV === "production" && process.env.E2E !== "1") return new Response(null, { status: 404 });
  const user = await getCurrentUser();
  if (!user) return new Response(null, { status: 401 });
  if (!user.isAdmin) return new Response(null, { status: 403 });

  const pdf = await renderSpikePdf();
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'inline; filename="pdf-spike.pdf"',
      "Content-Length": String(pdf.length),
      "Cache-Control": "no-store",
    },
  });
}
