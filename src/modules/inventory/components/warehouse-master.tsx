"use client";

import * as React from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { ActiveBadge, ActiveToggle, MasterToolbar, RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { STORAGE_CONDITION_LABELS } from "@/modules/master/labels";
import { saveWarehouseAction, setWarehouseActiveAction } from "../actions";
import type { WarehouseRow } from "../queries";

const STORAGE_OPTIONS = Object.entries(STORAGE_CONDITION_LABELS) as [keyof typeof STORAGE_CONDITION_LABELS, string][];

export function WarehouseMaster({ rows, canEdit, filter }: { rows: WarehouseRow[]; canEdit: boolean; filter: React.ReactNode }) {
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);

  return (
    <>
      <MasterToolbar filter={filter} count={rows.length} createLabel="창고 등록" onCreate={canEdit ? openNew : undefined} />
      {rows.length === 0 ? (
        <EmptyState title="조건에 맞는 창고가 없습니다" />
      ) : (
        <Table>
          <THead>
            <tr><TH>코드</TH><TH>창고명</TH><TH>보관 조건</TH><TH>상태</TH></tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                <TD className="tabular-nums">{r.code}</TD>
                <TD><RowOpenButton onOpen={() => openRow(r.id)}>{r.name}</RowOpenButton></TD>
                <TD>{STORAGE_CONDITION_LABELS[r.storageCondition]}</TD>
                <TD><ActiveBadge active={r.isActive} /></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel
        open={open}
        onClose={close}
        title={selected ? "창고 정보" : "창고 등록"}
        description={selected ? `${selected.code} · ${selected.name}` : "창고는 냉장·냉동·상온 구분만 둡니다."}
      >
        {open ? (
          <React.Fragment key={panel?.nonce}>
            <ActionForm action={saveWarehouseAction} onSuccess={close}>
              {(errors) => (
                <fieldset disabled={!canEdit} className="flex flex-col gap-4">
                  {selected ? <input type="hidden" name="id" value={selected.id} /> : null}
                  <Field label="창고 코드" htmlFor="wh-code" required error={errors?.code}>
                    <Input id="wh-code" name="code" defaultValue={selected?.code ?? ""} maxLength={30} autoCapitalize="characters" />
                  </Field>
                  <Field label="창고명" htmlFor="wh-name" required error={errors?.name}>
                    <Input id="wh-name" name="name" defaultValue={selected?.name ?? ""} maxLength={50} />
                  </Field>
                  <Field label="보관 조건" htmlFor="wh-storage" required error={errors?.storageCondition}>
                    <Select id="wh-storage" name="storageCondition" defaultValue={selected?.storageCondition ?? "ambient"}>
                      {STORAGE_OPTIONS.map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </Select>
                  </Field>
                  {canEdit ? <ActionSubmit className="self-start">저장</ActionSubmit> : null}
                </fieldset>
              )}
            </ActionForm>
            {selected && canEdit ? (
              <ActiveToggle id={selected.id} isActive={selected.isActive} action={setWarehouseActiveAction} onDone={close} />
            ) : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
