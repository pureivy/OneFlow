"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { FloorButton } from "@/components/ui/floor-button";
import { useScanner } from "@/hooks/use-scanner";
import type { ActionResult } from "@/lib/action";
import { formatQty } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { FLOOR_PIN_LENGTH } from "@/modules/org/floor-auth-validators";
import { floorAdjustAction, floorScrapAction, floorTransferAction, type FloorOpData } from "../floor-actions";
import type { LotDetail } from "../ops-queries";
import type { WarehouseOption } from "../queries";
import { FloorKeypad, FloorMessage } from "./floor-keypad";

/** 스캐너로 찍으면 그 번호의 조회 화면으로 간다(입력란 없이 화면 어디서나). */
export function FloorScanRedirect({ enabled = true }: { enabled?: boolean }) {
  const router = useRouter();
  useScanner((code) => router.push(`/floor/stock?code=${encodeURIComponent(code.trim())}`), { enabled });
  return null;
}

/** 라벨이 손상돼 찍히지 않을 때: 라벨 아래 숫자를 키패드로 넣어 조회한다. */
export function FloorCodeEntry() {
  const router = useRouter();
  const [code, setCode] = React.useState("");
  return (
    <div className="mx-auto w-full max-w-md" data-testid="stock-code-entry">
      <p className="mb-4 flex min-h-20 items-center justify-center rounded-xl border-2 border-line bg-surface px-4 text-3xl font-semibold tabular-nums tracking-wider text-ink" data-testid="stock-code" aria-live="polite">
        {code === "" ? <span className="text-xl font-normal tracking-normal text-faint">라벨 아래 숫자</span> : code}
      </p>
      <FloorKeypad mode="digits" maxLength={30} value={code} onChange={setCode} />
      <FloorButton className="mt-4 w-full" disabled={code.length < 3} onClick={() => router.push(`/floor/stock?code=${encodeURIComponent(code)}`)}>
        조회
      </FloorButton>
    </div>
  );
}

type Mode = "transfer" | "adjust" | "scrap";
type Approver = { id: number; name: string };

const REASONS: Record<Mode, string[]> = {
  transfer: ["보관 위치 변경", "생산 준비", "출고 준비"],
  adjust: ["실사 차이", "계량 오차", "입력 실수 정정"],
  scrap: ["소비기한 경과", "파손", "오염·변질"],
};
const MODE_LABELS: Record<Mode, string> = { transfer: "창고 이동", adjust: "수량 조정", scrap: "폐기" };

/** "350.000" → "350", "120.500" → "120.5" (키패드에 넣을 모양) */
function plainQty(qty: string): string {
  return qty.includes(".") ? qty.replace(/0+$/, "").replace(/\.$/, "") : qty;
}

function firstError(result: Extract<ActionResult<unknown>, { ok: false }>): string {
  return result.fieldErrors ? (Object.values(result.fieldErrors)[0]?.[0] ?? result.error) : result.error;
}

/**
 * LOT 한 건의 이동·조정·폐기(패드). 수량은 키패드, 사유는 자주 쓰는 것 중에서 고르거나 직접 적는다.
 * 폐기는 부서장이 그 자리에서 PIN 으로 승인해야 기록된다. 요청 번호는 성공한 뒤에만 바꾼다.
 */
