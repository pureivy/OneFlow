"use client";

import * as React from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { useToast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/action";

export type FieldErrors = Record<string, string[]> | undefined;
type Success<T> = Extract<ActionResult<T>, { ok: true }>;

const PendingContext = React.createContext(false);

/**
 * 옆 패널 안의 폼 한 벌. Server Action 을 호출하고, 성공하면 토스트를 띄운 뒤 onSuccess 를 부른다.
 * 실패하면 입력값을 그대로 둔 채 폼 안에 오류를 보여 준다
 * (<form action> 은 끝날 때 입력을 초기화하므로 onSubmit 으로 직접 호출한다).
 */
export function ActionForm<T = undefined>({
  action,
  onSuccess,
  className = "flex flex-col gap-4",
  children,
}: {
  action: (prev: ActionResult<T> | null, formData: FormData) => Promise<ActionResult<T>>;
  onSuccess?: (result: Success<T>) => void;
  className?: string;
  children: (errors: FieldErrors) => React.ReactNode;
}) {
  const toast = useToast();
  // 성공 처리는 결과를 받은 자리에서 바로 한다. 목록이 함께 갱신되면서 이 폼이 사라지는 경우에도
  // (예: 계정 발급 뒤 발급 폼이 계정 수정 폼으로 바뀜) 빠지지 않게 하려는 것이다.
  const run = React.useCallback(
    async (prev: ActionResult<T> | null, formData: FormData): Promise<ActionResult<T>> => {
      const result = await action(prev, formData);
      if (result.ok) {
        if (result.message) toast.success(result.message);
        onSuccess?.(result);
      }
      return result;
    },
    [action, toast, onSuccess],
  );
  const [state, dispatch, pending] = React.useActionState(run, null);

  return (
    <form
      className={className}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const formData = new FormData(event.currentTarget);
        React.startTransition(() => dispatch(formData));
      }}
    >
      <PendingContext.Provider value={pending}>
        {children(state && !state.ok ? state.fieldErrors : undefined)}
        {state && !state.ok ? <FormMessage state={state} /> : null}
      </PendingContext.Provider>
    </form>
  );
}

/** ActionForm 안의 제출 버튼. 처리 중에는 비활성. */
export function ActionSubmit({ children, pendingText = "저장 중…", disabled, ...props }: ButtonProps & { pendingText?: string }) {
  const pending = React.useContext(PendingContext);
  return (
    <Button type="submit" disabled={pending || disabled} aria-busy={pending} {...props}>
      {pending ? pendingText : children}
    </Button>
  );
}
