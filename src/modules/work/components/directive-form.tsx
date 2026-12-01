"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { createDirectiveAction } from "../task-actions";
import { TASK_TEXT_MAX, TASK_TITLE_MAX } from "../task-validators";

export type DirectivePosition = {
  id: number;
  name: string;
  departmentName: string;
  /** 그 직무의 담당자(공석이면 null) */
  holderEmployeeId: number | null;
  holderName: string | null;
  /** 공석일 때 대신 받는 사람(부서장·대표) */
  coveredByName: string | null;
};

/**
 * 업무지시(대표·부서장). 업무는 항상 직무에 붙는다.
 * - "직무로 고르기": 직무를 여러 개 체크하면 한 번에 지시된다.
 * - "사람으로 고르기": 사람을 고르면 그 사람이 맡은 직무가 나온다. 하나면 자동으로 선택되고, 여럿이면 고른다.
 */
export function DirectiveForm({ positions, today }: { positions: DirectivePosition[]; today: string }) {
  const [open, setOpen] = React.useState(false);
  const [nonce, setNonce] = React.useState(0);
  const [mode, setMode] = React.useState<"position" | "person">("position");
  const [personId, setPersonId] = React.useState<number | null>(null);
  const [checked, setChecked] = React.useState<Set<number>>(new Set());
  const id = React.useId();

  const close = React.useCallback(() => setOpen(false), []);
  const start = () => {
    setMode("position");
    setPersonId(null);
    setChecked(new Set());
    setNonce((n) => n + 1);
    setOpen(true);
  };

  const people = React.useMemo(() => {
    const byId = new Map<number, string>();
    for (const p of positions) if (p.holderEmployeeId !== null && p.holderName !== null) byId.set(p.holderEmployeeId, p.holderName);
    return [...byId.entries()].map(([employeeId, name]) => ({ employeeId, name })).sort((a, b) => a.name.localeCompare(b.name, "ko"));
  }, [positions]);
  const shown = mode === "position" ? positions : positions.filter((p) => personId !== null && p.holderEmployeeId === personId);
  const departments = [...new Set(shown.map((p) => p.departmentName))];

  const pickPerson = (value: string) => {
    const next = value === "" ? null : Number(value);
    setPersonId(next);
    const own = positions.filter((p) => next !== null && p.holderEmployeeId === next);
    // 직무가 하나면 자동으로 고른다.
    setChecked(new Set(own.length === 1 ? [own[0].id] : []));
  };
  const toggle = (positionId: number, on: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(positionId);
      else next.delete(positionId);
      return next;
    });
  };
  const switchMode = (next: "position" | "person") => {
    setMode(next);
    setPersonId(null);
    setChecked(new Set());
  };

  return (
    <>
      <Button onClick={start} data-testid="directive-open">업무지시</Button>
      <SidePanel open={open} onClose={close} title="업무지시" description="지시는 사람이 아니라 직무에 남습니다. 담당자가 바뀌어도 이어집니다.">
        {open ? (
          <ActionForm action={createDirectiveAction} onSuccess={close} key={nonce}>
            {(errors) => (
              <>
                <Field label="지시할 업무" htmlFor={`${id}-title`} required error={errors?.title}>
                  <Input id={`${id}-title`} name="title" maxLength={TASK_TITLE_MAX} autoComplete="off" />
                </Field>
                <Field label="설명" htmlFor={`${id}-desc`} error={errors?.description}>
                  <Textarea id={`${id}-desc`} name="description" rows={3} maxLength={TASK_TEXT_MAX} />
                </Field>
                <Field label="기한" htmlFor={`${id}-due`} hint="비우면 오늘입니다." error={errors?.dueOn}>
                  <Input id={`${id}-due`} name="dueOn" type="date" min={today} defaultValue={today} className="w-44" />
                </Field>

                <fieldset className="flex flex-col gap-3">
                  <legend className="mb-1.5 text-sm font-medium text-ink">
                    받을 곳<span className="ml-0.5 text-danger" aria-hidden="true">*</span>
                  </legend>
                  <div className="flex gap-4 text-sm text-ink">
                    <label className="flex items-center gap-1.5">
                      <input type="radio" name={`${id}-mode`} checked={mode === "position"} onChange={() => switchMode("position")} className="size-4 accent-primary" />
                      직무로 고르기
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input type="radio" name={`${id}-mode`} checked={mode === "person"} onChange={() => switchMode("person")} className="size-4 accent-primary" />
                      사람으로 고르기
                    </label>
                  </div>

                  {mode === "person" ? (
                    <Select aria-label="사람" value={personId ?? ""} onChange={(event) => pickPerson(event.target.value)}>
                      <option value="">사람을 고르세요</option>
                      {people.map((p) => (
                        <option key={p.employeeId} value={p.employeeId}>{p.name}</option>
                      ))}
                    </Select>
                  ) : null}

                  {mode === "person" && personId === null ? null : shown.length === 0 ? (
                    <p className="text-sm text-muted">지시할 수 있는 직무가 없습니다.</p>
                  ) : (
                    <div className="flex flex-col gap-3" data-testid="directive-positions">
                      {departments.map((departmentName) => (
                        <div key={departmentName}>
                          <p className="mb-1 text-xs font-medium text-muted">{departmentName}</p>
                          <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
                            {shown
                              .filter((p) => p.departmentName === departmentName)
                              .map((p) => (
                                <li key={p.id}>
                                  <label className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2">
                                    <input
                                      type="checkbox"
                                      name="positionIds"
                                      value={p.id}
                                      checked={checked.has(p.id)}
                                      onChange={(event) => toggle(p.id, event.target.checked)}
                                      className="size-4 shrink-0 accent-primary"
                                    />
                                    <span className="min-w-0 text-sm">
                                      <span className="font-medium break-words text-ink">{p.name}</span>
                                      <span className="ml-2 text-muted">
                                        {p.holderName ?? (p.coveredByName ? `공석 → ${p.coveredByName}` : "공석")}
                                      </span>
                                    </span>
                                  </label>
                                </li>
                              ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  )}
                  {errors?.positionIds ? <p className="text-sm text-danger">{errors.positionIds[0]}</p> : null}
                </fieldset>

                <ActionSubmit className="self-start" pendingText="지시하는 중…" disabled={checked.size === 0}>
                  {checked.size > 1 ? `직무 ${checked.size}곳에 지시` : "지시"}
                </ActionSubmit>
              </>
            )}
          </ActionForm>
        ) : null}
      </SidePanel>
    </>
  );
}
