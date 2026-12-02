import type { Metadata } from "next";
import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { Card, CardBody, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Forbidden } from "@/components/ui/forbidden";
import { PageHeader } from "@/components/ui/page-header";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { LinkTabs, pickTab, type TabItem } from "@/components/ui/tabs";
import { AutoRefresh } from "@/hooks/use-auto-refresh";
import { requireOfficeUser } from "@/lib/auth";
import { can } from "@/lib/authz";
import { formatKoreanDate, now, today } from "@/lib/clock";
import { isDateString } from "@/lib/dates";
import { firstParam } from "@/modules/master/filters";
import { attendanceScopeFor, canViewTeam } from "@/modules/hr/access";
import { formatClock, shiftDate } from "@/modules/hr/calc";
import { AnomalyList, DayBoardTable, LeaveBalanceLine, LeaveTable, MonthDaysTable, MonthlySummaryTable, ParamForm, PayrollLockedNote, RawRecordsTable, SetupNeeded, SummaryTiles, WeeklyTable } from "@/modules/hr/components/hr-views";
import { LeaveRegisterForm, LeaveRequestForm, type EmployeeOption } from "@/modules/hr/components/leave-forms";
import { PunchCard } from "@/modules/hr/components/punch-card";
import { AttendanceSettingsForm, CorrectionForm, GrantDelete, GrantForm, HolidayDelete, HolidayForm, WorkTermDelete, WorkTermForm, type SettingsFormValues } from "@/modules/hr/components/setup-forms";
import { ATTENDANCE_KEY_LABELS, HR_SETUP_DOC, LEAVE_GRANT_KIND_LABELS, OVERTIME_RECOGNITION_LABELS, WEEKDAY_LABELS, formatDays } from "@/modules/hr/labels";
import {
  getDayBoard,
  getEmployeeMonth,
  getLeaveOverview,
  getMonthlySummary,
  getPunchState,
  getSettingsView,
  listAttendanceEmployees,
  listCompanyHolidays,
  listEmployeeOptions,
  listLeaveBalances,
  listLeaveGrants,
  listLeavesInScope,
  listMyLeaves,
  listPendingLeaves,
  listWorkTerms,
  type AttendanceEmployee,
  type HrClock,
} from "@/modules/hr/queries";
import { isMonthLocked } from "@/modules/hr/payroll-queries";
import type { AttendanceSettingsView } from "@/modules/hr/settings";
import { WORK_WEEKDAY_COLUMNS } from "@/db/schema";
import type { SessionUser } from "@/lib/auth-core";

export const metadata: Metadata = { title: "근태·휴가" };

const TAB_KEYS = ["my", "leave", "team", "summary", "setup"] as const;
type TabKey = (typeof TAB_KEYS)[number];
const TAB_LABELS: Record<TabKey, string> = { my: "내 근태", leave: "휴가", team: "부서 근태", summary: "월 집계표", setup: "설정" };

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const pickMonth = (value: string | undefined, fallback: string) => (value && MONTH_PATTERN.test(value) ? value : fallback);
const optionOf = (e: AttendanceEmployee): EmployeeOption => ({ id: e.id, label: `${e.name} (${e.employeeNo}${e.departmentName ? ` · ${e.departmentName}` : ""})` });

/**
 * 근태·휴가(M13). 진입은 `hr.self`(사무 전원). 탭마다 볼 수 있는 사람이 다르다:
 * 내 근태·휴가 = 전원, 부서 근태 = 부서장(자기 부서)·관리 담당·대표, 월 집계표·설정 = 관리 담당(`hr.manage`),
 * 근태 설정 저장 = 관리 부서장(`hr.settings`). 권한 없는 탭 주소로 오면 내 근태를 보여 준다.
 * **금액은 없다.** 판정·시간 집계는 저장하지 않고 조회 때 계산한 값이다(`modules/hr/calc.ts`).
 */
