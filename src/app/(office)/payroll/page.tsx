import type { Metadata } from "next";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { requireOfficeUser } from "@/lib/auth";
import type { SessionUser } from "@/lib/auth-core";
import { can } from "@/lib/authz";
import { formatDateTime, formatKoreanDate, now, today } from "@/lib/clock";
import { toCsv } from "@/lib/csv";
import { formatAmount } from "@/lib/decimal";
import { firstParam } from "@/modules/master/filters";
import { formatHourMinute, type PeriodSummary } from "@/modules/hr/calc";
import { ConfirmRunForm, CreateRunForm, LedgerDownload, OfficerToggle, PayrollImport, RunDelete, RunInfoForm, SlipDelete, SlipEditor, SlipHoldRelease, UnlockButton } from "@/modules/hr/components/payroll-forms";
import { HR_SETUP_DOC } from "@/modules/hr/labels";
import { PAYROLL_IMPORT_SAMPLE_NO, PAYROLL_IMPORT_SAMPLE_ROWS } from "@/modules/hr/payroll-import";
import { SLIP_HOLD_MESSAGE } from "@/modules/hr/payroll-officers";
import { attendanceLines, isPayMonth, monthLabel, PAYROLL_IMPORT_HEADER, PAYROLL_KIND_LABELS, PAYROLL_STATUS_LABELS } from "@/modules/hr/payroll-labels";
import { getPayrollAccess, getPayrollLedger, getPayrollRunDetail, isSlipViewHeld, listLedgerMonths, listMySlips, listOfficerCandidates, listPayrollRuns, listSlipHolds, type MySlip, type PayrollAccess, type RunDetail } from "@/modules/hr/payroll-queries";
import type { HrClock } from "@/modules/hr/queries";
import type { PayrollSlipItem } from "@/db/schema";

export const metadata: Metadata = { title: "급여" };

const TAB_KEYS = ["my", "run", "ledger", "setup"] as const;
type TabKey = (typeof TAB_KEYS)[number];
const TAB_LABELS: Record<TabKey, string> = { my: "내 명세", run: "급여 입력", ledger: "급여대장", setup: "담당자" };
const ROLE_LABELS: Record<string, string> = { manager: "부서장", staff: "직원" };

/**
 * 급여(M14). 진입은 `payroll.view`(사무 전원)이고 누구나 "내 명세"만 본다.
 * 급여 입력·급여대장은 대표와 대표가 지정한 급여 담당자(`canPayroll`)에게만, 담당자 지정은 대표에게만 나온다
 * (시스템 관리자·관리 부서장·`view_amount`는 통과하지 못한다). 권한 없는 탭 주소로 오면 내 명세를 보여 준다.
 *
 * - **시스템은 급여를 계산하지 않는다.** 세무사·노무사 사무실에서 받은 금액을 옮겨 적는 화면이다.
 * - 이 화면에는 자동 갱신(`AutoRefresh`)을 두지 않는다(금액이 떠 있는 화면을 주기적으로 다시 받아 오지 않는다).
 * - 조회 함수가 권한 없는 사람에게는 통째로 null 을 준다 — 탭을 숨기는 것으로 막지 않는다.
 */
export default async function PayrollPage({ searchParams }: PageProps<"/payroll">) {
  const user = await requireOfficeUser();
  if (!can(user, "payroll.view")) return <Forbidden />;

  const params = await searchParams;
  const access = await getPayrollAccess(user);
  const allowed: TabKey[] = ["my", ...(access.canPayroll ? (["run", "ledger"] as const) : []), ...(access.isOwner ? (["setup"] as const) : [])];
  const requested = pickTab(params.tab, TAB_KEYS, "my");
  const tab: TabKey = allowed.includes(requested) ? requested : "my";
  const tabs: TabItem[] = allowed.map((key) => ({ key, label: TAB_LABELS[key] }));
  const clock: HrClock = { today: await today(), now: await now() };

  return (
    <>
      <PageHeader title="급여" description={formatKoreanDate(clock.today)} />
      {tabs.length > 1 ? <LinkTabs tabs={tabs} current={tab} basePath="/payroll" /> : null}
      {tab === "my" ? <MyTab user={user} month={firstParam(params.month)} /> : null}
      {tab === "run" ? <RunTab user={user} access={access} clock={clock} run={firstParam(params.run)} emp={firstParam(params.emp)} /> : null}
      {tab === "ledger" ? <LedgerTab user={user} month={firstParam(params.month)} /> : null}
      {tab === "setup" ? <SetupTab user={user} /> : null}
    </>
  );
}

