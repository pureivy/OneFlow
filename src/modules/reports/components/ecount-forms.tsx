"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { resetEcountColumnsAction, saveEcountColumnsAction, saveEcountCommonAction } from "../actions";
import {
  ECOUNT_KIND_LABELS,
  ECOUNT_MAX_CODE_LENGTH,
  ECOUNT_MAX_COLUMNS,
  ECOUNT_MAX_FIXED_LENGTH,
  ECOUNT_SOURCES,
  ECOUNT_SOURCE_LABELS,
  columnsFromHeaders,
  duplicateHeaders,
  matchHeader,
  needsConfirm,
  parseHeaderPaste,
  unconfirmedColumns,
  type EcountColumn,
  type EcountCommon,
  type EcountKind,
} from "../ecount-format";

/**
 * "이카운트 올리기 자료"의 클라이언트 폼: 서식 맞추기(머리글 붙여넣기 → 열마다 넣을 값), 공통 설정, 붙여넣기 글상자.
 * 머리글 읽기·짝짓기는 브라우저에서 순수 함수(`ecount-format.ts`)로 하고, 저장할 때 서버가 같은 규칙으로 다시 확인한다.
 */

const sourceLabel = (c: EcountColumn) => (c.source === "blank" ? "비워 둠" : c.source === "fixed" ? `고정값 "${c.fixed ?? ""}"` : ECOUNT_SOURCE_LABELS[c.source]);

function ColumnBadge({ column }: { column: EcountColumn }) {
  if (column.source === "blank") return <Badge tone="warning">비워 둠</Badge>;
  if (column.source === "fixed") return <Badge tone="neutral">고정값</Badge>;
  // 뜻이 모호한 머리글("거래처"·"품목"·"구분"·"창고"): 제안만 한 값이다. 사람이 확인해야 저장된다
  if (needsConfirm(column)) return column.confirmed ? <Badge tone="primary">확인함</Badge> : <Badge tone="warning">확인 필요</Badge>;
  return matchHeader(column.header) === column.source ? <Badge tone="success">자동</Badge> : <Badge tone="primary">직접 고름</Badge>;
}

