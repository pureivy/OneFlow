"use client";

import * as React from "react";
import { FloorButton } from "@/components/ui/floor-button";

/** /floor/production 에서 예기치 못한 오류가 났을 때. 다시 시도하면 서버에서 다시 불러온다. */
export default function FloorProductionError({ error, retry }: { error: unknown; retry: () => void }) {
  React.useEffect(() => {
    console.error("[floor/production]", error);
  }, [error]);

  return (
    <div className="mx-auto flex max-w-md flex-col items-center gap-4 py-16 text-center" data-testid="floor-production-error">
      <h1 className="text-2xl font-semibold text-ink">생산 화면을 불러오지 못했습니다</h1>
      <p className="text-xl text-muted">잠시 후 다시 시도해 주세요. 계속되면 사무실에 알려 주세요.</p>
      <FloorButton variant="secondary" onClick={() => retry()}>다시 시도</FloorButton>
    </div>
  );
}
