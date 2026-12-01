import * as React from "react";
import Link from "next/link";
import { Home, LogOut } from "lucide-react";
import { floorButtonClass } from "@/components/ui/floor-button";
import { ToastProvider } from "@/components/ui/toast";

/**
 * 현장 패드 셸(태블릿 전용). 사이드바 없이 상단에 홈·단말 이름·날짜·로그아웃만 둔다.
 * 누를 수 있는 요소는 모두 64px 이상(FloorButton / floorButtonClass).
 */
export function FloorShell({
  terminalName,
  dateLabel,
  logoutAction,
  children,
}: {
  terminalName: string;
  dateLabel: string;
  logoutAction: () => Promise<void>;
  children: React.ReactNode;
}) {
  return (
    <ToastProvider>
      <div className="flex min-h-dvh flex-col bg-canvas text-lg">
        <header className="sticky top-0 z-20 flex items-center gap-4 border-b border-line bg-surface px-4 py-3">
          <Link href="/floor" aria-label="현장 홈" className={floorButtonClass("secondary", "px-4")}>
            <Home className="size-7" aria-hidden="true" />
            <span className="hidden sm:inline">홈</span>
          </Link>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xl font-semibold text-ink" data-testid="floor-terminal-name">{terminalName}</p>
            <p className="truncate text-base text-muted">{dateLabel}</p>
          </div>
          <form action={logoutAction}>
            <button type="submit" data-floor-button="" className={floorButtonClass("secondary", "px-4")}>
              <LogOut className="size-6" aria-hidden="true" />
              <span className="hidden sm:inline">로그아웃</span>
            </button>
          </form>
        </header>
        <main className="mx-auto w-full max-w-5xl flex-1 p-4 sm:p-6">{children}</main>
      </div>
    </ToastProvider>
  );
}
