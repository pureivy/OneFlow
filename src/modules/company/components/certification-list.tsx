"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { PanelSection, RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { deleteCertificationAction, removeCertificateAction, saveCertificationAction, uploadCertificateAction } from "../actions";
import type { CertExpiry, CertificationRow } from "../queries";
import { BrochureBadge, BrochureFields, DeleteRecord, FileUpload, ListToolbar } from "./company-parts";

const CERTIFICATE_TYPES = ["application/pdf", "image/png", "image/jpeg"] as const;

export function ExpiryBadge({ expiry }: { expiry: CertExpiry }) {
  if (expiry.status === "none") return null;
  if (expiry.status === "expired") return <Badge tone="danger">만료</Badge>;
  if (expiry.status === "expiring") return <Badge tone="warning">{expiry.daysLeft === 0 ? "오늘 만료" : `만료 임박 ${expiry.daysLeft}일`}</Badge>;
  return <Badge tone="success">유효</Badge>;
}

export function CertificationList({ rows, canEdit, expiringDays }: { rows: CertificationRow[]; canEdit: boolean; expiringDays: number }) {
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const open = panel !== null && (panel.id === null || selected !== null);
  const expired = rows.filter((r) => r.expiry.status === "expired").length;
  const expiring = rows.filter((r) => r.expiry.status === "expiring").length;

  return (
    <>
      {expired + expiring > 0 ? (
        <p className="mb-3 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning" data-testid="cert-attention">
          {[expired > 0 ? `만료 ${expired}건` : null, expiring > 0 ? `만료 임박(${expiringDays}일 이내) ${expiring}건` : null].filter(Boolean).join(" · ")}
          {expired > 0 ? ". 만료된 인증은 회사소개서에 나오지 않습니다." : ""}
        </p>
      ) : null}
      <ListToolbar count={rows.length} createLabel="인증 등록" onCreate={canEdit ? openNew : undefined} />
      {rows.length === 0 ? (
        <EmptyState title="등록된 인증이 없습니다" description={canEdit ? "\"인증 등록\"으로 보유한 인증을 적어 주세요." : undefined} />
      ) : (
        <Table>
          <THead>
            <tr>
              <TH>인증명</TH><TH>분류</TH><TH>인증번호</TH><TH>인증기관</TH><TH>취득일</TH><TH>만료일</TH><TH>상태</TH><TH>사본</TH><TH>소개서</TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)}>
                <TD><RowOpenButton onOpen={() => openRow(r.id)}>{r.name}</RowOpenButton></TD>
                <TD>{r.category ?? ""}</TD>
                <TD>{r.certNo ?? ""}</TD>
                <TD>{r.issuer ?? ""}</TD>
                <TD className="tabular-nums">{r.issuedOn ?? ""}</TD>
                <TD className="tabular-nums">{r.expiresOn ?? ""}</TD>
                <TD><ExpiryBadge expiry={r.expiry} /></TD>
                <TD>{r.file ? <Badge>있음</Badge> : null}</TD>
                <TD><BrochureBadge shown={r.showInBrochure} /></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel open={open} onClose={close} wide title={selected ? "인증" : "인증 등록"} description={selected?.name}>
        {open ? (
          <React.Fragment key={panel?.nonce}>
            <ActionForm action={saveCertificationAction} onSuccess={close}>
              {(errors) => (
                <fieldset disabled={!canEdit} className="flex flex-col gap-4">
                  {selected ? <input type="hidden" name="id" value={selected.id} /> : null}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="인증명" htmlFor="cert-name" required error={errors?.name}>
                      <Input id="cert-name" name="name" defaultValue={selected?.name ?? ""} maxLength={100} />
                    </Field>
                    <Field label="분류" htmlFor="cert-category" hint="예: 식품안전, 품질" error={errors?.category}>
                      <Input id="cert-category" name="category" defaultValue={selected?.category ?? ""} maxLength={50} />
                    </Field>
                    <Field label="인증번호" htmlFor="cert-no" error={errors?.certNo}>
                      <Input id="cert-no" name="certNo" defaultValue={selected?.certNo ?? ""} maxLength={100} />
                    </Field>
                    <Field label="인증기관" htmlFor="cert-issuer" error={errors?.issuer}>
                      <Input id="cert-issuer" name="issuer" defaultValue={selected?.issuer ?? ""} maxLength={100} />
                    </Field>
                    <Field label="취득일" htmlFor="cert-issued" error={errors?.issuedOn}>
                      <Input id="cert-issued" name="issuedOn" type="date" defaultValue={selected?.issuedOn ?? ""} />
                    </Field>
                    <Field label="유효기간 만료일" htmlFor="cert-expires" hint={`만료 ${expiringDays}일 전부터 "만료 임박"으로 표시합니다.`} error={errors?.expiresOn}>
                      <Input id="cert-expires" name="expiresOn" type="date" defaultValue={selected?.expiresOn ?? ""} />
                    </Field>
                  </div>
                  <Field label="인증 범위" htmlFor="cert-scope" error={errors?.scope}>
                    <Textarea id="cert-scope" name="scope" rows={2} maxLength={500} defaultValue={selected?.scope ?? ""} />
                  </Field>
                  <BrochureFields idPrefix="cert" showInBrochure={selected?.showInBrochure ?? true} sortOrder={selected?.sortOrder} errors={errors} />
                  <Field label="메모" htmlFor="cert-note" error={errors?.note}>
                    <Textarea id="cert-note" name="note" rows={2} maxLength={500} defaultValue={selected?.note ?? ""} />
                  </Field>
                  {canEdit ? <ActionSubmit className="self-start">저장</ActionSubmit> : null}
                </fieldset>
              )}
            </ActionForm>
            {selected ? (
              <PanelSection title="인증서 사본">
                <FileUpload
                  label="인증서 사본"
                  accept={CERTIFICATE_TYPES}
                  current={selected.file}
                  ownerId={selected.id}
                  uploadAction={uploadCertificateAction}
                  removeAction={removeCertificateAction}
                  canEdit={canEdit}
                />
              </PanelSection>
            ) : canEdit ? (
              <p className="mt-4 text-sm text-muted">인증서 사본은 먼저 저장한 뒤 목록에서 다시 열어 올립니다.</p>
            ) : null}
            {selected && canEdit ? <DeleteRecord id={selected.id} action={deleteCertificationAction} what="이 인증" onDone={close} /> : null}
          </React.Fragment>
        ) : null}
      </SidePanel>
    </>
  );
}
