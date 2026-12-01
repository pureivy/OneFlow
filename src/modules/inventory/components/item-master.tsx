"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatQty } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import {
  ActiveBadge,
  ActiveToggle,
  CheckField,
  MasterToolbar,
  RowOpenButton,
  usePanel,
} from "@/modules/master/components/master-parts";
import { ITEM_TYPE_LABELS, STORAGE_CONDITION_LABELS } from "@/modules/master/labels";
import { saveItemAction, setItemActiveAction } from "../actions";
import type { ItemRow } from "../queries";

const TYPE_OPTIONS = Object.entries(ITEM_TYPE_LABELS) as [keyof typeof ITEM_TYPE_LABELS, string][];
const STORAGE_OPTIONS = Object.entries(STORAGE_CONDITION_LABELS) as [keyof typeof STORAGE_CONDITION_LABELS, string][];

function barcodeSummary(barcodes: string[]): string {
  if (barcodes.length === 0) return "";
  return barcodes.length === 1 ? barcodes[0] : `${barcodes[0]} 외 ${barcodes.length - 1}`;
}

export function ItemMaster({ rows, canEdit, filter }: { rows: ItemRow[]; canEdit: boolean; filter: React.ReactNode }) {
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);

  return (
    <>
      <MasterToolbar filter={filter} count={rows.length} createLabel="품목 등록" onCreate={canEdit ? openNew : undefined} />
      {rows.length === 0 ? (
        <EmptyState title="조건에 맞는 품목이 없습니다" />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>코드</TH><TH>품목명</TH><TH>유형</TH><TH>분류</TH><TH>보관</TH>
              <TH numeric>안전재고</TH><TH numeric>소비기한(일)</TH><TH>바코드</TH><TH>소개서</TH><TH>상태</TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                <TD className="tabular-nums">{r.code}</TD>
                <TD><RowOpenButton onOpen={() => openRow(r.id)}>{r.name}</RowOpenButton></TD>
                <TD>{ITEM_TYPE_LABELS[r.itemType]}</TD>
                <TD>{r.category ?? ""}</TD>
                <TD>{STORAGE_CONDITION_LABELS[r.storageCondition]}</TD>
                <TD numeric>{formatQty(r.safetyStock)} {r.unit}</TD>
                <TD numeric>{r.shelfLifeDays ?? ""}</TD>
                <TD className="tabular-nums">{barcodeSummary(r.barcodes)}</TD>
                <TD>{r.showInBrochure ? <Badge tone="primary">노출</Badge> : null}</TD>
                <TD><ActiveBadge active={r.isActive} /></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel
        open={open}
        onClose={close}
        wide
        title={selected ? "품목 정보" : "품목 등록"}
        description={selected ? `${selected.code} · ${selected.name}` : "모든 수량은 여기서 정한 단위로 저장합니다."}
      >
        {open ? (
          <React.Fragment key={panel?.nonce}>
            <ActionForm action={saveItemAction} onSuccess={close}>
              {(errors) => (
                <fieldset disabled={!canEdit} className="flex flex-col gap-4">
                  {selected ? <input type="hidden" name="id" value={selected.id} /> : null}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="품목 코드" htmlFor="item-code" required error={errors?.code}>
                      <Input id="item-code" name="code" defaultValue={selected?.code ?? ""} maxLength={30} autoCapitalize="characters" />
                    </Field>
                    <Field label="품목명" htmlFor="item-name" required error={errors?.name}>
                      <Input id="item-name" name="name" defaultValue={selected?.name ?? ""} maxLength={100} />
                    </Field>
                    <Field label="품목 유형" htmlFor="item-type" required error={errors?.itemType}>
                      <Select id="item-type" name="itemType" defaultValue={selected?.itemType ?? "finished"}>
                        {TYPE_OPTIONS.map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="분류" htmlFor="item-category" hint="자유 입력. 박스는 포장재의 분류로 적습니다." error={errors?.category}>
                      <Input id="item-category" name="category" defaultValue={selected?.category ?? ""} maxLength={50} />
                    </Field>
                    <Field label="단위" htmlFor="item-unit" required hint="예: kg, 박스, 개" error={errors?.unit}>
                      <Input id="item-unit" name="unit" defaultValue={selected?.unit ?? ""} maxLength={10} />
                    </Field>
                    <Field label="규격" htmlFor="item-spec" error={errors?.spec}>
                      <Input id="item-spec" name="spec" defaultValue={selected?.spec ?? ""} maxLength={100} />
                    </Field>
                    <Field label="보관 조건" htmlFor="item-storage" required error={errors?.storageCondition}>
                      <Select id="item-storage" name="storageCondition" defaultValue={selected?.storageCondition ?? "ambient"}>
                        {STORAGE_OPTIONS.map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="안전재고" htmlFor="item-safety" hint="이 수량 아래로 내려가면 재고 부족으로 표시합니다." error={errors?.safetyStock}>
                      <Input
                        id="item-safety"
                        name="safetyStock"
                        inputMode="decimal"
                        defaultValue={selected ? formatQty(selected.safetyStock).replace(/,/g, "") : "0"}
                      />
                    </Field>
                    <Field
                      label="소비기한 기준일수"
                      htmlFor="item-shelf"
                      hint="제조일 + n일. 비우면 소비기한을 자동 계산하지 않습니다."
                      error={errors?.shelfLifeDays}
                    >
                      <Input id="item-shelf" name="shelfLifeDays" inputMode="numeric" defaultValue={selected?.shelfLifeDays ?? ""} />
                    </Field>
                  </div>
                  <Field label="바코드" htmlFor="item-barcodes" hint="숫자만, 한 줄에 하나씩. 여러 개를 등록할 수 있습니다." error={errors?.barcodes}>
                    <Textarea id="item-barcodes" name="barcodes" rows={3} inputMode="numeric" defaultValue={selected?.barcodes.join("\n") ?? ""} />
                  </Field>
                  <CheckField
                    name="showInBrochure"
                    label="회사소개서에 노출"
                    defaultChecked={selected?.showInBrochure ?? false}
                    hint="회사소개서의 제품 소개에 이 품목을 넣습니다."
                  />
                  <Field label="소개서 문구" htmlFor="item-brochure" error={errors?.brochureText}>
                    <Textarea id="item-brochure" name="brochureText" rows={3} maxLength={500} defaultValue={selected?.brochureText ?? ""} />
                  </Field>
                  <Field label="메모" htmlFor="item-note" error={errors?.note}>
                    <Textarea id="item-note" name="note" rows={2} maxLength={500} defaultValue={selected?.note ?? ""} />
                  </Field>
                  {canEdit ? <ActionSubmit className="self-start">저장</ActionSubmit> : null}
                </fieldset>
              )}
            </ActionForm>
            {selected && canEdit ? (
              <ActiveToggle id={selected.id} isActive={selected.isActive} action={setItemActiveAction} onDone={close} />
            ) : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
