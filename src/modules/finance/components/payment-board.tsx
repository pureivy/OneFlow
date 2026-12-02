"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input, Select } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { SidePanel } from "@/components/ui/side-panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatAmount, formatQty } from "@/lib/decimal";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { createPaymentAction, deletePaymentAction, setReceiptPriceAction } from "../actions";
import { PAYMENT_DIRECTION_LABELS } from "../labels";
import type { PaymentRow, UnpricedReceiptRow } from "../queries";

type PartnerOption = { id: number; code: string; name: string; isCustomer: boolean; isSupplier: boolean };

/**
 * 입금·지급: 받은 돈(입금, 매출처)과 준 돈(지급, 매입처)을 적는다. 거래처 잔액이 이 기록으로 줄어든다.
 * 등록·삭제는 finance.edit(관리 부서). 고치는 기능은 없고 잘못 적은 것은 사유를 남기고 지운 뒤 다시 적는다.
 */
export function PaymentBoard({ rows, partners, canEdit, today }: { rows: PaymentRow[]; partners: PartnerOption[]; canEdit: boolean; today: string }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(0);
  const [direction, setDirection] = React.useState<"in" | "out">("in");
  const [deleting, setDeleting] = React.useState<PaymentRow | null>(null);
  const options = partners.filter((p) => (direction === "in" ? p.isCustomer : p.isSupplier));
  const refresh = React.useCallback(() => {
    setOpen(0);
    setDeleting(null);
    router.refresh();
  }, [router]);

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-muted">{rows.length}건</span>
        {canEdit ? <Button onClick={() => setOpen((n) => Math.abs(n) + 1)} data-testid="payment-create">입금·지급 등록</Button> : null}
      </div>
      {rows.length === 0 ? (
        <EmptyState title="입금·지급 기록이 없습니다" description={canEdit ? "거래처에서 받은 돈과 공급처에 준 돈을 적으면 미수금·미지급금이 줄어듭니다." : "관리 부서에서 등록하면 여기에 나옵니다."} />
      ) : (
        <Table data-testid="payment-table">
          <THead>
            <tr><TH>날짜</TH><TH>구분</TH><TH>거래처</TH><TH numeric>금액</TH><TH>수단</TH><TH>메모</TH><TH>등록</TH>{canEdit ? <TH>삭제</TH> : null}</tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <TR key={r.id} data-testid="payment-row">
                <TD className="tabular-nums">{r.paidOn}</TD>
                <TD><Badge tone={r.direction === "in" ? "primary" : "neutral"}>{PAYMENT_DIRECTION_LABELS[r.direction]}</Badge></TD>
                <TD>{r.partnerName}</TD>
                <TD numeric>{r.amount === null ? "" : formatAmount(r.amount)}</TD>
                <TD>{r.method ?? ""}</TD>
                <TD className="min-w-32 whitespace-normal">{r.note ?? ""}</TD>
                <TD>{r.createdByName ?? ""}</TD>
                {canEdit ? <TD><Button variant="ghost" size="sm" onClick={() => setDeleting(r)} data-testid="payment-delete">삭제</Button></TD> : null}
              </TR>
            ))}
          </TBody>
        </Table>
      )}

      <SidePanel open={open > 0} onClose={() => setOpen(0)} title="입금·지급 등록" description="금액은 부가세를 포함한 실제로 오간 금액입니다.">
        {open > 0 ? (
          <ActionForm key={open} action={createPaymentAction} onSuccess={refresh}>
            {(errors) => (
              <>
                <Field label="구분" htmlFor="payment-direction" required error={errors?.direction}>
                  <Select id="payment-direction" name="direction" value={direction} onChange={(e) => setDirection(e.target.value as "in" | "out")}>
                    <option value="in">입금(매출처에서 받음)</option>
                    <option value="out">지급(매입처에 줌)</option>
                  </Select>
                </Field>
                <Field label="거래처" htmlFor="payment-partner" required error={errors?.partnerId}>
                  <Select id="payment-partner" name="partnerId" key={direction} defaultValue="">
                    <option value="">거래처 선택</option>
                    {options.map((p) => (
                      <option key={p.id} value={p.id}>{p.code} · {p.name}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="금액(원)" htmlFor="payment-amount" required error={errors?.amount}>
                  <Input id="payment-amount" name="amount" inputMode="decimal" autoComplete="off" className="text-right" />
                </Field>
                <Field label="날짜" htmlFor="payment-date" required error={errors?.paidOn}>
                  <Input id="payment-date" name="paidOn" type="date" defaultValue={today} max={today} />
                </Field>
                <Field label="수단" htmlFor="payment-method" error={errors?.method}>
                  <Input id="payment-method" name="method" maxLength={50} autoComplete="off" placeholder="예: 계좌이체" />
                </Field>
                <Field label="메모" htmlFor="payment-note" error={errors?.note}>
                  <Input id="payment-note" name="note" maxLength={200} autoComplete="off" />
                </Field>
                <ActionSubmit pendingText="등록 중…" data-testid="payment-save">등록</ActionSubmit>
              </>
            )}
          </ActionForm>
        ) : null}
      </SidePanel>

      <Dialog open={deleting !== null} onClose={() => setDeleting(null)} title="입금·지급 기록 삭제" description={deleting ? `${deleting.paidOn} · ${deleting.partnerName} · ${PAYMENT_DIRECTION_LABELS[deleting.direction]}${deleting.amount === null ? "" : ` ${formatAmount(deleting.amount)}원`}` : undefined}>
        {deleting ? (
          <ActionForm key={deleting.id} action={deletePaymentAction} onSuccess={refresh}>
            {(errors) => (
              <>
                <input type="hidden" name="id" value={deleting.id} />
                <Field label="삭제 사유" htmlFor="payment-delete-reason" required error={errors?.reason}>
                  <Input id="payment-delete-reason" name="reason" maxLength={200} autoComplete="off" />
                </Field>
                <ActionSubmit variant="danger" pendingText="삭제 중…" data-testid="payment-delete-submit">삭제</ActionSubmit>
              </>
            )}
          </ActionForm>
        ) : null}
      </Dialog>
    </>
  );
}

/**
 * 단가 미입력 입고: 패드나 금액 권한이 없는 사람이 받아 단가가 비어 있는 구매 입고. 단가(부가세 제외)를 넣으면 매입이 만들어지고
 * 입고 단가와, 비어 있던 LOT 단가(원가 계산용)가 채워진다. 한 번 넣은 단가는 고칠 수 없다.
 */
export function UnpricedReceiptBoard({ rows }: { rows: UnpricedReceiptRow[] }) {
  const router = useRouter();
  const done = React.useCallback(() => router.refresh(), [router]);
  if (rows.length === 0) return <EmptyState title="단가를 넣을 입고가 없습니다" description="단가 없이 들어온 구매 입고가 생기면 여기에 나옵니다." />;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="unpriced-list">
      <p className="text-sm text-muted">단가는 부가세를 뺀 금액입니다. 넣으면 매입(공급가·부가세·합계)이 만들어지고 미지급금에 더해집니다.</p>
      {rows.map((r) => (
        <div key={r.id} className="flex min-w-0 flex-wrap items-end justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3" data-testid="unpriced-row">
          <div className="min-w-0 text-sm">
            <p className="font-medium text-ink">{r.itemName} <span className="tabular-nums">{formatQty(r.qty)} {r.unit}</span></p>
            <p className="text-muted">
              <span className="tabular-nums">{r.receivedOn}</span> · {r.partnerName} · <span className="tabular-nums">{r.receiptNo}</span>
              {r.lotNo ? <> · LOT <span className="tabular-nums">{r.lotNo}</span></> : null}
              {r.poNo ? <> · 구매발주 <span className="tabular-nums">{r.poNo}</span></> : null}
              {r.actorName ? <> · {r.actorName}</> : null}
            </p>
          </div>
          <ActionForm action={setReceiptPriceAction} onSuccess={done} className="flex flex-wrap items-end gap-2">
            {(errors) => (
              <>
                <input type="hidden" name="receiptId" value={r.id} />
                <Field label="단가(원)" htmlFor={`unpriced-price-${r.id}`} error={errors?.unitPrice}>
                  <Input id={`unpriced-price-${r.id}`} name="unitPrice" inputMode="decimal" autoComplete="off" className="w-32 text-right" />
                </Field>
                <ActionSubmit pendingText="저장 중…" data-testid="unpriced-save">단가 저장</ActionSubmit>
              </>
            )}
          </ActionForm>
        </div>
      ))}
    </div>
  );
}
