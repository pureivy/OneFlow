"use client";

import * as React from "react";
import { Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatQty } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { PanelSection, RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { ITEM_TYPE_LABELS } from "@/modules/master/labels";
import { saveBomAction } from "../actions";
import type { BomItemRow, BomVersionRow, ItemOption } from "../queries";

type Line = { key: number; componentItemId: string; qty: string };

function LinesList({ version, unit }: { version: BomVersionRow; unit: string }) {
  return (
    <ul className="flex flex-col gap-1 text-sm" data-testid={`bom-lines-v${version.versionNo}`}>
      {version.lines.map((l) => (
        <li key={l.componentItemId} className="flex justify-between gap-3">
          <span className="text-ink">{l.componentName}</span>
          <span className="shrink-0 tabular-nums text-muted">{formatQty(l.qty)} {l.unit}</span>
        </li>
      ))}
      <li className="mt-1 text-xs text-faint">기준: {formatQty(version.baseQty)} {unit} 만들 때</li>
    </ul>
  );
}

/** BOM: 완제품·반제품마다 사용 중인 자재 구성. 고치면 새 버전이 되고 지난 버전은 남는다. */
export function BomBoard({ rows, components, canEdit }: { rows: BomItemRow[]; components: ItemOption[]; canEdit: boolean }) {
  const { panel, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.itemId === panel.id) ?? null) : null;

  if (rows.length === 0) {
    return <EmptyState title="BOM 을 등록할 품목이 없습니다" description="기준정보에 완제품이나 반제품을 먼저 등록합니다." />;
  }

  return (
    <>
      <Table data-testid="bom-table">
        <THead>
          <tr>
            <TH>코드</TH><TH>품목</TH><TH>유형</TH><TH>버전</TH><TH numeric>기준 수량</TH><TH>자재</TH>
          </tr>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.itemId} className="cursor-pointer" onClick={() => openRow(r.itemId)} data-testid={`bom-row-${r.code}`}>
              <TD className="tabular-nums">{r.code}</TD>
              <TD><RowOpenButton onOpen={() => openRow(r.itemId)}>{r.name}</RowOpenButton></TD>
              <TD>{ITEM_TYPE_LABELS[r.itemType]}</TD>
              <TD>{r.active ? <Badge tone="primary">{r.active.versionNo}번째 버전</Badge> : <Badge>미등록</Badge>}</TD>
              <TD numeric>{r.active ? `${formatQty(r.active.baseQty)} ${r.unit}` : ""}</TD>
              <TD>{r.active ? r.active.lines.map((l) => `${l.componentName} ${formatQty(l.qty)}${l.unit}`).join(", ") : ""}</TD>
            </TR>
          ))}
        </TBody>
      </Table>

      <SidePanel open={selected !== null} onClose={close} title={selected ? `BOM · ${selected.name}` : "BOM"} description={selected?.code} wide>
        {selected ? <BomPanel key={`${selected.itemId}-${panel?.nonce}`} row={selected} components={components} canEdit={canEdit} onSaved={close} /> : null}
      </SidePanel>
    </>
  );
}

