"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { ActionResult } from "@/lib/action";
import { decodeCsvBytes } from "@/lib/csv";
import { formatAmount, parseDecimal } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import {
  confirmPayrollRunAction,
  createPayrollRunAction,
  deletePayrollRunAction,
  deletePayrollSlipAction,
  importPayrollCsvAction,
  savePayrollRunInfoAction,
  savePayrollSlipAction,
  setPayrollOfficerAction,
  releaseSlipHoldAction,
  unlockPayrollRunAction,
} from "../payroll-actions";
import type { PayrollImportResult } from "../payroll-import";
import { MAX_ITEM_BASIS, MAX_ITEM_LABEL, MAX_PAYROLL_IMPORT_CHARS, MAX_PAYROLL_NOTE, MAX_SLIP_ITEMS, PAYROLL_KIND_LABELS } from "../payroll-labels";

/**
 * 급여(M14) 화면의 폼. 금액을 계산하지 않는다 — 입력한 항목의 합계만 보여 준다(서버가 같은 합계를 다시 낸다).
 * 서버 전용 파일(`payroll-service`·`payroll-queries`·`payroll-import`)은 타입만 가져온다.
 */
export function CreateRunForm({ defaultMonth, maxMonth }: { defaultMonth: string; maxMonth: string }) {
  const [version, setVersion] = React.useState(0);
  return (
    <ActionForm key={version} action={createPayrollRunAction} onSuccess={() => setVersion((v) => v + 1)} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {(errors) => (
        <>
          <Field label="급여 월" htmlFor="run-month" required error={errors?.month}>
            <Input id="run-month" name="month" type="month" defaultValue={defaultMonth} max={maxMonth} />
          </Field>
          <Field label="지급일" htmlFor="run-pay-on" error={errors?.payOn}>
            <Input id="run-pay-on" name="payOn" type="date" />
          </Field>
          <Field label="메모" htmlFor="run-note" error={errors?.note} className="sm:col-span-2 lg:col-span-1">
            <Input id="run-note" name="note" maxLength={MAX_PAYROLL_NOTE} />
          </Field>
          <div className="flex items-end">
            <ActionSubmit pendingText="만드는 중…" data-testid="run-create">급여 월 만들기</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function RunInfoForm({ runId, payOn, note }: { runId: number; payOn: string | null; note: string | null }) {
  return (
    <ActionForm action={savePayrollRunInfoAction} className="grid grid-cols-1 gap-3 sm:grid-cols-[12rem_minmax(0,1fr)_auto]">
      {(errors) => (
        <>
          <input type="hidden" name="runId" value={runId} />
          <Field label="지급일" htmlFor="info-pay-on" error={errors?.payOn}>
            <Input id="info-pay-on" name="payOn" type="date" defaultValue={payOn ?? ""} />
          </Field>
          <Field label="메모" htmlFor="info-note" error={errors?.note}>
            <Input id="info-note" name="note" maxLength={MAX_PAYROLL_NOTE} defaultValue={note ?? ""} />
          </Field>
          <div className="flex items-end">
            <ActionSubmit variant="secondary" data-testid="run-info-save">저장</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}

type ItemRow = { key: number; kind: "pay" | "deduction"; label: string; amount: string; basis: string };
export type SlipEditorItem = { kind: "pay" | "deduction"; label: string; amount: string; basis: string | null };

function sumOf(rows: ItemRow[], kind: ItemRow["kind"]): string | null {
  let total = parseDecimal("0");
  for (const row of rows) {
    if (row.kind !== kind || row.amount.trim() === "") continue;
    const amount = parseDecimal(row.amount);
    if (amount === null || total === null) return null;
    total = total.plus(amount);
  }
  return total === null ? null : total.toFixed(2);
}

/** 한 직원의 명세 입력. 항목 이름은 직전 급여 월의 것을 제안한다(금액은 제안하지 않는다). */
export function SlipEditor({ runId, employeeId, employeeLabel, initial, note, suggestions, closeHref }: { runId: number; employeeId: number; employeeLabel: string; initial: SlipEditorItem[]; note: string | null; suggestions: { pay: string[]; deduction: string[] }; closeHref: string }) {
  const router = useRouter();
  // 줄의 key 는 상태 안에서 센다(초기 줄은 0 부터, 추가한 줄은 그 뒤 번호)
  const [state, setState] = React.useState<{ rows: ItemRow[]; next: number }>(() => {
    const seed: Omit<ItemRow, "key">[] =
      initial.length > 0
        ? initial.map((i) => ({ kind: i.kind, label: i.label, amount: i.amount, basis: i.basis ?? "" }))
        : suggestions.pay.length + suggestions.deduction.length > 0
          ? [...suggestions.pay.map((label) => ({ kind: "pay" as const, label, amount: "", basis: "" })), ...suggestions.deduction.map((label) => ({ kind: "deduction" as const, label, amount: "", basis: "" }))]
          : [{ kind: "pay", label: "", amount: "", basis: "" }, { kind: "deduction", label: "", amount: "", basis: "" }];
    return { rows: seed.map((row, key) => ({ ...row, key })), next: seed.length };
  });
  const rows = state.rows;
  const setRows = (update: (list: ItemRow[]) => ItemRow[]) => setState((s) => ({ ...s, rows: update(s.rows) }));
  const addRow = (kind: ItemRow["kind"]) => setState((s) => ({ rows: [...s.rows, { key: s.next, kind, label: "", amount: "", basis: "" }], next: s.next + 1 }));
  const patch = (key: number, change: Partial<ItemRow>) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const gross = sumOf(rows, "pay");
  const deduction = sumOf(rows, "deduction");
  const net = gross !== null && deduction !== null ? (parseDecimal(gross)?.minus(deduction).toFixed(2) ?? null) : null;
  // 금액이 빈 줄(제안만 받고 채우지 않은 항목)은 보내지 않는다
  const payload = JSON.stringify(rows.filter((r) => r.amount.trim() !== "").map(({ kind, label, amount, basis }) => ({ kind, label, amount, basis })));
  const show = (value: string | null) => (value === null ? "숫자를 확인해 주세요" : formatAmount(value));

  return (
    <ActionForm action={savePayrollSlipAction} onSuccess={() => router.push(closeHref)}>
      {(errors) => (
        <>
          <input type="hidden" name="runId" value={runId} />
          <input type="hidden" name="employeeId" value={employeeId} />
          <input type="hidden" name="items" value={payload} />
          <p className="text-sm text-muted">세무사·노무사 사무실에서 받은 {employeeLabel}의 항목과 금액을 그대로 옮겨 적습니다. 금액이 빈 줄은 저장되지 않습니다.</p>
          {(["pay", "deduction"] as const).map((kind) => (
            <fieldset key={kind} className="flex flex-col gap-2" data-testid={`slip-${kind}`}>
              <legend className="text-sm font-semibold text-ink">{PAYROLL_KIND_LABELS[kind]} 항목</legend>
              <datalist id={`slip-labels-${kind}`}>
                {suggestions[kind].map((label) => (
                  <option key={label} value={label} />
                ))}
              </datalist>
              {rows.filter((r) => r.kind === kind).map((row) => (
                <div key={row.key} className="grid grid-cols-1 gap-2 rounded-md border border-line p-2 sm:grid-cols-[minmax(0,1fr)_10rem_minmax(0,1.4fr)_auto] sm:border-0 sm:p-0" data-testid="slip-item">
                  <Input aria-label={`${PAYROLL_KIND_LABELS[kind]} 항목 이름`} list={`slip-labels-${kind}`} maxLength={MAX_ITEM_LABEL} placeholder="항목 이름" value={row.label} onChange={(e) => patch(row.key, { label: e.target.value })} />
                  <Input aria-label={`${row.label || PAYROLL_KIND_LABELS[kind]} 금액`} inputMode="decimal" placeholder="금액" className="text-right tabular-nums" value={row.amount} onChange={(e) => patch(row.key, { amount: e.target.value.replace(/,/g, "") })} />
                  <Input aria-label={`${row.label || PAYROLL_KIND_LABELS[kind]} 계산방법`} maxLength={MAX_ITEM_BASIS} placeholder="계산방법(선택)" value={row.basis} onChange={(e) => patch(row.key, { basis: e.target.value })} />
                  <Button type="button" variant="ghost" size="sm" onClick={() => setRows((list) => list.filter((r) => r.key !== row.key))} aria-label={`${row.label || PAYROLL_KIND_LABELS[kind]} 줄 빼기`}>빼기</Button>
                </div>
              ))}
              <div>
                <Button type="button" variant="secondary" size="sm" disabled={rows.length >= MAX_SLIP_ITEMS} onClick={() => addRow(kind)} data-testid={`slip-add-${kind}`}>
                  {PAYROLL_KIND_LABELS[kind]} 항목 추가
                </Button>
              </div>
            </fieldset>
          ))}
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3" data-testid="slip-totals">
            {([["지급 합계", gross, "slip-total-gross"], ["공제 합계", deduction, "slip-total-deduction"], ["실지급(지급 − 공제)", net, "slip-total-net"]] as const).map(([label, value, testId]) => (
              <div key={label} className="min-w-0 rounded-md border border-line bg-subtle px-3 py-2">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="break-words text-base font-semibold tabular-nums text-ink" data-testid={testId}>{show(value)}</dd>
              </div>
            ))}
          </dl>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="받은 자료의 실지급액(대조용, 선택)" htmlFor="slip-expected-net" error={errors?.expectedNet}>
              <Input id="slip-expected-net" name="expectedNet" inputMode="decimal" className="text-right tabular-nums" placeholder="넣으면 합계와 다를 때 저장을 막습니다" />
            </Field>
            <Field label="메모" htmlFor="slip-note" error={errors?.note}>
              <Input id="slip-note" name="note" maxLength={MAX_PAYROLL_NOTE} defaultValue={note ?? ""} />
            </Field>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => router.push(closeHref)}>닫기</Button>
            <ActionSubmit data-testid="slip-save">명세 저장</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}

type SimpleAction = (prev: ActionResult | null, formData: FormData) => Promise<ActionResult>;

function ConfirmDialogButton({ action, fields, label, title, description, submitLabel, testId, variant = "ghost", children }: { action: SimpleAction; fields: Record<string, string | number>; label: string; title: string; description: string; submitLabel: string; testId: string; variant?: "ghost" | "secondary" | "danger"; children?: (errors: Record<string, string[]> | undefined) => React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button type="button" variant={variant} size="sm" onClick={() => setOpen(true)} data-testid={testId}>{label}</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title} description={description}>
        <ActionForm action={action} onSuccess={() => setOpen(false)}>
          {(errors) => (
            <>
              {Object.entries(fields).map(([name, value]) => (
                <input key={name} type="hidden" name={name} value={value} />
              ))}
              {children?.(errors)}
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setOpen(false)}>닫기</Button>
                <ActionSubmit variant={variant === "danger" ? "danger" : "primary"} pendingText="처리 중…" data-testid={`${testId}-confirm`}>{submitLabel}</ActionSubmit>
              </div>
            </>
          )}
        </ActionForm>
      </Dialog>
    </>
  );
}

export function SlipDelete({ runId, employeeId, summary }: { runId: number; employeeId: number; summary: string }) {
  return <ConfirmDialogButton action={deletePayrollSlipAction} fields={{ runId, employeeId }} label="지우기" title="명세 지우기" description={`${summary}의 입력 중인 명세를 지웁니다.`} submitLabel="지우기" testId={`slip-delete-${employeeId}`} variant="ghost" />;
}

export function RunDelete({ runId, summary }: { runId: number; summary: string }) {
  return <ConfirmDialogButton action={deletePayrollRunAction} fields={{ runId }} label="급여 월 지우기" title="급여 월 지우기" description={`${summary} 급여 월과 입력한 명세를 모두 지웁니다. 한 번도 확정하지 않은 급여 월만 지울 수 있습니다.`} submitLabel="지우기" testId="run-delete" variant="danger" />;
}

export function UnlockButton({ runId, summary }: { runId: number; summary: string }) {
  return (
    <ConfirmDialogButton action={unlockPayrollRunAction} fields={{ runId }} label="마감 해제" title="마감 해제" description={`${summary} 급여의 확정을 풀고 다시 입력합니다. 이 달의 근태 잠금도 풀립니다. 직원에게는 다시 확정할 때까지 지금의 확정본이 보입니다.`} submitLabel="마감 해제" testId="run-unlock" variant="secondary">
      {(errors) => (
        <Field label="사유" htmlFor="unlock-reason" required error={errors?.reason}>
          <Input id="unlock-reason" name="reason" maxLength={200} />
        </Field>
      )}
    </ConfirmDialogButton>
  );
}

/** 확정. 퇴근 누락이 남아 있으면 "확인했음"에 표시해야 넘어간다(감사 기록에 남는다). */
export function ConfirmRunForm({ runId, needAck, disabled }: { runId: number; needAck: boolean; disabled: boolean }) {
  return (
    <ActionForm action={confirmPayrollRunAction} className="flex flex-col gap-3">
      {() => (
        <>
          <input type="hidden" name="runId" value={runId} />
          {needAck ? (
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" name="ackMissingOut" className="mt-0.5 size-4" data-testid="run-ack" />
              <span>퇴근 누락을 확인했음 — 정정하지 않고 확정합니다(누락된 날은 근로 시간에 들어 있지 않습니다. 이 선택은 감사 기록에 남습니다).</span>
            </label>
          ) : null}
          <div>
            <ActionSubmit disabled={disabled} pendingText="확정하는 중…" data-testid="run-confirm">확정</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}

export function SlipHoldRelease({ userId, loginId }: { userId: number; loginId: string }) {
  return (
    <ActionForm action={releaseSlipHoldAction} className="flex justify-end">
      {() => (
        <>
          <input type="hidden" name="userId" value={userId} />
          <ActionSubmit variant="secondary" size="sm" pendingText="처리 중…" data-testid={`slip-hold-release-${loginId}`} aria-label={`${loginId} 급여명세 열람 허용`}>
            열람 허용
          </ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}

export function OfficerToggle({ userId, isOfficer, name }: { userId: number; isOfficer: boolean; name: string }) {
  return (
    <ActionForm action={setPayrollOfficerAction} className="flex justify-end">
      {() => (
        <>
          <input type="hidden" name="userId" value={userId} />
          <input type="hidden" name="designate" value={isOfficer ? "off" : "on"} />
          <ActionSubmit variant={isOfficer ? "secondary" : "primary"} size="sm" pendingText="처리 중…" data-testid={`officer-toggle-${userId}`} aria-label={`${name} ${isOfficer ? "지정 해제" : "담당자로 지정"}`}>
            {isOfficer ? "지정 해제" : "담당자로 지정"}
          </ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}

/** 급여 CSV 가져오기: 파일을 고르면 검증 결과가 나오고, 오류가 없으면 "가져오기"로 초안 줄을 통째로 바꾼다. */
export function PayrollImport({ runId, templateHref, templateName }: { runId: number; templateHref: string; templateName: string }) {
  const [file, setFile] = React.useState<{ name: string; text: string } | null>(null);
  const [state, setState] = React.useState<ActionResult<PayrollImportResult> | null>(null);
  const [localError, setLocalError] = React.useState<string | null>(null);
  const [pending, startTransition] = React.useTransition();
  const fileInput = React.useRef<HTMLInputElement>(null);

  function run(mode: "preview" | "commit", text: string) {
    const formData = new FormData();
    formData.set("runId", String(runId));
    formData.set("mode", mode);
    formData.set("csv", text);
    startTransition(async () => {
      const result = await importPayrollCsvAction(null, formData);
      setState(result);
      if (result.ok && result.data?.committed && fileInput.current) fileInput.current.value = "";
    });
  }

  async function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    setState(null);
    setLocalError(null);
    setFile(null);
    if (!picked) return;
    if (picked.size > MAX_PAYROLL_IMPORT_CHARS * 3) {
      setLocalError("파일이 너무 큽니다.");
      return;
    }
    const text = decodeCsvBytes(new Uint8Array(await picked.arrayBuffer()));
    if (text === null) {
      setLocalError("파일의 글자를 읽을 수 없습니다. 엑셀에서 'CSV UTF-8(쉼표로 분리)' 형식으로 저장해 주세요.");
      return;
    }
    if (text.length > MAX_PAYROLL_IMPORT_CHARS) {
      setLocalError("파일이 너무 큽니다.");
      return;
    }
    setFile({ name: picked.name, text });
    run("preview", text);
  }

  const result = state?.ok ? (state.data ?? null) : null;
  const clean = result !== null && result.total > 0 && result.errorCount === 0 && result.fileErrors.length === 0;
  const failed = result?.rows.filter((r) => r.errors.length > 0) ?? [];
  return (
    <div className="flex flex-col gap-3" data-testid="payroll-import">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="급여 CSV 파일" htmlFor="payroll-import-file">
          <input ref={fileInput} id="payroll-import-file" type="file" accept=".csv,text/csv" onChange={onFile} disabled={pending} className="block w-full min-w-0 text-sm text-ink file:mr-3 file:h-10 file:rounded-md file:border file:border-line file:bg-surface file:px-4 file:text-sm file:font-medium" data-testid="payroll-import-file" />
        </Field>
        <a href={templateHref} download={templateName} className="text-sm text-primary underline underline-offset-2" data-testid="payroll-import-template">양식 내려받기</a>
      </div>
      {localError ? <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="payroll-import-error">{localError}</p> : null}
      {state && !state.ok ? <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="payroll-import-error">{state.error}</p> : null}
      {pending ? <p className="text-sm text-muted">확인하는 중…</p> : null}
      {result ? (
        <div className="flex flex-col gap-3" data-testid="payroll-import-result">
          {result.fileErrors.map((message) => (
            <p key={message} role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="payroll-import-file-error">{message}</p>
          ))}
          <p className="text-sm text-ink" data-testid="payroll-import-summary">
            {result.committed
              ? `직원 ${result.employeeCount}명의 명세를 가져왔습니다(${file?.name ?? ""}).`
              : clean
                ? `전체 ${result.total}줄(직원 ${result.employeeCount}명)에 오류가 없습니다. "가져오기"를 누르면 이 급여 월의 입력 중인 명세를 이 파일로 통째로 바꿉니다.`
                : result.fileErrors.length > 0
                  ? "파일을 읽지 못했습니다."
                  : `전체 ${result.total}줄 중 ${result.errorCount}줄에 오류가 있습니다. 고친 뒤 다시 올려 주세요(지금은 한 줄도 들어가지 않습니다).`}
          </p>
          {failed.length > 0 ? (
            <Table data-testid="payroll-import-errors">
              <THead>
                <TR>
                  <TH numeric>줄</TH>
                  <TH>내용</TH>
                  <TH>오류</TH>
                </TR>
              </THead>
              <TBody>
                {failed.map((r) => (
                  <TR key={r.line}>
                    <TD numeric>{r.line}</TD>
                    <TD>{r.label}</TD>
                    <TD className="whitespace-normal">{r.errors.join(" ")}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : null}
          {clean && !result.committed && file ? (
            <div>
              <Button onClick={() => run("commit", file.text)} disabled={pending} data-testid="payroll-import-commit">{pending ? "가져오는 중…" : "가져오기"}</Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** 급여대장 CSV 내려받기: 현재 비밀번호를 다시 넣어야 받는다(POST → 검증 → 파일). */
export function LedgerDownload({ month, months }: { month: string; months: string[] }) {
  const [open, setOpen] = React.useState(false);
  const [target, setTarget] = React.useState(month);
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);

  async function download(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (password === "") {
      setError("비밀번호를 입력해 주세요.");
      return;
    }
    setPending(true);
    try {
      const response = await fetch("/api/payroll/ledger", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ month: target, password }), cache: "no-store" });
      if (!response.ok) {
        const body = response.status === 403 ? ((await response.json().catch(() => null)) as { error?: string } | null) : null;
        setError(body?.error ?? (response.status === 404 ? "그 달의 확정된 급여대장이 없습니다." : "내려받지 못했습니다. 화면을 새로 고친 뒤 다시 시도해 주세요."));
        return;
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `급여대장 ${target}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setPassword("");
      setOpen(false);
    } catch {
      setError("내려받지 못했습니다. 연결을 확인해 주세요.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)} data-testid="ledger-download">급여대장 내려받기(CSV)</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="급여대장 내려받기" description="직원 전체의 급여가 담긴 파일입니다. 본인 확인을 위해 현재 비밀번호를 다시 입력합니다. 내려받은 기록이 남습니다. 비밀번호를 5번 틀리면 이 계정의 로그인도 5분 동안 잠깁니다.">
        <form onSubmit={download} className="flex flex-col gap-4" noValidate>
          <Field label="급여 월" htmlFor="ledger-month">
            <Select id="ledger-month" value={target} onChange={(e) => setTarget(e.target.value)}>
              {months.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </Select>
          </Field>
          <Field label="현재 비밀번호" htmlFor="ledger-password" required>
            <Input id="ledger-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {error ? <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="ledger-download-error">{error}</p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>닫기</Button>
            <Button type="submit" disabled={pending} data-testid="ledger-download-submit">{pending ? "확인하는 중…" : "내려받기"}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
