import * as React from "react";
import { cn } from "@/lib/utils";

const VARIANTS = {
  primary: "bg-primary text-white active:bg-primary-hover",
  secondary: "border-2 border-line bg-surface text-ink active:bg-subtle",
  danger: "bg-danger text-white active:bg-danger-hover",
} as const;

export const FLOOR_BUTTON_MIN_PX = 64;

/**
 * 현장 패드 전용 버튼. 장갑 낀 손 기준으로 높이·너비 최소 64px.
 * (floor) 아래 화면의 누를 수 있는 요소는 모두 이 컴포넌트(또는 floorButtonClass)를 쓴다.
 */
export function floorButtonClass(variant: keyof typeof VARIANTS = "primary", className?: string) {
  return cn(
    "inline-flex min-h-16 min-w-16 select-none items-center justify-center gap-3 rounded-xl px-6 text-xl font-semibold transition-colors",
    "focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-primary/50",
    "disabled:pointer-events-none disabled:opacity-40",
    VARIANTS[variant],
    className,
  );
}

export function FloorButton({
  variant = "primary",
  className,
  type = "button",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof VARIANTS }) {
  return <button type={type} data-floor-button="" className={floorButtonClass(variant, className)} {...props} />;
}
