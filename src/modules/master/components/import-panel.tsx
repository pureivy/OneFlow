"use client";

import * as React from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { Field } from "@/components/ui/label";
import { Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import type { ActionResult } from "@/lib/action";
import { decodeCsvBytes } from "@/lib/csv";
import { importCsvAction } from "../import-actions";
import { IMPORT_HEADERS, IMPORT_HINTS, IMPORT_KINDS, IMPORT_LABELS, IMPORT_TOO_LARGE_MESSAGE, MAX_IMPORT_CHARS, MAX_IMPORT_ROWS, importFileTooLarge, importTemplateCsv, importTemplateName, type ImportKind, type ImportResult } from "../import-format";

/**
 * 가져오기 화면: ① 종류를 고르고 양식을 내려받는다 ② 채운 CSV 를 올리면 검증 결과(줄별 오류)가 나온다 ③ 오류가 없으면 "등록"을 누른다.
 * 파일은 브라우저가 글로 읽는다(UTF-8, 아니면 엑셀의 기본 CSV 인 CP949). 검증과 등록은 서버가 같은 검사로 다시 한다.
 */
export function ImportPanel({ kinds }: { kinds: readonly ImportKind[] }) {
  const [kind, setKind] = React.useState<ImportKind>(kinds[0] ?? IMPORT_KINDS[0]);
  const [file, setFile] = React.useState<{ name: string; text: string } | null>(null);
  const [state, setState] = React.useState<ActionResult<ImportResult> | null>(null);
  const [localError, setLocalError] = React.useState<string | null>(null);
  const [pending, startTransition] = React.useTransition();
  const fileInput = React.useRef<HTMLInputElement>(null);

  const templateHref = React.useMemo(() => `data:text/csv;charset=utf-8,${encodeURIComponent(importTemplateCsv(kind))}`, [kind]);

  function reset(nextKind: ImportKind) {
    setKind(nextKind);
    setFile(null);
    setState(null);
    setLocalError(null);
    if (fileInput.current) fileInput.current.value = "";
  }

  function run(mode: "preview" | "commit", text: string) {
    const formData = new FormData();
    formData.set("kind", kind);
    formData.set("mode", mode);
    formData.set("csv", text);
    startTransition(async () => {
      setState(await importCsvAction(null, formData));
    });
  }

  async function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const picked = event.target.files?.[0];
    setState(null);
    setLocalError(null);
    setFile(null);
    if (!picked) return;
    // 읽기 전에 크기부터 본다(아주 큰 파일을 통째로 읽으면 브라우저가 멈춘다).
    if (importFileTooLarge(picked.size)) {
      setLocalError(IMPORT_TOO_LARGE_MESSAGE);
      return;
    }
    const text = decodeCsvBytes(new Uint8Array(await picked.arrayBuffer()));
    if (text === null) {
      setLocalError("파일의 글자를 읽을 수 없습니다. 엑셀에서 'CSV UTF-8(쉼표로 분리)' 형식으로 저장해 주세요.");
      return;
    }
    if (text.length > MAX_IMPORT_CHARS) {
      setLocalError(IMPORT_TOO_LARGE_MESSAGE);
      return;
    }
    setFile({ name: picked.name, text });
    run("preview", text);
  }

  const result = state?.ok ? (state.data ?? null) : null;
  const canCommit = result !== null && !result.committed && result.total > 0 && result.errorCount === 0 && result.fileErrors.length === 0;
  const failed = result?.rows.filter((r) => r.errors.length > 0) ?? [];

  return (
    <div className="grid grid-cols-1 gap-4" data-testid="import-panel">
      <Card>
        <CardHeader title="가져오기" description={`정해진 양식의 CSV 로 새 자료를 한꺼번에 등록합니다. 이미 있는 코드는 고치지 않고 오류로 알려 주며, 한 줄이라도 오류가 있으면 한 건도 등록하지 않습니다. 한 번에 ${MAX_IMPORT_ROWS}줄까지.`} />
        <CardBody className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3">
            <Field label="종류" htmlFor="import-kind">
              <Select id="import-kind" value={kind} onChange={(e) => reset(e.target.value as ImportKind)} className="w-40">
                {kinds.map((k) => (
                  <option key={k} value={k}>{IMPORT_LABELS[k]}</option>
                ))}
              </Select>
            </Field>
            <a href={templateHref} download={importTemplateName(kind)} className={buttonClass("secondary")} data-testid="import-template">
              양식 내려받기
            </a>
          </div>
          <div className="rounded-md bg-subtle px-3 py-2 text-sm text-muted">
            <p className="break-words"><span className="font-medium text-ink">열 순서</span> {IMPORT_HEADERS[kind].join(" · ")}</p>
            <p className="mt-1 break-words">{IMPORT_HINTS[kind]} 양식의 둘째 줄은 예시이니 지우고 쓰세요.</p>
          </div>
          <Field label="채운 CSV 파일" htmlFor="import-file">
            <input ref={fileInput} id="import-file" type="file" accept=".csv,text/csv" onChange={onFile} disabled={pending} className="block w-full min-w-0 text-sm text-ink file:mr-3 file:h-10 file:rounded-md file:border file:border-line file:bg-surface file:px-4 file:text-sm file:font-medium" data-testid="import-file" />
          </Field>
          {localError ? <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="import-error">{localError}</p> : null}
          {state && !state.ok ? <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="import-error">{state.error}</p> : null}
          {pending ? <p className="text-sm text-muted">확인하는 중…</p> : null}
        </CardBody>
      </Card>

      {result ? (
        <Card data-testid="import-result">
          <CardHeader title={result.committed ? "등록했습니다" : "검증 결과"} description={file ? file.name : undefined} />
          <CardBody className="flex flex-col gap-3">
            {result.fileErrors.map((message) => (
              <p key={message} role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger" data-testid="import-file-error">{message}</p>
            ))}
            <p className="text-sm text-ink" data-testid="import-summary">
              {result.committed
                ? `${IMPORT_LABELS[result.kind]} ${result.okCount}건을 등록했습니다.`
                : result.errorCount > 0 || result.fileErrors.length > 0
                  ? `전체 ${result.total}줄 중 ${result.errorCount}줄에 오류가 있습니다. 고친 뒤 다시 올려 주세요(지금은 한 건도 등록되지 않습니다).`
                  : `전체 ${result.total}줄에 오류가 없습니다. "등록"을 누르면 한꺼번에 등록합니다.`}
            </p>
            {failed.length > 0 ? (
              <Table data-testid="import-errors">
                <THead>
                  <tr><TH numeric>줄</TH><TH>내용</TH><TH>오류</TH></tr>
                </THead>
                <TBody>
                  {failed.map((r) => (
                    <TR key={r.line} data-testid="import-error-row">
                      <TD numeric>{r.line}</TD>
                      <TD>{r.label}</TD>
                      <TD className="whitespace-normal">{r.errors.join(" ")}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            ) : null}
            {canCommit && file ? (
              <div>
                <Button onClick={() => run("commit", file.text)} disabled={pending} data-testid="import-commit">
                  {pending ? "등록 중…" : `${result.total}건 등록`}
                </Button>
              </div>
            ) : null}
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
