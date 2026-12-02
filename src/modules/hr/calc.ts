/**
 * 근태·휴가 계산(M13). **순수 함수이고 import 가 없다** — 서버·클라이언트·단위 테스트가 함께 쓴다.
 * 판정(지각·결근…)과 시간 집계(정규·연장·야간…)는 저장하지 않고 조회 때 여기서 계산한다.
 *
 * 시간 표현
 * - 하루 안의 시각은 "그 근무일의 서울 자정 기준 분"이다. 자정을 넘긴 퇴근은 1440 이상이다(다음 날 02:00 = 1560).
 * - 서울은 UTC+9 고정(서머타임 없음)이라 `minutesFromSeoulMidnight`가 한 번만 바꾸고 나머지는 구간 교집합으로 푼다.
 *
 * 법정 수치(일·주 법정 근로시간, 야간 시간대)는 이 파일에 없다. 모두 `AttendanceSettings`로 받는다.
 * 하나라도 비어 있으면 `resolveSettings`가 빠진 항목을 돌려주고, 부르는 쪽은 0 으로 계산하지 않고 "설정 필요"를 보여 준다.
 *
 * 한계(문서화): 근무일 귀속은 출근일이다. 토 20시 ~ 일 04시 근로는 전부 토요일의 근로로 세고 일요일(주휴일)의 휴일 근로는 0 이다.
 * 그런 기록은 `flags.crossMidnight`로 이상 목록에 드러낸다.
 */

export const DAY_MINUTES = 1440;
const DAY_MS = 86_400_000;
const SEOUL_OFFSET_MS = 9 * 3_600_000;

// ── 날짜 도우미 ─────────────────────────────────────────────────────────────
function dayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

function dateOfNumber(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** 요일. 0 = 일 … 6 = 토 */
export function weekdayOf(date: string): number {
  return new Date(dayNumber(date) * DAY_MS).getUTCDay();
}

export function shiftDate(date: string, days: number): string {
  return dateOfNumber(dayNumber(date) + days);
}

/** 그 날짜가 속한 주(월~일)의 월요일 */
export function weekStartOf(date: string): string {
  return shiftDate(date, -((weekdayOf(date) + 6) % 7));
}

/** from ~ to(둘 다 포함)의 날짜들. to < from 이면 빈 배열 */
export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  for (let n = dayNumber(from); n <= dayNumber(to); n += 1) out.push(dateOfNumber(n));
  return out;
}

/** "YYYY-MM" → 그 달의 1일과 말일 */
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

/** 시각 → 그 근무일(서울) 자정 기준 분(초는 버린다). 다음 날 새벽이면 1440 이상 */
export function minutesFromSeoulMidnight(workDate: string, at: Date): number {
  return Math.floor((at.getTime() - (dayNumber(workDate) * DAY_MS - SEOUL_OFFSET_MS)) / 60_000);
}