export default async function HrPage({ searchParams }: PageProps<"/hr">) {
  const user = await requireOfficeUser();
  if (!can(user, "hr.self")) return <Forbidden />;

  const params = await searchParams;
  const canTeam = canViewTeam(user);
  const canManage = can(user, "hr.manage");
  const allowed: TabKey[] = ["my", "leave", ...(canTeam ? (["team"] as const) : []), ...(canManage ? (["summary", "setup"] as const) : [])];
  const requested = pickTab(params.tab, TAB_KEYS, "my");
  const tab: TabKey = allowed.includes(requested) ? requested : "my";
  const tabs: TabItem[] = allowed.map((key) => ({ key, label: TAB_LABELS[key] }));
  const clock: HrClock = { today: await today(), now: await now() };
  const month = pickMonth(firstParam(params.month), clock.today.slice(0, 7));

  return (
    <>
      <AutoRefresh />
      <PageHeader title="근태·휴가" description={formatKoreanDate(clock.today)} />
      <LinkTabs tabs={tabs} current={tab} basePath="/hr" />
      {tab === "my" ? <MyTab user={user} clock={clock} month={month} /> : null}
      {tab === "leave" ? <LeaveTab user={user} clock={clock} /> : null}
      {tab === "team" ? <TeamTab user={user} clock={clock} month={month} date={firstParam(params.date)} emp={firstParam(params.emp)} hasMonth={firstParam(params.month) !== ""} /> : null}
      {tab === "summary" ? <SummaryTab user={user} clock={clock} month={month} /> : null}
      {tab === "setup" ? <SetupTab user={user} clock={clock} /> : null}
    </>
  );
}

