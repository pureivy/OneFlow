import type { ActionResult } from "@/lib/action";
import { cn } from "@/lib/utils";

/** Server Action 결과를 폼 안에 보여 준다. */
export function FormMessage({ state, className }: { state: ActionResult<unknown> | null | undefined; className?: string }) {
  if (!state) return null;
  if (state.ok && !state.message) return null;
  return (
    <p
      role={state.ok ? "status" : "alert"}
      data-testid="form-message"
      className={cn(
        "rounded-md px-3 py-2 text-sm",
        state.ok ? "bg-success-soft text-success" : "bg-danger-soft text-danger",
        className,
      )}
    >
      {state.ok ? state.message : state.error}
    </p>
  );
}
