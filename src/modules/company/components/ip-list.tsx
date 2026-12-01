"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { IP_STATUSES, IP_TYPES } from "@/db/schema";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { deleteIntellectualPropertyAction, saveIntellectualPropertyAction } from "../actions";
import type { IntellectualPropertyRow } from "../queries";
import { IP_STATUS_LABELS, IP_TYPE_LABELS } from "../validators";
import { BrochureBadge, BrochureFields, DeleteRecord, ListToolbar } from "./company-parts";

const STATUS_TONES = { applied: "warning", registered: "success", expired: "neutral", abandoned: "neutral" } as const;

export function IpList({ rows, canEdit }: { rows: IntellectualPropertyRow[]; canEdit: boolean }) {
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);

  return (
    <>
      <ListToolbar count={rows.length} createLabel="특허·상표 등록" onCreate={canEdit ? openNew : undefined} />
      {rows.length === 0 ? (
        <EmptyState title="등록된 특허·상표가 없습니다" description={canEdit ? "\"특허·상표 등록\"으로 출원·등록 내역을 적어 주세요." : undefined} />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>구분</TH><TH>명칭</TH><TH>출원번호</TH><TH>등록번호</TH><TH>국가</TH><TH>출원일</TH><TH>등록일</TH><TH>상태</TH><TH>소개서</TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                <TD>{IP_TYPE_LABELS[r.ipType]}</TD>
                <TD><RowOpenButton onOpen={() => openRow(r.id)}>{r.title}</RowOpenButton></TD>
                <TD>{r.applicationNo ?? ""}</TD>
                <TD>{r.registrationNo ?? ""}</TD>
                <TD>{r.country ?? ""}</TD>
                <TD className="tabular-nums">{r.appliedOn ?? ""}</TD>
                <TD className="tabular-nums">{r.registeredOn ?? ""}</TD>
                <TD><Badge tone={STATUS_TONES[r.status]}>{IP_STATUS_LABELS[r.status]}</Badge></TD>
                <TD><BrochureBadge shown={r.showInBrochure} /></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel open={open} onClose={close} wide title={selected ? "특허·상표" : "특허·상표 등록"} description={selected?.title}>
        {open ? (
          <React.Fragment key={panel?.nonce}>
            <ActionForm action={saveIntellectualPropertyAction} onSuccess={close}>
              {(errors) => (
                <fieldset disabled={!canEdit} className="flex flex-col gap-4">
                  {selected ? <input type="hidden" name="id" value={selected.id} /> : null}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="구분" htmlFor="ip-type" required error={errors?.ipType}>
                      <Select id="ip-type" name="ipType" defaultValue={selected?.ipType ?? "patent"}>
                        {IP_TYPES.map((value) => (
                          <option key={value} value={value}>{IP_TYPE_LABELS[value]}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="상태" htmlFor="ip-status" required error={errors?.status}>
                      <Select id="ip-status" name="status" defaultValue={selected?.status ?? "applied"}>
                        {IP_STATUSES.map((value) => (
                          <option key={value} value={value}>{IP_STATUS_LABELS[value]}</option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                  <Field label="명칭" htmlFor="ip-title" required error={errors?.title}>
                    <Input id="ip-title" name="title" defaultValue={selected?.title ?? ""} maxLength={200} />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="출원번호" htmlFor="ip-application-no" error={errors?.applicationNo}>
                      <Input id="ip-application-no" name="applicationNo" defaultValue={selected?.applicationNo ?? ""} maxLength={100} />
                    </Field>
                    <Field label="등록번호" htmlFor="ip-registration-no" error={errors?.registrationNo}>
                      <Input id="ip-registration-no" name="registrationNo" defaultValue={selected?.registrationNo ?? ""} maxLength={100} />
                    </Field>
                    <Field label="출원일" htmlFor="ip-applied" error={errors?.appliedOn}>
                      <Input id="ip-applied" name="appliedOn" type="date" defaultValue={selected?.appliedOn ?? ""} />
                    </Field>
                    <Field label="등록일" htmlFor="ip-registered" error={errors?.registeredOn}>
                      <Input id="ip-registered" name="registeredOn" type="date" defaultValue={selected?.registeredOn ?? ""} />
                    </Field>
                    <Field label="존속기간 만료일" htmlFor="ip-expires" error={errors?.expiresOn}>
                      <Input id="ip-expires" name="expiresOn" type="date" defaultValue={selected?.expiresOn ?? ""} />
                    </Field>
                    <Field label="국가" htmlFor="ip-country" error={errors?.country}>
                      <Input id="ip-country" name="country" defaultValue={selected?.country ?? ""} maxLength={50} />
                    </Field>
                  </div>
                  <BrochureFields idPrefix="ip" showInBrochure={selected?.showInBrochure ?? true} sortOrder={selected?.sortOrder} errors={errors} />
                  <Field label="메모" htmlFor="ip-note" error={errors?.note}>
                    <Textarea id="ip-note" name="note" rows={2} maxLength={500} defaultValue={selected?.note ?? ""} />
                  </Field>
                  {canEdit ? <ActionSubmit className="self-start">저장</ActionSubmit> : null}
                </fieldset>
              )}
            </ActionForm>
            {selected && canEdit ? <DeleteRecord id={selected.id} action={deleteIntellectualPropertyAction} what="이 항목" onDone={close} /> : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
