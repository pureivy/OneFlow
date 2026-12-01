"use client";

import * as React from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { deleteHistoryAction, saveHistoryAction } from "../actions";
import type { HistoryRow } from "../queries";
import { formatHistoryPeriod } from "../validators";
import { BrochureBadge, BrochureFields, DeleteRecord, ListToolbar } from "./company-parts";

export function HistoryList({ rows, canEdit }: { rows: HistoryRow[]; canEdit: boolean }) {
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);

  return (
    <>
      <ListToolbar count={rows.length} createLabel="연혁 등록" onCreate={canEdit ? openNew : undefined} />
      {rows.length === 0 ? (
        <EmptyState title="등록된 연혁이 없습니다" description={canEdit ? "\"연혁 등록\"으로 회사의 주요 일을 적어 주세요." : undefined} />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>시기</TH><TH>내용</TH><TH>소개서</TH><TH numeric>순서</TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                <TD className="tabular-nums">{formatHistoryPeriod(r.eventDate, r.datePrecision)}</TD>
                <TD className="min-w-48 whitespace-normal">
                  <RowOpenButton onOpen={() => openRow(r.id)}>{r.title}</RowOpenButton>
                  {r.description ? <p className="mt-0.5 text-muted">{r.description}</p> : null}
                </TD>
                <TD><BrochureBadge shown={r.showInBrochure} /></TD>
                <TD numeric>{r.sortOrder}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel open={open} onClose={close} title={selected ? "연혁" : "연혁 등록"} description={selected?.title}>
        {open ? (
          <React.Fragment key={panel?.nonce}>
            <ActionForm action={saveHistoryAction} onSuccess={close}>
              {(errors) => (
                <fieldset disabled={!canEdit} className="flex flex-col gap-4">
                  {selected ? <input type="hidden" name="id" value={selected.id} /> : null}
                  <Field label="시기" htmlFor="history-period" hint="연도(2020), 연-월(2020-03), 연-월-일(2020-03-15). 비워 둘 수 있습니다." error={errors?.period}>
                    <Input
                      id="history-period"
                      name="period"
                      defaultValue={selected ? formatHistoryPeriod(selected.eventDate, selected.datePrecision) : ""}
                      maxLength={10}
                      inputMode="numeric"
                    />
                  </Field>
                  <Field label="내용" htmlFor="history-title" required error={errors?.title}>
                    <Input id="history-title" name="title" defaultValue={selected?.title ?? ""} maxLength={200} />
                  </Field>
                  <Field label="설명" htmlFor="history-description" error={errors?.description}>
                    <Textarea id="history-description" name="description" rows={3} maxLength={1000} defaultValue={selected?.description ?? ""} />
                  </Field>
                  <BrochureFields idPrefix="history" showInBrochure={selected?.showInBrochure ?? true} sortOrder={selected?.sortOrder} errors={errors} />
                  {canEdit ? <ActionSubmit className="self-start">저장</ActionSubmit> : null}
                </fieldset>
              )}
            </ActionForm>
            {selected && canEdit ? <DeleteRecord id={selected.id} action={deleteHistoryAction} what="이 연혁" onDone={close} /> : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
