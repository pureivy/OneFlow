"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogOut, Menu, X } from "lucide-react";
import type { NavLink } from "@/lib/nav";
import { cn } from "@/lib/utils";
import { ToastProvider } from "@/components/ui/toast";
import { NavIcon } from "./nav-icon";

export type ShellUser = { name: string; roleLabel: string; departmentName: string | null };

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function UserBlock({ user, logoutAction }: { user: ShellUser; logoutAction: () => Promise<void> }) {
  return (
    <div className="border-t border-line p-3">
      <div className="mb-2 min-w-0 px-1">
        <p className="truncate text-sm font-medium text-ink" data-testid="shell-user-name">{user.name}</p>
        <p className="truncate text-xs text-muted">
          {user.roleLabel}
          {user.departmentName ? ` · ${user.departmentName}` : ""}
        </p>
      </div>
      <form action={logoutAction}>
        <button
          type="submit"
          className="flex h-10 w-full items-center gap-2 rounded-md px-2 text-sm text-muted hover:bg-subtle hover:text-ink"
        >
          <LogOut className="size-4" aria-hidden="true" />
          로그아웃
        </button>
      </form>
    </div>
  );
}

function NavList({ nav, pathname, onNavigate }: { nav: NavLink[]; pathname: string; onNavigate?: () => void }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {nav.map((item) => {
        const active = isActive(pathname, item.href);
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex h-10 items-center gap-3 rounded-md px-3 text-sm font-medium",
                active ? "bg-primary-soft text-primary" : "text-muted hover:bg-subtle hover:text-ink",
              )}
            >
              <NavIcon name={item.icon} className="size-[18px] shrink-0" />
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * 사무용 셸. PC(1024px 이상)는 왼쪽 사이드바, 그보다 좁으면 상단 바 + 하단 탭 + "전체" 메뉴.
 */
export function OfficeShell({
  companyName,
  user,
  nav,
  logoutAction,
  bell,
  children,
}: {
  companyName: string;
  user: ShellUser;
  nav: NavLink[];
  logoutAction: () => Promise<void>;
  /** 알림 종(선택). PC 사이드바 머리와 폰·태블릿 상단 바에 한 번씩 놓인다(둘 중 하나만 보인다). */
  bell?: React.ReactNode;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const bottomTabs = nav.filter((item) => item.primary).slice(0, 4);
  const current = nav.find((item) => isActive(pathname, item.href));

  return (
    <ToastProvider>
      <div className="min-h-dvh bg-canvas lg:pl-60">
        {/* PC 사이드바 */}
        <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-line bg-surface lg:flex">
          <div className="flex h-14 items-center gap-2 border-b border-line px-4">
            <span className="grid size-7 place-items-center rounded-md bg-primary text-xs font-bold text-white">OF</span>
            <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{companyName}</span>
            {bell ? <div className="-mr-2 shrink-0">{bell}</div> : null}
          </div>
          <nav aria-label="주 메뉴" className="flex-1 overflow-y-auto p-3">
            <NavList nav={nav} pathname={pathname} />
          </nav>
          <UserBlock user={user} logoutAction={logoutAction} />
        </aside>

        {/* 폰·태블릿 상단 바 */}
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-3 border-b border-line bg-surface px-4 lg:hidden">
          <span className="min-w-0 flex-1 truncate text-base font-semibold text-ink">{current?.label ?? companyName}</span>
          {bell ? <div className="shrink-0">{bell}</div> : null}
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-label="전체 메뉴 열기"
            aria-expanded={menuOpen}
            className="-mr-2 grid size-11 shrink-0 place-items-center rounded-md text-ink hover:bg-subtle"
          >
            <Menu className="size-6" aria-hidden="true" />
          </button>
        </header>

        <main className="mx-auto w-full max-w-[1200px] px-4 pt-4 pb-24 lg:px-8 lg:pt-6 lg:pb-10">{children}</main>

        {/* 폰·태블릿 하단 탭 */}
        <nav aria-label="하단 메뉴" className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">
          <ul className="flex">
            {bottomTabs.map((item) => {
              const active = isActive(pathname, item.href);
              return (
                <li key={item.href} className="flex-1">
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium",
                      active ? "text-primary" : "text-muted",
                    )}
                  >
                    <NavIcon name={item.icon} className="size-5" />
                    {item.label}
                  </Link>
                </li>
              );
            })}
            <li className="flex-1">
              <button
                type="button"
                onClick={() => setMenuOpen(true)}
                className="flex h-16 w-full flex-col items-center justify-center gap-1 text-xs font-medium text-muted"
              >
                <Menu className="size-5" aria-hidden="true" />
                전체
              </button>
            </li>
          </ul>
        </nav>

        {/* 전체 메뉴(햄버거) */}
        {menuOpen ? (
          <div className="fixed inset-0 z-40 lg:hidden">
            <button type="button" aria-label="메뉴 닫기" tabIndex={-1} onClick={() => setMenuOpen(false)} className="absolute inset-0 bg-ink/30" />
            <div role="dialog" aria-modal="true" aria-label="전체 메뉴" className="absolute inset-y-0 right-0 flex w-72 max-w-[85vw] flex-col bg-surface shadow-xl">
              <div className="flex h-14 items-center justify-between border-b border-line px-4">
                <span className="truncate text-sm font-semibold text-ink">{companyName}</span>
                <button type="button" onClick={() => setMenuOpen(false)} aria-label="메뉴 닫기" className="-mr-2 grid size-11 place-items-center rounded-md text-ink hover:bg-subtle">
                  <X className="size-6" aria-hidden="true" />
                </button>
              </div>
              <nav aria-label="전체 메뉴" className="flex-1 overflow-y-auto p-3">
                <NavList nav={nav} pathname={pathname} onNavigate={() => setMenuOpen(false)} />
              </nav>
              <UserBlock user={user} logoutAction={logoutAction} />
            </div>
          </div>
        ) : null}
      </div>
    </ToastProvider>
  );
}