/** 서식 맞추기: 이카운트 엑셀 서식의 머리글 줄을 붙여넣어 열 구성을 만든다. 저장 전에는 화면에만 있다. */
export function EcountFormatForm({ kind, columns, isDefault, canEdit }: { kind: EcountKind; columns: EcountColumn[]; isDefault: boolean; canEdit: boolean }) {
  const [draft, setDraft] = React.useState<EcountColumn[]>(columns);
  const [paste, setPaste] = React.useState("");
  const [notice, setNotice] = React.useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [dirty, setDirty] = React.useState(false);
  const blankCount = draft.filter((c) => c.source === "blank").length;
  const duplicates = duplicateHeaders(draft);
  const unconfirmed = unconfirmedColumns(draft);

  const readHeaders = () => {
    const { headers, ignoredLines } = parseHeaderPaste(paste);
    if (headers.length === 0) return setNotice({ tone: "error", text: "머리글을 읽지 못했습니다. 엑셀 서식의 1행(머리글 줄)을 복사해 붙여넣어 주세요." });
    if (headers.length > ECOUNT_MAX_COLUMNS) return setNotice({ tone: "error", text: `열이 ${headers.length}개입니다. ${ECOUNT_MAX_COLUMNS}개까지 받을 수 있습니다.` });
    const next = columnsFromHeaders(headers);
    const blanks = next.filter((c) => c.source === "blank").length;
    const ambiguous = unconfirmedColumns(next).length;
    setDraft(next);
    setDirty(true);
    setNotice({
      tone: "info",
      text: `머리글 ${next.length}개를 읽었습니다. ${blanks > 0 ? `${blanks}개는 짝을 찾지 못해 비워 둡니다(아래에서 직접 고를 수 있습니다).` : "모두 짝을 찾았습니다."}${ambiguous > 0 ? ` ${ambiguous}개는 뜻이 모호해 값을 제안만 했습니다 — "확인 필요" 열을 확인해 주세요.` : ""}${ignoredLines > 0 ? ` 첫 머리글 줄만 읽고 나머지 ${ignoredLines}줄은 버렸습니다.` : ""} 저장해야 적용됩니다.`,
    });
  };

  const update = (index: number, patch: Partial<EcountColumn>) => {
    setDraft((prev) => prev.map((c, i) => (i === index ? { ...c, ...patch } : c)));
    setDirty(true);
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="ecount-format">
      {isDefault ? (
        <p className="rounded-md border border-line bg-warning-soft px-3 py-2 text-sm text-ink" data-testid="ecount-default-notice">
          기본 구성은 추정입니다. 귀사 서식의 머리글을 붙여넣어 맞춘 뒤 쓰세요. (이카운트 서식의 열 구성은 회사 계정마다 다릅니다.)
        </p>
      ) : (
        <p className="text-sm text-muted" data-testid="ecount-saved-notice">저장된 {ECOUNT_KIND_LABELS[kind]} 서식 {columns.length}열을 쓰고 있습니다.</p>
      )}

      {canEdit ? (
        <div className="flex flex-col gap-2">
          <Field label={`이카운트 ${ECOUNT_KIND_LABELS[kind]} 서식의 머리글 줄`} htmlFor={`ecount-headers-${kind}`} hint="엑셀 서식의 1행을 복사해 붙여넣습니다(탭으로 나뉜 한 줄. 한 줄에 하나씩 적어도 됩니다).">
            <Textarea id={`ecount-headers-${kind}`} rows={3} value={paste} onChange={(e) => setPaste(e.target.value)} className="font-mono" wrap="off" data-testid="ecount-headers" />
          </Field>
          <div>
            <Button type="button" variant="secondary" onClick={readHeaders} data-testid="ecount-read-headers">머리글 읽기</Button>
          </div>
        </div>
      ) : null}
      {notice ? (
        <p className={notice.tone === "error" ? "text-sm text-danger" : "text-sm text-ink"} data-testid="ecount-read-result">{notice.text}</p>
      ) : null}
      {duplicates.length > 0 ? <p className="text-sm text-warning" data-testid="ecount-duplicates">같은 머리글이 두 번 이상 있습니다: {duplicates.join(", ")}. 열은 그대로 두고 각각 값을 넣습니다.</p> : null}

      <Table data-testid="ecount-columns">
        <THead>
          <tr><TH numeric>열</TH><TH>서식의 머리글</TH><TH>넣을 값</TH><TH>짝</TH></tr>
        </THead>
        <TBody>
          {draft.map((c, index) => (
            <TR key={index} data-testid="ecount-column">
              <TD numeric className="tabular-nums text-muted">{index + 1}</TD>
              <TD>{c.header === "" ? <span className="text-muted">(빈 머리글)</span> : c.header}</TD>
              <TD>
                {canEdit ? (
                  <div className="flex items-center gap-2">
                    <Select
                      aria-label={`${index + 1}열 ${c.header} 에 넣을 값`}
                      className="w-52"
                      value={c.source}
                      onChange={(e) => {
                        const source = e.target.value as EcountColumn["source"];
                        update(index, source === "fixed" ? { source, fixed: c.fixed ?? "", confirmed: undefined } : { source, fixed: undefined, confirmed: undefined });
                      }}
                    >
                      <option value="blank">비워 둠</option>
                      {ECOUNT_SOURCES.map((s) => (
                        <option key={s} value={s}>{ECOUNT_SOURCE_LABELS[s]}</option>
                      ))}
                      <option value="fixed">고정값</option>
                    </Select>
                    {c.source === "fixed" ? (
                      <Input aria-label={`${index + 1}열 고정값`} className="w-32" maxLength={ECOUNT_MAX_FIXED_LENGTH} value={c.fixed ?? ""} onChange={(e) => update(index, { fixed: e.target.value })} />
                    ) : null}
                  </div>
                ) : (
                  sourceLabel(c)
                )}
              </TD>
              <TD>
                <span className="flex items-center gap-2">
                  <ColumnBadge column={c} />
                  {canEdit && needsConfirm(c) && !c.confirmed ? (
                    <Button type="button" variant="secondary" size="sm" aria-label={`${index + 1}열 ${c.header} 확인`} onClick={() => update(index, { confirmed: true })}>확인</Button>
                  ) : null}
                </span>
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
      <p className="text-sm text-muted" data-testid="ecount-blank-count">
        {draft.length}열 중 {blankCount}열을 비워 둡니다. 비워 둔 칸은 이카운트의 기본값이 적용되거나 빈 값으로 들어갑니다.
      </p>

      {unconfirmed.length > 0 ? (
        <p className="rounded-md border border-line bg-warning-soft px-3 py-2 text-sm text-ink" data-testid="ecount-unconfirmed">
          확인이 필요한 열 {unconfirmed.length}개: {unconfirmed.map((i) => `${i + 1}열 "${draft[i].header}" → ${sourceLabel(draft[i])}`).join(", ")}. 머리글만으로는 코드를 받는 칸인지 이름을 받는 칸인지 알 수 없습니다. 귀사 서식에서 확인한 뒤 맞으면 [확인]을 누르고, 아니면 다른 값을 고르세요{canEdit ? "(확인 전에는 저장되지 않습니다)" : ""}.
        </p>
      ) : null}

      {canEdit ? (
        <div className="flex flex-wrap items-start gap-2">
          <ActionForm
            action={saveEcountColumnsAction}
            onSuccess={() => {
              setDirty(false);
              setNotice(null);
              setPaste("");
            }}
            className="flex flex-col gap-2"
          >
            {() => (
              <>
                <input type="hidden" name="kind" value={kind} />
                <input type="hidden" name="columns" value={JSON.stringify(draft)} />
                <ActionSubmit data-testid="ecount-save-columns">{dirty ? "서식 저장(바뀐 내용 있음)" : "서식 저장"}</ActionSubmit>
              </>
            )}
          </ActionForm>
          {!isDefault ? (
            <ActionForm action={resetEcountColumnsAction} className="flex flex-col gap-2">
              {() => (
                <>
                  <input type="hidden" name="kind" value={kind} />
                  <ActionSubmit variant="secondary" pendingText="되돌리는 중…" data-testid="ecount-reset-columns">기본 구성으로 되돌리기</ActionSubmit>
                </>
              )}
            </ActionForm>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-muted">서식과 공통 설정은 관리 부서(재무 입력 권한)에서 저장합니다.</p>
      )}
    </div>
  );
}

function CodeField({ id, label, value, onChange, hint, disabled }: { id: string; label: string; value: string; onChange: (v: string) => void; hint?: string; disabled: boolean }) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <Input id={id} value={value} maxLength={ECOUNT_MAX_CODE_LENGTH} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

/**
 * 공통 설정: 이카운트 쪽 창고코드·거래유형 코드·통화 코드. 비운 값은 그 칸을 비워 이카운트의 기본값이 적용되게 한다.
 * 거래유형 코드는 판매와 구매가 따로다(이카운트의 부가세유형 선택지가 판매입력과 구매입력에서 다르다).
 */
export function EcountCommonForm({ common, warehouses, currencies, canEdit }: { common: EcountCommon; warehouses: { code: string; name: string }[]; currencies: string[]; canEdit: boolean }) {
  const [value, setValue] = React.useState<EcountCommon>(common);
  const setMap = (field: "warehouseMap" | "currencyMap", key: string, code: string) => setValue((prev) => ({ ...prev, [field]: { ...prev[field], [key]: code } }));
  const setVat = (kind: EcountKind, field: "taxable" | "zero", code: string) => setValue((prev) => ({ ...prev, vatType: { ...prev.vatType, [kind]: { ...prev.vatType[kind], [field]: code } } }));
  const disabled = !canEdit;
  const fields = (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <CodeField id="ecount-vat-sales-taxable" label="판매 거래유형 코드(과세)" value={value.vatType.sales.taxable} onChange={(v) => setVat("sales", "taxable", v)} hint="비우면 칸을 비워 이카운트 기본값이 적용됩니다." disabled={disabled} />
        <CodeField id="ecount-vat-sales-zero" label="판매 거래유형 코드(영세율)" value={value.vatType.sales.zero} onChange={(v) => setVat("sales", "zero", v)} hint="해외 거래처의 부가세 0 매출 전표에 넣습니다." disabled={disabled} />
        <CodeField id="ecount-vat-purchases-taxable" label="구매 거래유형 코드(과세)" value={value.vatType.purchases.taxable} onChange={(v) => setVat("purchases", "taxable", v)} hint="판매의 코드와 다를 수 있습니다. 구매입력의 거래유형에서 확인합니다." disabled={disabled} />
        <CodeField id="ecount-vat-purchases-zero" label="구매 거래유형 코드(해외 공급처 · 부가세 0)" value={value.vatType.purchases.zero} onChange={(v) => setVat("purchases", "zero", v)} hint="해외 공급처의 부가세 0 매입 전표에 넣습니다(수입 등 — 귀사 계정의 코드를 확인)." disabled={disabled} />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <CodeField id="ecount-wh-default" label="이카운트 창고코드(기본)" value={value.defaultWarehouse} onChange={(v) => setValue((p) => ({ ...p, defaultWarehouse: v }))} hint="창고별 코드를 적지 않은 창고에 씁니다." disabled={disabled} />
        {warehouses.map((w) => (
          <CodeField key={`wh-${w.code}`} id={`ecount-wh-${w.code}`} label={`${w.name}(${w.code})의 이카운트 창고코드`} value={value.warehouseMap[w.code] ?? ""} onChange={(v) => setMap("warehouseMap", w.code, v)} disabled={disabled} />
        ))}
        {currencies.map((c) => (
          <CodeField key={`cur-${c}`} id={`ecount-cur-${c}`} label={`${c} 의 이카운트 외화 코드`} value={value.currencyMap[c] ?? ""} onChange={(v) => setMap("currencyMap", c, v)} hint={`비우면 ${c} 그대로 넣습니다.`} disabled={disabled} />
        ))}
      </div>
      <p className="text-sm text-muted">원화(KRW) 전표는 통화·환율·외화금액 칸을 비웁니다. 거래처코드·품목코드는 OneFlow 의 코드를 그대로 넣습니다(이카운트에 같은 코드로 등록돼 있어야 합니다).</p>
    </>
  );
  if (!canEdit) return <div className="flex min-w-0 flex-col gap-3" data-testid="ecount-common">{fields}</div>;
  return (
    <div className="min-w-0" data-testid="ecount-common">
      <ActionForm action={saveEcountCommonAction} className="flex flex-col gap-3">
        {() => (
          <>
            {fields}
            <input type="hidden" name="common" value={JSON.stringify(value)} />
            <div><ActionSubmit variant="secondary" data-testid="ecount-save-common">공통 설정 저장</ActionSubmit></div>
          </>
        )}
      </ActionForm>
    </div>
  );
}

/**
 * 붙여넣기 글상자(머리글 없음, 탭 구분). "전체 선택·복사": 클립보드 API 가 되면 복사하고(줄 끝 CRLF — 엑셀에서 복사한 글과 같다),
 * 없거나 거부되면(LAN 은 HTTP 라 `navigator.clipboard` 가 없다) 글상자 전체를 선택하고 Ctrl+C 를 안내한다.
 */
export function EcountPasteBox({ text, lineCount, isDefault = false }: { text: string; lineCount: number; isDefault?: boolean }) {
  const [message, setMessage] = React.useState<string | null>(null);
  // 저장한 서식 없이(기본·추정 구성) 복사하면 복사 안내에도 한 번 더 알린다
  const defaultNote = isDefault ? " (기본·추정 열 구성으로 만든 글입니다 — 귀사 서식과 열이 같은지 먼저 확인하세요.)" : "";
  const selectAll = async () => {
    const box = document.getElementById("ecount-text");
    if (!(box instanceof HTMLTextAreaElement)) return;
    box.focus();
    box.select();
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text.replace(/\n/g, "\r\n"));
      setMessage(`${lineCount}줄을 복사했습니다. 이카운트의 웹자료올리기 창에 붙여넣으세요.${defaultNote}`);
    } catch {
      box.focus();
      box.select();
      setMessage(`전체를 선택했습니다. Ctrl+C 로 복사하세요.${defaultNote}`);
    }
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <label htmlFor="ecount-text" className="text-sm font-medium text-ink">붙여넣을 글(머리글 없음 · {lineCount}줄)</label>
      <Textarea id="ecount-text" readOnly rows={Math.min(Math.max(lineCount + 1, 4), 14)} value={text} wrap="off" className="font-mono text-xs" data-testid="ecount-text" />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={selectAll} data-testid="ecount-copy">전체 선택·복사</Button>
        {message ? <span className="text-sm text-ink" role="status" data-testid="ecount-copy-message">{message}</span> : null}
      </div>
    </div>
  );
}
