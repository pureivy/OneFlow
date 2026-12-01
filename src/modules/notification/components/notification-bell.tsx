"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Bell } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { markAllNotificationsReadAction, markNotificationReadAction } from "../actions";

export type BellItem = { id: number; title: string; body: string | null; link: string | null; read: boolean; when: string };

/**
 * 셸의 알림 종. 읽지 않은 건수 배지 + 누르면 최근 알림 목록.
 * 알림을 누르면 읽음으로 바꾸고 그 알림의 화면으로 간다. 목록은 서버가 레이아웃에서 내려 준다(자기 것만).
 */
export function NotificationBell({ unread, items }: { unread: number; items: BellItem[] }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const rootRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && event.target instanceof Node && !rootRef.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const openItem = (item: BellItem) => {
    startTransition(async () => {
      if (!item.read) {
        const formData = new FormData();
        formData.set("id", String(item.id));
        const result = await markNotificationReadAction(null, formData);
        if (!result.ok) toast.error(result.error);
      }
      setOpen(false);
      if (item.link) router.push(item.link);
      router.refresh();
    });
  };

  const readAll = () => {
    startTransition(async () => {
      const result = await markAllNotificationsReadAction(null, new FormData());
      if (!result.ok) toast.error(result.error);
      router.refresh();
    });
  };

  return (
    <div ref={rootRef} className="relative" data-testid="notification-bell">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={unread > 0 ? `알림 ${unread}건 읽지 않음` : "알림"}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="relative grid size-11 place-items-center rounded-md text-ink hover:bg-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <Bell className="size-5" aria-hidden="true" />
        {unread > 0 ? (
          <span
            data-testid="notification-badge"
            className="absolute top-1 right-1 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-danger px-1 text-[11px] leading-none font-semibold text-white tabular-nums"
          >
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="알림"
          data-testid="notification-list"
          className="fixed inset-x-2 top-14 z-50 flex max-h-[70dvh] flex-col rounded-lg border border-line bg-surface shadow-xl lg:inset-x-auto lg:top-2 lg:left-[15.5rem] lg:w-96"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
            <p className="text-sm font-semibold text-ink">알림</p>
            {unread > 0 ? (
              <button type="button" onClick={readAll} disabled={pending} className="rounded-sm text-sm font-medium text-primary hover:underline disabled:opacity-50">
                모두 읽음
              </button>
            ) : null}
          </div>
          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-muted">받은 알림이 없습니다.</p>
          ) : (
            <ul className="flex-1 divide-y divide-line overflow-y-auto">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => openItem(item)}
                    disabled={pending}
                    data-read={item.read ? "true" : "false"}
                    className={cn("flex w-full flex-col gap-0.5 px-4 py-3 text-left hover:bg-subtle disabled:opacity-60", item.read ? "" : "bg-primary-soft/50")}
                  >
                    <span className={cn("text-sm break-words text-ink", item.read ? "" : "font-semibold")}>{item.title}</span>
                    {item.body ? <span className="text-sm break-words text-muted">{item.body}</span> : null}
                    <span className="text-xs text-faint">{item.when}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
