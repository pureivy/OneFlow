"use client";

import * as React from "react";
import { Check, Trash2 } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { deleteTaskAction, toggleTaskAction } from "../task-actions";

/**
 * 업무 완료 체크. 한 번 누르면 완료, 다시 누르면 완료 취소다(확인 창 없음 — /today 진입 후 1번 누르기).
 * 누르는 즉시 표시를 바꾸고(낙관적), 서버가 거부하면 원래대로 돌아가며 사유를 토스트로 보여 준다.
 */
export function TaskCheck({ id, done, title }: { id: number; done: boolean; title: string }) {
  const toast = useToast();
  const [pending, startTransition] = React.useTransition();
  const [shown, setShown] = React.useOptimistic(done);

  const toggle = () => {
    startTransition(async () => {
      setShown(!done);
      const formData = new FormData();
      formData.set("id", String(id));
      formData.set("done", String(!done));
      const result = await toggleTaskAction(null, formData);
      if (!result.ok) toast.error(result.error);
    });
  };

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={shown}
      aria-label={shown ? `${title} 완료 취소` : `${title} 완료`}
      aria-busy={pending}
      disabled={pending}
      onClick={toggle}
      data-testid="task-check"
      className="-m-1.5 grid size-11 shrink-0 place-items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-70"
    >
      <span
        className={cn(
          "grid size-6 place-items-center rounded-md border-2 transition-colors",
          shown ? "border-primary bg-primary text-white" : "border-faint bg-surface text-transparent",
        )}
      >
        <Check className="size-4" strokeWidth={3} aria-hidden="true" />
      </span>
    </button>
  );
}

/** 볼 수만 있는 업무의 상태 표시(누를 수 없다) */
export function TaskStatusMark({ done }: { done: boolean }) {
  return (
    <span className="-m-1.5 grid size-11 shrink-0 place-items-center" aria-hidden="true">
      <span className={cn("grid size-6 place-items-center rounded-md border-2", done ? "border-faint bg-subtle text-muted" : "border-line bg-subtle text-transparent")}>
        <Check className="size-4" strokeWidth={3} />
      </span>
    </span>
  );
}

/** 잘못 만든 업무 삭제. 한 번 누르면 "삭제 / 취소"가 나오고, 다시 눌러야 지워진다. */
export function TaskDeleteButton({ id, title }: { id: number; title: string }) {
  const toast = useToast();
  const [confirming, setConfirming] = React.useState(false);
  const [pending, startTransition] = React.useTransition();

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        aria-label={`${title} 삭제`}
        className="grid size-9 shrink-0 place-items-center rounded-md text-faint hover:bg-subtle hover:text-danger focus-visible:outline-2 focus-visible:outline-primary"
      >
        <Trash2 className="size-4" aria-hidden="true" />
      </button>
    );
  }
  return (
    <span className="flex shrink-0 items-center gap-1 text-sm">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const formData = new FormData();
            formData.set("id", String(id));
            const result = await deleteTaskAction(null, formData);
            if (result.ok) toast.success("업무를 삭제했습니다.");
            else {
              toast.error(result.error);
              setConfirming(false);
            }
          })
        }
        className="h-9 rounded-md bg-danger px-2.5 font-medium text-white hover:bg-danger-hover disabled:opacity-50"
      >
        삭제
      </button>
      <button type="button" disabled={pending} onClick={() => setConfirming(false)} className="h-9 rounded-md px-2 text-muted hover:bg-subtle">
        취소
      </button>
    </span>
  );
}
