"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatAmount } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { RowOpenButton, usePanel } from "@/modules/master/components/master-parts";
import { PARTNER_REGION_LABELS } from "@/modules/master/labels";
import { saveLeadAction } from "../actions";
import { LEAD_STAGE_LABELS, LEAD_STAGE_TONES } from "../labels";
import type { CustomerOption, LeadRow, PositionOption } from "../queries";

const STAGES = ["lead", "contact", "quote", "negotiation", "won", "lost"] as const;
const REGIONS = ["domestic", "overseas"] as const;

/**
 * 영업 진행: 발주 전 단계의 상담·견적을 한 줄씩 적는 목록. 줄을 누르면 옆 패널에서 단계·예상 금액·메모를 고친다.
 * 삭제는 없다. 끝난 건은 단계를 성사·중단으로 바꾸면 "진행 중" 목록에서 빠진다.
 */
export function LeadBoard({
  rows,
  customers,
  positions,
  canEdit,
  showAmount,
}: {
  rows: LeadRow[];
  customers: CustomerOption[];
  positions: PositionOption[];
  canEdit: boolean;
  showAmount: boolean;
}) {
  const { panel, openNew, openRow, close } = usePanel();
  const selected = panel && panel.id !== null ? (rows.find((r) => r.id === panel.id) ?? null) : null;
  const panelOpen = panel !== null && (panel.id === null || selected !== null);

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-muted" data-testid="lead-count">{rows.length}건</span>
        {canEdit ? <Button onClick={openNew}>영업 진행 등록</Button> : null}
      </div>

      {rows.length === 0 ? (
        <EmptyState
          title="조건에 맞는 영업 진행이 없습니다"
          description={canEdit ? "상담·견적 중인 건을 등록해 두면 단계별로 모아 볼 수 있습니다." : "영업 부서에서 등록하면 여기에 나옵니다."}
          action={canEdit ? <Button onClick={openNew}>영업 진행 등록</Button> : undefined}
        />
      ) : (
        <Table data-testid="lead-table">
          <THead>
            <tr>
              <TH>거래처</TH><TH>구분</TH><TH>단계</TH>
              {showAmount ? <TH numeric>예상 금액</TH> : null}
              <TH>담당 직무</TH><TH>메모</TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} className="cursor-pointer" onClick={() => openRow(r.id)} data-testid="lead-row">
                <TD>
                  <span className="flex items-center gap-1.5">
                    <RowOpenButton onOpen={() => openRow(r.id)}>{r.name}</RowOpenButton>
                    {r.partnerId === null ? <Badge>잠재</Badge> : null}
                  </span>
                </TD>
                <TD>{PARTNER_REGION_LABELS[r.region]}</TD>
                <TD><Badge tone={LEAD_STAGE_TONES[r.stage]}>{LEAD_STAGE_LABELS[r.stage]}</Badge></TD>
                {showAmount ? <TD numeric>{r.expectedAmount === null ? "" : `${formatAmount(r.expectedAmount)} ${r.currency === "KRW" ? "원" : r.currency}`}</TD> : null}
                <TD>{r.ownerPositionName ?? ""}</TD>
                <TD className="max-w-64 truncate text-muted">{r.note ?? ""}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel open={panelOpen} onClose={close} title={selected ? "영업 진행" : "영업 진행 등록"} description={selected ? selected.name : "기존 거래처를 고르거나, 아직 거래처가 아니면 이름만 적습니다."}>
        {panelOpen ? <LeadForm key={panel?.nonce} lead={selected} customers={customers} positions={positions} canEdit={canEdit} showAmount={showAmount} onDone={close} /> : null}
      </SidePanel>
    </>
  );
}

