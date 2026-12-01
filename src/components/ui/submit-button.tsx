"use client";

import { useFormStatus } from "react-dom";
import { Button, type ButtonProps } from "./button";

/** <form action={...}> 안에서 쓰는 제출 버튼. 처리 중에는 비활성. */
export function SubmitButton({ children, pendingText, disabled, ...props }: ButtonProps & { pendingText?: string }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending || disabled} aria-busy={pending} {...props}>
      {pending && pendingText ? pendingText : children}
    </Button>
  );
}
