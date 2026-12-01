"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FloorButton, floorButtonClass } from "@/components/ui/floor-button";
import { useScanner } from "@/hooks/use-scanner";
import type { ActionResult } from "@/lib/action";
import { dec, formatQty, toQty } from "@/lib/decimal";
import { cn } from "@/lib/utils";
import { FloorKeypad, FloorMessage } from "@/modules/inventory/components/floor-keypad";
import { floorCompleteWorkOrderAction, floorRecordQcAction, floorRegisterResultAction, floorScanMaterialAction, floorStartWorkOrderAction } from "../floor-actions";
import { DEFECT_REASONS, fillFromCandidates, judgeQc, LOSS_REASONS, minutesText, OFF_BOM_REASONS, qcRangeText, qcValueText, standardNeed, type MaterialCandidate } from "../result-labels";
import type { FloorWorkOrderDetail } from "../result-queries";

type View = "start" | "main" | "result" | "qc" | "complete" | "done";
type QtyField = "good" | "defect" | "loss";
type Line = { itemId: number; lotId: number; lotNo: string; warehouseId: number; warehouseName: string; qty: string };
type ItemInfo = { code: string; name: string; unit: string; inBom: boolean };

const QTY_LABELS: Record<QtyField, string> = { good: "양품", defect: "불량", loss: "로스" };
const firstError = (result: Extract<ActionResult<unknown>, { ok: false }>) => (result.fieldErrors ? (Object.values(result.fieldErrors)[0]?.[0] ?? result.error) : result.error);
const isPositive = (text: string) => /^\d+(\.\d+)?$/.test(text) && dec(text).gt(0);
const plain = (text: string) => (/^\d+(\.\d+)?$/.test(text) ? text : "0");

/**
 * 패드의 생산지시 한 건: 시작 → 실적 입력(양품·불량·로스, 자재 투입) → 품질 점검 → 완료.
 * 필수 흐름은 "시작 → 수량 입력 → 완료"다. 자재는 BOM 소요량을 선입선출 LOT 으로 미리 채워 두고, 고칠 때만 손댄다.
 * 요청 번호는 서버가 발급하고, 요청이 성공한 뒤에만 다음 번호로 바꾼다(두 번 눌러도 한 번만 처리된다).
 */