function LeadForm({
  lead,
  customers,
  positions,
  canEdit,
  showAmount,
  onDone,
}: {
  lead: LeadRow | null;
  customers: CustomerOption[];
  positions: PositionOption[];
  canEdit: boolean;
  showAmount: boolean;
  onDone: () => void;
}) {
  const [partnerId, setPartnerId] = React.useState(lead?.partnerId ? String(lead.partnerId) : "");
  const [region, setRegion] = React.useState<(typeof REGIONS)[number]>(lead?.region ?? "domestic");
  const [currency, setCurrency] = React.useState(lead?.currency ?? "KRW");
  // 목록에 없는(사용 중지된) 거래처가 걸려 있어도 선택이 사라지지 않게 한다.
  const options = lead?.partnerId && !customers.some((c) => c.id === lead.partnerId) ? [...customers, { id: lead.partnerId, code: "", name: lead.name, region: lead.region, currency: lead.currency }] : customers;

  if (!canEdit) {
    return (
      <dl className="grid grid-cols-[6.5rem_1fr] gap-y-2 text-sm" data-testid="lead-summary">
        <dt className="text-muted">거래처</dt><dd className="text-ink">{lead?.name}</dd>
        <dt className="text-muted">구분</dt><dd className="text-ink">{lead ? PARTNER_REGION_LABELS[lead.region] : ""}</dd>
        <dt className="text-muted">단계</dt><dd>{lead ? <Badge tone={LEAD_STAGE_TONES[lead.stage]}>{LEAD_STAGE_LABELS[lead.stage]}</Badge> : null}</dd>
        {showAmount && lead?.expectedAmount ? (<><dt className="text-muted">예상 금액</dt><dd className="tabular-nums text-ink">{formatAmount(lead.expectedAmount)} {lead.currency}</dd></>) : null}
        <dt className="text-muted">담당 직무</dt><dd className="text-ink">{lead?.ownerPositionName ?? "없음"}</dd>
        <dt className="text-muted">메모</dt><dd className="whitespace-pre-wrap text-ink">{lead?.note ?? ""}</dd>
      </dl>
    );
  }

  const onPartner = (value: string) => {
    setPartnerId(value);
    const picked = customers.find((c) => String(c.id) === value);
    if (picked) {
      setRegion(picked.region);
      setCurrency(picked.currency);
    }
  };

  return (
    <ActionForm action={saveLeadAction} onSuccess={onDone}>
      {(errors) => (
        <>
          {lead ? <input type="hidden" name="id" value={lead.id} /> : null}
          <Field label="거래처" htmlFor="lead-partner" error={errors?.partnerId}>
            <Select id="lead-partner" name="partnerId" value={partnerId} onChange={(e) => onPartner(e.target.value)}>
              <option value="">거래처 아님(아래에 이름 입력)</option>
              {options.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </Select>
          </Field>
          {partnerId === "" ? (
            <Field label="잠재 거래처 이름" htmlFor="lead-prospect" required error={errors?.prospectName}>
              <Input id="lead-prospect" name="prospectName" maxLength={100} defaultValue={lead?.prospectName ?? ""} />
            </Field>
          ) : null}
          <div className="grid grid-cols-2 gap-4">
            <Field label="구분" htmlFor="lead-region" required error={errors?.region}>
              <Select id="lead-region" name="region" value={region} onChange={(e) => setRegion(e.target.value as (typeof REGIONS)[number])}>
                {REGIONS.map((r) => (
                  <option key={r} value={r}>{PARTNER_REGION_LABELS[r]}</option>
                ))}
              </Select>
            </Field>
            <Field label="진행 단계" htmlFor="lead-stage" required error={errors?.stage}>
              <Select id="lead-stage" name="stage" defaultValue={lead?.stage ?? "lead"}>
                {STAGES.map((s) => (
                  <option key={s} value={s}>{LEAD_STAGE_LABELS[s]}</option>
                ))}
              </Select>
            </Field>
          </div>
          {showAmount ? (
            <div className="grid grid-cols-[1fr_6rem] gap-4">
              <Field label="예상 금액" htmlFor="lead-amount" error={errors?.expectedAmount}>
                <Input id="lead-amount" name="expectedAmount" inputMode="decimal" autoComplete="off" defaultValue={lead?.expectedAmount ? formatAmount(lead.expectedAmount).replace(/,/g, "") : ""} />
              </Field>
              <Field label="통화" htmlFor="lead-currency" error={errors?.currency}>
                <Input id="lead-currency" name="currency" maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
              </Field>
            </div>
          ) : null}
          <Field label="담당 직무" htmlFor="lead-owner" error={errors?.ownerPositionId}>
            <Select id="lead-owner" name="ownerPositionId" defaultValue={lead?.ownerPositionId ?? ""}>
              <option value="">정하지 않음</option>
              {positions.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="메모" htmlFor="lead-note" error={errors?.note}>
            <Textarea id="lead-note" name="note" maxLength={500} rows={4} defaultValue={lead?.note ?? ""} />
          </Field>
          <ActionSubmit className="self-start">{lead ? "저장" : "등록"}</ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}
