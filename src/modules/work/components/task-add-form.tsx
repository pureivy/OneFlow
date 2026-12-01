"use client";

import * as React from "react";
import { Input, Select } from "@/components/ui/input";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { addTaskAction } from "../task-actions";
import { TASK_TITLE_MAX } from "../task-validators";

/**
 * /today 의 한 줄 추가. 할 일을 적고 Enter(또는 "추가")면 오늘 기한의 내 업무가 된다.
 * 직무는 주 직무(목록의 첫 번째)가 기본이고, 맡은 직무가 둘 이상일 때만 고르는 칸이 보인다.
 */
export function TaskAddForm({ positions }: { positions: { id: number; label: string }[] }) {
  const [nonce, setNonce] = React.useState(0);
  const [positionId, setPositionId] = React.useState(positions[0]?.id);
  const reset = React.useCallback(() => setNonce((n) => n + 1), []);
  if (positions.length === 0) return null;

  return (
    <ActionForm action={addTaskAction} onSuccess={reset} className="flex flex-col gap-2" key={nonce}>
      {(errors) => (
        <>
          <div className="flex gap-2">
            <Input
              name="title"
              aria-label="할 일 추가"
              placeholder="할 일을 적고 추가"
              maxLength={TASK_TITLE_MAX}
              autoComplete="off"
              enterKeyHint="done"
              aria-invalid={errors?.title ? true : undefined}
              className="min-w-0 flex-1"
            />
            <ActionSubmit pendingText="추가 중…">추가</ActionSubmit>
          </div>
          {positions.length > 1 ? (
            <Select name="positionId" aria-label="직무" value={positionId} onChange={(event) => setPositionId(Number(event.target.value))}>
              {positions.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </Select>
          ) : (
            <input type="hidden" name="positionId" value={positions[0].id} />
          )}
          {errors?.title ? <p className="text-sm text-danger">{errors.title[0]}</p> : null}
        </>
      )}
    </ActionForm>
  );
}
