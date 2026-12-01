"use client";

import { useEffect, useRef } from "react";
import { createScanBuffer } from "@/modules/inventory/scan";

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

/**
 * 키보드 방식 바코드 스캐너 입력을 받는다. 화면에 스캔 전용 입력란을 두지 않는다.
 *
 * - 문서 전체의 keydown 을 모으다가 Enter 가 오면 onScan(문자열)을 부른다.
 * - 입력란(input·textarea·select)에 포커스가 있는 동안은 무시한다(폼에 치는 글자를 스캔으로 읽지 않는다).
 * - 해석은 호출하는 쪽이 `parseScan(code)`로 한다.
 *
 *   useScanner((code) => { const scan = parseScan(code); … });
 */
export function useScanner(onScan: (code: string) => void, options: { enabled?: boolean; maxGapMs?: number; minLength?: number } = {}): void {
  const { enabled = true, maxGapMs, minLength } = options;
  const handler = useRef(onScan);
  useEffect(() => {
    handler.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled) return;
    const buffer = createScanBuffer({ maxGapMs, minLength });
    const onKeyDown = (event: KeyboardEvent) => {
      const code = buffer.push({
        key: event.key,
        at: event.timeStamp,
        inEditable: isEditable(event.target),
        withModifier: event.ctrlKey || event.metaKey || event.altKey,
      });
      if (code !== null) {
        event.preventDefault();
        handler.current(code);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [enabled, maxGapMs, minLength]);
}
