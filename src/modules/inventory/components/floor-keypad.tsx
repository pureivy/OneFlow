"use client";

import { Delete } from "lucide-react";
import { FloorButton } from "@/components/ui/floor-button";
import { cn } from "@/lib/utils";

const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

/** 수량 키패드가 받아들이는 다음 값(정수 9자리, 소수 3자리까지). 받아들일 수 없으면 그대로. */
export function nextQtyText(current: string, key: string): string {
  if (key === ".") return current === "" ? "0." : current.includes(".") ? current : `${current}.`;
  const next = current === "0" ? key : current + key;
  return /^\d{1,9}(\.\d{0,3})?$/.test(next) ? next : current;
}

/**
 * 현장 패드의 숫자 키패드(화면 키보드를 띄우지 않는다). 모든 키가 64px 이상이다.
 * - mode "qty": 수량(소수점 3자리까지)
 * - mode "digits": 숫자만(PIN, 라벨 번호). maxLength 까지.
 */
export function FloorKeypad({
  value,
  onChange,
  mode = "qty",
  maxLength = 12,
  disabled,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  mode?: "qty" | "digits";
  maxLength?: number;
  disabled?: boolean;
  className?: string;
}) {
  const press = (key: string) => {
    if (mode === "qty") onChange(nextQtyText(value, key));
    else if (value.length < maxLength) onChange(value + key);
  };
  return (
    <div className={cn("grid grid-cols-3 gap-3", className)} data-testid="floor-keypad">
      {DIGITS.map((digit) => (
        <FloorButton key={digit} variant="secondary" className="min-h-20 text-3xl" disabled={disabled} onClick={() => press(digit)}>
          {digit}
        </FloorButton>
      ))}
      {mode === "qty" ? (
        <FloorButton variant="secondary" className="min-h-20 text-3xl" aria-label="소수점" disabled={disabled} onClick={() => press(".")}>
          .
        </FloorButton>
      ) : (
        <FloorButton variant="secondary" className="min-h-20 px-2 text-xl" disabled={disabled || value === ""} onClick={() => onChange("")}>
          지움
        </FloorButton>
      )}
      <FloorButton variant="secondary" className="min-h-20 text-3xl" disabled={disabled} onClick={() => press("0")}>
        0
      </FloorButton>
      <FloorButton variant="secondary" className="min-h-20 px-2" aria-label="한 자리 지우기" disabled={disabled || value === ""} onClick={() => onChange(value.slice(0, -1))}>
        <Delete className="size-8" aria-hidden="true" />
      </FloorButton>
    </div>
  );
}

/** 패드 화면의 결과 문구(성공·오류). 사무 화면의 FormMessage 와 같은 testid 를 쓴다. */
export function FloorMessage({ tone, children }: { tone: "success" | "danger" | "muted"; children: React.ReactNode }) {
  return (
    <p
      role={tone === "danger" ? "alert" : "status"}
      data-testid="form-message"
      className={cn(
        "rounded-xl px-4 py-3 text-xl",
        tone === "success" ? "bg-success-soft text-success" : tone === "danger" ? "bg-danger-soft text-danger" : "bg-subtle text-muted",
      )}
    >
      {children}
    </p>
  );
}
