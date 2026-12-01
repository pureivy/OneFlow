import Link from "next/link";
import { buttonClass } from "./button";

/** 권한이 없는 화면에 들어왔을 때 페이지가 대신 렌더한다. */
export function Forbidden({ homeHref = "/dashboard" }: { homeHref?: string }) {
  return (
    <div data-testid="forbidden" className="mx-auto flex max-w-md flex-col items-center gap-3 py-16 text-center">
      <h1 className="text-lg font-semibold text-ink">이 화면을 볼 권한이 없습니다</h1>
      <p className="text-sm text-muted">필요한 화면이라면 부서장이나 관리자에게 권한을 요청해 주세요.</p>
      <Link href={homeHref} className={buttonClass("secondary")}>
        처음 화면으로
      </Link>
    </div>
  );
}
