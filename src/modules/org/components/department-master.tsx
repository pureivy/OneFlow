"use client";

import * as React from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { FUNCTION_LABELS } from "@/lib/authz";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { ActiveBadge, ActiveToggle, MasterToolbar, RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { saveDepartmentAction, setDepartmentActiveAction } from "../actions";
import type { DepartmentRow } from "../queries";

const FUNCTION_OPTIONS = Object.entries(FUNCTION_LABELS) as [keyof typeof FUNCTION_LABELS, string][];

export function DepartmentMaster({ rows, canEdit, filter }: { rows: DepartmentRow[]; canEdit: boolean; filter: React.ReactNode }) {
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);

  return (
    <>
      <MasterToolbar filter={filter} count={rows.length} createLabel="부서 등록" onCreate={canEdit ? openNew : undefined} />
      {rows.length === 0 ? (
        <EmptyState title="조건에 맞는 부서가 없습니다" />
      ) : (
        <Table>
          <THead>
            <tr><TH>코드</TH><TH>부서명</TH><TH>기능</TH><TH numeric>정렬 순서</TH><TH>상태</TH></tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                <TD className="tabular-nums">{r.code}</TD>
                <TD><RowOpenButton onOpen={() => openRow(r.id)}>{r.name}</RowOpenButton></TD>
                <TD>{FUNCTION_LABELS[r.function]}</TD>
                <TD numeric>{r.sortOrder}</TD>
                <TD><ActiveBadge active={r.isActive} /></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel
        open={open}
        onClose={close}
        title={selected ? "부서 정보" : "부서 등록"}
        description={selected ? `${selected.code} · ${selected.name}` : "부서 기능은 권한 판정에 쓰입니다."}
      >
        {open ? (
          <React.Fragment key={panel?.nonce}>
            <ActionForm action={saveDepartmentAction} onSuccess={close}>
              {(errors) => (
                <fieldset disabled={!canEdit} className="flex flex-col gap-4">
                  {selected ? <input type="hidden" name="id" value={selected.id} /> : null}
                  <Field label="부서 코드" htmlFor="dept-code" required error={errors?.code}>
                    <Input id="dept-code" name="code" defaultValue={selected?.code ?? ""} maxLength={30} autoCapitalize="characters" />
                  </Field>
                  <Field label="부서명" htmlFor="dept-name" required error={errors?.name}>
                    <Input id="dept-name" name="name" defaultValue={selected?.name ?? ""} maxLength={50} />
                  </Field>
                  <Field label="부서 기능" htmlFor="dept-function" required hint="영업·생산·물류·관리에 따라 쓸 수 있는 메뉴가 달라집니다." error={errors?.function}>
                    <Select id="dept-function" name="function" defaultValue={selected?.function ?? "other"}>
                      {FUNCTION_OPTIONS.map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="정렬 순서" htmlFor="dept-sort" hint="작은 숫자가 먼저 나옵니다." error={errors?.sortOrder}>
                    <Input id="dept-sort" name="sortOrder" inputMode="numeric" defaultValue={selected?.sortOrder ?? 0} />
                  </Field>
                  {canEdit ? <ActionSubmit className="self-start">저장</ActionSubmit> : null}
                </fieldset>
              )}
            </ActionForm>
            {selected && canEdit ? (
              <ActiveToggle id={selected.id} isActive={selected.isActive} action={setDepartmentActiveAction} onDone={close} />
            ) : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
