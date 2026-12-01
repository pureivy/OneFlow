"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export const AUTO_REFRESH_MS = 15_000;

/**
 * 탭이 보이는 동안 15초마다 router.refresh() 로 서버 데이터를 다시 받는다.
 * 탭이 가려지면 멈추고, 다시 보이면 즉시 한 번 갱신한다.
 * 입력 중인 클라이언트 상태(useState, 포커스, 스크롤)는 유지된다.
 */
export function useAutoRefresh(intervalMs: number = AUTO_REFRESH_MS): void {
  const router = useRouter();
  useEffect(() => {
    let timer: number | undefined;
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      stop();
      timer = window.setInterval(() => router.refresh(), intervalMs);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        router.refresh();
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router, intervalMs]);
}

/** 서버 컴포넌트 페이지에 끼워 넣는 형태: <AutoRefresh /> */
export function AutoRefresh({ intervalMs }: { intervalMs?: number }) {
  useAutoRefresh(intervalMs);
  return null;
}
