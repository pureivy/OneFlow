"use client";

import type { AiReportKind } from "@/db/schema";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { generateAiReportAction } from "../actions";

/**
 * 보고 생성·다시 생성 버튼(M12). 모델 호출은 이 버튼(Server Action)으로만 일어난다.
 * 처리 중에는 버튼이 잠긴다(서버도 같은 (종류, 기간)의 겹친 요청을 거부한다). 끝나면 화면이 저장된 보고를 다시 읽는다.
 */
export function GenerateReportForm({ kind, date, regenerate, label, testId = "ai-generate" }: { kind: AiReportKind; date: string; regenerate: boolean; label?: string; testId?: string }) {
  return (
    <ActionForm action={generateAiReportAction} className="flex flex-col items-start gap-2">
      {() => (
        <>
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="date" value={date} />
          <ActionSubmit variant={regenerate ? "secondary" : "primary"} pendingText="만드는 중… (최대 2분)" data-testid={testId}>
            {label ?? (regenerate ? "다시 생성" : "생성")}
          </ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}