export function FloorWorkOrder({
  detail,
  warehouses,
  coworkers,
  workerName,
  nowIso,
  requestId: initialRequestId,
}: {
  detail: FloorWorkOrderDetail;
  warehouses: { id: number; code: string; name: string }[];
  coworkers: { id: number; name: string }[];
  workerName: string;
  nowIso: string;
  requestId: string;
}) {
  const router = useRouter();
  const [requestId, setRequestId] = React.useState(initialRequestId);
  const [view, setView] = React.useState<View>(detail.status === "released" ? "start" : detail.status === "in_progress" ? (detail.totals.results === 0 ? "result" : "main") : "done");
  const [message, setMessage] = React.useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [pending, startTransition] = React.useTransition();

  // 시작
  const [extraWorkers, setExtraWorkers] = React.useState<number[]>([]);
  // 실적
  const [qty, setQty] = React.useState<Record<QtyField, string>>({ good: "", defect: "", loss: "" });
  const [active, setActive] = React.useState<QtyField | number>("good");
  const [defectReason, setDefectReason] = React.useState<string | null>(null);
  const [lossReason, setLossReason] = React.useState<string | null>(null);
  const [warehouseId, setWarehouseId] = React.useState<number | null>(detail.defaultWarehouseId);
  const [customLines, setCustomLines] = React.useState<Line[] | null>(null);
  const [extraItems, setExtraItems] = React.useState<Record<number, ItemInfo>>({});
  const [extraCandidates, setExtraCandidates] = React.useState<MaterialCandidate[]>([]);
  const [offBomReason, setOffBomReason] = React.useState<string | null>(null);
  // 품질
  const [qcValues, setQcValues] = React.useState<Record<number, string>>({});
  const [activeCheck, setActiveCheck] = React.useState<number | null>(null);
  // 완료
  const [minutes, setMinutes] = React.useState<Record<number, string>>({});
  const [activeWorker, setActiveWorker] = React.useState<number | null>(null);

  const total = toQty(dec(plain(qty.good)).plus(plain(qty.defect)).plus(plain(qty.loss)));
  const itemInfo = React.useMemo(() => {
    const map: Record<number, ItemInfo> = { ...extraItems };
    for (const l of detail.bomLines) map[l.itemId] = { code: l.code, name: l.name, unit: l.unit, inBom: true };
    return map;
  }, [detail.bomLines, extraItems]);

  /** BOM 소요량(양품 + 불량 + 로스 기준)을 선입선출 LOT 으로 채운 기본 투입 */
  const auto = React.useMemo(() => {
    const lines: Line[] = [];
    const shortages: { name: string; unit: string; shortage: string }[] = [];
    for (const b of detail.bomLines) {
      const need = standardNeed(b.qty, detail.baseQty, total);
      if (dec(need).lte(0)) continue;
      const filled = fillFromCandidates(detail.candidates.filter((c) => c.itemId === b.itemId), need);
      lines.push(...filled.lines);
      if (dec(filled.shortage).gt(0)) shortages.push({ name: b.name, unit: b.unit, shortage: filled.shortage });
    }
    return { lines, shortages };
  }, [detail.bomLines, detail.baseQty, detail.candidates, total]);
  const lines = customLines ?? auto.lines;
  const hasOffBom = lines.some((l) => !(itemInfo[l.itemId]?.inBom ?? false) && isPositive(l.qty));

  const run = (fn: () => Promise<void>) => {
    setMessage(null);
    startTransition(fn);
  };
  const fail = (result: Extract<ActionResult<unknown>, { ok: false }>) => setMessage({ tone: "danger", text: firstError(result) });

  useScanner(
    (code) => {
      const formData = new FormData();
      formData.set("workOrderId", String(detail.id));
      formData.set("code", code);
      run(async () => {
        const result = await floorScanMaterialAction(null, formData);
        if (!result.ok) return fail(result);
        const found = result.data;
        if (!found) return;
        if (!found.inBom) setExtraItems((prev) => ({ ...prev, [found.itemId]: { code: found.itemCode, name: found.itemName, unit: found.unit, inBom: false } }));
        setExtraCandidates((prev) => [...prev.filter((c) => c.lotId !== found.lotId), ...found.candidates]);
        // 그 품목의 투입을 찍은 LOT 으로 바꾼다. 수량은 그 품목에 잡혀 있던 합계(없으면 BOM 소요량)를 찍은 LOT 의 재고 안에서 채운다.
        const others = lines.filter((l) => l.itemId !== found.itemId);
        const previous = lines.filter((l) => l.itemId === found.itemId).reduce((acc, l) => acc.plus(plain(l.qty)), dec(0));
        const bomLine = detail.bomLines.find((b) => b.itemId === found.itemId);
        const need = previous.gt(0) ? toQty(previous) : bomLine ? standardNeed(bomLine.qty, detail.baseQty, total) : toQty(0);
        const filled = fillFromCandidates(found.candidates, need).lines;
        const replaced: Line[] = filled.length > 0 ? filled : found.candidates.slice(0, 1).map((c) => ({ itemId: c.itemId, lotId: c.lotId, lotNo: c.lotNo, warehouseId: c.warehouseId, warehouseName: c.warehouseName, qty: "" }));
        setCustomLines([...others, ...replaced]);
        setActive(others.length);
        setMessage({ tone: "success", text: `${found.itemName} 투입 LOT 을 ${found.lotNo} 로 바꿨습니다. 수량을 확인해 주세요.` });
      });
    },
    { enabled: view === "result" && !pending },
  );

  const start = () => {
    const formData = new FormData();
    formData.set("requestId", requestId);
    formData.set("workOrderId", String(detail.id));
    formData.set("extraWorkerIds", JSON.stringify(extraWorkers));
    run(async () => {
      const result = await floorStartWorkOrderAction(null, formData);
      if (!result.ok) return fail(result);
      if (result.data) setRequestId(result.data.nextRequestId);
      setView("result");
      router.refresh();
    });
  };

  const submitResult = () => {
    const formData = new FormData();
    formData.set("requestId", requestId);
    formData.set("workOrderId", String(detail.id));
    formData.set("goodQty", qty.good);
    formData.set("defectQty", qty.defect);
    formData.set("lossQty", qty.loss);
    formData.set("defectReason", isPositive(qty.defect) ? (defectReason ?? "") : "");
    formData.set("lossReason", isPositive(qty.loss) ? (lossReason ?? "") : "");
    formData.set("warehouseId", isPositive(qty.good) && warehouseId !== null ? String(warehouseId) : "");
    formData.set("consumptions", JSON.stringify(lines.filter((l) => isPositive(l.qty)).map((l) => ({ lotId: l.lotId, warehouseId: l.warehouseId, qty: l.qty }))));
    formData.set("offBomReason", hasOffBom ? (offBomReason ?? "") : "");
    run(async () => {
      const result = await floorRegisterResultAction(null, formData);
      if (!result.ok) return fail(result);
      if (result.data) setRequestId(result.data.nextRequestId);
      setQty({ good: "", defect: "", loss: "" });
      setActive("good");
      setDefectReason(null);
      setLossReason(null);
      setCustomLines(null);
      setOffBomReason(null);
      setMessage({ tone: "success", text: result.data?.lotNo ? `실적을 등록했습니다. 생산 LOT ${result.data.lotNo}` : "실적을 등록했습니다." });
      setView("main");
      router.refresh();
    });
  };

  const submitQc = () => {
    const entries = detail.checks.filter((c) => (qcValues[c.id] ?? "").trim() !== "").map((c) => ({ qcCheckId: c.id, value: qcValues[c.id].trim() }));
    const formData = new FormData();
    formData.set("requestId", requestId);
    formData.set("workOrderId", String(detail.id));
    formData.set("entries", JSON.stringify(entries));
    run(async () => {
      const result = await floorRecordQcAction(null, formData);
      if (!result.ok) return fail(result);
      if (result.data) setRequestId(result.data.nextRequestId);
      setQcValues({});
      setActiveCheck(null);
      setMessage({ tone: result.data && result.data.failed > 0 ? "danger" : "success", text: result.message ?? "점검을 기록했습니다." });
      setView("main");
      router.refresh();
    });
  };

  const complete = () => {
    const overrides = Object.entries(minutes)
      .filter(([, text]) => /^\d+$/.test(text) && Number(text) > 0)
      .map(([employeeId, text]) => ({ employeeId: Number(employeeId), minutes: Number(text) }));
    const formData = new FormData();
    formData.set("requestId", requestId);
    formData.set("workOrderId", String(detail.id));
    formData.set("workMinutes", JSON.stringify(overrides));
    run(async () => {
      const result = await floorCompleteWorkOrderAction(null, formData);
      if (!result.ok) return fail(result);
      if (result.data) setRequestId(result.data.nextRequestId);
      setMessage({ tone: result.data?.held ? "danger" : "success", text: result.message ?? "완료했습니다." });
      setView("done");
      router.refresh();
    });
  };

  const missingChecks = detail.checks.filter((c) => c.isRequired && c.lastValue === null);
  const elapsed = (startedAt: string | null) => (startedAt ? Math.max(1, Math.round((new Date(nowIso).getTime() - new Date(startedAt).getTime()) / 60_000)) : 1);
  const keypadValue = typeof active === "number" ? (lines[active]?.qty ?? "") : qty[active];
  const setKeypadValue = (value: string) => {
    if (typeof active === "number") setCustomLines(lines.map((l, i) => (i === active ? { ...l, qty: value } : l)));
    else setQty((prev) => ({ ...prev, [active]: value }));
  };
  const resultReady =
    dec(total).gt(0) &&
    (!isPositive(qty.defect) || defectReason !== null) &&
    (!isPositive(qty.loss) || lossReason !== null) &&
    (!isPositive(qty.good) || warehouseId !== null) &&
    (!hasOffBom || offBomReason !== null);

  const header = (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-surface p-4" data-testid="floor-wo-header">
      <div className="min-w-0">
        <p className="truncate text-2xl font-semibold text-ink">{detail.itemName}</p>
        <p className="text-base text-muted">
          {detail.woNo} · 예정일 {detail.plannedOn}
          {detail.dueOn ? ` · 납기 ${detail.dueOn}` : ""}
          {detail.urgent ? " · 납기 급함" : ""}
        </p>
      </div>
      <p className="text-2xl font-semibold tabular-nums text-ink" data-testid="floor-wo-progress">
        양품 {formatQty(detail.totals.good)} / {formatQty(detail.plannedQty)} {detail.unit}
      </p>
      <Link href="/floor/production" data-floor-button="" className={floorButtonClass("secondary")}>
        지시 목록
      </Link>
    </div>
  );
  const notice = message ? <div className="mb-4"><FloorMessage tone={message.tone}>{message.text}</FloorMessage></div> : null;
  const choice = (selected: boolean) => (selected ? "border-primary bg-primary-soft text-primary" : "");

  if (view === "done") {
    return (
      <>
        {header}
        {notice ?? <div className="mb-4"><FloorMessage tone="muted">이 생산지시는 더 입력할 수 없는 상태입니다.</FloorMessage></div>}
      </>
    );
  }

  if (view === "start") {
    return (
      <>
        {header}
        {notice}
        <section className="rounded-xl border border-line bg-surface p-4">
          <h2 className="text-xl font-semibold text-ink">작업자</h2>
          <p className="mb-3 text-base text-muted">{workerName} 님이 시작합니다. 함께 작업하는 사람이 있으면 눌러 주세요.</p>
          {coworkers.length > 0 ? (
            <div className="mb-4 flex flex-wrap gap-3" data-testid="floor-coworkers">
              {coworkers.map((w) => {
                const on = extraWorkers.includes(w.id);
                return (
                  <FloorButton key={w.id} variant="secondary" aria-pressed={on} className={choice(on)} onClick={() => setExtraWorkers(on ? extraWorkers.filter((id) => id !== w.id) : [...extraWorkers, w.id])}>
                    {w.name}
                  </FloorButton>
                );
              })}
            </div>
          ) : null}
          <FloorButton className="h-20 w-full text-2xl" disabled={pending} onClick={start} data-testid="floor-wo-start">
            {pending ? "시작하는 중…" : "작업 시작"}
          </FloorButton>
        </section>
      </>
    );
  }

  if (view === "main") {
    return (
      <>
        {header}
        {notice}
        <dl className="mb-4 grid grid-cols-3 gap-3 text-center" data-testid="floor-wo-totals">
          {(["good", "defect", "loss"] as const).map((f) => (
            <div key={f} className="rounded-xl border border-line bg-surface p-4">
              <dt className="text-base text-muted">{QTY_LABELS[f]}</dt>
              <dd className="text-3xl font-semibold tabular-nums text-ink">{formatQty(detail.totals[f])}</dd>
            </div>
          ))}
        </dl>
        {missingChecks.length > 0 ? (
          <p className="mb-4 rounded-xl bg-warning-soft px-4 py-3 text-xl text-warning" data-testid="floor-qc-missing">
            필수 품질 점검 {missingChecks.length}건을 기록해야 완료할 수 있습니다: {missingChecks.map((c) => c.label).join(", ")}
          </p>
        ) : null}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <FloorButton variant="secondary" className="h-24 text-2xl" onClick={() => { setMessage(null); setView("result"); }} data-testid="floor-wo-add-result">
            실적 추가
          </FloorButton>
          <FloorButton variant="secondary" className="h-24 text-2xl" disabled={detail.checks.length === 0} onClick={() => { setMessage(null); setView("qc"); }} data-testid="floor-wo-qc">
            품질 점검
          </FloorButton>
          <FloorButton className="h-24 text-2xl" disabled={detail.totals.results === 0 || missingChecks.length > 0} onClick={() => { setMessage(null); setView("complete"); }} data-testid="floor-wo-complete">
            완료
          </FloorButton>
        </div>
      </>
    );
  }

  if (view === "qc") {
    const activeRange = detail.checks.find((c) => c.id === activeCheck && c.checkType === "range");
    return (
      <>
        {header}
        {notice}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <ul className="flex flex-col gap-3" data-testid="floor-qc-list">
            {detail.checks.map((c) => {
              const value = qcValues[c.id] ?? "";
              const judged = value.trim() === "" ? null : judgeQc(c, value);
              return (
                <li key={c.id} className="rounded-xl border border-line bg-surface p-4">
                  <p className="text-xl font-semibold text-ink">
                    {c.label}
                    {c.isRequired ? <span className="ml-2 text-base text-danger">필수</span> : null}
                  </p>
                  <p className="mb-3 text-base text-muted">
                    {c.checkType === "range" ? `기준 ${qcRangeText(c)}` : c.checkType === "yes_no" ? "예 / 아니오" : "기록"}
                    {c.lastValue !== null ? ` · 직전 기록 ${qcValueText(c.checkType, c.lastValue, c.unit)}${c.lastPass === false ? "(부적합)" : ""}` : ""}
                  </p>
                  {c.checkType === "yes_no" ? (
                    <div className="flex gap-3">
                      {(["yes", "no"] as const).map((v) => (
                        <FloorButton key={v} variant="secondary" aria-pressed={value === v} className={cn("flex-1", choice(value === v))} onClick={() => setQcValues({ ...qcValues, [c.id]: value === v ? "" : v })}>
                          {v === "yes" ? "예" : "아니오"}
                        </FloorButton>
                      ))}
                    </div>
                  ) : c.checkType === "range" ? (
                    <FloorButton variant="secondary" aria-pressed={activeCheck === c.id} className={cn("w-full justify-between", choice(activeCheck === c.id))} onClick={() => setActiveCheck(c.id)}>
                      <span>값 입력</span>
                      <span className="tabular-nums">{value === "" ? "—" : `${value}${c.unit ? ` ${c.unit}` : ""}`}</span>
                    </FloorButton>
                  ) : (
                    <input
                      aria-label={c.label}
                      value={value}
                      maxLength={200}
                      onChange={(e) => setQcValues({ ...qcValues, [c.id]: e.target.value })}
                      className="h-16 w-full rounded-xl border-2 border-line bg-surface px-4 text-xl text-ink"
                    />
                  )}
                  {judged && judged.ok && !judged.isPass ? <p className="mt-2 text-base text-danger">기준을 벗어난 값입니다. 부적합으로 기록됩니다.</p> : null}
                </li>
              );
            })}
          </ul>
          <div className="flex flex-col gap-3">
            {activeRange ? (
              <>
                <p className="text-base text-muted">{activeRange.label}</p>
                <FloorKeypad
                  value={(qcValues[activeRange.id] ?? "").replace(/^-/, "")}
                  onChange={(v) => setQcValues({ ...qcValues, [activeRange.id]: (qcValues[activeRange.id] ?? "").startsWith("-") && v !== "" ? `-${v}` : v })}
                  disabled={pending}
                />
                {/* 영하 온도처럼 음수 범위인 항목을 위해 부호를 바꾼다(키패드에는 부호 키가 없다). */}
                <FloorButton
                  variant="secondary"
                  disabled={pending || (qcValues[activeRange.id] ?? "") === ""}
                  onClick={() => {
                    const current = qcValues[activeRange.id] ?? "";
                    setQcValues({ ...qcValues, [activeRange.id]: current.startsWith("-") ? current.slice(1) : `-${current}` });
                  }}
                  data-testid="floor-qc-sign"
                >
                  + / − 바꾸기
                </FloorButton>
              </>
            ) : null}
            <FloorButton className="h-20 text-2xl" disabled={pending || detail.checks.every((c) => (qcValues[c.id] ?? "").trim() === "")} onClick={submitQc} data-testid="floor-qc-submit">
              {pending ? "기록하는 중…" : "점검 기록"}
            </FloorButton>
            <FloorButton variant="secondary" disabled={pending} onClick={() => { setMessage(null); setView("main"); }}>
              돌아가기
            </FloorButton>
          </div>
        </div>
      </>
    );
  }

  if (view === "complete") {
    return (
      <>
        {header}
        {notice}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <section className="rounded-xl border border-line bg-surface p-4">
            <h2 className="text-xl font-semibold text-ink">작업시간</h2>
            <p className="mb-3 text-base text-muted">시작부터 지금까지로 계산합니다. 다르면 작업자를 눌러 분 단위로 고쳐 주세요.</p>
            <ul className="flex flex-col gap-3" data-testid="floor-work-minutes">
              {detail.workers.map((w) => {
                const fixed = w.workMinutes !== null;
                const text = minutes[w.employeeId] ?? "";
                const shown = fixed ? w.workMinutes! : text !== "" ? Number(text) : elapsed(w.startedAt);
                return (
                  <li key={w.employeeId}>
                    <FloorButton
                      variant="secondary"
                      disabled={fixed}
                      aria-pressed={activeWorker === w.employeeId}
                      className={cn("w-full justify-between", choice(activeWorker === w.employeeId))}
                      onClick={() => setActiveWorker(w.employeeId)}
                    >
                      <span className="truncate">{w.name}</span>
                      <span className="tabular-nums">{minutesText(shown)}</span>
                    </FloorButton>
                  </li>
                );
              })}
            </ul>
          </section>
          <div className="flex flex-col gap-3">
            {activeWorker !== null ? (
              <FloorKeypad mode="digits" maxLength={4} value={minutes[activeWorker] ?? ""} onChange={(v) => setMinutes({ ...minutes, [activeWorker]: v })} disabled={pending} />
            ) : null}
            <FloorButton className="h-20 text-2xl" disabled={pending} onClick={complete} data-testid="floor-wo-complete-confirm">
              {pending ? "완료하는 중…" : "완료 확정"}
            </FloorButton>
            <FloorButton variant="secondary" disabled={pending} onClick={() => { setMessage(null); setView("main"); }}>
              돌아가기
            </FloorButton>
          </div>
        </div>
      </>
    );
  }

  // view === "result"
  return (
    <>
      {header}
      {notice}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <div className="grid grid-cols-3 gap-3" data-testid="floor-result-qty">
            {(["good", "defect", "loss"] as const).map((f) => (
              <FloorButton key={f} variant="secondary" aria-pressed={active === f} className={cn("h-24 flex-col gap-1 px-2", choice(active === f))} onClick={() => setActive(f)} data-testid={`floor-qty-${f}`}>
                <span className="text-base font-normal">{QTY_LABELS[f]}</span>
                <span className="text-3xl tabular-nums">{qty[f] === "" ? "0" : qty[f]}</span>
              </FloorButton>
            ))}
          </div>

          {isPositive(qty.defect) ? (
            <ReasonButtons label="불량 사유" options={DEFECT_REASONS} value={defectReason} onChange={setDefectReason} testId="floor-defect-reasons" />
          ) : null}
          {isPositive(qty.loss) ? <ReasonButtons label="로스 사유" options={LOSS_REASONS} value={lossReason} onChange={setLossReason} testId="floor-loss-reasons" /> : null}

          {isPositive(qty.good) && (warehouses.length !== 1 || warehouseId === null) ? (
            <section>
              <h2 className="mb-2 text-base text-muted">양품을 넣을 창고</h2>
              <div className="flex flex-wrap gap-3" data-testid="floor-result-warehouses">
                {warehouses.map((w) => (
                  <FloorButton key={w.id} variant="secondary" aria-pressed={warehouseId === w.id} className={choice(warehouseId === w.id)} onClick={() => setWarehouseId(w.id)}>
                    {w.name}
                  </FloorButton>
                ))}
              </div>
            </section>
          ) : null}

          <section className="rounded-xl border border-line bg-surface p-4" data-testid="floor-materials">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-xl font-semibold text-ink">자재 투입</h2>
              {customLines !== null ? (
                <FloorButton variant="secondary" className="text-base" onClick={() => { setCustomLines(null); setActive("good"); setOffBomReason(null); }}>
                  소요량으로 다시 채우기
                </FloorButton>
              ) : null}
            </div>
            <p className="mb-3 text-base text-muted">소요량을 먼저 들어온 LOT 부터 채웠습니다. 다르면 줄을 눌러 수량을 고치거나, 쓸 LOT 의 라벨을 찍어 주세요.</p>
            {lines.length === 0 ? (
              <p className="text-base text-muted">{dec(total).gt(0) ? "투입할 자재가 없습니다." : "수량을 입력하면 소요량이 채워집니다."}</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {lines.map((l, i) => {
                  const info = itemInfo[l.itemId];
                  const stock = [...detail.candidates, ...extraCandidates].find((c) => c.lotId === l.lotId && c.warehouseId === l.warehouseId)?.qty;
                  return (
                    <li key={`${l.lotId}:${l.warehouseId}`}>
                      <FloorButton variant="secondary" aria-pressed={active === i} className={cn("h-auto w-full flex-wrap justify-between gap-x-4 gap-y-1 py-3 text-left", choice(active === i))} onClick={() => { if (customLines === null) setCustomLines(lines); setActive(i); }} data-testid="floor-material-line">
                        <span className="min-w-0">
                          <span className="block truncate">
                            {info?.name ?? ""}
                            {info && !info.inBom ? <span className="ml-2 text-base text-warning">BOM 외</span> : null}
                          </span>
                          <span className="block text-base font-normal text-muted">
                            {l.lotNo} · {l.warehouseName}
                            {stock ? ` · 재고 ${formatQty(stock)}` : ""}
                          </span>
                        </span>
                        <span className="text-2xl tabular-nums">
                          {l.qty === "" ? "0" : /^\d+(\.\d+)?$/.test(l.qty) ? formatQty(l.qty) : l.qty} {info?.unit ?? ""}
                        </span>
                      </FloorButton>
                    </li>
                  );
                })}
              </ul>
            )}
            {customLines === null && auto.shortages.length > 0 ? (
              <p className="mt-3 text-base text-danger" data-testid="floor-material-shortage">
                재고가 모자랍니다: {auto.shortages.map((s) => `${s.name} ${formatQty(s.shortage)} ${s.unit}`).join(", ")}
              </p>
            ) : null}
            {hasOffBom ? <div className="mt-3"><ReasonButtons label="BOM 에 없는 자재를 넣는 사유" options={OFF_BOM_REASONS} value={offBomReason} onChange={setOffBomReason} testId="floor-offbom-reasons" /></div> : null}
          </section>
        </div>

        <div className="flex flex-col gap-3">
          <p className="text-base text-muted">{typeof active === "number" ? `${itemInfo[lines[active]?.itemId ?? 0]?.name ?? "자재"} 투입 수량` : `${QTY_LABELS[active]} 수량`}</p>
          <FloorKeypad value={keypadValue} onChange={setKeypadValue} disabled={pending} />
          <FloorButton className="h-20 text-2xl" disabled={pending || !resultReady} onClick={submitResult} data-testid="floor-result-submit">
            {pending ? "등록하는 중…" : "실적 등록"}
          </FloorButton>
          {detail.totals.results > 0 ? (
            <FloorButton variant="secondary" disabled={pending} onClick={() => { setMessage(null); setView("main"); }}>
              돌아가기
            </FloorButton>
          ) : null}
        </div>
      </div>
    </>
  );
}

function ReasonButtons({ label, options, value, onChange, testId }: { label: string; options: readonly string[]; value: string | null; onChange: (value: string) => void; testId: string }) {
  return (
    <section>
      <h2 className="mb-2 text-base text-muted">{label}</h2>
      <div className="flex flex-wrap gap-3" data-testid={testId}>
        {options.map((option) => (
          <FloorButton key={option} variant="secondary" aria-pressed={value === option} className={value === option ? "border-primary bg-primary-soft text-primary" : ""} onClick={() => onChange(option)}>
            {option}
          </FloorButton>
        ))}
      </div>
    </section>
  );
}
