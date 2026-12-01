"use client";

import * as React from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { PARTNER_REGIONS } from "@/db/schema";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { PARTNER_REGION_LABELS } from "@/modules/master/labels";
import { deleteExhibitionAction, saveExhibitionAction } from "../actions";
import type { ExhibitionRow } from "../queries";
import { BrochureBadge, BrochureFields, DeleteRecord, ListToolbar } from "./company-parts";

export function ExhibitionList({ rows, canEdit }: { rows: ExhibitionRow[]; canEdit: boolean }) {
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);

  return (
    <>
      <ListToolbar count={rows.length} createLabel="전시회 등록" onCreate={canEdit ? openNew : undefined} />
      {rows.length === 0 ? (
        <EmptyState title="등록된 전시회가 없습니다" description={canEdit ? "\"전시회 등록\"으로 참가한 국내외 전시회를 적어 주세요." : undefined} />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>전시회</TH><TH>구분</TH><TH>국가</TH><TH>도시</TH><TH>시작일</TH><TH>종료일</TH><TH>참가 결과</TH><TH>소개서</TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                <TD><RowOpenButton onOpen={() => openRow(r.id)}>{r.name}</RowOpenButton></TD>
                <TD>{PARTNER_REGION_LABELS[r.region]}</TD>
                <TD>{r.country ?? ""}</TD>
                <TD>{r.city ?? ""}</TD>
                <TD className="tabular-nums">{r.startOn ?? ""}</TD>
                <TD className="tabular-nums">{r.endOn ?? ""}</TD>
                <TD className="max-w-64 truncate">{r.resultSummary ?? ""}</TD>
                <TD><BrochureBadge shown={r.showInBrochure} /></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel open={open} onClose={close} wide title={selected ? "전시회" : "전시회 등록"} description={selected?.name}>
        {open ? (
          <React.Fragment key={panel?.nonce}>
            <ActionForm action={saveExhibitionAction} onSuccess={close}>
              {(errors) => (
                <fieldset disabled={!canEdit} className="flex flex-col gap-4">
                  {selected ? <input type="hidden" name="id" value={selected.id} /> : null}
                  <Field label="전시회명" htmlFor="exhibition-name" required error={errors?.name}>
                    <Input id="exhibition-name" name="name" defaultValue={selected?.name ?? ""} maxLength={200} />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="국내·해외" htmlFor="exhibition-region" required error={errors?.region}>
                      <Select id="exhibition-region" name="region" defaultValue={selected?.region ?? "domestic"}>
                        {PARTNER_REGIONS.map((value) => (
                          <option key={value} value={value}>{PARTNER_REGION_LABELS[value]}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="국가" htmlFor="exhibition-country" error={errors?.country}>
                      <Input id="exhibition-country" name="country" defaultValue={selected?.country ?? ""} maxLength={50} />
                    </Field>
                    <Field label="도시" htmlFor="exhibition-city" error={errors?.city}>
                      <Input id="exhibition-city" name="city" defaultValue={selected?.city ?? ""} maxLength={50} />
                    </Field>
                    <div className="hidden sm:block" />
                    <Field label="시작일" htmlFor="exhibition-start" error={errors?.startOn}>
                      <Input id="exhibition-start" name="startOn" type="date" defaultValue={selected?.startOn ?? ""} />
                    </Field>
                    <Field label="종료일" htmlFor="exhibition-end" error={errors?.endOn}>
                      <Input id="exhibition-end" name="endOn" type="date" defaultValue={selected?.endOn ?? ""} />
                    </Field>
                  </div>
                  <Field label="참가 결과" htmlFor="exhibition-result" error={errors?.resultSummary}>
                    <Textarea id="exhibition-result" name="resultSummary" rows={3} maxLength={1000} defaultValue={selected?.resultSummary ?? ""} />
                  </Field>
                  <BrochureFields idPrefix="exhibition" showInBrochure={selected?.showInBrochure ?? true} sortOrder={selected?.sortOrder} errors={errors} />
                  <Field label="메모" htmlFor="exhibition-note" error={errors?.note}>
                    <Textarea id="exhibition-note" name="note" rows={2} maxLength={500} defaultValue={selected?.note ?? ""} />
                  </Field>
                  {canEdit ? <ActionSubmit className="self-start">저장</ActionSubmit> : null}
                </fieldset>
              )}
            </ActionForm>
            {selected && canEdit ? <DeleteRecord id={selected.id} action={deleteExhibitionAction} what="이 전시회" onDone={close} /> : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
