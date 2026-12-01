"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { touchFloorWorkerAction } from "@/modules/org/floor-auth-actions";

/** 조작이 이어지는 동안 서버에 알리는 최소 간격 */
const TOUCH_THROTTLE_MS = 30_000;

/**
 * 작업자 무조작 잠금(화면에는 아무것도 그리지 않는다).
 * - 잠금의 기준은 서버 세션이다. 여기서는 (1) 화면을 실제로 만졌을 때만 서버에 알려 만료를 뒤로 밀고
 *   (2) 만료 시각이 되면 화면을 새로 받아 작업자 선택으로 돌아가게 한다.
 * - 15초 자동 갱신 같은 렌더는 만료를 늘리지 않는다.
 */
export function FloorIdleLock({ remainingMs }: { remainingMs: number }) {
  const router = useRouter();
  const lastTouchRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const arm = (ms: number) => {
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => router.refresh(), ms + 500);
    };
    arm(remainingMs);

    const onInput = () => {
      const at = Date.now();
      if (at - lastTouchRef.current < TOUCH_THROTTLE_MS) return;
      lastTouchRef.current = at;
      void touchFloorWorkerAction().then((result) => {
        if (result.ok && result.data) arm(result.data.remainingMs);
        else router.refresh();
      });
    };
    window.addEventListener("pointerdown", onInput, { passive: true });
    window.addEventListener("keydown", onInput);
    return () => {
      window.clearTimeout(timerRef.current);
      window.removeEventListener("pointerdown", onInput);
      window.removeEventListener("keydown", onInput);
    };
  }, [remainingMs, router]);

  return null;
}
