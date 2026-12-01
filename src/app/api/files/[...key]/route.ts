import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { contentDisposition } from "@/lib/file-types";
import { ATTACHMENT_VIEW_PERMISSION, findAttachmentByKey, getFile } from "@/lib/storage";

/**
 * 첨부 파일 서빙. 주소는 `/api/files/<storage_key>`.
 * - 키에 확장자가 있어 proxy 를 거치지 않는다. 여기서 직접 401 을 돌려준다.
 * - 순서: 로그인(401) → attachment 행 찾기(404) → 그 첨부의 owner_table 에 걸린 조회 권한(403) → 파일(없으면 404).
 *   owner_table 이 ATTACHMENT_VIEW_PERMISSION 에 없으면 아무에게도 주지 않는다(403).
 * - 디스크 경로는 DB 에 있는 키로만 만든다(요청 주소를 그대로 경로로 쓰지 않는다).
 * - 올린 파일은 앱과 같은 출처에서 나가므로, 문서로 열렸을 때 아무것도 실행·요청하지 못하게 한다:
 *   모든 응답에 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`(그림은 이 머리글이 있어도 그대로 보인다)와 nosniff.
 *   PDF 는 뷰어에 따라 문서 안의 스크립트·양식이 돌 수 있어 화면 안에서 열지 않고 내려받게 한다(attachment).
 */
const FILE_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

export async function GET(_request: Request, { params }: RouteContext<"/api/files/[...key]">): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return new Response(null, { status: 401 });
  if (user.mustChangePassword) return new Response(null, { status: 403 });

  const { key } = await params;
  const found = await findAttachmentByKey(key.join("/"));
  if (!found) return new Response(null, { status: 404 });

  const permission = ATTACHMENT_VIEW_PERMISSION[found.ownerTable];
  if (!permission || !can(user, permission)) return new Response(null, { status: 403 });

  const data = await getFile(found.storageKey);
  if (!data) return new Response(null, { status: 404 });

  return new Response(new Uint8Array(data), {
    headers: {
      "Content-Type": found.mimeType,
      "Content-Disposition": contentDisposition(found.mimeType === "application/pdf" ? "attachment" : "inline", "file", found.fileName),
      "Content-Security-Policy": FILE_CSP,
      "Content-Length": String(data.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
