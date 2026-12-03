import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { buildPageHref, pageNumbers, PAGE_SIZE } from "@/lib/paging";

/**
 * 목록 아래의 쪽 이동(서버 컴포넌트, 링크만). 조건(params)은 링크에 그대로 실린다.
 * 한 쪽에 다 들어가면 건수만 보인다.
 */
export function Pager({
  total,
  page,
  basePath,
  params,
  size = PAGE_SIZE,
}: {
  total: number;
  page: number;
  basePath: string;
  params: Record<string, string | null | undefined>;
  size?: number;
}) {
  const lastPage = Math.max(1, Math.ceil(total / size));
  const start = total === 0 ? 0 : (page - 1) * size + 1;
  const end = Math.min(total, page * size);
  const href = (p: number) => buildPageHref(basePath, params, p);
  return (
    <nav className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-muted" aria-label="쪽 이동" data-testid="pager">
      <p data-testid="pager-range">{lastPage === 1 ? `총 ${total.toLocaleString("ko-KR")}건` : `총 ${total.toLocaleString("ko-KR")}건 중 ${start.toLocaleString("ko-KR")}–${end.toLocaleString("ko-KR")}`}</p>
      {lastPage > 1 ? (
        <div className="flex flex-wrap items-center gap-1">
          {page > 1 ? (
            <Link href={href(page - 1)} className={buttonClass("ghost", "sm")}>‹ 이전</Link>
          ) : (
            <span className={buttonClass("ghost", "sm", "pointer-events-none opacity-40")} aria-hidden="true">‹ 이전</span>
          )}
          {pageNumbers(page, lastPage).map((p, i) =>
            p === null ? (
              <span key={`gap-${i}`} className="px-1" aria-hidden="true">…</span>
            ) : (
              <Link key={p} href={href(p)} className={buttonClass(p === page ? "secondary" : "ghost", "sm")} aria-current={p === page ? "page" : undefined}>
                {p}
              </Link>
            ),
          )}
          {page < lastPage ? (
            <Link href={href(page + 1)} className={buttonClass("ghost", "sm")}>다음 ›</Link>
          ) : (
            <span className={buttonClass("ghost", "sm", "pointer-events-none opacity-40")} aria-hidden="true">다음 ›</span>
          )}
        </div>
      ) : null}
    </nav>
  );
}
