"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { FloorButton, floorButtonClass } from "@/components/ui/floor-button";
import { useScanner } from "@/hooks/use-scanner";
import type { ActionResult } from "@/lib/action";
import { dec, formatQty } from "@/lib/decimal";
import { FloorKeypad, FloorMessage } from "@/modules/inventory/components/floor-keypad";
import { floorConfirmShipmentAction, floorPickAction, floorResetPickAction, floorResolveShipScanAction } from "../floor-actions";
import { SHIPMENT_KIND_LABELS, WRONG_ITEM_MESSAGE } from "../labels";
import type { ShipScan, ShipmentView } from "../ship-queries";

type OkScan = Extract<ShipScan, { kind: "ok" }>;
type Stage =
  | { name: "list" }
  | { name: "code" }
  | { name: "blocked"; itemName: string; lotNo: string }
  | { name: "qty"; scan: OkScan; accepted: boolean }
  | { name: "partial" }
  | { name: "done"; text: string };

/** "350.000" → "350" */
function plainQty(qty: string): string {
  return qty.includes(".") ? qty.replace(/0+$/, "").replace(/\.$/, "") : qty;
}

function errorText(result: Extract<ActionResult<unknown>, { ok: false }>): string {
  return result.fieldErrors ? (Object.values(result.fieldErrors)[0]?.[0] ?? result.error) : result.error;
}

/**
 * 패드 출고 1건: LOT 라벨을 찍고(또는 라벨 번호를 넣고) 키패드로 수량을 넣어 담는다. 다 담으면 출고 확정.
 * - 이 출고에 없는 품목을 찍으면 전체 화면이 빨갛게 막힌다(확인을 눌러야 돌아간다).
 * - 더 오래된 LOT 이 남아 있으면 경고를 보여 주고 "계속"을 골라야 수량을 넣을 수 있다.
 * - 계획보다 덜 담은 채 확정하려면 "부분출고로 확정"을 따로 골라야 한다.
 * 요청 번호는 성공한 뒤에만 바꾼다(재전송 멱등).
 */
