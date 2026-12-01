import Link from "next/link";
import { cn } from "@/lib/utils";

export type TabItem = { key: string; label: string; count?: number };

/**
 * URL 로 상태를 갖는 탭(?tab=key). 서버 컴포넌트에서 쓴다.
 * 페이지는 `const { tab } = await searchParams` 로 현재 탭을 읽어 해당 내용만 조회·렌더한다.
 */
export function LinkTabs({ tabs, current, basePath, param = "tab" }: { tabs: TabItem[]; current: string; basePath: string; param?: string }) {
  return (
    <nav aria-label="탭" className="mb-4 overflow-x-auto border-b border-line">
      <ul className="flex min-w-max gap-1">
        {tabs.map((tab) => {
          const active = tab.key === current;
          return (
            <li key={tab.key}>
              <Link
                href={`${basePath}?${param}=${encodeURIComponent(tab.key)}`}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "-mb-px inline-flex h-10 items-center gap-1.5 border-b-2 px-3 text-sm font-medium whitespace-nowrap",
                  active ? "border-primary text-primary" : "border-transparent text-muted hover:text-ink",
                )}
              >
                {tab.label}
                {tab.count !== undefined ? <span className="text-xs tabular-nums text-faint">{tab.count}</span> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** searchParams 값에서 유효한 탭 키를 고른다. */
export function pickTab<T extends string>(value: string | string[] | undefined, keys: readonly T[], fallback: T): T {
  const v = Array.isArray(value) ? value[0] : value;
  return (keys as readonly string[]).includes(v ?? "") ? (v as T) : fallback;
}