function BomPanel({ row, components, canEdit, onSaved }: { row: BomItemRow; components: ItemOption[]; canEdit: boolean; onSaved: () => void }) {
  const initial: Line[] = row.active
    ? row.active.lines.map((l, index) => ({ key: index + 1, componentItemId: String(l.componentItemId), qty: formatQty(l.qty).replace(/,/g, "") }))
    : [{ key: 1, componentItemId: "", qty: "" }];
  const nextKey = React.useRef(initial.length + 1);
  const [lines, setLines] = React.useState<Line[]>(initial);
  const update = (key: number, patch: Partial<Line>) => setLines((current) => current.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const filled = lines.filter((l) => l.componentItemId !== "" || l.qty.trim() !== "");
  const payload = JSON.stringify(filled.map((l) => ({ componentItemId: l.componentItemId, qty: l.qty })));
  // 자기 자신은 자재로 고를 수 없다.
  const options = components.filter((c) => c.id !== row.itemId);
  const unitOf = (id: string) => options.find((c) => String(c.id) === id)?.unit ?? "";
  const past = row.versions.filter((v) => !v.isActive);

  return (
    <>
      <section>
        <h3 className="text-sm font-semibold text-ink">사용 중인 구성</h3>
        <div className="mt-2">
          {row.active ? (
            <>
              <p className="mb-2 text-sm text-muted">{row.active.versionNo}번째 버전{row.active.note ? ` · ${row.active.note}` : ""}</p>
              <LinesList version={row.active} unit={row.unit} />
            </>
          ) : (
            <p className="text-sm text-muted">아직 등록된 BOM 이 없습니다.</p>
          )}
        </div>
      </section>

      {canEdit ? (
        <PanelSection title={row.active ? "구성 고치기" : "BOM 등록"} description="저장하면 새 버전이 사용 중으로 바뀝니다. 지난 버전은 지워지지 않습니다.">
          <ActionForm action={saveBomAction} onSuccess={onSaved}>
            {(errors) => (
              <>
                <input type="hidden" name="itemId" value={row.itemId} />
                <input type="hidden" name="lines" value={payload} />
                <Field label={`기준 수량(${row.unit})`} htmlFor="bom-base-qty" required error={errors?.baseQty} hint="이 수량을 만들 때 드는 자재량을 아래에 적습니다.">
                  <Input id="bom-base-qty" name="baseQty" defaultValue={row.active ? formatQty(row.active.baseQty).replace(/,/g, "") : "1"} inputMode="decimal" autoComplete="off" className="w-32" />
                </Field>
                <div className="flex flex-col gap-2" data-testid="bom-edit-lines">
                  {lines.map((l, index) => (
                    <div key={l.key} className="flex items-center gap-2">
                      <Select aria-label={`${index + 1}번째 자재`} value={l.componentItemId} onChange={(e) => update(l.key, { componentItemId: e.target.value })} className="min-w-0 flex-1">
                        <option value="">자재 선택</option>
                        {options.map((c) => (
                          <option key={c.id} value={c.id}>{c.code} · {c.name}</option>
                        ))}
                      </Select>
                      <Input aria-label={`${index + 1}번째 자재 소요량`} value={l.qty} onChange={(e) => update(l.key, { qty: e.target.value })} inputMode="decimal" autoComplete="off" className="w-24 shrink-0 text-right" />
                      <span className="w-8 shrink-0 text-sm text-muted">{unitOf(l.componentItemId)}</span>
                      <button
                        type="button"
                        onClick={() => setLines((current) => (current.length === 1 ? [{ key: nextKey.current++, componentItemId: "", qty: "" }] : current.filter((x) => x.key !== l.key)))}
                        aria-label={`${index + 1}번째 자재 삭제`}
                        className="shrink-0 rounded-md p-2 text-muted hover:bg-subtle hover:text-danger"
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
                <Button variant="secondary" className="self-start" onClick={() => setLines((current) => [...current, { key: nextKey.current++, componentItemId: "", qty: "" }])}>자재 추가</Button>
                <Field label="메모" htmlFor="bom-note" error={errors?.note}>
                  <Input id="bom-note" name="note" defaultValue={row.active?.note ?? ""} maxLength={200} />
                </Field>
                <ActionSubmit className="self-start">새 버전으로 저장</ActionSubmit>
              </>
            )}
          </ActionForm>
        </PanelSection>
      ) : null}

      {past.length > 0 ? (
        <PanelSection title="지난 버전">
          <ul className="flex flex-col gap-4">
            {past.map((v) => (
              <li key={v.bomId}>
                <p className="mb-1 text-sm font-medium text-ink">{v.versionNo}번째 버전{v.note ? ` · ${v.note}` : ""}</p>
                <LinesList version={v} unit={row.unit} />
              </li>
            ))}
          </ul>
        </PanelSection>
      ) : null}
    </>
  );
}
