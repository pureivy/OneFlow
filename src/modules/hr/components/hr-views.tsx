import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { formatClock, formatHourMinute, weekdayOf, type PeriodSummary } from "../calc";
import {
  ATTENDANCE_SOURCE_LABELS,
  DAY_STATUS_TONES,
  HR_SETUP_DOC,
  LEAVE_STATUS_LABELS,
  LEAVE_STATUS_TONES,
  LEAVE_TYPE_LABELS,
  LEAVE_UNIT_LABELS,
  WEEKDAY_LABELS,
  dayStatusText,
  formatDays,
} from "../labels";
import { ANOMALY_LABELS, type DayBoardRow, type DayView, type LeaveOverview, type LeaveView, type MonthlySummary, type RecordView } from "../queries";
import { LeaveCancelButton, LeaveDecideButtons } from "./leave-forms";
import { AttendanceDelete } from "./setup-forms";

/** 근태·휴가 화면의 표(서버 컴포넌트). 금액은 어디에도 없다. */

export function SetupNeeded({ missing, canEdit }: { missing: string[]; canEdit: boolean }) {
  return (
    <div className="rounded-md bg-warning-soft px-3 py-2 text-sm text-ink" data-testid="hr-setup-needed">
      <p className="font-medium">설정 필요: {missing.join(", ")}</p>
      <p className="mt-0.5 text-muted">
        근태 설정이 빠져 있어 판정과 시간 집계를 계산하지 않았습니다(0 으로 채우지 않습니다). 출퇴근 기록은 그대로 쌓입니다.{" "}
        {canEdit ? (
          <Link href="/hr?tab=setup" className="text-primary underline underline-offset-2">근태 설정에서 입력</Link>
        ) : (
          "관리 부서장이 근태 설정을 입력해야 합니다."
        )}{" "}
        ({HR_SETUP_DOC} 참고)
      </p>
    </div>
  );
}

/** 주소로 값을 바꾸는 GET 폼(달·날짜) */
export function ParamForm({ tab, name, type, value, label, extra }: { tab: string; name: string; type: "month" | "date"; value: string; label: string; extra?: Record<string, string> }) {
  return (
    <form method="get" action="/hr" className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="tab" value={tab} />
      {Object.entries(extra ?? {}).map(([key, v]) => (
        <input key={key} type="hidden" name={key} value={v} />
      ))}
      <label className="flex flex-col gap-1 text-sm font-medium text-ink">
        {label}
        <Input type={type} name={name} defaultValue={value} className="w-44" />
      </label>
      <button type="submit" className={buttonClass("secondary", "md")}>보기</button>
    </form>
  );
}

const dateLabel = (date: string) => `${date.slice(5)} (${WEEKDAY_LABELS[weekdayOf(date)]})`;
const clock = (min: number | null | undefined) => (min === null || min === undefined ? "—" : formatClock(min));
const hm = (min: number) => (min === 0 ? "—" : formatHourMinute(min));

function sourceNote(record: RecordView | null): string {
  if (!record) return "";
  const parts: string[] = [];
  if (record.inSource === "manual" || record.outSource === "manual") parts.push(ATTENDANCE_SOURCE_LABELS.manual);
  if (record.note) parts.push(record.note);
  return parts.join(" · ");
}