const money = (value: string) => formatAmount(value);

function TotalTiles({ gross, deduction, net, testId }: { gross: string; deduction: string; net: string; testId: string }) {
  const tiles: [string, string, string][] = [
    ["지급 합계", money(gross), "gross"],
    ["공제 합계", money(deduction), "deduction"],
    ["실지급", money(net), "net"],
  ];
  return (
    <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3" data-testid={testId}>
      {tiles.map(([label, value, key]) => (
        <div key={key} className="min-w-0 rounded-md border border-line bg-surface px-3 py-2">
          <dt className="text-xs text-muted">{label}</dt>
          <dd className="break-words text-lg font-semibold tabular-nums text-ink" data-testid={`${testId}-${key}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ItemsTable({ items, kind }: { items: readonly PayrollSlipItem[]; kind: PayrollSlipItem["kind"] }) {
  const list = items.filter((i) => i.kind === kind);
  if (list.length === 0) return <p className="text-sm text-muted">{PAYROLL_KIND_LABELS[kind]} 항목이 없습니다.</p>;
  return (
    <Table data-testid={`slip-items-${kind}`}>
      <THead>
        <TR>
          <TH>{PAYROLL_KIND_LABELS[kind]} 항목</TH>
          <TH numeric>금액(원)</TH>
          <TH>계산방법</TH>
        </TR>
      </THead>
      <TBody>
        {list.map((item, index) => (
          <TR key={`${item.label}-${index}`}>
            <TD>{item.label}</TD>
            <TD numeric>{money(item.amount)}</TD>
            <TD className="whitespace-normal text-muted">{item.basis ?? ""}</TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

function AttendanceLine({ summary }: { summary: PeriodSummary | null }) {
  if (!summary) return <span className="text-muted">—</span>;
  return (
    <span className="tabular-nums">
      {summary.workDays}일 · {formatHourMinute(summary.worked)}
      {summary.overtime > 0 ? ` · 연장 ${formatHourMinute(summary.overtime)}` : ""}
      {summary.absentDays > 0 ? ` · 결근 ${summary.absentDays}일` : ""}
      {summary.missingOutCount > 0 ? <strong className="text-danger"> · 퇴근 누락 {summary.missingOutCount}건</strong> : null}
    </span>
  );
}

// ── 내 명세 ─────────────────────────────────────────────────────────────────
function MySlipCard({ slip }: { slip: MySlip }) {
  return (
    <Card data-testid="my-slip">
      <CardHeader
        title={`${monthLabel(slip.month)} 급여명세서`}
        description={slip.payOn ? `지급일 ${slip.payOn}` : undefined}
        action={
          <a href={`/api/payroll/slips/${slip.id}/payslip.pdf`} target="_blank" rel="noreferrer" className={buttonClass("secondary", "sm")} data-testid="my-slip-pdf">
            PDF 열기
          </a>
        }
      />
      <CardBody className="flex flex-col gap-4">
        <TotalTiles gross={slip.gross} deduction={slip.deduction} net={slip.net} testId="my-slip-totals" />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <ItemsTable items={slip.items} kind="pay" />
          <ItemsTable items={slip.items} kind="deduction" />
        </div>
        {slip.attendance ? (
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="my-slip-attendance">
            {attendanceLines(slip.attendance.summary).map(([label, value]) => (
              <div key={label} className="min-w-0 rounded-md border border-line px-3 py-2">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="text-sm font-medium tabular-nums text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        <p className="text-sm text-muted">항목과 금액은 급여 담당자가 입력한 그대로입니다. 내용에 대한 문의는 급여 담당자에게 해 주세요.</p>
      </CardBody>
    </Card>
  );
}

async function MyTab({ user, month }: { user: SessionUser; month: string }) {
  if (user.employeeId === null) return <EmptyState title="직원 정보가 없는 계정입니다" description="급여명세서는 직원에게 붙습니다." />;
  if (await isSlipViewHeld(user.id)) return <EmptyState title="급여명세서 열람이 보류되어 있습니다" description={SLIP_HOLD_MESSAGE} />;
  const slips = await listMySlips(user);
  if (slips.length === 0) return <EmptyState title="등록된 급여명세서가 없습니다" description="급여가 확정되면 알림이 오고 여기에서 볼 수 있습니다." />;
  const current = slips.find((s) => s.month === month) ?? slips[0];
  return (
    <div className="flex flex-col gap-4">
      {slips.length > 1 ? (
        <nav aria-label="급여 월" className="flex flex-wrap gap-2" data-testid="my-slip-months">
          {slips.map((s) => (
            <Link key={s.id} href={`/payroll?tab=my&month=${s.month}`} aria-current={s.id === current.id ? "page" : undefined} className={buttonClass(s.id === current.id ? "primary" : "secondary", "sm")}>
              {s.month}
            </Link>
          ))}
        </nav>
      ) : null}
      <MySlipCard slip={current} />
    </div>
  );
}

// ── 급여 입력 ───────────────────────────────────────────────────────────────
function prevMonth(todayStr: string): string {
  const [y, m] = [Number(todayStr.slice(0, 4)), Number(todayStr.slice(5, 7))];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

function FirstUseGuide() {
  return (
    <div className="rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink" data-testid="payroll-guide">
      <p className="font-medium">처음 쓸 때의 순서</p>
      <ol className="mt-1 list-decimal pl-5 text-muted">
        <li>달이 끝나면 근태·휴가 › 월 집계표를 내려받아 세무사·노무사 사무실에 넘깁니다(시급제 직원은 주별 근로시간 표도 함께).</li>
        <li>급여 내역을 받으면 여기서 그 달의 급여 월을 만듭니다.</li>
        <li>직원별로 지급·공제 항목과 금액을 옮겨 적거나, 양식에 맞춘 CSV 를 올립니다. 이 프로그램은 금액을 계산하지 않고 합계(지급 − 공제 = 실지급)만 맞춰 봅니다.</li>
        <li>확정합니다. 직원에게 알림이 가고 각자 내 명세에서 봅니다. <strong className="text-ink">확정하면 그 달의 근태를 고칠 수 없습니다.</strong></li>
        <li>고칠 것이 생기면 대표가 마감을 해제한 뒤 고쳐서 다시 확정합니다(앞서 확정한 명세는 지워지지 않고 남습니다).</li>
      </ol>
      <p className="mt-1 text-muted">
        자세한 내용은 <code className="rounded bg-subtle px-1">{HR_SETUP_DOC}</code>의 급여 절에 있습니다.
      </p>
    </div>
  );
}

function ConfirmChecks({ detail }: { detail: RunDetail }) {
  const c = detail.checks;
  const m = Number(detail.month.slice(5, 7));
  const lines: { ok: boolean; text: React.ReactNode; key: string }[] = [
    { key: "date", ok: c.canConfirmToday, text: c.canConfirmToday ? `${m}월이 끝났습니다.` : `${m}월이 끝난 뒤(${c.confirmFrom}부터) 확정할 수 있습니다.` },
    { key: "slips", ok: detail.totals.slipCount > 0, text: detail.totals.slipCount > 0 ? `명세 ${detail.totals.slipCount}명 입력됨(대상 ${detail.rows.length}명).` : "입력된 명세가 없습니다." },
    { key: "leave", ok: c.pendingLeaves === 0, text: c.pendingLeaves === 0 ? "승인 대기 중인 휴가가 없습니다." : `${m}월에 승인 대기 중인 휴가가 ${c.pendingLeaves}건 있습니다. 근태·휴가에서 승인하거나 반려해 주세요.` },
    {
      key: "missing",
      ok: c.missingOut.length === 0,
      text:
        c.missingOut.length === 0
          ? "퇴근 누락이 없습니다."
          : `퇴근 누락 ${c.missingOut.length}건: ${c.missingOut.slice(0, 8).map((a) => `${a.employeeName} ${a.date.slice(5)}`).join(", ")}${c.missingOut.length > 8 ? " 외" : ""}. 근태·휴가 › 부서 근태에서 정정하거나, 아래에 확인 표시를 하고 확정합니다.`,
    },
  ];
  return (
    <ul className="flex flex-col gap-1 text-sm" data-testid="run-checks">
      {lines.map((line) => (
        <li key={line.key} className={line.ok ? "text-muted" : "font-medium text-danger"} data-testid={`run-check-${line.key}`} data-ok={line.ok}>
          {line.ok ? "✓" : "!"} {line.text}
        </li>
      ))}
      {c.missingSettings.length > 0 ? <li className="text-muted">근태 설정이 비어 있어 근태 요약 없이 확정됩니다.</li> : null}
      {c.includesOfficer ? <li className="text-ink" data-testid="run-includes-officer">급여 담당자 본인의 명세가 들어 있습니다(대표가 입력한 것). 확정하면 대표에게 그 사실이 함께 전달됩니다.</li> : null}
    </ul>
  );
}

function RunDetailView({ detail, access, emp }: { detail: RunDetail; access: PayrollAccess; emp: string }) {
  const base = `/payroll?tab=run&run=${detail.id}`;
  const draft = detail.status === "draft";
  const editing = draft ? detail.rows.find((r) => String(r.employee.id) === emp && !r.ownBlocked) : undefined;
  const c = detail.checks;
  const blocked = !c.canConfirmToday || detail.totals.slipCount === 0 || c.pendingLeaves > 0;
  const template = `data:text/csv;charset=utf-8,${encodeURIComponent(toCsv(PAYROLL_IMPORT_HEADER, PAYROLL_IMPORT_SAMPLE_ROWS))}`;
  return (
    <Card data-testid="run-detail">
      <CardHeader
        title={`${monthLabel(detail.month)} 급여`}
        description={draft ? `입력 중 · ${detail.revision}차${detail.revision > 1 ? "(마감 해제 뒤 다시 입력 — 직원에게는 직전 확정본이 보입니다)" : ""}` : `확정 · ${detail.revision}차${detail.confirmedAt ? ` · ${formatDateTime(detail.confirmedAt)}` : ""} · 이 달의 근태는 잠겨 있습니다`}
        action={<Badge tone={draft ? "warning" : "success"} data-testid="run-status">{PAYROLL_STATUS_LABELS[detail.status]}</Badge>}
      />
      <CardBody className="flex flex-col gap-5">
        {draft ? <RunInfoForm key={`info-${detail.revision}`} runId={detail.id} payOn={detail.payOn} note={detail.note} /> : (
          <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
            <div><dt className="text-xs text-muted">지급일</dt><dd className="tabular-nums text-ink">{detail.payOn ?? "—"}</dd></div>
            <div className="min-w-0"><dt className="text-xs text-muted">메모</dt><dd className="whitespace-pre-wrap break-words text-ink">{detail.note ?? "—"}</dd></div>
          </dl>
        )}
        <TotalTiles gross={detail.totals.gross} deduction={detail.totals.deduction} net={detail.totals.net} testId="run-totals" />

        {editing ? (
          <section className="rounded-md border border-primary p-3" data-testid="slip-editor">
            <h3 className="mb-3 text-base font-semibold text-ink">{editing.employee.name} ({editing.employee.employeeNo}) 명세 입력</h3>
            <SlipEditor
              key={`${editing.employee.id}-${editing.slip?.id ?? "new"}`}
              runId={detail.id}
              employeeId={editing.employee.id}
              employeeLabel={editing.employee.name}
              initial={(editing.slip?.items ?? []).map((i) => ({ kind: i.kind, label: i.label, amount: i.amount.replace(/\.00$/, ""), basis: i.basis ?? null }))}
              note={editing.slip?.note ?? null}
              suggestions={detail.suggestions}
              closeHref={base}
            />
          </section>
        ) : null}

        <Table data-testid="run-table">
          <THead>
            <TR>
              <TH>직원</TH>
              <TH>부서</TH>
              <TH>월 근태(근로일수 · 실근로)</TH>
              <TH numeric>지급</TH>
              <TH numeric>공제</TH>
              <TH numeric>실지급</TH>
              <TH aria-label="작업" />
            </TR>
          </THead>
          <TBody>
            {detail.rows.map((r) => (
              <TR key={r.employee.id} data-testid={`run-row-${r.employee.employeeNo}`}>
                <TD>
                  {r.employee.name} <span className="text-muted">({r.employee.employeeNo})</span>
                </TD>
                <TD className="text-muted">{r.employee.departmentName ?? "—"}</TD>
                <TD><AttendanceLine summary={r.attendance} /></TD>
                <TD numeric>{r.slip ? money(r.slip.gross) : "—"}</TD>
                <TD numeric>{r.slip ? money(r.slip.deduction) : "—"}</TD>
                <TD numeric data-testid={`run-net-${r.employee.employeeNo}`}>{r.slip ? money(r.slip.net) : "—"}</TD>
                <TD>
                  <span className="flex flex-wrap items-center justify-end gap-1">
                    {draft && r.ownBlocked ? <span className="text-xs text-muted" data-testid="run-own-blocked">본인 명세 — 대표가 입력</span> : null}
                    {draft && !r.ownBlocked ? (
                      <Link href={`${base}&emp=${r.employee.id}`} className={buttonClass("secondary", "sm")} data-testid={`slip-edit-${r.employee.employeeNo}`}>
                        {r.slip ? "수정" : "입력"}
                      </Link>
                    ) : null}
                    {draft && !r.ownBlocked && r.slip ? <SlipDelete runId={detail.id} employeeId={r.employee.id} summary={r.employee.name} /> : null}
                    {!draft && r.slip ? (
                      <a href={`/api/payroll/slips/${r.slip.id}/payslip.pdf`} target="_blank" rel="noreferrer" className={buttonClass("ghost", "sm")}>
                        명세서 PDF
                      </a>
                    ) : null}
                  </span>
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>

        {draft ? (
          <section className="flex flex-col gap-2" data-testid="run-import">
            <h3 className="text-base font-semibold text-ink">CSV 로 가져오기</h3>
            <p className="text-sm text-muted">
              열 순서: {PAYROLL_IMPORT_HEADER.join(" · ")}. 구분은 지급·공제이고, 대조용으로 직원마다 &quot;실지급&quot; 한 줄을 넣을 수 있습니다(지급 − 공제와 다르면 오류). <strong className="text-ink">올리면 이 급여 월의 입력 중인 명세가 파일 내용으로 통째로 바뀝니다</strong>(파일에 없는 직원의 줄은 지워집니다). 한 줄이라도 오류가 있으면 한 줄도 들어가지 않습니다. 사번은 위 직원 표의 이름 옆 괄호 안에 있습니다. 양식의 {PAYROLL_IMPORT_SAMPLE_NO} 줄은 예시이니 지우고 채워 주세요.
            </p>
            <PayrollImport key={`import-${detail.revision}`} runId={detail.id} templateHref={template} templateName="급여 가져오기 양식.csv" />
          </section>
        ) : null}

        {draft ? (
          <section className="flex flex-col gap-3 rounded-md border border-line p-3" data-testid="run-confirm-card">
            <h3 className="text-base font-semibold text-ink">확정</h3>
            <p className="text-sm text-muted">확정하면 직원에게 알림이 가고, 직원별 월 근태 요약이 명세에 함께 남으며, {Number(detail.month.slice(5, 7))}월의 근태(출퇴근 정정·휴가·연차 부여·회사 휴일·근무 형태)를 고칠 수 없게 됩니다.</p>
            <ConfirmChecks detail={detail} />
            <ConfirmRunForm key={`confirm-${detail.revision}-${c.missingOut.length}`} runId={detail.id} needAck={c.missingOut.length > 0} disabled={blocked} />
          </section>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2">
          {!draft ? (
            <Link href={`/payroll?tab=ledger&month=${detail.month}`} className={buttonClass("secondary", "sm")}>급여대장 보기</Link>
          ) : null}
          {!draft && access.isOwner ? <UnlockButton runId={detail.id} summary={monthLabel(detail.month)} /> : null}
          {!draft && !access.isOwner ? <span className="text-sm text-muted" data-testid="run-unlock-note">고치려면 대표가 마감을 해제해야 합니다.</span> : null}
          {draft && detail.revision === 1 ? <RunDelete runId={detail.id} summary={monthLabel(detail.month)} /> : null}
        </div>
      </CardBody>
    </Card>
  );
}

async function RunTab({ user, access, clock, run, emp }: { user: SessionUser; access: PayrollAccess; clock: HrClock; run: string; emp: string }) {
  const runs = await listPayrollRuns(user);
  if (runs === null) return <Forbidden />;
  const selectedId = /^\d{1,9}$/.test(run) ? Number(run) : (runs[0]?.id ?? null);
  const detail = selectedId !== null ? await getPayrollRunDetail(user, selectedId, clock) : null;
  const thisMonth = clock.today.slice(0, 7);
  return (
    <div className="flex flex-col gap-4">
      <FirstUseGuide />
      <Card data-testid="run-create-card">
        <CardHeader title="급여 월 만들기" description="달마다 하나입니다. 대상은 그 달에 재직한 직원 전원입니다." />
        <CardBody>
          <CreateRunForm defaultMonth={prevMonth(clock.today)} maxMonth={thisMonth} />
        </CardBody>
      </Card>
      {runs.length === 0 ? (
        <EmptyState title="급여 월이 없습니다" description="위에서 급여 월을 만든 뒤 직원별 내역을 입력합니다." />
      ) : (
        <Table data-testid="run-list">
          <THead>
            <TR>
              <TH>급여 월</TH>
              <TH>상태</TH>
              <TH numeric>차수</TH>
              <TH>지급일</TH>
              <TH numeric>명세(명)</TH>
              <TH numeric>실지급 합계</TH>
            </TR>
          </THead>
          <TBody>
            {runs.map((r) => (
              <TR key={r.id} data-testid={`run-list-${r.month}`} className={detail?.id === r.id ? "bg-subtle" : undefined}>
                <TD>
                  <Link href={`/payroll?tab=run&run=${r.id}`} className="text-primary underline underline-offset-2" aria-current={detail?.id === r.id ? "true" : undefined}>{r.month}</Link>
                </TD>
                <TD><Badge tone={r.status === "draft" ? "warning" : "success"}>{PAYROLL_STATUS_LABELS[r.status]}</Badge></TD>
                <TD numeric>{r.revision}</TD>
                <TD className="tabular-nums">{r.payOn ?? "—"}</TD>
                <TD numeric>{r.slipCount}</TD>
                <TD numeric>{money(r.net)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
      {detail ? <RunDetailView detail={detail} access={access} emp={emp} /> : null}
    </div>
  );
}

// ── 급여대장 ────────────────────────────────────────────────────────────────
async function LedgerTab({ user, month }: { user: SessionUser; month: string }) {
  const months = await listLedgerMonths(user);
  if (months === null) return <Forbidden />;
  if (months.length === 0) return <EmptyState title="확정된 급여가 없습니다" description="급여 입력 탭에서 급여 월을 확정하면 급여대장이 생깁니다." />;
  const target = isPayMonth(month) && months.includes(month) ? month : months[0];
  const ledger = await getPayrollLedger(user, target);
  if (!ledger) return <EmptyState title="급여대장을 찾을 수 없습니다" />;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <nav aria-label="급여 월" className="flex flex-wrap gap-2" data-testid="ledger-months">
          {months.map((m) => (
            <Link key={m} href={`/payroll?tab=ledger&month=${m}`} aria-current={m === target ? "page" : undefined} className={buttonClass(m === target ? "primary" : "secondary", "sm")}>
              {m}
            </Link>
          ))}
        </nav>
        <LedgerDownload key={target} month={target} months={months} />
      </div>
      <p className="text-sm text-muted" data-testid="ledger-note">
        {monthLabel(ledger.month)} · {ledger.revision}차 확정본{ledger.payOn ? ` · 지급일 ${ledger.payOn}` : ""}
        {ledger.reopened ? " · 마감이 해제되어 다시 입력 중입니다(아래는 직전 확정본)." : ""} 내려받기와 남의 명세서 열람은 기록이 남습니다.
      </p>
      <TotalTiles gross={ledger.totals.gross} deduction={ledger.totals.deduction} net={ledger.totals.net} testId="ledger-totals" />
      <Table data-testid="ledger-table">
        <THead>
          <TR>
            <TH>직원</TH>
            <TH>부서</TH>
            <TH>월 근태(확정 때)</TH>
            <TH numeric>지급</TH>
            <TH numeric>공제</TH>
            <TH numeric>실지급</TH>
            <TH aria-label="명세서" />
          </TR>
        </THead>
        <TBody>
          {ledger.rows.map((r) => (
            <TR key={r.slip.id} data-testid={`ledger-row-${r.employee.employeeNo}`}>
              <TD>
                {r.employee.name} <span className="text-muted">({r.employee.employeeNo})</span>
              </TD>
              <TD className="text-muted">{r.employee.departmentName ?? "—"}</TD>
              <TD><AttendanceLine summary={r.attendance?.summary ?? null} /></TD>
              <TD numeric>{money(r.slip.gross)}</TD>
              <TD numeric>{money(r.slip.deduction)}</TD>
              <TD numeric>{money(r.slip.net)}</TD>
              <TD>
                <a href={`/api/payroll/slips/${r.slip.id}/payslip.pdf`} target="_blank" rel="noreferrer" className={buttonClass("ghost", "sm")} data-testid={`ledger-pdf-${r.employee.employeeNo}`}>
                  명세서 PDF
                </a>
              </TD>
            </TR>
          ))}
          <TR className="bg-subtle font-semibold" data-testid="ledger-total">
            <TD>합계 ({ledger.totals.slipCount}명)</TD>
            <TD />
            <TD />
            <TD numeric>{money(ledger.totals.gross)}</TD>
            <TD numeric>{money(ledger.totals.deduction)}</TD>
            <TD numeric>{money(ledger.totals.net)}</TD>
            <TD />
          </TR>
        </TBody>
      </Table>
    </div>
  );
}

// ── 담당자(대표만) ──────────────────────────────────────────────────────────
async function SetupTab({ user }: { user: SessionUser }) {
  const candidates = await listOfficerCandidates(user);
  const holds = await listSlipHolds(user);
  if (candidates === null || holds === null) return <Forbidden />;
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-md bg-warning-soft px-3 py-2 text-sm text-ink" data-testid="payroll-setup-notice">
        <p>
          급여는 <strong>대표와 여기서 지정한 급여 담당자만</strong> 입력·조회합니다. 시스템 관리자·관리 부서장이라는 것만으로는 볼 수 없습니다. 담당자 본인의 명세는 담당자가 고칠 수 없고 대표가 입력합니다.
        </p>
        <ul className="mt-1 list-disc pl-5 text-muted">
          <li>담당자 계정의 비밀번호를 다른 사람이 재설정하면 지정이 자동으로 풀리고 대표에게 알림이 갑니다.</li>
          <li>대표가 아닌 사람이 계정을 발급하거나 비밀번호를 재설정하면, 그 계정은 대표가 아래에서 허용할 때까지 자기 급여명세서를 볼 수 없습니다(임시 비밀번호를 아는 사람이 그 계정으로 남의 명세를 보는 길을 막습니다).</li>
          <li>대표 계정의 역할·사용 여부 변경과 퇴사 처리는 대표만 합니다. 남는 위험: 시스템 관리자가 <strong>사용 중인</strong> 대표 계정의 비밀번호를 재설정해 대표로 로그인하면 볼 수 있습니다(대표가 잠겼을 때의 복구 길이라 막지 않고, 재설정하면 대표 계정들에 알림이 갑니다). DB 에 직접 접속하는 사람은 막지 못합니다.</li>
          <li>[샘플] 계정(S0001 등)은 모두 같은 시드 비밀번호를 씁니다. 실제 급여를 입력하기 전에 샘플 계정의 비밀번호를 바꾸거나 사용 중지해 주세요.</li>
          <li>실제 급여를 입력하기 전에 접속을 HTTPS 로 바꾸기를 권합니다(같은 와이파이 안에서 화면 내용이 평문으로 오갑니다).</li>
        </ul>
      </div>
      <Card data-testid="officer-card">
        <CardHeader title="급여 담당자" description="사용 중인 사무 계정 가운데 지정합니다. 지정·해제하면 그 사람에게 알림이 가고 기록이 남습니다." />
        <CardBody>
          {candidates.length === 0 ? (
            <EmptyState title="지정할 수 있는 계정이 없습니다" />
          ) : (
            <Table data-testid="officer-table">
              <THead>
                <TR>
                  <TH>이름</TH>
                  <TH>사번</TH>
                  <TH>부서</TH>
                  <TH>역할</TH>
                  <TH>급여 담당</TH>
                  <TH aria-label="작업" />
                </TR>
              </THead>
              <TBody>
                {candidates.map((c) => (
                  <TR key={c.userId} data-testid={`officer-row-${c.loginId}`}>
                    <TD>{c.name}</TD>
                    <TD className="tabular-nums">{c.loginId}</TD>
                    <TD className="text-muted">{c.departmentName ?? "—"}</TD>
                    <TD>{ROLE_LABELS[c.role] ?? c.role}</TD>
                    <TD>{c.isOfficer ? <Badge tone="success">담당자</Badge> : <span className="text-muted">—</span>}</TD>
                    <TD><OfficerToggle userId={c.userId} isOfficer={c.isOfficer} name={c.name} /></TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardBody>
      </Card>
      <Card data-testid="slip-hold-card">
        <CardHeader title="급여명세 열람 보류" description="대표가 아닌 사람이 발급했거나 비밀번호를 재설정한 계정입니다. 본인이 계정을 넘겨받아 비밀번호를 바꿨는지 확인한 뒤 허용해 주세요." />
        <CardBody>
          {holds.length === 0 ? (
            <EmptyState title="보류된 계정이 없습니다" />
          ) : (
            <Table data-testid="slip-hold-table">
              <THead>
                <TR>
                  <TH>이름</TH>
                  <TH>사번</TH>
                  <TH>계정</TH>
                  <TH aria-label="작업" />
                </TR>
              </THead>
              <TBody>
                {holds.map((h) => (
                  <TR key={h.userId} data-testid={`slip-hold-row-${h.loginId}`}>
                    <TD>{h.name ?? "—"}</TD>
                    <TD className="tabular-nums">{h.loginId}</TD>
                    <TD>{h.isActive ? "사용 중" : <span className="text-muted">사용 중지</span>}</TD>
                    <TD><SlipHoldRelease userId={h.userId} loginId={h.loginId} /></TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
