"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import {
  ActiveBadge,
  ActiveToggle,
  CheckField,
  MasterToolbar,
  RowOpenButton,
  usePanel,
} from "@/modules/master/components/master-parts";
import { PARTNER_REGION_LABELS } from "@/modules/master/labels";
import { savePartnerAction, setPartnerActiveAction } from "../actions";
import type { PartnerRow } from "../queries";

const REGION_OPTIONS = Object.entries(PARTNER_REGION_LABELS) as [keyof typeof PARTNER_REGION_LABELS, string][];

export function PartnerMaster({ rows, canEdit, filter }: { rows: PartnerRow[]; canEdit: boolean; filter: React.ReactNode }) {
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);

  return (
    <>
      <MasterToolbar filter={filter} count={rows.length} createLabel="거래처 등록" onCreate={canEdit ? openNew : undefined} />
      {rows.length === 0 ? (
        <EmptyState title="조건에 맞는 거래처가 없습니다" />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>코드</TH><TH>거래처명</TH><TH>구분</TH><TH>거래 유형</TH><TH>통화</TH>
              <TH>담당자</TH><TH>전화</TH><TH>소개서</TH><TH>상태</TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                <TD className="tabular-nums">{r.code}</TD>
                <TD><RowOpenButton onOpen={() => openRow(r.id)}>{r.name}</RowOpenButton></TD>
                <TD>{PARTNER_REGION_LABELS[r.region]}</TD>
                <TD>
                  <span className="flex flex-wrap gap-1">
                    {r.isCustomer ? <Badge tone="primary">매출처</Badge> : null}
                    {r.isSupplier ? <Badge tone="warning">매입처</Badge> : null}
                  </span>
                </TD>
                <TD>{r.currency}</TD>
                <TD>{r.contactName ?? ""}</TD>
                <TD className="tabular-nums">{r.phone ?? ""}</TD>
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
        title={selected ? "거래처 정보" : "거래처 등록"}
        description={selected ? `${selected.code} · ${selected.name}` : undefined}
      >
        {open ? (
          <React.Fragment key={panel?.nonce}>
            <ActionForm action={savePartnerAction} onSuccess={close}>
              {(errors) => (
                <fieldset disabled={!canEdit} className="flex flex-col gap-4">
                  {selected ? <input type="hidden" name="id" value={selected.id} /> : null}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="거래처 코드" htmlFor="partner-code" required error={errors?.code}>
                      <Input id="partner-code" name="code" defaultValue={selected?.code ?? ""} maxLength={30} autoCapitalize="characters" />
                    </Field>
                    <Field label="거래처명" htmlFor="partner-name" required error={errors?.name}>
                      <Input id="partner-name" name="name" defaultValue={selected?.name ?? ""} maxLength={100} />
                    </Field>
                    <Field label="국내·해외" htmlFor="partner-region" required error={errors?.region}>
                      <Select id="partner-region" name="region" defaultValue={selected?.region ?? "domestic"}>
                        {REGION_OPTIONS.map(([value, label]) => (
                          <option key={value} value={value}>{label}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="통화" htmlFor="partner-currency" required hint="영문 3자리(예: KRW, USD)" error={errors?.currency}>
                      <Input id="partner-currency" name="currency" defaultValue={selected?.currency ?? "KRW"} maxLength={3} autoCapitalize="characters" />
                    </Field>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-sm font-medium text-ink">
                      거래 유형<span className="ml-0.5 text-danger" aria-hidden="true">*</span>
                    </span>
                    <div className="flex flex-wrap gap-x-6 gap-y-2">
                      <CheckField name="isCustomer" label="매출처" defaultChecked={selected ? selected.isCustomer : true} />
                      <CheckField name="isSupplier" label="매입처" defaultChecked={selected?.isSupplier ?? false} />
                    </div>
                    {errors?.isCustomer ? <p className="text-sm text-danger" role="alert">{errors.isCustomer[0]}</p> : null}
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="국가" htmlFor="partner-country" error={errors?.country}>
                      <Input id="partner-country" name="country" defaultValue={selected?.country ?? ""} maxLength={50} />
                    </Field>
                    <Field label="사업자등록번호" htmlFor="partner-biz" error={errors?.bizRegNo}>
                      <Input id="partner-biz" name="bizRegNo" defaultValue={selected?.bizRegNo ?? ""} maxLength={30} />
                    </Field>
                    <Field label="대표자" htmlFor="partner-ceo" error={errors?.ceoName}>
                      <Input id="partner-ceo" name="ceoName" defaultValue={selected?.ceoName ?? ""} maxLength={50} />
                    </Field>
                    <Field label="담당자" htmlFor="partner-contact" error={errors?.contactName}>
                      <Input id="partner-contact" name="contactName" defaultValue={selected?.contactName ?? ""} maxLength={50} />
                    </Field>
                    <Field label="전화" htmlFor="partner-phone" error={errors?.phone}>
                      <Input id="partner-phone" name="phone" type="tel" defaultValue={selected?.phone ?? ""} maxLength={30} />
                    </Field>
                    <Field label="이메일" htmlFor="partner-email" error={errors?.email}>
                      <Input id="partner-email" name="email" type="email" defaultValue={selected?.email ?? ""} maxLength={100} />
                    </Field>
                  </div>
                  <Field label="주소" htmlFor="partner-address" error={errors?.address}>
                    <Input id="partner-address" name="address" defaultValue={selected?.address ?? ""} maxLength={200} />
                  </Field>
                  <CheckField
                    name="showInBrochure"
                    label="회사소개서에 노출"
                    defaultChecked={selected?.showInBrochure ?? false}
                    hint="회사소개서의 주요 거래처에 이 거래처를 넣습니다."
                  />
                  <Field label="메모" htmlFor="partner-note" error={errors?.note}>
                    <Textarea id="partner-note" name="note" rows={2} maxLength={500} defaultValue={selected?.note ?? ""} />
                  </Field>
                  {canEdit ? <ActionSubmit className="self-start">저장</ActionSubmit> : null}
                </fieldset>
              )}
            </ActionForm>
            {selected && canEdit ? (
              <ActiveToggle id={selected.id} isActive={selected.isActive} action={setPartnerActiveAction} onDone={close} />
            ) : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
