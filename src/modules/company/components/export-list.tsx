"use client";

import * as React from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatAmount } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { deleteExportRecordAction, saveExportRecordAction } from "../actions";
import type { ExportFormOptions, ExportRecordRow } from "../queries";
import { BrochureBadge, BrochureFields, DeleteRecord, ListToolbar } from "./company-parts";

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

function periodLabel(row: { year: number; month: number | null }): string {
  return row.month === null ? `${row.year}년` : `${row.year}년 ${row.month}월`;
}

/** 금액 열과 금액 입력은 금액 권한(view_amount)이 있을 때만 나온다(조회 함수가 금액을 주지 않는다). */
export function ExportList({
  rows,
  options,
  canEdit,
  canViewAmount,
  defaultYear,
}: {
  rows: ExportRecordRow[];
  options: ExportFormOptions;
  canEdit: boolean;
  canViewAmount: boolean;
  defaultYear: number;
}) {
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);

  return (
    <>
      <ListToolbar count={rows.length} createLabel="수출 실적 등록" onCreate={canEdit ? openNew : undefined} />
      {rows.length === 0 ? (
        <EmptyState title="등록된 수출 실적이 없습니다" description={canEdit ? "\"수출 실적 등록\"으로 연간 또는 월별 실적을 적어 주세요." : undefined} />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>기간</TH><TH>국가</TH><TH>거래처</TH><TH>품목</TH>
              {canViewAmount ? (
                <>
                  <TH numeric>금액</TH><TH numeric>원화 환산</TH>
                </>
              ) : null}
              <TH>소개서</TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                <TD><RowOpenButton onOpen={() => openRow(r.id)}>{periodLabel(r)}</RowOpenButton></TD>
                <TD>{r.country ?? ""}</TD>
                <TD>{r.partnerName ?? ""}</TD>
                <TD>{r.itemName ?? r.productDesc ?? ""}</TD>
                {canViewAmount ? (
                  <>
                    <TD numeric>{r.amount === null ? "" : `${r.currency} ${formatAmount(r.amount)}`}</TD>
                    <TD numeric>{r.amountKrw === null ? "" : formatAmount(r.amountKrw)}</TD>
                  </>
                ) : null}
                <TD><BrochureBadge shown={r.showInBrochure} /></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel open={open} onClose={close} wide title={selected ? "수출 실적" : "수출 실적 등록"} description={selected ? periodLabel(selected) : undefined}>
        {open ? (
          <React.Fragment key={panel?.nonce}>
            <ActionForm action={saveExportRecordAction} onSuccess={close}>
              {(errors) => (
                <fieldset disabled={!canEdit} className="flex flex-col gap-4">
                  {selected ? <input type="hidden" name="id" value={selected.id} /> : null}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="연도" htmlFor="export-year" required error={errors?.year}>
                      <Input id="export-year" name="year" inputMode="numeric" defaultValue={selected?.year ?? defaultYear} maxLength={4} />
                    </Field>
                    <Field label="월" htmlFor="export-month" hint="연간 실적이면 비워 둡니다." error={errors?.month}>
                      <Select id="export-month" name="month" defaultValue={selected?.month ?? ""}>
                        <option value="">연간</option>
                        {MONTHS.map((m) => (
                          <option key={m} value={m}>{m}월</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="국가" htmlFor="export-country" error={errors?.country}>
                      <Input id="export-country" name="country" defaultValue={selected?.country ?? ""} maxLength={50} />
                    </Field>
                    <Field label="거래처" htmlFor="export-partner" error={errors?.partnerId}>
                      <Select id="export-partner" name="partnerId" defaultValue={selected?.partnerId ?? ""}>
                        <option value="">선택 안 함</option>
                        {selected?.partnerId && !options.partners.some((p) => p.id === selected.partnerId) ? (
                          <option value={selected.partnerId}>{selected.partnerName}</option>
                        ) : null}
                        {options.partners.map((p) => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="품목" htmlFor="export-item" error={errors?.itemId}>
                      <Select id="export-item" name="itemId" defaultValue={selected?.itemId ?? ""}>
                        <option value="">선택 안 함</option>
                        {selected?.itemId && !options.items.some((i) => i.id === selected.itemId) ? (
                          <option value={selected.itemId}>{selected.itemName}</option>
                        ) : null}
                        {options.items.map((i) => (
                          <option key={i.id} value={i.id}>{i.name}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="품목 설명" htmlFor="export-product" hint="품목을 고르지 않을 때 적습니다(예: 품목군)." error={errors?.productDesc}>
                      <Input id="export-product" name="productDesc" defaultValue={selected?.productDesc ?? ""} maxLength={200} />
                    </Field>
                  </div>
                  {canViewAmount ? (
                    <div className="grid gap-4 sm:grid-cols-3">
                      <Field label="금액" htmlFor="export-amount" error={errors?.amount}>
                        <Input id="export-amount" name="amount" inputMode="decimal" defaultValue={selected?.amount ?? ""} maxLength={20} />
                      </Field>
                      <Field label="통화" htmlFor="export-currency" required hint="영문 3자리(예: USD)" error={errors?.currency}>
                        <Input id="export-currency" name="currency" defaultValue={selected?.currency ?? "USD"} maxLength={3} autoCapitalize="characters" />
                      </Field>
                      <Field label="원화 환산 금액" htmlFor="export-amount-krw" error={errors?.amountKrw}>
                        <Input id="export-amount-krw" name="amountKrw" inputMode="decimal" defaultValue={selected?.amountKrw ?? ""} maxLength={20} />
                      </Field>
                    </div>
                  ) : null}
                  <BrochureFields idPrefix="export" showInBrochure={selected?.showInBrochure ?? true} errors={errors} withSortOrder={false} />
                  <Field label="메모" htmlFor="export-note" error={errors?.note}>
                    <Textarea id="export-note" name="note" rows={2} maxLength={500} defaultValue={selected?.note ?? ""} />
                  </Field>
                  {canEdit ? <ActionSubmit className="self-start">저장</ActionSubmit> : null}
                </fieldset>
              )}
            </ActionForm>
            {selected && canEdit ? <DeleteRecord id={selected.id} action={deleteExportRecordAction} what="이 수출 실적" onDone={close} /> : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
