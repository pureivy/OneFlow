"use client";

import { useState, useTransition } from "react";
import { ArrowLeft, Delete } from "lucide-react";
import { FloorButton } from "@/components/ui/floor-button";
import { cn } from "@/lib/utils";
import { selectFloorWorkerAction } from "@/modules/org/floor-auth-actions";
import { FLOOR_PIN_LENGTH } from "@/modules/org/floor-auth-validators";

type Worker = { id: number; name: string };

const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

/**
 * 작업자 선택 → PIN 입력. PIN 4자리가 차면 바로 서버에 확인한다.
 * 확인되면 서버가 /floor 를 다시 그려 이 화면이 홈으로 바뀐다.
 */
export function FloorWorkerGate({ workers }: { workers: Worker[] }) {
  const [selected, setSelected] = useState<Worker | null>(null);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const choose = (worker: Worker | null) => {
    setSelected(worker);
    setPin("");
    setError(null);
  };

  const submit = (worker: Worker, value: string) => {
    const formData = new FormData();
    formData.set("employeeId", String(worker.id));
    formData.set("pin", value);
    startTransition(async () => {
      const result = await selectFloorWorkerAction(null, formData);
      if (!result.ok) {
        setError(result.error);
        setPin("");
      }
    });
  };

  const press = (digit: string) => {
    if (!selected || pending || pin.length >= FLOOR_PIN_LENGTH) return;
    const next = pin + digit;
    setPin(next);
    setError(null);
    if (next.length === FLOOR_PIN_LENGTH) submit(selected, next);
  };

  if (!selected) {
    return (
      <section aria-labelledby="floor-worker-heading" data-testid="floor-worker-select">
        <h1 id="floor-worker-heading" className="mb-1 text-2xl font-semibold text-ink">
          작업자 선택
        </h1>
        <p className="mb-4 text-lg text-muted">이름을 누르고 PIN 을 입력해 주세요.</p>
        {workers.length === 0 ? (
          <p className="rounded-xl border border-line bg-surface p-6 text-xl text-muted" data-testid="floor-no-worker">
            등록된 현장 작업자가 없습니다. 기준정보에서 현장 작업자와 PIN 을 등록해 주세요.
          </p>
        ) : (
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {workers.map((worker) => (
              <li key={worker.id}>
                <FloorButton
                  variant="secondary"
                  className="min-h-24 w-full text-2xl"
                  data-testid="floor-worker-tile"
                  onClick={() => choose(worker)}
                >
                  {worker.name}
                </FloorButton>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  return (
    <section aria-labelledby="floor-pin-heading" className="mx-auto w-full max-w-sm" data-testid="floor-pin-pad">
      <h1 id="floor-pin-heading" className="mb-1 text-center text-2xl font-semibold text-ink">
        {selected.name}
      </h1>
      <p className="mb-4 text-center text-lg text-muted">PIN {FLOOR_PIN_LENGTH}자리를 입력해 주세요.</p>

      <div
        role="img"
        aria-label={`PIN ${FLOOR_PIN_LENGTH}자리 중 ${pin.length}자리 입력됨`}
        data-testid="floor-pin-dots"
        data-filled={pin.length}
        className="mb-4 flex justify-center gap-4"
      >
        {Array.from({ length: FLOOR_PIN_LENGTH }, (_, i) => (
          <span
            key={i}
            className={cn("size-5 rounded-full border-2", i < pin.length ? "border-primary bg-primary" : "border-line bg-surface")}
          />
        ))}
      </div>

      <p
        role="alert"
        data-testid="floor-pin-message"
        className={cn("mb-4 min-h-12 rounded-md px-3 py-2 text-center text-lg", error ? "bg-danger-soft text-danger" : "text-muted")}
      >
        {error ?? (pending ? "확인 중…" : "")}
      </p>

      <div className="grid grid-cols-3 gap-3">
        {DIGITS.map((digit) => (
          <FloorButton key={digit} variant="secondary" className="min-h-20 text-3xl" disabled={pending} onClick={() => press(digit)}>
            {digit}
          </FloorButton>
        ))}
        <FloorButton
          variant="secondary"
          className="min-h-20 px-2"
          aria-label="다른 작업자 선택"
          disabled={pending}
          onClick={() => choose(null)}
        >
          <ArrowLeft className="size-8" aria-hidden="true" />
        </FloorButton>
        <FloorButton variant="secondary" className="min-h-20 text-3xl" disabled={pending} onClick={() => press("0")}>
          0
        </FloorButton>
        <FloorButton
          variant="secondary"
          className="min-h-20 px-2"
          aria-label="한 자리 지우기"
          disabled={pending || pin.length === 0}
          onClick={() => setPin((value) => value.slice(0, -1))}
        >
          <Delete className="size-8" aria-hidden="true" />
        </FloorButton>
      </div>
    </section>
  );
}
