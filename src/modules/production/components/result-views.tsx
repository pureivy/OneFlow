import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatDateTime } from "@/lib/clock";
import { dec, formatAmount, formatQty } from "@/lib/decimal";
import { LOT_STATUS_LABELS } from "@/modules/inventory/labels";
import { WORK_ORDER_STATUS_LABELS, WORK_ORDER_STATUS_TONES } from "../labels";
import { minutesText, qcValueText } from "../result-labels";
import type { MaterialVariance, QcRecordRow, ResultAnalysisRow, WorkOrderExecution } from "../result-queries";
import { QcVerifyButton } from "./qc-verify-button";
import { ResultCancelButton } from "./result-cancel-button";

/** 생산 실적(M7)의 사무 화면 조각: 실적 분석 표, 지시의 실적·LOT 계보, 품질기록 표. 서버 컴포넌트다. */

const pct = (value: string | null) => (value === null ? "—" : `${value}%`);

function VarianceText({ variances }: { variances: MaterialVariance[] }) {
  const off = variances.filter((v) => !dec(v.variance).eq(0));
  if (variances.length === 0) return <span className="text-faint">투입 없음</span>;
  if (off.length === 0) return <span className="text-muted">표준과 같음</span>;
  return (
    <span className="flex flex-col gap-0.5">
      {off.map((v) => (
        <span key={v.itemId} className={dec(v.variance).gt(0) ? "text-danger" : "text-ink"}>
          {v.name} {dec(v.variance).gt(0) ? "+" : ""}
          {formatQty(v.variance)} {v.unit}
          {v.inBom ? "" : " (BOM 외)"}
        </span>
      ))}
    </span>
  );
}

export function ResultAnalysisTable({ rows, limited }: { rows: ResultAnalysisRow[]; limited: boolean }) {
  if (rows.length === 0) return <EmptyState title="이 기간에 작업한 생산지시가 없습니다" description="현장 패드에서 작업을 시작하면 여기에 계획 대비 실적이 나옵니다." />;
  return (
    <>
      <Table data-testid="result-analysis">
        <THead>
          <TR>
            <TH>지시</TH>
            <TH>품목</TH>
            <TH>예정일</TH>
            <TH>상태</TH>
            <TH numeric>계획</TH>
            <TH numeric>양품</TH>
            <TH numeric>달성률</TH>
            <TH numeric>불량(률)</TH>
            <TH numeric>로스(률)</TH>
            <TH>자재 차이(실제 − 표준)</TH>
            <TH numeric>작업시간</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => (
            <TR key={r.id} data-testid={`result-row-${r.woNo}`}>
              <TD>
                <Link href={`/production?tab=results&wo=${r.id}`} className="font-medium text-primary underline underline-offset-2">
                  {r.woNo}
                </Link>
              </TD>
              <TD>{r.itemName}</TD>
              <TD className="tabular-nums">{r.plannedOn}</TD>
              <TD>
                <Badge tone={WORK_ORDER_STATUS_TONES[r.status]}>{WORK_ORDER_STATUS_LABELS[r.status]}</Badge>
              </TD>
              <TD numeric>
                {formatQty(r.plannedQty)} {r.unit}
              </TD>
              <TD numeric data-testid="result-good">{formatQty(r.goodQty)}</TD>
              <TD numeric data-testid="result-achievement">{pct(r.achievementPct)}</TD>
              <TD numeric>
                {formatQty(r.defectQty)} ({pct(r.defectPct)})
              </TD>
              <TD numeric>
                {formatQty(r.lossQty)} ({pct(r.lossPct)})
              </TD>
              <TD data-testid="result-variance">
                <VarianceText variances={r.variances} />
              </TD>
              <TD numeric>{r.laborMinutes === null ? "—" : minutesText(r.laborMinutes)}</TD>
            </TR>
          ))}
        </TBody>
      </Table>
      {limited ? <p className="mt-2 text-sm text-muted">최근 지시부터 일부만 보여 줍니다. 기간을 좁혀 주세요.</p> : null}
    </>
  );
}

