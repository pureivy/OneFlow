import { NextResponse, type NextRequest } from "next/server";

/**
 * 낙관적 검사만 한다: 세션 쿠키가 없으면 /login 으로 보낸다(한 방향).
 * 쿠키가 유효한지, 계정이 활성인지, 역할이 맞는지는 각 레이아웃·페이지·Server Action 의
 * requireUser 계열(lib/auth.ts)이 매 요청 DB 로 확인한다. 여기서 로그인된 사용자를 /login 밖으로
 * 내보내지 않는다(만료된 쿠키로 무한 왕복하게 된다).
 *
 * 쿠키 이름은 lib/auth-core.ts 의 SESSION_COOKIE 와 같아야 한다(proxy 는 앱 모듈을 공유하지 않는다).
 */
const SESSION_COOKIE = "oneflow_session";
const PUBLIC_PATHS = ["/login"];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (PUBLIC_PATHS.includes(pathname)) return NextResponse.next();
  if (request.cookies.has(SESSION_COOKIE)) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  }
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  // 정적 자산과 확장자가 있는 파일은 제외
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.[a-zA-Z0-9]+$).*)"],
};