export function FloorLotOps({ lot, warehouses, approvers, requestId: initialRequestId }: { lot: LotDetail; warehouses: WarehouseOption[]; approvers: Approver[]; requestId: string }) {
  const router = useRouter();
  const stocked = lot.warehouses.filter((w) => !/^-?0(\.0+)?$/.test(w.qty));
  const [mode, setMode] = React.useState<Mode | null>(null);
  const [fromId, setFromId] = React.useState<number | null>(null);
  const [toId, setToId] = React.useState<number | null>(null);
  const [qty, setQty] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [customReason, setCustomReason] = React.useState(false);
  const [approver, setApprover] = React.useState<Approver | null>(null);
  const [pin, setPin] = React.useState("");
  const [requestId, setRequestId] = React.useState(initialRequestId);
  const [message, setMessage] = React.useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [pending, startTransition] = React.useTransition();

  const open = (next: Mode | null) => {
    setMode(next);
    setFromId(stocked.length === 1 ? stocked[0].warehouseId : null);
    setToId(null);
    setQty("");
    setReason("");
    setCustomReason(false);
    setApprover(null);
    setPin("");
    if (next !== null) setMessage(null);
  };

  const from = stocked.find((w) => w.warehouseId === fromId) ?? null;
  const qtyEmpty = mode === "adjust" ? qty === "" || qty.endsWith(".") : /^[0.]*$/.test(qty);
  const ready =
    mode !== null &&
    from !== null &&
    !qtyEmpty &&
    reason.trim() !== "" &&
    (mode !== "transfer" || toId !== null) &&
    (mode !== "scrap" || (approver !== null && pin.length === FLOOR_PIN_LENGTH));

  const submit = () => {
    if (!mode || !from) return;
    const formData = new FormData();
    formData.set("requestId", requestId);
    formData.set("lotId", String(lot.lotId));
    formData.set("reason", reason);
    let action: (prev: ActionResult<FloorOpData> | null, formData: FormData) => Promise<ActionResult<FloorOpData>>;
    if (mode === "transfer") {
      formData.set("fromWarehouseId", String(from.warehouseId));
      formData.set("toWarehouseId", String(toId ?? ""));
      formData.set("qty", qty);
      action = floorTransferAction;
    } else if (mode === "adjust") {
      formData.set("warehouseId", String(from.warehouseId));
      formData.set("countedQty", qty);
      action = floorAdjustAction;
    } else {
      formData.set("warehouseId", String(from.warehouseId));
      formData.set("qty", qty);
      formData.set("approverEmployeeId", String(approver?.id ?? ""));
      formData.set("approverPin", pin);
      action = floorScrapAction;
    }
    setMessage(null);
    startTransition(async () => {
      const result = await action(null, formData);
      if (!result.ok) {
        setMessage({ tone: "danger", text: firstError(result) });
        setPin("");
        return;
      }
      if (result.data) setRequestId(result.data.nextRequestId);
      open(null);
      setMessage({ tone: "success", text: result.message ?? "기록했습니다." });
      router.refresh();
    });
  };

  if (mode === null) {
    return (
      <div className="flex flex-col gap-4">
        <FloorScanRedirect />
        {message ? <FloorMessage tone={message.tone}>{message.text}</FloorMessage> : null}
        {stocked.length === 0 ? (
          <p className="rounded-xl border border-line bg-surface p-6 text-xl text-muted" data-testid="stock-lot-empty">이 LOT 은 남은 재고가 없습니다.</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="stock-lot-actions">
            <FloorButton variant="secondary" disabled={warehouses.length < 2} onClick={() => open("transfer")}>창고 이동</FloorButton>
            <FloorButton variant="secondary" onClick={() => open("adjust")}>수량 조정</FloorButton>
            <FloorButton variant="danger" onClick={() => open("scrap")}>폐기</FloorButton>
          </div>
        )}
      </div>
    );
  }

  const targets = warehouses.filter((w) => w.id !== from?.warehouseId);
  return (
    <section aria-labelledby="stock-op-heading" className="flex flex-col gap-4" data-testid={`stock-op-${mode}`}>
      <h2 id="stock-op-heading" className="text-2xl font-semibold text-ink">{MODE_LABELS[mode]}</h2>

      <div>
        <h3 className="mb-2 text-xl font-medium text-ink">{mode === "transfer" ? "보내는 창고" : "창고"}</h3>
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {stocked.map((w) => (
            <li key={w.warehouseId}>
              <FloorButton
                variant={fromId === w.warehouseId ? "primary" : "secondary"}
                aria-pressed={fromId === w.warehouseId}
                className="w-full flex-col gap-0 py-2"
                onClick={() => {
                  setFromId(w.warehouseId);
                  if (toId === w.warehouseId) setToId(null);
                }}
              >
                <span>{w.warehouseName}</span>
                <span className="text-base font-normal tabular-nums">{formatQty(w.qty)} {lot.unit}</span>
              </FloorButton>
            </li>
          ))}
        </ul>
      </div>

      {mode === "transfer" ? (
        <div>
          <h3 className="mb-2 text-xl font-medium text-ink">받는 창고</h3>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {targets.map((w) => (
              <li key={w.id}>
                <FloorButton variant={toId === w.id ? "primary" : "secondary"} aria-pressed={toId === w.id} className="w-full" onClick={() => setToId(w.id)}>
                  {w.name}
                </FloorButton>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <div>
          <h3 className="mb-2 text-xl font-medium text-ink">{mode === "adjust" ? "세어 본 수량" : "수량"}</h3>
          <p className="mb-3 flex min-h-20 items-center justify-end gap-3 rounded-xl border-2 border-line bg-surface px-4 text-4xl font-semibold tabular-nums text-ink" data-testid="stock-op-qty" aria-live="polite">
            {qty === "" ? <span className="text-faint">0</span> : qty}
            <span className="text-2xl font-normal text-muted">{lot.unit}</span>
          </p>
          <FloorKeypad value={qty} onChange={setQty} disabled={pending} />
          {mode !== "adjust" && from ? (
            <FloorButton variant="secondary" className="mt-3 w-full" disabled={pending} onClick={() => setQty(plainQty(from.qty))}>
              전량 ({formatQty(from.qty)} {lot.unit})
            </FloorButton>
          ) : null}
          {mode === "adjust" ? <p className="mt-3 text-base text-muted">지금 창고에 실제로 있는 수량을 넣습니다. 차이만 기록됩니다.</p> : null}
        </div>

        <div className="flex flex-col gap-4">
          <div>
            <h3 className="mb-2 text-xl font-medium text-ink">사유</h3>
            <ul className="grid grid-cols-1 gap-3">
              {REASONS[mode].map((r) => (
                <li key={r}>
                  <FloorButton
                    variant={!customReason && reason === r ? "primary" : "secondary"}
                    aria-pressed={!customReason && reason === r}
                    className="w-full"
                    onClick={() => {
                      setCustomReason(false);
                      setReason(r);
                    }}
                  >
                    {r}
                  </FloorButton>
                </li>
              ))}
              <li>
                <FloorButton
                  variant={customReason ? "primary" : "secondary"}
                  aria-pressed={customReason}
                  className="w-full"
                  onClick={() => {
                    setCustomReason(true);
                    setReason("");
                  }}
                >
                  직접 입력
                </FloorButton>
              </li>
            </ul>
            {customReason ? (
              <input
                aria-label="사유 직접 입력"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={200}
                autoComplete="off"
                className="mt-3 min-h-16 w-full rounded-xl border-2 border-line bg-surface px-4 text-xl text-ink"
              />
            ) : null}
          </div>

          {mode === "scrap" ? (
            <div data-testid="stock-approver">
              <h3 className="mb-2 text-xl font-medium text-ink">부서장 승인</h3>
              {approvers.length === 0 ? (
                <FloorMessage tone="muted">폐기를 승인할 수 있는 부서장이 등록돼 있지 않습니다. 기준정보에서 부서장을 현장 작업자로 지정하고 PIN 을 설정해야 합니다.</FloorMessage>
              ) : approver === null ? (
                <ul className="grid grid-cols-1 gap-3">
                  {approvers.map((a) => (
                    <li key={a.id}>
                      <FloorButton variant="secondary" className="w-full" data-testid="stock-approver-tile" onClick={() => { setApprover(a); setPin(""); }}>
                        {a.name}
                      </FloorButton>
                    </li>
                  ))}
                </ul>
              ) : (
                <div>
                  <p className="mb-2 text-xl text-ink">{approver.name} 님의 PIN {FLOOR_PIN_LENGTH}자리</p>
                  <div role="img" aria-label={`PIN ${FLOOR_PIN_LENGTH}자리 중 ${pin.length}자리 입력됨`} data-testid="stock-approver-dots" data-filled={pin.length} className="mb-3 flex gap-4">
                    {Array.from({ length: FLOOR_PIN_LENGTH }, (_, i) => (
                      <span key={i} className={cn("size-5 rounded-full border-2", i < pin.length ? "border-primary bg-primary" : "border-line bg-surface")} />
                    ))}
                  </div>
                  <FloorKeypad mode="digits" maxLength={FLOOR_PIN_LENGTH} value={pin} onChange={setPin} disabled={pending} />
                  <FloorButton variant="secondary" className="mt-3 w-full" disabled={pending} onClick={() => { setApprover(null); setPin(""); }}>다른 승인자</FloorButton>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {message ? <FloorMessage tone={message.tone}>{message.text}</FloorMessage> : null}
      <div className="grid grid-cols-2 gap-3">
        <FloorButton variant="secondary" disabled={pending} onClick={() => open(null)}>취소</FloorButton>
        <FloorButton variant={mode === "scrap" ? "danger" : "primary"} disabled={pending || !ready} aria-busy={pending} onClick={submit} data-testid="stock-op-submit">
          {pending ? "기록 중…" : mode === "scrap" ? "폐기 확정" : mode === "adjust" ? "조정 확정" : "이동 확정"}
        </FloorButton>
      </div>
    </section>
  );
}