async function MyTab({ user, clock, month }: { user: SessionUser; clock: HrClock; month: string }) {
  if (user.employeeId === null) return <EmptyState title="직원 정보가 없는 계정입니다" description="근태는 직원에게 붙습니다." />;
  const punch = await getPunchState(user.employeeId, clock);
  const data = await getEmployeeMonth(user.employeeId, month, clock);
  if (!data) return <EmptyState title="직원 정보를 찾을 수 없습니다" />;
  if (!data.hasTerm) {
    // 관리 담당 본인이 보면 "문의" 대신 등록하는 곳을 알려 준다(본인 것도 근무 형태는 등록할 수 있다)
    return can(user, "hr.manage") ? (
      <EmptyState
        title="근무 형태가 등록되지 않았습니다"
        description="근무 형태가 등록된 직원만 근태를 기록합니다. 설정 탭의 '근무 형태'에서 등록합니다."
        action={
          <Link href="/hr?tab=setup" className={buttonClass("secondary", "sm")} data-testid="hr-go-setup">
            설정 탭으로 가기
          </Link>
        }
      />
    ) : (
      <EmptyState title="근무 형태가 등록되지 않았습니다" description="근무 형태가 등록된 직원만 근태를 기록합니다. 관리 담당에게 문의해 주세요." />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {punch.eligible ? (
        <div className="max-w-md">
          <PunchCard state={punch} />
        </div>
      ) : null}
      <ParamForm tab="my" name="month" type="month" value={month} label="달" />
      {(await isMonthLocked(month)) ? <PayrollLockedNote month={month} /> : null}
      {data.days && data.summary ? (
        <>
          <SummaryTiles summary={data.summary} />
          <MonthDaysTable days={data.days} />
        </>
      ) : (
        <>
          <SetupNeeded missing={data.missingSettings} canEdit={can(user, "hr.settings")} />
          <RawRecordsTable records={data.records} />
        </>
      )}
    </div>
  );
}

async function LeaveTab({ user, clock }: { user: SessionUser; clock: HrClock }) {
  const scope = attendanceScopeFor(user);
  const wide = scope.kind === "all" || scope.kind === "department";
  const overview = user.employeeId !== null ? await getLeaveOverview(user.employeeId, clock.today) : null;
  const mine = await listMyLeaves(user);
  const pending = await listPendingLeaves(user);
  const targets = wide ? (await listAttendanceEmployees(scope, { activeFrom: clock.today })).filter((e) => e.id !== user.employeeId) : [];
  // 승인 대기 건은 위의 "승인을 기다리는 휴가"에 한 번만 보인다(같은 건의 승인·반려 버튼이 두 번 나오지 않게)
  const pendingIds = new Set(pending.map((l) => l.id));
  const scoped = wide
    ? (await listLeavesInScope(scope, user, { from: shiftDate(clock.today, -31), to: shiftDate(clock.today, 92) })).filter((l) => l.employeeId !== user.employeeId && !pendingIds.has(l.id))
    : [];
  return (
    <div className="flex flex-col gap-4">
      {pending.length > 0 ? (
        <Card data-testid="leave-pending-card">
          <CardHeader title="승인을 기다리는 휴가" description="본인의 휴가는 스스로 승인할 수 없습니다." />
          <CardBody>
            <LeaveTable leaves={pending} showEmployee testId="leave-pending-table" />
          </CardBody>
        </Card>
      ) : null}
      {user.employeeId !== null ? (
        <Card>
          <CardHeader title="내 휴가" />
          <CardBody className="flex flex-col gap-4">
            {overview ? <LeaveBalanceLine overview={overview} /> : null}
            <LeaveRequestForm today={clock.today} />
            <LeaveTable leaves={mine} showEmployee={false} testId="leave-my-table" />
          </CardBody>
        </Card>
      ) : null}
      {wide ? (
        <Card data-testid="leave-team-card">
          <CardHeader title={scope.kind === "all" ? "직원 휴가" : "우리 부서 휴가"} description="직원 대신 휴가를 등록하면 바로 승인 상태가 됩니다. 계정이 없는 현장 직원의 휴가는 여기서 넣습니다." />
          <CardBody className="flex flex-col gap-4">
            {targets.length > 0 ? <LeaveRegisterForm today={clock.today} employees={targets.map(optionOf)} /> : <p className="text-sm text-muted">근무 형태가 등록된 직원이 없습니다.</p>}
            <LeaveTable leaves={scoped} showEmployee testId="leave-team-table" />
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}

async function TeamTab({ user, clock, month, date, emp, hasMonth }: { user: SessionUser; clock: HrClock; month: string; date: string | undefined; emp: string | undefined; hasMonth: boolean }) {
  const scope = attendanceScopeFor(user);
  const canFix = can(user, "hr.manage");
  const day = date && isDateString(date) && date <= clock.today ? date : clock.today;
  const board = await getDayBoard(scope, day, clock, { includeNote: canFix });
  const everyone = await listAttendanceEmployees(scope);
  const selected = emp ? everyone.find((e) => String(e.id) === emp) : undefined;
  const detailMonth = hasMonth ? month : day.slice(0, 7);
  const detail = selected ? await getEmployeeMonth(selected.id, detailMonth, clock, { includeNote: canFix }) : null;
  return (
    <div className="flex flex-col gap-4">
      <ParamForm tab="team" name="date" type="date" value={day} label="날짜" />
      {(await isMonthLocked(day.slice(0, 7))) ? <PayrollLockedNote month={day.slice(0, 7)} /> : null}
      {board.missingSettings.length > 0 ? <SetupNeeded missing={board.missingSettings} canEdit={can(user, "hr.settings")} /> : null}
      <DayBoardTable rows={board.rows} date={day} canFix={canFix} />
      {selected && detail ? (
        <Card data-testid="hr-employee-detail">
          <CardHeader title={`${selected.name} · ${detailMonth}`} description={selected.departmentName ?? undefined} />
          <CardBody className="flex flex-col gap-4">
            <ParamForm tab="team" name="month" type="month" value={detailMonth} label="달" extra={{ emp: String(selected.id), date: day }} />
            {detail.days && detail.summary ? (
              <>
                <SummaryTiles summary={detail.summary} />
                <MonthDaysTable days={detail.days} />
              </>
            ) : (
              <RawRecordsTable records={detail.records} />
            )}
          </CardBody>
        </Card>
      ) : null}
      {canFix ? (
        <Card data-testid="hr-correction-card">
          <CardHeader title="근태 정정" description="빠진 출근·퇴근을 넣거나 잘못 찍힌 시각을 고칩니다. 사유가 감사 기록에 남습니다. 본인의 기록은 스스로 정정할 수 없습니다." />
          <CardBody>
            <CorrectionForm employees={everyone.filter((e) => e.id !== user.employeeId || user.role === "ceo").map(optionOf)} date={day} />
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}

async function SummaryTab({ user, clock, month }: { user: SessionUser; clock: HrClock; month: string }) {
  const summary = await getMonthlySummary(month, clock);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted" data-testid="hr-summary-note">
        세무사·노무사에게 넘기는 자료입니다. 직원별 근로일수와 시간(분, 시간:분)·휴가·결근만 담고 금액은 없습니다. 급여 계산은 이 표를 받아 밖에서 합니다.
      </p>
      {summary.rows ? (
        <ul className="list-disc pl-5 text-sm text-muted" data-testid="hr-summary-caveats">
          <li>
            <strong className="text-ink">부족 시간</strong>은 소정근로에서 실근로와 유급휴가분을 뺀 값입니다. <strong className="text-ink">무급휴가로 쉰 시간이 들어 있으므로</strong> 무급휴가(일)과 겹쳐 공제하지 않도록 합니다.
          </li>
          {summary.total && summary.total.missingOutCount > 0 ? (
            <li data-testid="hr-summary-missing-out-note">
              <strong className="text-danger">퇴근 누락 {summary.total.missingOutCount}건</strong>은 근로 시간·근로일수·부족 시간에 들어 있지 않습니다(0 분). 넘기기 전에 부서 근태에서 정정해 주세요.
            </li>
          ) : null}
          <li>휴가일에 근무한 날은 휴가 일수와 근로 시간이 함께 집계됩니다(아래 &quot;확인할 기록&quot;의 휴가일 근무).</li>
        </ul>
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <ParamForm tab="summary" name="month" type="month" value={month} label="달" />
        {summary.rows ? (
          <div className="flex flex-wrap gap-2">
            <a href={`/api/hr/summary?month=${month}`} className={buttonClass("secondary", "sm")} data-testid="hr-summary-download" download>
              월 근태 집계표 내려받기(CSV)
            </a>
            <a href={`/api/hr/summary?month=${month}&table=weekly`} className={buttonClass("secondary", "sm")} data-testid="hr-weekly-download" download>
              주별 근로시간 표 내려받기(CSV)
            </a>
          </div>
        ) : null}
      </div>
      {(await isMonthLocked(month)) ? <PayrollLockedNote month={month} /> : null}
      {summary.rows ? (
        <>
          <MonthlySummaryTable summary={summary} />
          <Card>
            <CardHeader title="확인할 기록" description="퇴근 누락·결근·최대 근무 시간 초과·자정을 넘긴 근무·휴가일 근무. 넘기기 전에 정정할 것이 있는지 봅니다." />
            <CardBody>
              <AnomalyList summary={summary} />
            </CardBody>
          </Card>
          <Card data-testid="hr-weekly-card">
            <CardHeader title="주별 근로시간 표" description="시급제 직원의 주휴 판단 자료입니다. 주(월~일)는 주휴일이 속한 달에 실리고, 달을 넘는 주는 앞 달의 날까지 함께 셉니다. 금액·수당은 계산하지 않습니다 — 근로일수·실근로와 소정근로일 개근 여부만 보여 줍니다." />
            <CardBody>
              <WeeklyTable summary={summary} />
            </CardBody>
          </Card>
        </>
      ) : (
        <SetupNeeded missing={summary.missingSettings} canEdit={can(user, "hr.settings")} />
      )}
    </div>
  );
}

const minuteText = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));
const clockText = (value: number | null | undefined) => (value === null || value === undefined ? "" : formatClock(value));

function settingsValues(view: AttendanceSettingsView): SettingsFormValues {
  const { raw, legal } = view;
  return {
    startOn: raw.startOn ?? "",
    dailyMinutes: minuteText(raw.dailyStatutoryMin),
    dailySource: legal.dailyStatutory?.source ?? "",
    dailyBaseYear: minuteText(legal.dailyStatutory?.baseYear),
    weeklyMinutes: minuteText(raw.weeklyStatutoryMin),
    weeklySource: legal.weeklyStatutory?.source ?? "",
    weeklyBaseYear: minuteText(legal.weeklyStatutory?.baseYear),
    nightStart: clockText(raw.nightStartMin),
    nightEnd: clockText(raw.nightEndMin),
    nightSource: legal.nightWindow?.source ?? "",
    nightBaseYear: minuteText(legal.nightWindow?.baseYear),
    overtimeRecognition: raw.overtimeRecognition ?? "",
    overtimeUnit: minuteText(raw.overtimeUnitMin),
    lateGrace: minuteText(raw.lateGraceMin),
    maxShiftHours: minuteText(raw.maxShiftHours),
  };
}

function SettingsReadOnly({ view }: { view: AttendanceSettingsView }) {
  const v = settingsValues(view);
  const legalText = (value: string, unit: string, source: string, year: string) => (value ? `${value}${unit} (출처: ${source} · 기준연도 ${year})` : "미입력");
  const rows: [string, string][] = [
    [ATTENDANCE_KEY_LABELS.dailyStatutory, legalText(v.dailyMinutes, "분", v.dailySource, v.dailyBaseYear)],
    [ATTENDANCE_KEY_LABELS.weeklyStatutory, legalText(v.weeklyMinutes, "분", v.weeklySource, v.weeklyBaseYear)],
    [ATTENDANCE_KEY_LABELS.nightWindow, v.nightStart ? legalText(`${v.nightStart} ~ ${v.nightEnd}`, "", v.nightSource, v.nightBaseYear) : "미입력"],
    [ATTENDANCE_KEY_LABELS.startOn, v.startOn || "미입력"],
    [ATTENDANCE_KEY_LABELS.overtimeRecognition, view.raw.overtimeRecognition ? OVERTIME_RECOGNITION_LABELS[view.raw.overtimeRecognition] : "미입력"],
    [ATTENDANCE_KEY_LABELS.overtimeUnit, v.overtimeUnit ? `${v.overtimeUnit}분` : "미입력"],
    [ATTENDANCE_KEY_LABELS.lateGrace, v.lateGrace ? `${v.lateGrace}분` : "미입력"],
    [ATTENDANCE_KEY_LABELS.maxShiftHours, v.maxShiftHours ? `${v.maxShiftHours}시간` : "미입력"],
  ];
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2" data-testid="hr-settings-readonly">
      {rows.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-xs text-muted">{label}</dt>
          <dd className="break-words text-sm text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

async function SetupTab({ user, clock }: { user: SessionUser; clock: HrClock }) {
  const view = await getSettingsView();
  const terms = await listWorkTerms();
  const holidays = await listCompanyHolidays();
  const grants = await listLeaveGrants();
  const balances = await listLeaveBalances(clock.today);
  const employees = (await listEmployeeOptions({ kind: "all" })).map(optionOf);
  const grantTargets = employees.filter((e) => e.id !== user.employeeId);
  const canSettings = can(user, "hr.settings");
  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-ink" data-testid="hr-setup-notice">
        법정 근거가 있는 값(법정 근로시간, 야간 시간대)은 이 프로그램에 들어 있지 않습니다. <strong>노무사 확인 뒤 입력</strong>하고 출처와 기준연도를 함께 적어 주세요. 조사해 둔 참고값(검증되지 않음)은{" "}
        <code className="rounded bg-surface px-1">{HR_SETUP_DOC}</code>에 있습니다.
      </p>
      <div className="rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink" data-testid="hr-setup-steps">
        <p className="font-medium">처음 쓸 때의 순서</p>
        <ol className="mt-1 list-decimal pl-5 text-muted">
          <li>근태 설정 — 여덟 항목을 모두 채웁니다(관리 부서장). 하나라도 비면 판정·시간 집계가 나오지 않습니다.</li>
          <li>근무 형태 — 근태를 기록할 직원마다 등록합니다. 등록된 직원에게만 출근·퇴근 버튼이 나옵니다.</li>
          <li>회사 휴일 — 공휴일을 포함해 쉬는 날을 직접 등록합니다(자동으로 들어오지 않습니다).</li>
          <li>연차 부여 — 직원별 일수를 넣습니다(자동으로 생기지 않습니다).</li>
          <li>그 뒤 출퇴근 기록을 시작하고, 달이 끝나면 월 집계표에서 확인할 기록을 정정한 뒤 내려받습니다.</li>
        </ol>
      </div>

      <Card data-testid="hr-settings-card">
        <CardHeader title="근태 설정" description={canSettings ? "칸을 비우고 저장하면 그 설정을 지웁니다. 하나라도 비어 있으면 판정과 시간 집계를 계산하지 않습니다." : "관리 부서장만 바꿀 수 있습니다."} />
        <CardBody className="flex flex-col gap-4">
          {view.missingLabels.length > 0 ? (
            <p className="text-sm font-medium text-danger" data-testid="hr-settings-missing">입력하지 않은 설정: {view.missingLabels.join(", ")}</p>
          ) : null}
          {canSettings ? <AttendanceSettingsForm values={settingsValues(view)} /> : <SettingsReadOnly view={view} />}
        </CardBody>
      </Card>

      <Card data-testid="hr-terms-card">
        <CardHeader title="근무 형태" description="근무 형태가 등록된 직원만 근태 대상입니다. 근무 형태가 바뀌면 새 적용 시작일로 하나 더 등록합니다(같은 시작일로 저장하면 고쳐집니다)." />
        <CardBody className="flex flex-col gap-4">
          <WorkTermForm employees={employees} today={clock.today} />
          {terms.length === 0 ? (
            <EmptyState title="등록된 근무 형태가 없습니다" />
          ) : (
            <Table data-testid="hr-terms-table">
              <THead>
                <TR>
                  <TH>직원</TH>
                  <TH>적용 시작일</TH>
                  <TH>근무 요일</TH>
                  <TH>주휴일</TH>
                  <TH>근무 시간</TH>
                  <TH>휴게</TH>
                  <TH>메모</TH>
                  <TH aria-label="작업" />
                </TR>
              </THead>
              <TBody>
                {terms.map((t) => (
                  <TR key={t.id}>
                    <TD>
                      {t.employeeName} <span className="text-muted">({t.employeeNo})</span>
                    </TD>
                    <TD className="tabular-nums">{t.effectiveFrom}</TD>
                    <TD>{WORK_WEEKDAY_COLUMNS.map((column, weekday) => (t[column] ? WEEKDAY_LABELS[weekday] : "")).join("")}</TD>
                    <TD>{WEEKDAY_LABELS[t.weeklyRestWeekday]}</TD>
                    <TD className="tabular-nums">
                      {formatClock(t.startMin)} ~ {formatClock(t.endMin)}
                    </TD>
                    <TD className="tabular-nums">{t.breakStartMin !== null && t.breakEndMin !== null ? `${formatClock(t.breakStartMin)} ~ ${formatClock(t.breakEndMin)}` : "—"}</TD>
                    <TD className="text-muted">{t.note ?? ""}</TD>
                    <TD>
                      <WorkTermDelete id={t.id} summary={`${t.employeeName} · ${t.effectiveFrom}`} />
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card data-testid="hr-holidays-card">
        <CardHeader title="회사 휴일" description="회사가 쉬기로 정한 날입니다(공휴일을 포함해 직접 등록합니다). 유급 휴일의 근무는 휴일 근로로 셉니다." />
        <CardBody className="flex flex-col gap-4">
          <HolidayForm />
          {holidays.length === 0 ? (
            <EmptyState title="등록된 회사 휴일이 없습니다" />
          ) : (
            <Table data-testid="hr-holidays-table">
              <THead>
                <TR>
                  <TH>날짜</TH>
                  <TH>이름</TH>
                  <TH>유급·무급</TH>
                  <TH aria-label="작업" />
                </TR>
              </THead>
              <TBody>
                {holidays.map((h) => (
                  <TR key={h.id}>
                    <TD className="tabular-nums">{h.holidayOn}</TD>
                    <TD>{h.name}</TD>
                    <TD>{h.isPaid ? "유급" : "무급"}</TD>
                    <TD>
                      <HolidayDelete id={h.id} summary={`${h.holidayOn} · ${h.name}`} />
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card data-testid="hr-grants-card">
        <CardHeader title="연차 부여" description="연차는 자동으로 생기지 않습니다. 회사 기준에 따라 계산한 일수를 직접 넣습니다. 본인의 연차는 스스로 부여할 수 없습니다." />
        <CardBody className="flex flex-col gap-4">
          <GrantForm employees={grantTargets} today={clock.today} />
          {balances.length > 0 ? (
            <Table data-testid="hr-balances-table">
              <THead>
                <TR>
                  <TH>직원</TH>
                  <TH numeric>잔여(일)</TH>
                  <TH numeric>부여(일)</TH>
                  <TH numeric>사용(일)</TH>
                  <TH numeric>승인 대기(일)</TH>
                  <TH numeric>부여 초과(일)</TH>
                </TR>
              </THead>
              <TBody>
                {balances.map(({ employee, overview }) => (
                  <TR key={employee.id}>
                    <TD>
                      {employee.name} <span className="text-muted">({employee.employeeNo})</span>
                    </TD>
                    <TD numeric>{formatDays(overview.balance.remaining)}</TD>
                    <TD numeric>{formatDays(overview.balance.granted)}</TD>
                    <TD numeric>{formatDays(overview.balance.used)}</TD>
                    <TD numeric>{formatDays(overview.pendingDays)}</TD>
                    <TD numeric>{formatDays(overview.balance.overuse)}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          ) : null}
          {grants.length === 0 ? (
            <EmptyState title="부여 기록이 없습니다" />
          ) : (
            <Table data-testid="hr-grants-table">
              <THead>
                <TR>
                  <TH>직원</TH>
                  <TH>구분</TH>
                  <TH numeric>일수</TH>
                  <TH>부여일</TH>
                  <TH>만료일</TH>
                  <TH>메모</TH>
                  <TH aria-label="작업" />
                </TR>
              </THead>
              <TBody>
                {grants.map((g) => (
                  <TR key={g.id}>
                    <TD>
                      {g.employeeName} <span className="text-muted">({g.employeeNo})</span>
                    </TD>
                    <TD>{LEAVE_GRANT_KIND_LABELS[g.kind]}</TD>
                    <TD numeric>{formatDays(g.days)}</TD>
                    <TD className="tabular-nums">{g.grantedOn}</TD>
                    <TD className="tabular-nums">{g.expiresOn ?? "—"}</TD>
                    <TD className="text-muted">{g.note ?? ""}</TD>
                    <TD>{g.employeeId !== user.employeeId || user.role === "ceo" ? <GrantDelete id={g.id} summary={`${g.employeeName} · ${formatDays(g.days)}일`} /> : null}</TD>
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
