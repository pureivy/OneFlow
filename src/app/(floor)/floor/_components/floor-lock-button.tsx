"use client";

import { useTransition } from "react";
import { Lock } from "lucide-react";
import { FloorButton } from "@/components/ui/floor-button";
import { lockFloorWorkerAction } from "@/modules/org/floor-auth-actions";

/** 작업자만 잠근다. 단말 로그인은 그대로이고 작업자 선택 화면으로 돌아간다. */
export function FloorLockButton() {
  const [pending, startTransition] = useTransition();
  return (
    <FloorButton
      variant="secondary"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          await lockFloorWorkerAction();
        })
      }
    >
      <Lock className="size-6" aria-hidden="true" />
      잠금
    </FloorButton>
  );
}