function overlap(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

// ── 설정 ────────────────────────────────────────────────────────────────────
export type OvertimeRecognition = "as_punched" | "after_scheduled_end";

export type AttendanceSettings = {
  /** 근태 기록 시작일. 그 전 날짜는 "기록 대상 아님" */
  startOn: string;
  /** 법정 일 근로시간(분) */
  dailyStatutoryMin: number;
  /** 법정 주 근로시간(분) */
  weeklyStatutoryMin: number;
  /** 야간 시간대 시작·끝(자정 기준 분). 시작 > 끝이면 자정을 넘는 시간대 */
  nightStartMin: number;
  nightEndMin: number;
  /** as_punched = 찍힌 대로, after_scheduled_end = 소정 시작 전 출근은 시작 시각으로 자르고 종료 뒤만 인정 */
  overtimeRecognition: OvertimeRecognition;
  /** 소정 종료 뒤의 근로를 이 단위(분)로 내린다. 1 이면 내림 없음 */
  overtimeUnitMin: number;
  /** 지각 허용 분 */
  lateGraceMin: number;
  /** 이 시간 안의 열린 기록만 퇴근으로 닫는다. 넘으면 퇴근 누락 */
  maxShiftHours: number;
};

export const SETTING_FIELDS = [
  "startOn",
  "dailyStatutoryMin",
  "weeklyStatutoryMin",
  "nightStartMin",
  "nightEndMin",
  "overtimeRecognition",
  "overtimeUnitMin",
  "lateGraceMin",
  "maxShiftHours",
] as const;
export type SettingField = (typeof SETTING_FIELDS)[number];

export type RawAttendanceSettings = { [K in SettingField]: AttendanceSettings[K] | null | undefined };

/** 설정이 다 있으면 settings, 하나라도 없으면 null 과 빠진 항목. 기본값을 채우지 않는다. */
export function resolveSettings(raw: RawAttendanceSettings): { settings: AttendanceSettings | null; missing: SettingField[] } {
  const missing = SETTING_FIELDS.filter((field) => raw[field] === null || raw[field] === undefined);
  if (missing.length > 0) return { settings: null, missing };
  return { settings: raw as AttendanceSettings, missing: [] };
}

// ── 근무 형태 ───────────────────────────────────────────────────────────────
export type WorkTermSpec = {
  effectiveFrom: string;
  /** 근무 요일 7칸. 순서 = 요일 번호(0 = 일 … 6 = 토) */
  workdays: readonly boolean[];
  weeklyRestWeekday: number;
  startMin: number;
  endMin: number;
  breakStartMin: number | null;
  breakEndMin: number | null;
};

/** 그 날짜의 근무 형태 = 시작일이 그 날짜 이하인 것 중 가장 늦은 것. 없으면 null */
export function termOn(terms: readonly WorkTermSpec[], date: string): WorkTermSpec | null {
  let found: WorkTermSpec | null = null;
  for (const term of terms) {
    if (term.effectiveFrom <= date && (found === null || term.effectiveFrom > found.effectiveFrom)) found = term;
  }
  return found;
}

function breakLength(term: WorkTermSpec): number {
  return term.breakStartMin !== null && term.breakEndMin !== null ? term.breakEndMin - term.breakStartMin : 0;
}

/** 일 소정근로(분) = (끝 − 시작) − 휴게 시간대 길이 */
export function scheduledMinutes(term: WorkTermSpec): number {
  return term.endMin - term.startMin - breakLength(term);
}

/** 오전 반차의 출근 기준 시각 = 휴게 끝. 휴게 시간대가 없으면 소정의 중간 시각 */
export function amLeaveStart(term: WorkTermSpec): number {
  return term.breakEndMin ?? Math.floor((term.startMin + term.endMin) / 2);
}

/** 오후 반차의 퇴근 기준 시각 = 휴게 시작. 휴게 시간대가 없으면 소정의 중간 시각 */
export function pmLeaveEnd(term: WorkTermSpec): number {
  return term.breakStartMin ?? Math.floor((term.startMin + term.endMin) / 2);
}

// ── 일 판정 ─────────────────────────────────────────────────────────────────
export type LeaveKind = "annual" | "paid" | "unpaid";
export type LeaveUnitKind = "full" | "am" | "pm";
export type DayLeave = { type: LeaveKind; unit: LeaveUnitKind };

export type PunchSpec = {
  workDate: string;
  /** 출근(근무일 자정 기준 분) */
  inMin: number;
  /** 퇴근. null 이면 열린 기록 */
  outMin: number | null;
  /** 정정으로 넣은 휴게 분. null 이면 근무 형태의 휴게 시간대와 겹친 만큼 */
  breakMinutes: number | null;
  /** 관리 담당이 정정한 기록인가(출근 또는 퇴근의 출처가 manual) */
  corrected: boolean;
};

export type DayStatus =
  | "out_of_scope" // 기록 대상 아님(근태 기록 시작일 전)
  | "not_employed" // 재직 전·후
  | "no_term" // 근무 형태 없음(근태 대상 아님)
  | "off" // 휴무(근무 요일이 아님)
  | "holiday" // 회사 휴일
  | "upcoming" // 아직 오지 않은 소정근로일
  | "normal"
  | "late"
  | "early"
  | "late_early"
  | "absent"
  | "not_in" // 미출근(오늘)
  | "working" // 근무 중(오늘 출근, 아직 퇴근 전)
  | "leave" // 휴가(종일)
  | "holiday_work" // 휴일 근무(휴무·회사 휴일의 근로)
  | "missing_out"; // 퇴근 누락

export type DayMinutes = {
  /** 실근로 = 인정 구간 − 휴게 */
  worked: number;
  /** 소정 이내 */
  regular: number;
  /** 소정 초과 ~ 일 법정 이내 */
  withinLegal: number;
  /** 일 법정 초과 */
  overtimeDaily: number;
  /** 주 법정을 넘겨 연장으로 옮긴 분(`applyWeeklyOvertime`이 채운다) */
  overtimeWeekly: number;
  /** 주휴일·유급 회사 휴일의 근로 중 일 법정 이내 */
  holiday: number;
  /** 같은 날의 일 법정 초과분 */
  holidayOver: number;
  /** 야간 시간대의 근로(다른 분류와 겹쳐 따로 센다) */
  night: number;
  /**
   * 부족 시간 = max(0, 일 소정 − 실근로 − 그 날 **유급휴가분**). 무급휴가(unpaid)로 쉰 시간은 빼지 않으므로 부족 시간에 들어 있다
   * (무급휴가 일수와 겹쳐 공제하면 이중 공제다). 아직 닫히지 않은 날(예정·미출근·근무 중·퇴근 누락)은 무급휴가분만 센다.
   */
  shortfall: number;
  /** 지각 분(허용분을 넘겨 지각으로 판정된 날만) */
  late: number;
  /** 조퇴 분 */
  early: number;
};

export type DayFlags = {
  late: boolean;
  early: boolean;
  absent: boolean;
  missingOut: boolean;
  /** 퇴근 − 출근이 max_shift_hours 를 넘는 닫힌 기록 */
  overMaxShift: boolean;
  /** 자정을 넘겨 퇴근한 기록 */
  crossMidnight: boolean;
  corrected: boolean;
  /** 휴가일 근무: 종일 휴가인 날에 닫힌 출퇴근 기록이 있거나, 반차가 덮는 시간대에 인정 근로가 걸쳐 있다 */
  workedOnLeave: boolean;
};

export type DayResult = {
  date: string;
  status: DayStatus;
  /** 반차(그 날의 근무 판정은 status) */
  halfLeave: "am" | "pm" | null;
  /** 그 날에 걸린 승인된 휴가(소정근로일에만) */
  leave: DayLeave | null;
  /** 유급휴가(annual·paid) 일수: 1 또는 0.5 */
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  /** 그 날의 소정근로(분). 소정근로일이 아니면 0 */
  scheduledMin: number;
  /** 주휴일 또는 유급 회사 휴일(이 날의 근로는 휴일 근로) */
  holidayType: boolean;
  /** 출퇴근 기록이 있고 퇴근까지 찍혔다 */
  hasClosedPunch: boolean;
  minutes: DayMinutes;
  flags: DayFlags;
};

export type DayInput = {
  date: string;
  /** 오늘(서울) */
  today: string;
  /** 지금 = 오늘 자정 기준 분 */
  nowMin: number;
  settings: AttendanceSettings;
  hiredOn: string | null;
  resignedOn: string | null;
  term: WorkTermSpec | null;
  holiday: { isPaid: boolean } | null;
  leave: DayLeave | null;
  punch: PunchSpec | null;
};

const zeroMinutes = (): DayMinutes => ({ worked: 0, regular: 0, withinLegal: 0, overtimeDaily: 0, overtimeWeekly: 0, holiday: 0, holidayOver: 0, night: 0, shortfall: 0, late: 0, early: 0 });
const noFlags = (): DayFlags => ({ late: false, early: false, absent: false, missingOut: false, overMaxShift: false, crossMidnight: false, corrected: false, workedOnLeave: false });

/** 야간 시간대와 [from, to] 의 겹침(분). 야간 시간대를 전날·당일·다음 날·그다음 날로 펼쳐서 센다 */
function nightOverlap(from: number, to: number, settings: AttendanceSettings): number {
  if (to <= from) return 0;
  const { nightStartMin: start, nightEndMin: end } = settings;
  const length = end > start ? end - start : end + DAY_MINUTES - start;
  let total = 0;
  for (let day = -1; day <= 2; day += 1) {
    const s = start + day * DAY_MINUTES;
    total += overlap(from, to, s, s + length);
  }
  return total;
}

export type RecognizedSpan = { from: number; to: number };
export type SpanRefs = {
  startRef: number;
  endRef: number;
  /** 그 날의 기대 근로(분) = 소정 − 휴가분. 내림은 이것을 채운 뒤의 초과분에만 적용한다 */
  expected: number;
};

/**
 * 인정 근무 구간. 찍힌 [in, out] 에 회사 정책(overtime_recognition, overtime_unit_minutes)을 적용한다.
 * - after_scheduled_end: 기준 시작(startRef) 전의 출근은 startRef 로 자른다.
 * - **내림은 "기대 근로를 채운 뒤의 초과분 가운데 기준 종료(endRef) 뒤에 있는 분"에만** 한다(두 방식 모두. unit = 1 이면 그대로).
 *   늦게 와서 그만큼 늦게 간 보충 근무는 연장이 아니므로 깎지 않는다(부족 시간이 내림 때문에 생기지 않는다).
 *   그래서 종료 뒤의 초과분(연장)은 언제나 단위의 배수다.
 * - 기준이 없는 날(휴무·회사 휴일·종일 휴가)은 찍힌 그대로다(내림 없음).
 * `workedOf(from, to)`는 그 구간의 실근로(휴게를 뺀 분)다. 주지 않으면 구간 길이.
 */
export function recognizedSpan(
  punch: { inMin: number; outMin: number },
  refs: SpanRefs | null,
  settings: AttendanceSettings,
  workedOf: (from: number, to: number) => number = (from, to) => Math.max(0, to - from),
): RecognizedSpan {
  let from = punch.inMin;
  let to = punch.outMin;
  if (refs) {
    if (settings.overtimeRecognition === "after_scheduled_end" && from < refs.startRef) from = refs.startRef;
    if (to > refs.endRef && to > from && settings.overtimeUnitMin > 1) {
      const afterEnd = to - Math.max(refs.endRef, from);
      const excess = Math.max(0, workedOf(from, to) - refs.expected);
      const roundable = Math.min(afterEnd, excess);
      to -= roundable - Math.floor(roundable / settings.overtimeUnitMin) * settings.overtimeUnitMin;
    }
  }
  return to > from ? { from, to } : { from, to: from };
}

/** 하루의 판정과 분류. 주 누적 연장(`overtimeWeekly`)은 `applyWeeklyOvertime`이 여러 날을 보고 채운다. */
export function judgeDay(input: DayInput): DayResult {
  const { date, settings, term, punch } = input;
  const result: DayResult = {
    date,
    status: "off",
    halfLeave: null,
    leave: null,
    paidLeaveDays: 0,
    unpaidLeaveDays: 0,
    scheduledMin: 0,
    holidayType: false,
    hasClosedPunch: false,
    minutes: zeroMinutes(),
    flags: noFlags(),
  };
  if (date < settings.startOn) return { ...result, status: "out_of_scope" };
  if ((input.hiredOn !== null && date < input.hiredOn) || (input.resignedOn !== null && date > input.resignedOn)) return { ...result, status: "not_employed" };
  if (!term) return { ...result, status: "no_term" };

  const weekday = weekdayOf(date);
  const isWorkday = term.workdays[weekday] === true && input.holiday === null;
  result.holidayType = weekday === term.weeklyRestWeekday || input.holiday?.isPaid === true;
  const scheduled = isWorkday ? scheduledMinutes(term) : 0;
  result.scheduledMin = scheduled;

  // 휴가는 소정근로일에만 걸린다(휴무·회사 휴일에는 휴가 일수를 세지 않는다)
  const leave = isWorkday ? input.leave : null;
  result.leave = leave;
  const fullLeave = leave?.unit === "full";
  let startRef = term.startMin;
  let endRef = term.endMin;
  /** 휴가분(분): 정규의 상한·지각·조퇴 기준에는 모든 휴가, 부족 시간에는 유급휴가(annual·paid)분만 쓴다 */
  let leaveCredit = 0;
  /** 반차·휴가가 덮는 시간대(휴가일 근무 판정용) */
  let leaveWindow: { from: number; to: number } | null = null;
  if (leave) {
    if (leave.unit === "full") {
      leaveCredit = scheduled;
      leaveWindow = { from: term.startMin, to: term.endMin };
    } else if (leave.unit === "am") {
      startRef = amLeaveStart(term);
      leaveCredit = startRef - term.startMin - overlap(term.startMin, startRef, term.breakStartMin ?? 0, term.breakEndMin ?? 0);
      leaveWindow = { from: term.startMin, to: startRef };
      result.halfLeave = "am";
    } else {
      endRef = pmLeaveEnd(term);
      leaveCredit = term.endMin - endRef - overlap(endRef, term.endMin, term.breakStartMin ?? 0, term.breakEndMin ?? 0);
      leaveWindow = { from: endRef, to: term.endMin };
      result.halfLeave = "pm";
    }
    const days = leave.unit === "full" ? 1 : 0.5;
    if (leave.type === "unpaid") result.unpaidLeaveDays = days;
    else result.paidLeaveDays = days;
  }
  const expected = Math.max(0, scheduled - leaveCredit);
  const paidCredit = leave && leave.type !== "unpaid" ? leaveCredit : 0;
  const judgeWork = isWorkday && !fullLeave;
  // 닫힌 기록이 없는 날의 부족 시간은 무급휴가분이다(결근이면 아래에서 소정 − 유급휴가분으로 바꾼다)
  result.minutes.shortfall = leaveCredit - paidCredit;

  if (!punch) {
    if (!isWorkday) return { ...result, status: input.holiday ? "holiday" : "off" };
    if (fullLeave) return { ...result, status: "leave" };
    if (date > input.today) return { ...result, status: "upcoming" };
    if (date === input.today) return { ...result, status: "not_in" };
    result.flags.absent = true;
    result.minutes.shortfall = Math.max(0, scheduled - paidCredit);
    return { ...result, status: "absent" };
  }

  result.flags.corrected = punch.corrected;
  if (judgeWork && punch.inMin > startRef + settings.lateGraceMin) {
    result.flags.late = true;
    result.minutes.late = punch.inMin - startRef;
  }

  if (punch.outMin === null) {
    const elapsed = (dayNumber(input.today) - dayNumber(date)) * DAY_MINUTES + input.nowMin - punch.inMin;
    if (elapsed > settings.maxShiftHours * 60) {
      result.flags.missingOut = true;
      return { ...result, status: "missing_out" };
    }
    return { ...result, status: "working" };
  }

  result.hasClosedPunch = true;
  result.flags.crossMidnight = punch.outMin >= DAY_MINUTES;
  result.flags.overMaxShift = punch.outMin - punch.inMin > settings.maxShiftHours * 60;
  if (judgeWork && punch.outMin < endRef) {
    result.flags.early = true;
    result.minutes.early = endRef - punch.outMin;
  }

  const hasBreak = term.breakStartMin !== null && term.breakEndMin !== null;
  const breakIn = (from: number, to: number) => (hasBreak ? overlap(from, to, term.breakStartMin as number, term.breakEndMin as number) : 0);
  const workedOf = (from: number, to: number) => {
    const length = Math.max(0, to - from);
    return punch.breakMinutes !== null ? Math.max(0, length - punch.breakMinutes) : length - breakIn(from, to);
  };
  const span = recognizedSpan({ inMin: punch.inMin, outMin: punch.outMin }, judgeWork ? { startRef, endRef, expected } : null, settings, workedOf);
  const worked = workedOf(span.from, span.to);
  if (leaveWindow) {
    const onLeave = overlap(span.from, span.to, leaveWindow.from, leaveWindow.to) - breakIn(Math.max(span.from, leaveWindow.from), Math.min(span.to, leaveWindow.to));
    result.flags.workedOnLeave = fullLeave || onLeave > 0;
  }
  let night = nightOverlap(span.from, span.to, settings);
  if (punch.breakMinutes === null && hasBreak) {
    const bFrom = Math.max(span.from, term.breakStartMin as number);
    const bTo = Math.min(span.to, term.breakEndMin as number);
    night -= nightOverlap(bFrom, bTo, settings);
  }
  const m = result.minutes;
  m.worked = worked;
  m.night = Math.min(Math.max(0, night), worked);
  const withinDaily = Math.min(worked, settings.dailyStatutoryMin);
  if (result.holidayType) {
    m.holiday = withinDaily;
    m.holidayOver = worked - withinDaily;
  } else {
    m.regular = Math.min(withinDaily, expected);
    m.withinLegal = withinDaily - m.regular;
    m.overtimeDaily = worked - withinDaily;
  }
  if (isWorkday) m.shortfall = Math.max(0, scheduled - worked - paidCredit);

  if (!isWorkday) return { ...result, status: "holiday_work" };
  if (fullLeave) return { ...result, status: "leave" };
  const status: DayStatus = result.flags.late && result.flags.early ? "late_early" : result.flags.late ? "late" : result.flags.early ? "early" : "normal";
  return { ...result, status };
}

/**
 * 주(월~일) 누적으로 주 법정을 넘긴 분을 연장(주)로 옮긴다. 날짜순으로 누적해 "넘긴 날"에 귀속한다.
 * - 누적에 넣는 것 = 정규 + 법내 연장(일 연장으로 이미 센 분, 휴일 근로, 휴가는 넣지 않는다).
 * - 옮길 때는 그 날의 법내 연장에서 먼저, 모자라면 정규에서 뺀다.
 * - `days`는 날짜 오름차순이어야 하고, 주의 앞부분(전월 포함)이 빠지면 그만큼 덜 누적된다 — 월 집계는 그 달 1일이 속한 주의 월요일부터 넣는다.
 */
export function applyWeeklyOvertime(days: readonly DayResult[], weeklyStatutoryMin: number): DayResult[] {
  let week = "";
  let cumulative = 0;
  return days.map((day) => {
    const start = weekStartOf(day.date);
    if (start !== week) {
      week = start;
      cumulative = 0;
    }
    const contribution = day.minutes.regular + day.minutes.withinLegal;
    const before = cumulative;
    cumulative += contribution;
    const excess = Math.max(0, cumulative - weeklyStatutoryMin) - Math.max(0, before - weeklyStatutoryMin);
    if (excess <= 0) return day;
    const fromWithin = Math.min(day.minutes.withinLegal, excess);
    return {
      ...day,
      minutes: { ...day.minutes, withinLegal: day.minutes.withinLegal - fromWithin, regular: day.minutes.regular - (excess - fromWithin), overtimeWeekly: excess },
    };
  });
}

// ── 기간 판정 ───────────────────────────────────────────────────────────────
export type LeaveSpec = { startOn: string; endOn: string; unit: LeaveUnitKind; type: LeaveKind };
export type HolidaySpec = { date: string; isPaid: boolean };

export type EmployeeCalcInput = {
  hiredOn: string | null;
  resignedOn: string | null;
  terms: readonly WorkTermSpec[];
  /** 주의 시작(전월)부터의 기록 */
  punches: readonly PunchSpec[];
  /** 승인된 휴가 */
  leaves: readonly LeaveSpec[];
  holidays: readonly HolidaySpec[];
  settings: AttendanceSettings;
  today: string;
  nowMin: number;
};

/**
 * from ~ to 의 날마다 판정한다. 주 누적 연장을 맞추려고 from 이 속한 주의 월요일부터 계산하고 from 이후만 돌려준다
 * (주가 달을 넘으면 전월 기록을 읽는다 — 부르는 쪽이 그 범위의 punches 를 넘겨야 한다).
 */
export function judgeRange(input: EmployeeCalcInput, from: string, to: string): DayResult[] {
  const punches = new Map(input.punches.map((p) => [p.workDate, p]));
  const holidays = new Map(input.holidays.map((h) => [h.date, h]));
  const days = eachDate(weekStartOf(from), to).map((date) => {
    const leave = input.leaves.find((l) => l.startOn <= date && date <= l.endOn) ?? null;
    return judgeDay({
      date,
      today: input.today,
      nowMin: input.nowMin,
      settings: input.settings,
      hiredOn: input.hiredOn,
      resignedOn: input.resignedOn,
      term: termOn(input.terms, date),
      holiday: holidays.get(date) ?? null,
      leave: leave ? { type: leave.type, unit: leave.unit } : null,
      punch: punches.get(date) ?? null,
    });
  });
  return applyWeeklyOvertime(days, input.settings.weeklyStatutoryMin).filter((day) => day.date >= from);
}

export type PeriodSummary = {
  /** 근로일수 = 퇴근까지 찍힌 기록이 있는 날 */
  workDays: number;
  regular: number;
  withinLegal: number;
  /** 연장 = 일 법정 초과 + 주 법정 초과 */
  overtime: number;
  night: number;
  holiday: number;
  holidayOver: number;
  worked: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  absentDays: number;
  lateCount: number;
  lateMinutes: number;
  earlyCount: number;
  earlyMinutes: number;
  shortfall: number;
  missingOutCount: number;
  overMaxShiftCount: number;
  crossMidnightCount: number;
  correctedCount: number;
  /** 휴가일 근무(휴가와 근로가 같은 날 함께 집계된 날) */
  workedOnLeaveCount: number;
};

export function summarize(days: readonly DayResult[]): PeriodSummary {
  const s: PeriodSummary = {
    workDays: 0, regular: 0, withinLegal: 0, overtime: 0, night: 0, holiday: 0, holidayOver: 0, worked: 0, paidLeaveDays: 0, unpaidLeaveDays: 0,
    absentDays: 0, lateCount: 0, lateMinutes: 0, earlyCount: 0, earlyMinutes: 0, shortfall: 0, missingOutCount: 0, overMaxShiftCount: 0, crossMidnightCount: 0, correctedCount: 0, workedOnLeaveCount: 0,
  };
  for (const day of days) {
    const m = day.minutes;
    if (day.hasClosedPunch) s.workDays += 1;
    s.regular += m.regular;
    s.withinLegal += m.withinLegal;
    s.overtime += m.overtimeDaily + m.overtimeWeekly;
    s.night += m.night;
    s.holiday += m.holiday;
    s.holidayOver += m.holidayOver;
    s.worked += m.worked;
    s.paidLeaveDays += day.paidLeaveDays;
    s.unpaidLeaveDays += day.unpaidLeaveDays;
    s.shortfall += m.shortfall;
    if (day.flags.absent) s.absentDays += 1;
    if (day.flags.late) {
      s.lateCount += 1;
      s.lateMinutes += m.late;
    }
    if (day.flags.early) {
      s.earlyCount += 1;
      s.earlyMinutes += m.early;
    }
    if (day.flags.missingOut) s.missingOutCount += 1;
    if (day.flags.overMaxShift) s.overMaxShiftCount += 1;
    if (day.flags.crossMidnight) s.crossMidnightCount += 1;
    if (day.flags.corrected) s.correctedCount += 1;
    if (day.flags.workedOnLeave) s.workedOnLeaveCount += 1;
  }
  return s;
}

// ── 주별 근로시간 표(M14 — 시급제 직원의 주휴 판단 자료) ─────────────────────
/**
 * 한 주(월~일)의 근로 요약. **판단·금액은 하지 않는다** — 세무사·노무사가 주휴수당을 판단할 때 보는 자료다.
 * - 주는 **주휴일이 속한 달**에 싣는다(달을 넘는 주는 주휴일이 있는 쪽 달의 표에만 나온다).
 * - perfect(소정근로일 개근) = 그 주의 소정근로일에 결근·무급휴가가 없다. 아직 끝나지 않은 주(오늘 뒤의 소정근로일이 남았거나
 *   오늘 미출근·근무 중)와 퇴근 누락이 있는 주는 null(판정 보류 — 정정 뒤 다시 본다). 소정근로일이 하나도 없는 주도 null.
 */
export type WeekRow = {
  weekStart: string;
  weekEnd: string;
  /** 주휴일 날짜 */
  restDate: string;
  /** 그 주의 소정근로일 수(회사 휴일 제외, 휴가일 포함) */
  scheduledDays: number;
  /** 근로일수 = 퇴근까지 찍힌 기록이 있는 날 */
  workDays: number;
  /** 실근로(분) */
  worked: number;
  absentDays: number;
  unpaidLeaveDays: number;
  paidLeaveDays: number;
  missingOutCount: number;
  perfect: boolean | null;
};

/** 그 날짜가 속한 주(월~일)의 일요일 */
export function weekEndOf(date: string): string {
  return shiftDate(weekStartOf(date), 6);
}

/** 주별 표를 만들 때 읽어야 하는 날짜 범위: 그 달 1일이 속한 주의 월요일 ~ 말일이 속한 주의 일요일 */
export function weeklyReadRange(month: string): { from: string; to: string } {
  const { from, to } = monthRange(month);
  return { from: weekStartOf(from), to: weekEndOf(to) };
}

/**
 * 일별 판정(날짜 오름차순, `weeklyReadRange`의 범위) → 그 달의 주별 표.
 * `days`는 월 집계와 같은 `judgeRange` 결과여야 한다(같은 실근로 분을 주 단위로 다시 묶을 뿐이다).
 */
export function weeklyTable(days: readonly DayResult[], terms: readonly WorkTermSpec[], month: string, today: string): WeekRow[] {
  const { from, to } = monthRange(month);
  const byWeek = new Map<string, DayResult[]>();
  for (const day of days) {
    const start = weekStartOf(day.date);
    const list = byWeek.get(start);
    if (list) list.push(day);
    else byWeek.set(start, [day]);
  }
  const out: WeekRow[] = [];
  for (const [weekStart, list] of [...byWeek.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const dates = eachDate(weekStart, shiftDate(weekStart, 6));
    // 주휴일: 그 날의 근무 형태가 주휴일로 정한 요일인 날(주 중간에 근무 형태가 바뀌어 없으면 그 주에 근무 형태가 있는 마지막 날의 것)
    let restDate = dates.find((d) => termOn(terms, d)?.weeklyRestWeekday === weekdayOf(d)) ?? null;
    if (restDate === null) {
      const last = [...dates].reverse().map((d) => termOn(terms, d)).find((t) => t !== null);
      if (!last) continue; // 그 주에 근무 형태가 없다(근태 대상이 아닌 주)
      restDate = dates.find((d) => weekdayOf(d) === last.weeklyRestWeekday) as string;
    }
    if (restDate < from || restDate > to) continue;
    const row: WeekRow = { weekStart, weekEnd: shiftDate(weekStart, 6), restDate, scheduledDays: 0, workDays: 0, worked: 0, absentDays: 0, unpaidLeaveDays: 0, paidLeaveDays: 0, missingOutCount: 0, perfect: null };
    let pending = list.length < 7;
    for (const day of list) {
      if (day.scheduledMin > 0) row.scheduledDays += 1;
      if (day.hasClosedPunch) row.workDays += 1;
      row.worked += day.minutes.worked;
      if (day.flags.absent) row.absentDays += 1;
      row.unpaidLeaveDays += day.unpaidLeaveDays;
      row.paidLeaveDays += day.paidLeaveDays;
      if (day.flags.missingOut) row.missingOutCount += 1;
      if (day.status === "upcoming" || day.status === "not_in" || day.status === "working" || day.status === "missing_out" || (day.date > today && day.scheduledMin > 0)) pending = true;
    }
    row.perfect = pending || row.scheduledDays === 0 ? null : row.absentDays === 0 && row.unpaidLeaveDays === 0;
    out.push(row);
  }
  return out;
}

// ── 휴가 일수 ───────────────────────────────────────────────────────────────
/**
 * 휴가 기간 안의 그 직원 소정근로일(회사 휴일 제외). 재직 기간 밖(입사 전·퇴사일 뒤)의 날은 뺀다.
 * 근무 형태가 없는 날은 소정근로일이 아니다.
 */
export function leaveWorkDates(
  period: { startOn: string; endOn: string },
  terms: readonly WorkTermSpec[],
  holidayDates: ReadonlySet<string>,
  bounds: { hiredOn?: string | null; resignedOn?: string | null } = {},
): string[] {
  return eachDate(period.startOn, period.endOn).filter((date) => {
    if (bounds.hiredOn && date < bounds.hiredOn) return false;
    if (bounds.resignedOn && date > bounds.resignedOn) return false;
    if (holidayDates.has(date)) return false;
    const term = termOn(terms, date);
    return term !== null && term.workdays[weekdayOf(date)] === true;
  });
}

/** 휴가 일수: 종일 = 기간 안의 소정근로일 수, 반차 = 그 날이 소정근로일이면 0.5(아니면 0) */
export function leaveDayCount(unit: LeaveUnitKind, workDates: readonly string[]): number {
  if (unit === "full") return workDates.length;
  return workDates.length > 0 ? 0.5 : 0;
}

/** 두 기간이 하루라도 겹치는가(둘 다 끝 날짜 포함) */
export function periodsOverlap(a: { startOn: string; endOn: string }, b: { startOn: string; endOn: string }): boolean {
  return a.startOn <= b.endOn && b.startOn <= a.endOn;
}

// ── 연차 잔여 ───────────────────────────────────────────────────────────────
export type GrantSpec = { id: number; days: number; grantedOn: string; expiresOn: string | null };
/** 승인된 연차 휴가의 일자별 사용(1 또는 0.5) */
export type LeaveUse = { date: string; days: number };

export type LeaveBucket = { id: number; grantedOn: string; expiresOn: string | null; days: number; used: number; remaining: number; valid: boolean };
export type LeaveBalance = {
  /** asOf 에 유효한 부여들의 남은 일수 합 */
  remaining: number;
  /** asOf 에 유효한 부여 일수 합(양수 부여만) */
  granted: number;
  /** 부여에 귀속된 사용(유효한 부여의 것) */
  used: number;
  /** 어느 부여에도 귀속되지 못한 사용("부여 초과 사용") */
  overuse: number;
  buckets: LeaveBucket[];
};

const tenths = (days: number) => Math.round(days * 10);

/**
 * 연차 잔여(asOf) = Σ 유효한 부여별 max(0, 부여 일수 − 그 부여에 귀속된 사용).
 * - 귀속: 사용 일자가 [granted_on, expires_on] 안에 있는 부여 중 **만료가 빠른 것부터**(만료 없음은 맨 뒤, 같으면 부여일·id 순) 차감한다.
 * - 음수 조정(adjust)은 그 조정일의 사용처럼 차감한다(같은 날이면 휴가 사용보다 먼저). 양수 조정은 부여와 같다.
 * - 어느 부여에도 귀속되지 못한 사용은 `overuse`로 따로 센다(다음 해의 새 부여를 깎지 않는다).
 * - 사용에는 asOf 뒤의 승인된 휴가도 넣는다(잡아 둔 휴가만큼 잔여가 준다). 유효 = granted_on ≤ asOf ≤ expires_on.
 */
export function computeLeaveBalance(grants: readonly GrantSpec[], uses: readonly LeaveUse[], asOf: string): LeaveBalance {
  const buckets = grants
    .filter((g) => g.days > 0)
    .map((g) => ({ id: g.id, grantedOn: g.grantedOn, expiresOn: g.expiresOn, total: tenths(g.days), used: 0 }))
    .sort((a, b) => {
      const ea = a.expiresOn ?? "9999-12-31";
      const eb = b.expiresOn ?? "9999-12-31";
      return ea !== eb ? (ea < eb ? -1 : 1) : a.grantedOn !== b.grantedOn ? (a.grantedOn < b.grantedOn ? -1 : 1) : a.id - b.id;
    });
  const events = [
    ...grants.filter((g) => g.days < 0).map((g) => ({ date: g.grantedOn, amount: tenths(-g.days), order: 0 })),
    ...uses.map((u) => ({ date: u.date, amount: tenths(u.days), order: 1 })),
  ].sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.order - b.order));

  let overuse = 0;
  for (const event of events) {
    let left = event.amount;
    for (const bucket of buckets) {
      if (left <= 0) break;
      if (bucket.grantedOn > event.date || (bucket.expiresOn !== null && bucket.expiresOn < event.date)) continue;
      const take = Math.min(left, bucket.total - bucket.used);
      bucket.used += take;
      left -= take;
    }
    overuse += left;
  }
  const out: LeaveBucket[] = buckets.map((b) => ({
    id: b.id,
    grantedOn: b.grantedOn,
    expiresOn: b.expiresOn,
    days: b.total / 10,
    used: b.used / 10,
    remaining: (b.total - b.used) / 10,
    valid: b.grantedOn <= asOf && (b.expiresOn === null || asOf <= b.expiresOn),
  }));
  const valid = out.filter((b) => b.valid);
  const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 10) / 10;
  return { remaining: sum(valid.map((b) => b.remaining)), granted: sum(valid.map((b) => b.days)), used: sum(valid.map((b) => b.used)), overuse: overuse / 10, buckets: out };
}

// ── 표시 ────────────────────────────────────────────────────────────────────
/** 분 → "시간:분"(예: 505 → "8:25") */
export function formatHourMinute(minutes: number): string {
  const sign = minutes < 0 ? "-" : "";
  const abs = Math.abs(minutes);
  return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, "0")}`;
}

/** 자정 기준 분 → "HH:MM". 1440 이상이면 "익일 HH:MM" */
export function formatClock(minutes: number): string {
  const day = Math.floor(minutes / DAY_MINUTES);
  const rest = ((minutes % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  const text = `${String(Math.floor(rest / 60)).padStart(2, "0")}:${String(rest % 60).padStart(2, "0")}`;
  return day >= 1 ? `익일 ${text}` : day < 0 ? `전일 ${text}` : text;
}

/** "HH:MM" → 자정 기준 분. 형식이 아니면 null */
export function parseClock(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [h, m] = [Number(match[1]), Number(match[2])];
  return h <= 23 && m <= 59 ? h * 60 + m : null;
}