/** 지시 한 건의 실적·투입 LOT ↔ 산출 LOT 계보. 원가는 cost 가 있을 때(view_amount)만 나온다. */
export function ExecutionDetail({ execution, closeHref, canCancelResult = false }: { execution: WorkOrderExecution; closeHref: string; canCancelResult?: boolean }) {
  const e = execution;
  // 실적 취소는 작업 중인 지시에서만(완료된 지시는 재고 조정으로 바로잡는다)
  const showCancel = canCancelResult && e.status === "in_progress";
  return (
    <Card className="mb-6" data-testid="wo-execution">
      <CardHeader
        title={`${e.woNo} 실적·LOT 계보`}
        description={`${e.itemName} · 계획 ${formatQty(e.plannedQty)} ${e.unit} · 예정일 ${e.plannedOn}`}
        action={
          <Link href={closeHref} className="text-sm whitespace-nowrap text-primary underline underline-offset-2">
            닫기
          </Link>
        }
      />
      <CardBody className="flex flex-col gap-6">
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-muted">상태</dt>
            <dd>
              <Badge tone={WORK_ORDER_STATUS_TONES[e.status]}>{WORK_ORDER_STATUS_LABELS[e.status]}</Badge>
            </dd>
          </div>
          <div>
            <dt className="text-muted">양품 / 달성률</dt>
            <dd className="tabular-nums text-ink">
              {formatQty(e.goodQty)} {e.unit} / {pct(e.achievementPct)}
            </dd>
          </div>
          <div>
            <dt className="text-muted">불량 · 로스</dt>
            <dd className="tabular-nums text-ink">
              {formatQty(e.defectQty)} ({pct(e.defectPct)}) · {formatQty(e.lossQty)} ({pct(e.lossPct)})
            </dd>
          </div>
          <div>
            <dt className="text-muted">작업시간</dt>
            <dd className="tabular-nums text-ink">{e.laborMinutes === null ? "—" : minutesText(e.laborMinutes)}</dd>
          </div>
          {e.startedAt ? (
            <div>
              <dt className="text-muted">시작</dt>
              <dd className="tabular-nums text-ink">{formatDateTime(e.startedAt)}</dd>
            </div>
          ) : null}
          {e.completedAt ? (
            <div>
              <dt className="text-muted">완료</dt>
              <dd className="tabular-nums text-ink">{formatDateTime(e.completedAt)}</dd>
            </div>
          ) : null}
          {e.cost ? (
            <>
              <div>
                <dt className="text-muted">자재비 · 가공비</dt>
                <dd className="tabular-nums text-ink">
                  {formatAmount(e.cost.materialCost)} · {formatAmount(e.cost.laborCost)}
                </dd>
              </div>
              <div>
                <dt className="text-muted">단위원가</dt>
                <dd className="tabular-nums text-ink" data-testid="wo-unit-cost">{e.cost.unitCost === null ? "양품 없음" : formatAmount(e.cost.unitCost)}</dd>
              </div>
              {e.cost.hasUncostedMaterial ? (
                <div className="col-span-full">
                  <dt className="text-muted">원가 주의</dt>
                  <dd className="rounded-md bg-warning-soft px-3 py-2 text-ink" data-testid="wo-uncosted">
                    원가 미확정 자재 포함: 단가 없이 입고된 LOT({e.cost.uncostedLotNos.join(", ")})을 0원으로 계산했습니다. 실제 원가는 이보다 큽니다.
                  </dd>
                </div>
              ) : null}
            </>
          ) : null}
        </dl>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section>
            <h3 className="mb-2 text-sm font-semibold text-ink">투입 LOT</h3>
            {e.inputLots.length === 0 ? (
              <p className="text-sm text-muted">투입한 자재가 없습니다.</p>
            ) : (
              <Table data-testid="wo-input-lots">
                <THead>
                  <TR>
                    <TH>자재</TH>
                    <TH>LOT</TH>
                    <TH>소비기한</TH>
                    <TH numeric>투입</TH>
                  </TR>
                </THead>
                <TBody>
                  {e.inputLots.map((l) => (
                    <TR key={l.lotId}>
                      <TD>{l.itemName}</TD>
                      <TD className="tabular-nums">
                        {l.lotNo}
                        {l.supplierLotNo ? <span className="text-faint"> · 공급처 {l.supplierLotNo}</span> : null}
                      </TD>
                      <TD className="tabular-nums">{l.expiresOn ?? "—"}</TD>
                      <TD numeric>
                        {formatQty(l.qty)} {l.unit}
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold text-ink">산출 LOT</h3>
            {e.outputLots.length === 0 ? (
              <p className="text-sm text-muted">양품이 없어 생산 LOT 이 없습니다.</p>
            ) : (
              <Table data-testid="wo-output-lots">
                <THead>
                  <TR>
                    <TH>LOT</TH>
                    <TH>상태</TH>
                    <TH>제조일</TH>
                    <TH>소비기한</TH>
                    <TH numeric>양품</TH>
                    {e.cost ? <TH numeric>단위원가</TH> : null}
                  </TR>
                </THead>
                <TBody>
                  {e.outputLots.map((l) => (
                    <TR key={l.lotId}>
                      <TD className="tabular-nums">{l.lotNo}</TD>
                      <TD>{LOT_STATUS_LABELS[l.status]}</TD>
                      <TD className="tabular-nums">{l.manufacturedOn ?? "—"}</TD>
                      <TD className="tabular-nums">{l.expiresOn ?? "—"}</TD>
                      <TD numeric>
                        {formatQty(l.qty)} {e.unit}
                      </TD>
                      {e.cost ? <TD numeric>{l.unitCost === null ? "—" : formatAmount(l.unitCost)}</TD> : null}
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </section>
        </div>

        <section>
          <h3 className="mb-2 text-sm font-semibold text-ink">자재 차이</h3>
          {e.variances.length === 0 ? (
            <p className="text-sm text-muted">BOM 자재가 없습니다.</p>
          ) : (
            <Table data-testid="wo-variances">
              <THead>
                <TR>
                  <TH>자재</TH>
                  <TH numeric>BOM 표준</TH>
                  <TH numeric>실제 투입</TH>
                  <TH numeric>차이</TH>
                </TR>
              </THead>
              <TBody>
                {e.variances.map((v) => (
                  <TR key={v.itemId}>
                    <TD>
                      {v.name}
                      {v.inBom ? null : <span className="text-warning"> (BOM 외)</span>}
                    </TD>
                    <TD numeric>
                      {formatQty(v.standard)} {v.unit}
                    </TD>
                    <TD numeric>
                      {formatQty(v.actual)} {v.unit}
                    </TD>
                    <TD numeric className={dec(v.variance).gt(0) ? "text-danger" : undefined}>
                      {dec(v.variance).gt(0) ? "+" : ""}
                      {formatQty(v.variance)}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
          <p className="mt-2 text-xs text-muted">표준 = BOM 소요량 × 실제 생산량(양품 + 불량 + 로스). 차이가 양수면 표준보다 더 쓴 것입니다.</p>
        </section>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section>
            <h3 className="mb-2 text-sm font-semibold text-ink">실적 기록</h3>
            {e.results.length === 0 ? (
              <p className="text-sm text-muted">아직 실적이 없습니다.</p>
            ) : (
              <Table data-testid="wo-results">
                <THead>
                  <TR>
                    <TH>시각</TH>
                    <TH>기록자</TH>
                    <TH numeric>양품</TH>
                    <TH numeric>불량</TH>
                    <TH numeric>로스</TH>
                    <TH>사유·메모</TH>
                    {showCancel ? <TH /> : null}
                  </TR>
                </THead>
                <TBody>
                  {e.results.map((r) => (
                    <TR key={r.id} data-testid="wo-result-row" className={r.cancelledAt ? "text-faint line-through" : undefined}>
                      <TD className="tabular-nums">{formatDateTime(r.recordedAt)}</TD>
                      <TD>{r.recordedBy ?? "—"}</TD>
                      <TD numeric>{formatQty(r.goodQty)}</TD>
                      <TD numeric>{formatQty(r.defectQty)}</TD>
                      <TD numeric>{formatQty(r.lossQty)}</TD>
                      <TD>
                        {r.cancelledAt ? (
                          <span className="no-underline">
                            <Badge tone="neutral">취소됨</Badge> {r.cancelReason}
                          </span>
                        ) : (
                          [r.defectReason ? `불량: ${r.defectReason}` : null, r.lossReason ? `로스: ${r.lossReason}` : null, r.note].filter(Boolean).join(" · ") || "—"
                        )}
                      </TD>
                      {showCancel ? (
                        <TD>{r.cancelledAt ? null : <ResultCancelButton id={r.id} summary={`${formatDateTime(r.recordedAt)} 실적 — 양품 ${formatQty(r.goodQty)} · 불량 ${formatQty(r.defectQty)} · 로스 ${formatQty(r.lossQty)}`} />}</TD>
                      ) : null}
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold text-ink">작업자</h3>
            {e.workers.length === 0 ? (
              <p className="text-sm text-muted">기록된 작업자가 없습니다.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line text-sm" data-testid="wo-workers">
                {e.workers.map((w, i) => (
                  <li key={i} className="flex flex-wrap justify-between gap-2 py-2 first:pt-0">
                    <span className="text-ink">{w.name}</span>
                    <span className="tabular-nums text-muted">{w.workMinutes === null ? "작업 중" : minutesText(w.workMinutes)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </CardBody>
    </Card>
  );
}

export function QcRecordTable({ rows, canVerify, limited }: { rows: QcRecordRow[]; canVerify: boolean; limited: boolean }) {
  if (rows.length === 0) return <EmptyState title="품질 기록이 없습니다" description="현장 패드의 품질 점검에서 기록하면 여기에 쌓입니다." />;
  return (
    <>
      <Table data-testid="qc-records">
        <THead>
          <TR>
            <TH>기록 시각</TH>
            <TH>점검 항목</TH>
            <TH>값</TH>
            <TH>판정</TH>
            <TH>생산지시</TH>
            <TH>기록자</TH>
            <TH>부서장 확인</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((r) => {
            const valueText = qcValueText(r.checkType, r.value, r.unit);
            return (
              <TR key={r.id} data-testid="qc-record-row">
                <TD className="tabular-nums">{formatDateTime(r.recordedAt)}</TD>
                <TD>{r.label}</TD>
                <TD className="tabular-nums">{valueText}</TD>
                <TD>
                  <Badge tone={r.isPass ? "success" : "danger"}>{r.isPass ? "적합" : "부적합"}</Badge>
                </TD>
                <TD>
                  {r.workOrderId !== null && r.woNo ? (
                    <Link href={`/production?tab=results&wo=${r.workOrderId}`} className="text-primary underline underline-offset-2">
                      {r.woNo}
                    </Link>
                  ) : (
                    "—"
                  )}
                  {r.itemName ? <span className="text-faint"> · {r.itemName}</span> : null}
                </TD>
                <TD>{r.recordedBy ?? "—"}</TD>
                <TD>
                  {r.verifiedAt ? (
                    <span className="text-muted">
                      {r.verifiedBy ?? "확인"} · {formatDateTime(r.verifiedAt)}
                      {r.actionNote ? <span className="block text-ink">{r.actionNote}</span> : null}
                    </span>
                  ) : canVerify ? (
                    <QcVerifyButton id={r.id} label={r.label} valueText={valueText} isPass={r.isPass} />
                  ) : (
                    <span className={r.isPass ? "text-faint" : "text-danger"}>{r.isPass ? "확인 전" : "미해결"}</span>
                  )}
                </TD>
              </TR>
            );
          })}
        </TBody>
      </Table>
      {limited ? <p className="mt-2 text-sm text-muted">최근 기록부터 일부만 보여 줍니다.</p> : null}
    </>
  );
}