export function FloorShip({ shipment, requestId: initialRequestId }: { shipment: ShipmentView; requestId: string }) {
  const router = useRouter();
  const [stage, setStage] = React.useState<Stage>({ name: "list" });
  const [qty, setQty] = React.useState("");
  const [code, setCode] = React.useState("");
  const [requestId, setRequestId] = React.useState(initialRequestId);
  const [message, setMessage] = React.useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [pending, startTransition] = React.useTransition();
  const confirmed = shipment.status === "confirmed";
  const complete = shipment.lines.every((l) => dec(l.picked).gte(l.plannedQty));
  const anyPicked = shipment.lines.some((l) => dec(l.picked).gt(0));

  const resolve = (raw: string) => {
    const text = raw.trim();
    if (text === "" || pending) return;
    const formData = new FormData();
    formData.set("shipmentId", String(shipment.id));
    formData.set("code", text);
    setMessage(null);
    startTransition(async () => {
      const result = await floorResolveShipScanAction(null, formData);
      if (!result.ok) return setMessage({ tone: "danger", text: errorText(result) });
      const scan = result.data!;
      if (scan.kind === "wrong_item") return setStage({ name: "blocked", itemName: scan.itemName, lotNo: scan.lotNo });
      if (scan.kind === "error") {
        setStage({ name: "list" });
        return setMessage({ tone: "danger", text: scan.message });
      }
      setQty(plainQty(scan.suggestedQty));
      setStage({ name: "qty", scan, accepted: scan.olderLots.length === 0 });
    });
  };
  useScanner(resolve, { enabled: !confirmed && stage.name === "list" });

  const run = <T extends { nextRequestId: string }>(action: (prev: ActionResult<T> | null, formData: FormData) => Promise<ActionResult<T>>, fields: Record<string, string>, onOk: (result: Extract<ActionResult<T>, { ok: true }>) => void) => {
    const formData = new FormData();
    formData.set("requestId", requestId);
    formData.set("shipmentId", String(shipment.id));
    for (const [key, value] of Object.entries(fields)) formData.set(key, value);
    setMessage(null);
    startTransition(async () => {
      const result = await action(null, formData);
      if (!result.ok) {
        const text = errorText(result);
        if (text === WRONG_ITEM_MESSAGE && stage.name === "qty") return setStage({ name: "blocked", itemName: stage.scan.itemName, lotNo: stage.scan.lotNo });
        return setMessage({ tone: "danger", text });
      }
      if (result.data) setRequestId(result.data.nextRequestId);
      onOk(result);
      router.refresh();
    });
  };

  const confirm = (partial: boolean) =>
    run(floorConfirmShipmentAction, { partial: String(partial) }, (result) => setStage({ name: "done", text: result.message ?? "출고를 확정했습니다." }));

  const header = (
    <div className="mb-4 rounded-xl border border-line bg-surface p-4" data-testid="ship-head">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 break-words text-2xl font-semibold text-ink">{shipment.partnerName}</p>
        <span className="flex flex-wrap items-center gap-2">
          {shipment.kind !== "normal" ? <Badge tone="warning" className="text-base">{SHIPMENT_KIND_LABELS[shipment.kind]}</Badge> : null}
          <span className="text-xl tabular-nums text-muted">{shipment.shipmentNo}</span>
        </span>
      </div>
      {shipment.shipTo ? <p className="mt-1 text-lg text-muted">배송지 {shipment.shipTo}</p> : null}
    </div>
  );
  const backLink = <Link href="/floor/ship" data-floor-button="" className={floorButtonClass("secondary")}>출고 목록</Link>;

  if (stage.name === "blocked") {
    return (
      <div role="alertdialog" aria-labelledby="ship-block-title" className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-danger p-8 text-center text-white" data-testid="ship-blocked">
        <h2 id="ship-block-title" className="text-5xl font-bold">{WRONG_ITEM_MESSAGE}</h2>
        <p className="text-3xl">
          찍은 것: {stage.itemName}
          {stage.lotNo ? ` (LOT ${stage.lotNo})` : ""}
        </p>
        <p className="text-2xl">이 물건은 싣지 마세요. 출고 목록의 품목을 다시 확인해 주세요.</p>
        <FloorButton variant="secondary" className="min-h-24 px-16 text-3xl" onClick={() => setStage({ name: "list" })}>확인</FloorButton>
      </div>
    );
  }

  if (stage.name === "done" || confirmed) {
    return (
      <div className="flex flex-col gap-4" data-testid="ship-done">
        {header}
        <FloorMessage tone="success">{stage.name === "done" ? stage.text : `${shipment.shipmentNo} 은 이미 확정된 출고입니다.`}</FloorMessage>
        <ul className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-4 text-xl">
          {shipment.lines.map((l) => (
            <li key={l.id} className="flex flex-wrap justify-between gap-x-4">
              <span className="min-w-0 break-words text-ink">{l.itemName}</span>
              <span className="font-semibold tabular-nums text-ink">{formatQty(l.picked)} / {formatQty(l.plannedQty)} {l.unit}</span>
            </li>
          ))}
        </ul>
        <div>{backLink}</div>
      </div>
    );
  }

  if (stage.name === "qty") {
    const { scan } = stage;
    const qtyEmpty = /^[0.]*$/.test(qty);
    return (
      <section aria-labelledby="ship-qty-heading" className="flex flex-col gap-4" data-testid="ship-qty">
        {header}
        <div className="rounded-xl border border-line bg-surface p-4">
          <h2 id="ship-qty-heading" className="break-words text-2xl font-semibold text-ink">{scan.itemName}</h2>
          <p className="text-xl text-muted tabular-nums" data-testid="ship-scan-lot">LOT {scan.lotNo} · 소비기한 {scan.expiresOn ?? "없음"} · 남은 수량 {formatQty(scan.room)} {scan.unit}</p>
        </div>
        {!stage.accepted ? (
          <div role="alert" className="flex flex-col gap-4 rounded-xl border-2 border-warning bg-warning-soft p-5" data-testid="ship-fefo-warning">
            <p className="text-3xl font-bold text-ink">더 오래된 LOT 있음</p>
            <p className="text-xl text-ink">먼저 내보내야 할 LOT 이 남아 있습니다: <span className="font-semibold tabular-nums">{scan.olderLots.join(", ")}</span></p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FloorButton variant="secondary" onClick={() => setStage({ name: "list" })}>오래된 LOT 먼저 찍기</FloorButton>
              <FloorButton onClick={() => setStage({ name: "qty", scan, accepted: true })}>계속</FloorButton>
            </div>
          </div>
        ) : (
          <div className="mx-auto w-full max-w-md">
            <p className="mb-3 flex min-h-20 items-center justify-end gap-3 rounded-xl border-2 border-line bg-surface px-4 text-4xl font-semibold tabular-nums text-ink" data-testid="ship-qty-value" aria-live="polite">
              {qty === "" ? <span className="text-faint">0</span> : qty}
              <span className="text-2xl font-normal text-muted">{scan.unit}</span>
            </p>
            <FloorKeypad value={qty} onChange={setQty} disabled={pending} />
            <FloorButton variant="secondary" className="mt-3 w-full" disabled={pending || qty === ""} onClick={() => setQty("")}>수량 지우기</FloorButton>
          </div>
        )}
        {message ? <FloorMessage tone={message.tone}>{message.text}</FloorMessage> : null}
        {stage.accepted ? (
          <div className="grid grid-cols-2 gap-3">
            <FloorButton variant="secondary" disabled={pending} onClick={() => setStage({ name: "list" })}>취소</FloorButton>
            <FloorButton
              disabled={pending || qtyEmpty || qty.endsWith(".")}
              aria-busy={pending}
              data-testid="ship-pick-submit"
              onClick={() =>
                run(floorPickAction, { lotId: String(scan.lotId), qty, acceptOlderLot: String(scan.olderLots.length > 0) }, (result) => {
                  setStage({ name: "list" });
                  setMessage({ tone: "success", text: result.message ?? "담았습니다." });
                })
              }
            >
              {pending ? "기록 중…" : "담기"}
            </FloorButton>
          </div>
        ) : null}
      </section>
    );
  }

  if (stage.name === "code") {
    return (
      <div className="flex flex-col gap-4" data-testid="ship-code">
        {header}
        <div className="mx-auto w-full max-w-md">
          <p className="mb-4 flex min-h-20 items-center justify-center rounded-xl border-2 border-line bg-surface px-4 text-3xl font-semibold tabular-nums tracking-wider text-ink" aria-live="polite">
            {code === "" ? <span className="text-xl font-normal tracking-normal text-faint">LOT 라벨 아래 숫자 10자리</span> : code}
          </p>
          <FloorKeypad mode="digits" maxLength={10} value={code} onChange={setCode} disabled={pending} />
          <div className="mt-4 grid grid-cols-2 gap-3">
            <FloorButton variant="secondary" disabled={pending} onClick={() => setStage({ name: "list" })}>취소</FloorButton>
            <FloorButton
              disabled={pending || code.length !== 10}
              onClick={() => {
                setStage({ name: "list" });
                resolve(code);
                setCode("");
              }}
            >
              조회
            </FloorButton>
          </div>
        </div>
      </div>
    );
  }

  if (stage.name === "partial") {
    return (
      <section aria-labelledby="ship-partial-heading" className="flex flex-col gap-4" data-testid="ship-partial">
        {header}
        <div className="flex flex-col gap-3 rounded-xl border-2 border-warning bg-warning-soft p-5">
          <h2 id="ship-partial-heading" className="text-3xl font-bold text-ink">아직 다 담지 않았습니다</h2>
          <ul className="flex flex-col gap-1 text-xl text-ink">
            {shipment.lines.filter((l) => dec(l.picked).lt(l.plannedQty)).map((l) => (
              <li key={l.id} className="flex flex-wrap justify-between gap-x-4">
                <span className="min-w-0 break-words">{l.itemName}</span>
                <span className="font-semibold tabular-nums">{formatQty(l.picked)} / {formatQty(l.plannedQty)} {l.unit}</span>
              </li>
            ))}
          </ul>
          <p className="text-xl text-ink">담은 만큼만 내보내면 나머지는 미출고로 남아 발주 현황에 표시됩니다.</p>
        </div>
        {message ? <FloorMessage tone={message.tone}>{message.text}</FloorMessage> : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FloorButton variant="secondary" disabled={pending} onClick={() => setStage({ name: "list" })}>돌아가서 더 담기</FloorButton>
          <FloorButton disabled={pending} aria-busy={pending} data-testid="ship-partial-confirm" onClick={() => confirm(true)}>{pending ? "확정 중…" : "부분출고로 확정"}</FloorButton>
        </div>
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="ship-list">
      {header}
      <p className="text-xl text-muted">LOT 라벨을 찍으면 수량을 넣는 화면으로 넘어갑니다.</p>
      {message ? <FloorMessage tone={message.tone}>{message.text}</FloorMessage> : null}
      <ul className="flex flex-col gap-3">
        {shipment.lines.map((l) => {
          const done = dec(l.picked).gte(l.plannedQty);
          return (
            <li key={l.id} className="rounded-xl border border-line bg-surface p-4" data-testid="ship-line">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <p className="min-w-0 break-words text-2xl font-semibold text-ink">{l.itemName}</p>
                <p className="flex items-center gap-3 text-2xl font-semibold tabular-nums text-ink" data-testid="ship-line-progress">
                  {formatQty(l.picked)} / {formatQty(l.plannedQty)} {l.unit}
                  {done ? <Badge tone="success" className="text-base">완료</Badge> : null}
                </p>
              </div>
              {dec(l.unallocated).gt(0) ? <p className="mt-1 text-lg text-danger">재고가 모자라 잡지 못한 수량 {formatQty(l.unallocated)} {l.unit}</p> : null}
              <ul className="mt-2 flex flex-col gap-2">
                {l.picks.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg bg-subtle px-3 py-2 text-lg text-ink" data-testid="ship-pick">
                    <span className="min-w-0 break-all tabular-nums">
                      {p.lotNo} <span className="text-muted">· {p.warehouseName} · 기한 {p.expiresOn ?? "없음"}</span>
                    </span>
                    <span className="flex flex-wrap items-center gap-3">
                      <span className="tabular-nums">권장 {formatQty(p.allocatedQty)} · 담음 <span className="font-semibold">{formatQty(p.pickedQty)}</span></span>
                      {dec(p.pickedQty).gt(0) ? (
                        <FloorButton variant="secondary" className="px-4 text-lg" disabled={pending} onClick={() => run(floorResetPickAction, { pickId: String(p.id) }, () => setMessage({ tone: "success", text: "스캔을 지웠습니다." }))}>
                          지우기
                        </FloorButton>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {backLink}
        <FloorButton variant="secondary" disabled={pending} onClick={() => { setCode(""); setStage({ name: "code" }); }}>라벨 번호 직접 입력</FloorButton>
        <FloorButton disabled={pending || !anyPicked} aria-busy={pending} data-testid="ship-confirm" onClick={() => (complete ? confirm(false) : setStage({ name: "partial" }))}>
          {pending ? "처리 중…" : "출고 확정"}
        </FloorButton>
      </div>
    </div>
  );
}