export function SummaryTiles({ summary }: { summary: PeriodSummary }) {
  const tiles: [string, string, string][] = [
    ["근로일수", `${summary.workDays}일`, "sum-work-days"],
    ["실근로", formatHourMinute(summary.worked), "sum-worked"],
    ["연장", formatHourMinute(summary.overtime), "sum-overtime"],
    ["야간", formatHourMinute(summary.night), "sum-night"],
    ["휴일 근로", formatHourMinute(summary.holiday + summary.holidayOver), "sum-holiday"],
    ["유급휴가", `${formatDays(summary.paidLeaveDays)}일`, "sum-paid-leave"],
    ["결근", `${summary.absentDays}일`, "sum-absent"],
    ["지각·조퇴", `${summary.lateCount}·${summary.earlyCount}회`, "sum-late-early"],
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="hr-summary-tiles">
      {tiles.map(([label, value, testId]) => (
        <div key={label} className="min-w-0 rounded-md border border-line bg-surface px-3 py-2">
          <dt className="text-xs text-muted">{label}</dt>
          <dd className="text-lg font-semibold tabular-nums text-ink" data-testid={testId}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 한 달의 날짜별 판정. 기록 대상이 아닌 날(휴무·예정 등)은 흐리게 보인다. */
export function MonthDaysTable({ days }: { days: DayView[] }) {
  return (
    <Table data-testid="hr-month-table">
      <THead>
        <TR>
          <TH>날짜</TH>
          <TH>판정</TH>
          <TH>출근</TH>
          <TH>퇴근</TH>
          <TH numeric>실근로</TH>
          <TH numeric>연장</TH>
          <TH numeric>야간</TH>
          <TH>비고</TH>
        </TR>
      </THead>
      <TBody>
        {days.map((d) => (
          <TR key={d.date} data-testid={`hr-day-${d.date}`} data-status={d.status}>
            <TD className="tabular-nums">{dateLabel(d.date)}</TD>
            <TD>
              <Badge tone={DAY_STATUS_TONES[d.status]}>{dayStatusText(d)}</Badge>
            </TD>
            <TD className="tabular-nums">{clock(d.record?.inMin)}</TD>
            <TD className="tabular-nums">{clock(d.record?.outMin)}</TD>
            <TD numeric>{hm(d.minutes.worked)}</TD>
            <TD numeric>{hm(d.minutes.overtimeDaily + d.minutes.overtimeWeekly)}</TD>
            <TD numeric>{hm(d.minutes.night)}</TD>
            <TD className="text-muted">{sourceNote(d.record)}</TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

/** 설정이 없을 때: 판정 없이 찍힌 기록만 */
export function RawRecordsTable({ records }: { records: RecordView[] }) {
  if (records.length === 0) return <EmptyState title="이 달의 출퇴근 기록이 없습니다" />;
  return (
    <Table data-testid="hr-raw-table">
      <THead>
        <TR>
          <TH>날짜</TH>
          <TH>출근</TH>
          <TH>퇴근</TH>
          <TH>비고</TH>
        </TR>
      </THead>
      <TBody>
        {records.map((r) => (
          <TR key={r.id}>
            <TD className="tabular-nums">{dateLabel(r.workDate)}</TD>
            <TD className="tabular-nums">{clock(r.inMin)}</TD>
            <TD className="tabular-nums">{clock(r.outMin)}</TD>
            <TD className="text-muted">{sourceNote(r)}</TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

/** 날짜별 부서 근태. 휴가는 유형·사유 없이 "휴가"로만 보인다. */
export function DayBoardTable({ rows, date, canFix }: { rows: DayBoardRow[]; date: string; canFix: boolean }) {
  if (rows.length === 0) return <EmptyState title="근태 대상 직원이 없습니다" description="근무 형태가 등록된 직원만 근태 대상입니다." />;
  return (
    <Table data-testid="hr-team-table">
      <THead>
        <TR>
          <TH>직원</TH>
          <TH>부서</TH>
          <TH>판정</TH>
          <TH>출근</TH>
          <TH>퇴근</TH>
          <TH numeric>실근로</TH>
          <TH>비고</TH>
          <TH aria-label="작업" />
        </TR>
      </THead>
      <TBody>
        {rows.map(({ employee, day, record }) => (
          <TR key={employee.id} data-testid={`hr-team-${employee.employeeNo}`} data-status={day?.status ?? "unknown"}>
            <TD>
              <Link href={`/hr?tab=team&date=${date}&emp=${employee.id}`} className="text-primary underline underline-offset-2">
                {employee.name}
              </Link>
            </TD>
            <TD className="text-muted">{employee.departmentName ?? "—"}</TD>
            <TD>{day ? <Badge tone={DAY_STATUS_TONES[day.status]}>{dayStatusText(day)}</Badge> : <span className="text-muted">설정 필요</span>}</TD>
            <TD className="tabular-nums">{clock(record?.inMin)}</TD>
            <TD className="tabular-nums">{clock(record?.outMin)}</TD>
            <TD numeric>{day ? hm(day.minutes.worked) : "—"}</TD>
            <TD className="text-muted">{sourceNote(record)}</TD>
            <TD>{canFix && record ? <AttendanceDelete id={record.id} summary={`${employee.name} · ${record.workDate}`} /> : null}</TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

function Minutes({ value }: { value: number }) {
  return (
    <>
      <span className="block">{formatHourMinute(value)}</span>
      <span className="block text-xs text-muted">{value}분</span>
    </>
  );
}

function SummaryCells({ s }: { s: PeriodSummary }) {
  return (
    <>
      <TD numeric>{s.workDays}</TD>
      <TD numeric><Minutes value={s.regular} /></TD>
      <TD numeric><Minutes value={s.withinLegal} /></TD>
      <TD numeric><Minutes value={s.overtime} /></TD>
      <TD numeric><Minutes value={s.night} /></TD>
      <TD numeric><Minutes value={s.holiday} /></TD>
      <TD numeric><Minutes value={s.holidayOver} /></TD>
      <TD numeric>{formatDays(s.paidLeaveDays)}</TD>
      <TD numeric>{formatDays(s.unpaidLeaveDays)}</TD>
      <TD numeric>{s.absentDays}</TD>
      <TD numeric>{s.lateCount}회 · {s.lateMinutes}분</TD>
      <TD numeric>{s.earlyCount}회 · {s.earlyMinutes}분</TD>
      <TD numeric><Minutes value={s.shortfall} /></TD>
    </>
  );
}

/** 월 근태 집계표. 시간은 "시간:분"과 "분"을 함께 보여 준다. */
export function MonthlySummaryTable({ summary }: { summary: MonthlySummary }) {
  if (!summary.rows || !summary.total) return null;
  if (summary.rows.length === 0) return <EmptyState title="근태 대상 직원이 없습니다" description="설정 탭에서 직원의 근무 형태를 먼저 등록합니다." />;
  return (
    <Table data-testid="hr-summary-table">
      <THead>
        <TR>
          <TH>직원</TH>
          <TH>부서</TH>
          <TH numeric>근로일수</TH>
          <TH numeric>정규</TH>
          <TH numeric>법내 연장</TH>
          <TH numeric>연장</TH>
          <TH numeric>야간</TH>
          <TH numeric>휴일</TH>
          <TH numeric>휴일초과</TH>
          <TH numeric>유급휴가(일)</TH>
          <TH numeric>무급휴가(일)</TH>
          <TH numeric>결근(일)</TH>
          <TH numeric>지각</TH>
          <TH numeric>조퇴</TH>
          <TH numeric>부족 시간</TH>
        </TR>
      </THead>
      <TBody>
        {summary.rows.map(({ employee, summary: s }) => (
          <TR key={employee.id} data-testid={`hr-summary-${employee.employeeNo}`}>
            <TD>
              <Link href={`/hr?tab=team&emp=${employee.id}&month=${summary.month}`} className="text-primary underline underline-offset-2">{employee.name}</Link>
            </TD>
            <TD className="text-muted">{employee.departmentName ?? "—"}</TD>
            <SummaryCells s={s} />
          </TR>
        ))}
        <TR className="bg-subtle font-semibold" data-testid="hr-summary-total">
          <TD>합계</TD>
          <TD />
          <SummaryCells s={summary.total} />
        </TR>
      </TBody>
    </Table>
  );
}

/** 급여가 확정되어 근태가 잠긴 달의 표시 */
export function PayrollLockedNote({ month }: { month: string }) {
  return (
    <p className="rounded-md bg-warning-soft px-3 py-2 text-sm text-ink" data-testid="hr-payroll-locked">
      <strong>급여 확정됨(잠김)</strong> — {Number(month.slice(5, 7))}월은 급여가 확정되어 근태(출퇴근 정정·휴가·연차 부여·회사 휴일·근무 형태)를 고칠 수 없습니다. 고쳐야 하면 대표에게 마감 해제를 요청하세요.
    </p>
  );
}

/**
 * 주별 근로시간 표(시급제 직원의 주휴 판단 자료). 주는 월~일이고 **주휴일이 속한 달**에 실린다(달을 넘는 주는 앞 달의 날까지 함께 센다).
 * 금액·수당은 없다 — 주별 근로일수·실근로와 "소정근로일 개근" 여부만 보여 준다. 주휴수당을 줄지와 금액은 밖에서 정한다.
 */
export function WeeklyTable({ summary }: { summary: MonthlySummary }) {
  const rows = (summary.weekly ?? []).filter((r) => r.weeks.length > 0);
  if (rows.length === 0) return <p className="text-sm text-muted">표시할 주가 없습니다.</p>;
  return (
    <Table data-testid="hr-weekly-table">
      <THead>
        <TR>
          <TH>직원</TH>
          <TH>주(월~일)</TH>
          <TH>주휴일</TH>
          <TH numeric>소정근로일</TH>
          <TH numeric>근로일수</TH>
          <TH numeric>실근로</TH>
          <TH numeric>결근</TH>
          <TH numeric>무급휴가</TH>
          <TH numeric>퇴근 누락</TH>
          <TH>소정근로일 개근</TH>
        </TR>
      </THead>
      <TBody>
        {rows.flatMap((r) =>
          r.weeks.map((w, index) => (
            <TR key={`${r.employee.id}-${w.weekStart}`} data-testid={`hr-weekly-${r.employee.employeeNo}-${w.weekStart}`}>
              <TD>{index === 0 ? <>{r.employee.name} <span className="text-muted">({r.employee.employeeNo})</span></> : null}</TD>
              <TD className="tabular-nums">{w.weekStart.slice(5)} ~ {w.weekEnd.slice(5)}</TD>
              <TD className="tabular-nums">{w.restDate.slice(5)}</TD>
              <TD numeric>{w.scheduledDays}</TD>
              <TD numeric>{w.workDays}</TD>
              <TD numeric>{formatHourMinute(w.worked)}</TD>
              <TD numeric>{w.absentDays}</TD>
              <TD numeric>{formatDays(w.unpaidLeaveDays)}</TD>
              <TD numeric>{w.missingOutCount}</TD>
              <TD>{w.perfect === null ? <span className="text-muted">판정 보류</span> : w.perfect ? "개근" : <span className="text-danger">개근 아님</span>}</TD>
            </TR>
          )),
        )}
      </TBody>
    </Table>
  );
}

export function AnomalyList({ summary }: { summary: MonthlySummary }) {
  return (
    <div data-testid="hr-anomalies">
      <p className="text-sm text-muted">
        정정된 기록 <strong className="tabular-nums text-ink" data-testid="hr-corrected-count">{summary.correctedCount}</strong>건
        {summary.maxShiftHours !== null ? ` · 최대 근무 시간 기준 ${summary.maxShiftHours}시간` : ""}
      </p>
      {summary.anomalies.length === 0 ? (
        <p className="mt-2 text-sm text-muted">확인할 이상 기록이 없습니다.</p>
      ) : (
        <ul className="mt-2 flex flex-col divide-y divide-line rounded-md border border-line">
          {summary.anomalies.map((a) => (
            <li key={`${a.employeeId}-${a.date}-${a.kind}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
              <span className="min-w-0 text-ink">
                <span className="tabular-nums">{a.date}</span> · {a.employeeName}
              </span>
              <span className="flex items-center gap-2">
                <Badge tone={a.kind === "cross_midnight" || a.kind === "worked_on_leave" ? "neutral" : "danger"}>{a.kind === "over_max_shift" && summary.maxShiftHours !== null ? `${summary.maxShiftHours}시간 초과 근무` : ANOMALY_LABELS[a.kind]}</Badge>
                <Link href={`/hr?tab=team&date=${a.date}`} className="text-primary underline underline-offset-2">그 날 보기</Link>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function leaveSummaryText(l: Pick<LeaveView, "employeeName" | "leaveType" | "unit" | "startOn" | "endOn" | "days">): string {
  const period = l.startOn === l.endOn ? l.startOn : `${l.startOn} ~ ${l.endOn}`;
  return `${l.employeeName} · ${LEAVE_TYPE_LABELS[l.leaveType]}(${LEAVE_UNIT_LABELS[l.unit]}) · ${period} · ${formatDays(l.days)}일`;
}

/** 휴가 목록. 사유는 볼 수 있는 사람에게만 내려온다(그 밖에는 "비공개"). */
export function LeaveTable({ leaves, showEmployee, testId }: { leaves: LeaveView[]; showEmployee: boolean; testId: string }) {
  if (leaves.length === 0) return <EmptyState title="휴가 기록이 없습니다" />;
  return (
    <Table data-testid={testId}>
      <THead>
        <TR>
          {showEmployee ? <TH>직원</TH> : null}
          <TH>유형</TH>
          <TH>기간</TH>
          <TH numeric>일수</TH>
          <TH>상태</TH>
          <TH>사유</TH>
          <TH aria-label="작업" />
        </TR>
      </THead>
      <TBody>
        {leaves.map((l) => (
          <TR key={l.id} data-testid={`leave-row-${l.id}`} data-status={l.status}>
            {showEmployee ? <TD>{l.employeeName}</TD> : null}
            <TD>
              {LEAVE_TYPE_LABELS[l.leaveType]} · {LEAVE_UNIT_LABELS[l.unit]}
            </TD>
            <TD className="tabular-nums">{l.startOn === l.endOn ? l.startOn : `${l.startOn} ~ ${l.endOn}`}</TD>
            <TD numeric>{formatDays(l.days)}</TD>
            <TD>
              <Badge tone={LEAVE_STATUS_TONES[l.status]}>{l.registered && l.status === "approved" ? "등록" : LEAVE_STATUS_LABELS[l.status]}</Badge>
            </TD>
            <TD className="min-w-40 whitespace-normal text-muted">
              {l.reasonVisible ? (
                <>
                  {l.reason ?? "—"}
                  {l.decideNote ? <span className="block text-danger">반려 사유: {l.decideNote}</span> : null}
                </>
              ) : (
                "비공개"
              )}
            </TD>
            <TD>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {l.canDecide ? <LeaveDecideButtons id={l.id} summary={leaveSummaryText(l)} /> : null}
                {l.canCancel ? <LeaveCancelButton id={l.id} summary={leaveSummaryText(l)} /> : null}
              </div>
            </TD>
          </TR>
        ))}
      </TBody>
    </Table>
  );
}

export function LeaveBalanceLine({ overview }: { overview: LeaveOverview }) {
  const { balance, pendingDays } = overview;
  return (
    <p className="text-sm text-muted" data-testid="leave-balance">
      연차 잔여 <strong className="text-lg tabular-nums text-ink" data-testid="leave-remaining">{formatDays(balance.remaining)}</strong>일 (부여 {formatDays(balance.granted)}일 · 사용·차감 {formatDays(balance.used)}일
      {pendingDays > 0 ? ` · 승인 대기 ${formatDays(pendingDays)}일` : ""}
      {balance.overuse > 0 ? ` · 부여 초과 ${formatDays(balance.overuse)}일(쓸 수 있는 부여보다 많은 사용 또는 차감 조정)` : ""})
    </p>
  );
}
