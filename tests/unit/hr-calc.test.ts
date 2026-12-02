import { describe, expect, it } from "vitest";
import {
  applyWeeklyOvertime,
  computeLeaveBalance,
  formatClock,
  formatHourMinute,
  judgeDay,
  judgeRange,
  leaveDayCount,
  leaveWorkDates,
  minutesFromSeoulMidnight,
  monthRange,
  parseClock,
  recognizedSpan,
  resolveSettings,
  scheduledMinutes,
  summarize,
  weekEndOf,
  weekStartOf,
  weekdayOf,
  weeklyReadRange,
  weeklyTable,
  type AttendanceSettings,
  type DayInput,
  type EmployeeCalcInput,
  type PunchSpec,
  type WorkTermSpec,
} from "@/modules/hr/calc";

/**
 * 근태 계산(calc.ts) 단위 테스트. 여기의 480·2400·22시~06시는 **테스트용 설정값**이다(코드에는 법정 수치가 없다).
 * 2026-11-30 = 월, 12-01 = 화 … 12-05 = 토, 12-06 = 일.
 */
const hm = (h: number, m = 0) => h * 60 + m;

const SETTINGS: AttendanceSettings = {
  startOn: "2026-01-01",
  dailyStatutoryMin: 480,
  weeklyStatutoryMin: 2400,
  nightStartMin: hm(22),
  nightEndMin: hm(6),
  overtimeRecognition: "as_punched",
  overtimeUnitMin: 1,
  lateGraceMin: 0,
  maxShiftHours: 16,
};

const WEEKDAYS = [false, true, true, true, true, true, false];
/** 월~금 09:00~18:00, 휴게 12:00~13:00(소정 8시간), 주휴일 일요일 */
const TERM: WorkTermSpec = { effectiveFrom: "2026-01-01", workdays: WEEKDAYS, weeklyRestWeekday: 0, startMin: hm(9), endMin: hm(18), breakStartMin: hm(12), breakEndMin: hm(13) };
/** 소정 7시간(09:00~17:00, 휴게 12:00~13:00) */
const TERM_7H: WorkTermSpec = { ...TERM, endMin: hm(17) };

const punch = (workDate: string, inMin: number, outMin: number | null, extra: Partial<PunchSpec> = {}): PunchSpec => ({ workDate, inMin, outMin, breakMinutes: null, corrected: false, ...extra });

function day(overrides: Partial<DayInput> & { date: string }): DayInput {
  return { today: "2026-12-31", nowMin: hm(12), settings: SETTINGS, hiredOn: null, resignedOn: null, term: TERM, holiday: null, leave: null, punch: null, ...overrides };
}

describe("날짜·시각 도우미", () => {
  it("요일과 주의 시작(월요일)", () => {
    expect(weekdayOf("2026-12-01")).toBe(2);
    expect(weekStartOf("2026-12-01")).toBe("2026-11-30");
    expect(weekStartOf("2026-12-06")).toBe("2026-11-30");
    expect(weekStartOf("2026-11-30")).toBe("2026-11-30");
    expect(monthRange("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  });

  it("찍힌 시각을 근무일의 서울 자정 기준 분으로 바꾼다(초는 버리고, 자정을 넘기면 1440 이상)", () => {
    expect(minutesFromSeoulMidnight("2026-12-01", new Date("2026-12-01T08:47:59+09:00"))).toBe(hm(8, 47));
    expect(minutesFromSeoulMidnight("2026-12-01", new Date("2026-12-02T02:00:00+09:00"))).toBe(1440 + 120);
    expect(minutesFromSeoulMidnight("2026-12-01", new Date("2026-11-30T15:30:00Z"))).toBe(30);
  });

  it("표시", () => {
    expect(formatHourMinute(505)).toBe("8:25");
    expect(formatHourMinute(0)).toBe("0:00");
    expect(formatClock(hm(8, 47))).toBe("08:47");
    expect(formatClock(1560)).toBe("익일 02:00");
    expect(parseClock("08:47")).toBe(527);
    expect(parseClock("24:00")).toBeNull();
    expect(parseClock("abc")).toBeNull();
  });
});

describe("설정", () => {
  it("하나라도 없으면 settings 는 null 이고 빠진 항목을 알려 준다(기본값을 채우지 않는다)", () => {
    expect(resolveSettings(SETTINGS)).toEqual({ settings: SETTINGS, missing: [] });
    const partial = resolveSettings({ ...SETTINGS, dailyStatutoryMin: null, nightStartMin: undefined, nightEndMin: null });
    expect(partial.settings).toBeNull();
    expect(partial.missing).toEqual(["dailyStatutoryMin", "nightStartMin", "nightEndMin"]);
  });

  it("지각 허용 0 분은 입력된 값이다(누락이 아니다)", () => {
    expect(resolveSettings({ ...SETTINGS, lateGraceMin: 0 }).missing).toEqual([]);
  });
});

describe("인정 근무 구간과 실근로 — 정각이 아닌 기록", () => {
  const p = punch("2026-12-01", hm(8, 47), hm(17, 7));

  it("08:47 출근·17:07 퇴근, 찍힌 대로: 500분 − 휴게 60 = 440, 조퇴 53분, 부족 40분", () => {
    const r = judgeDay(day({ date: "2026-12-01", punch: p }));
    expect(r.status).toBe("early");
    expect(r.minutes).toMatchObject({ worked: 440, regular: 440, withinLegal: 0, overtimeDaily: 0, early: 53, late: 0, shortfall: 40 });
  });

  it("같은 기록, 소정 종료 뒤만 인정: 09:00 으로 잘라 487 − 60 = 427, 부족 53분", () => {
    const r = judgeDay(day({ date: "2026-12-01", punch: p, settings: { ...SETTINGS, overtimeRecognition: "after_scheduled_end" } }));
    expect(r.minutes).toMatchObject({ worked: 427, regular: 427, shortfall: 53, early: 53 });
  });

  it("08:47 ~ 18:50: 두 인정 방식과 내림 단위", () => {
    const late = punch("2026-12-01", hm(8, 47), hm(18, 50));
    const asPunched = judgeDay(day({ date: "2026-12-01", punch: late }));
    expect(asPunched.minutes).toMatchObject({ worked: 543, regular: 480, overtimeDaily: 63 });
    const asPunched30 = judgeDay(day({ date: "2026-12-01", punch: late, settings: { ...SETTINGS, overtimeUnitMin: 30 } }));
    expect(asPunched30.minutes).toMatchObject({ worked: 523, regular: 480, overtimeDaily: 43 });
    const afterEnd = judgeDay(day({ date: "2026-12-01", punch: late, settings: { ...SETTINGS, overtimeRecognition: "after_scheduled_end" } }));
    expect(afterEnd.minutes).toMatchObject({ worked: 530, overtimeDaily: 50 });
    const afterEnd30 = judgeDay(day({ date: "2026-12-01", punch: late, settings: { ...SETTINGS, overtimeRecognition: "after_scheduled_end", overtimeUnitMin: 30 } }));
    expect(afterEnd30.minutes).toMatchObject({ worked: 510, regular: 480, overtimeDaily: 30 });
    expect(afterEnd30.status).toBe("normal");
  });

  it("recognizedSpan: 기준이 없는 날은 찍힌 그대로, 퇴근이 출근 이전으로 잘리면 길이 0", () => {
    const s = { ...SETTINGS, overtimeRecognition: "after_scheduled_end" as const, overtimeUnitMin: 30 };
    expect(recognizedSpan({ inMin: 500, outMin: 1125 }, null, s)).toEqual({ from: 500, to: 1125 });
    // 기대 근로 0 이면 종료 뒤 45분이 모두 초과분 → 30분 단위로 내림
    expect(recognizedSpan({ inMin: 500, outMin: 1125 }, { startRef: 540, endRef: 1080, expected: 0 }, s)).toEqual({ from: 540, to: 1110 });
    // 기대 근로 570 이면 초과분은 585 − 570 = 15분뿐 → 그 15분만 0 으로 내려 종료 뒤 30분(보충분)은 남는다
    expect(recognizedSpan({ inMin: 500, outMin: 1125 }, { startRef: 540, endRef: 1080, expected: 570 }, s)).toEqual({ from: 540, to: 1110 });
    expect(recognizedSpan({ inMin: 500, outMin: 1125 }, { startRef: 540, endRef: 1080, expected: 600 }, s)).toEqual({ from: 540, to: 1125 });
    expect(recognizedSpan({ inMin: 480, outMin: 530 }, { startRef: 540, endRef: 1080, expected: 480 }, s)).toEqual({ from: 540, to: 540 });
  });

  it("내림 단위는 보충 근무를 깎지 않는다: 단위 30 에서 20분 늦게 와서 20분 늦게 가도 부족 시간은 0", () => {
    const unit30 = { ...SETTINGS, overtimeUnitMin: 30 };
    for (const settings of [unit30, { ...unit30, overtimeRecognition: "after_scheduled_end" as const }]) {
      const even = judgeDay(day({ date: "2026-12-01", settings, punch: punch("2026-12-01", hm(9, 20), hm(18, 20)) }));
      expect(even.status).toBe("late");
      expect(even.minutes).toMatchObject({ late: 20, worked: 480, regular: 480, shortfall: 0, overtimeDaily: 0 });
      // 18:40 퇴근: 보충 20분은 그대로, 초과 20분은 단위에 못 미쳐 0 — 연장은 언제나 단위의 배수다
      const more = judgeDay(day({ date: "2026-12-01", settings, punch: punch("2026-12-01", hm(9, 20), hm(18, 40)) }));
      expect(more.minutes).toMatchObject({ worked: 480, shortfall: 0, overtimeDaily: 0 });
      // 19:05 퇴근: 초과 45분 → 30분
      const long = judgeDay(day({ date: "2026-12-01", settings, punch: punch("2026-12-01", hm(9, 20), hm(19, 5)) }));
      expect(long.minutes).toMatchObject({ worked: 510, shortfall: 0, overtimeDaily: 30 });
      // 모자란 채로 간 날: 09:40 ~ 18:20 은 종료 뒤 20분이 모두 보충이다(부족 20)
      const short = judgeDay(day({ date: "2026-12-01", settings, punch: punch("2026-12-01", hm(9, 40), hm(18, 20)) }));
      expect(short.minutes).toMatchObject({ worked: 460, shortfall: 20, overtimeDaily: 0 });
    }
    // 오전 반차(기준 시작 13:00, 기대 근로 300분): 13:20 ~ 18:20 은 보충이라 그대로
    const am = judgeDay(day({ date: "2026-12-01", settings: unit30, leave: { type: "annual", unit: "am" }, punch: punch("2026-12-01", hm(13, 20), hm(18, 20)) }));
    expect(am.minutes).toMatchObject({ worked: 300, shortfall: 0, late: 20 });
    // 정정으로 휴게 분을 넣은 기록도 같은 규칙: 09:00 ~ 18:50, 휴게 90분 → 실근로 500, 초과 20분은 0 으로
    const manual = judgeDay(day({ date: "2026-12-01", settings: unit30, punch: punch("2026-12-01", hm(9), hm(18, 50), { breakMinutes: 90 }) }));
    expect(manual.minutes).toMatchObject({ worked: 480, overtimeDaily: 0, shortfall: 0 });
  });

  it("20분 늦게 와서 20분 늦게 가면 지각이지만 부족 시간은 0 이다", () => {
    const r = judgeDay(day({ date: "2026-12-01", punch: punch("2026-12-01", hm(9, 20), hm(18, 20)) }));
    expect(r.status).toBe("late");
    expect(r.minutes).toMatchObject({ late: 20, worked: 480, shortfall: 0, overtimeDaily: 0 });
  });

  it("지각 허용분 안의 출근은 지각이 아니다(허용분을 넘으면 늦은 분 전체가 지각 분)", () => {
    const grace = { ...SETTINGS, lateGraceMin: 10 };
    expect(judgeDay(day({ date: "2026-12-01", settings: grace, punch: punch("2026-12-01", hm(9, 10), hm(18)) })).status).toBe("normal");
    const r = judgeDay(day({ date: "2026-12-01", settings: grace, punch: punch("2026-12-01", hm(9, 11), hm(18)) }));
    expect(r.status).toBe("late");
    expect(r.minutes.late).toBe(11);
  });

  it("휴게 시간대와 부분 겹침: 12:30 출근이면 휴게는 30분만 뺀다", () => {
    const r = judgeDay(day({ date: "2026-12-01", punch: punch("2026-12-01", hm(12, 30), hm(18)) }));
    expect(r.minutes).toMatchObject({ worked: 300, late: 210, shortfall: 180 });
    const leftEarly = judgeDay(day({ date: "2026-12-01", punch: punch("2026-12-01", hm(9), hm(12, 40)) }));
    expect(leftEarly.minutes).toMatchObject({ worked: 180, early: 320 });
    expect(leftEarly.status).toBe("early");
  });

  it("정정으로 넣은 휴게 분이 있으면 그 값으로 덮어쓴다", () => {
    const r = judgeDay(day({ date: "2026-12-01", punch: punch("2026-12-01", hm(9), hm(18), { breakMinutes: 30, corrected: true }) }));
    expect(r.minutes.worked).toBe(510);
    expect(r.minutes).toMatchObject({ regular: 480, overtimeDaily: 30 });
    expect(r.flags.corrected).toBe(true);
  });

  it("지각이면서 조퇴", () => {
    expect(judgeDay(day({ date: "2026-12-01", punch: punch("2026-12-01", hm(9, 5), hm(17, 55)) })).status).toBe("late_early");
  });
});

describe("일 법정·소정 경계", () => {
  it("실근로가 일 법정과 같으면 연장 0, 1분 넘으면 연장 1", () => {
    expect(judgeDay(day({ date: "2026-12-01", punch: punch("2026-12-01", hm(9), hm(18)) })).minutes).toMatchObject({ worked: 480, regular: 480, overtimeDaily: 0, shortfall: 0 });
    expect(judgeDay(day({ date: "2026-12-01", punch: punch("2026-12-01", hm(9), hm(18, 1)) })).minutes).toMatchObject({ worked: 481, regular: 480, overtimeDaily: 1 });
  });

  it("소정 7시간 직원: 소정 초과 ~ 일 법정 이내는 법내 연장, 그 뒤는 연장", () => {
    expect(scheduledMinutes(TERM_7H)).toBe(420);
    const r = judgeDay(day({ date: "2026-12-01", term: TERM_7H, punch: punch("2026-12-01", hm(9), hm(19)) }));
    expect(r.minutes).toMatchObject({ worked: 540, regular: 420, withinLegal: 60, overtimeDaily: 60 });
    const within = judgeDay(day({ date: "2026-12-01", term: TERM_7H, punch: punch("2026-12-01", hm(9), hm(17, 45)) }));
    expect(within.minutes).toMatchObject({ regular: 420, withinLegal: 45, overtimeDaily: 0 });
  });
});

describe("반차의 지각·조퇴 기준", () => {
  it("오전 반차: 기준이 휴게 끝(13:00). 13:05 출근은 지각 5분, 부족 5분", () => {
    const r = judgeDay(day({ date: "2026-12-01", leave: { type: "annual", unit: "am" }, punch: punch("2026-12-01", hm(13, 5), hm(18)) }));
    expect(r.halfLeave).toBe("am");
    expect(r.status).toBe("late");
    expect(r.paidLeaveDays).toBe(0.5);
    expect(r.minutes).toMatchObject({ late: 5, worked: 295, regular: 295, shortfall: 5 });
  });

  it("오전 반차인데 일찍 나와 일한 시간은 찍힌 대로면 세고, 소정 종료 뒤만 인정이면 13:00 으로 자른다", () => {
    const p = punch("2026-12-01", hm(12, 30), hm(18));
    const input = day({ date: "2026-12-01", leave: { type: "annual", unit: "am" }, punch: p });
    expect(judgeDay(input).minutes).toMatchObject({ worked: 300, regular: 300, withinLegal: 0 });
    expect(judgeDay({ ...input, settings: { ...SETTINGS, overtimeRecognition: "after_scheduled_end" } }).minutes.worked).toBe(300);
    const early = { ...input, punch: punch("2026-12-01", hm(11), hm(18)) };
    expect(judgeDay(early).minutes).toMatchObject({ worked: 360, regular: 300, withinLegal: 60 });
    expect(judgeDay({ ...early, settings: { ...SETTINGS, overtimeRecognition: "after_scheduled_end" } }).minutes.worked).toBe(300);
  });

  it("오후 반차: 기준이 휴게 시작(12:00). 11:50 퇴근은 조퇴 10분", () => {
    const r = judgeDay(day({ date: "2026-12-01", leave: { type: "paid", unit: "pm" }, punch: punch("2026-12-01", hm(9), hm(11, 50)) }));
    expect(r.halfLeave).toBe("pm");
    expect(r.status).toBe("early");
    expect(r.minutes).toMatchObject({ early: 10, worked: 170, shortfall: 10 });
    expect(judgeDay(day({ date: "2026-12-01", leave: { type: "paid", unit: "pm" }, punch: punch("2026-12-01", hm(9), hm(12)) })).status).toBe("normal");
  });

  it("휴게 시간대가 없으면 소정의 중간 시각이 기준이다", () => {
    const noBreak: WorkTermSpec = { ...TERM, startMin: hm(9), endMin: hm(17), breakStartMin: null, breakEndMin: null };
    const am = judgeDay(day({ date: "2026-12-01", term: noBreak, leave: { type: "annual", unit: "am" }, punch: punch("2026-12-01", hm(13, 1), hm(17)) }));
    expect(am.minutes.late).toBe(1);
    const pm = judgeDay(day({ date: "2026-12-01", term: noBreak, leave: { type: "annual", unit: "pm" }, punch: punch("2026-12-01", hm(9), hm(12, 59)) }));
    expect(pm.minutes.early).toBe(1);
    expect(pm.minutes.shortfall).toBe(1);
  });

  it("무급 반차는 무급휴가 일수로 센다. 부족 시간에서는 유급휴가분만 빼므로 무급휴가분이 부족 시간에 들어 있다", () => {
    const r = judgeDay(day({ date: "2026-12-01", leave: { type: "unpaid", unit: "am" } }));
    expect(r.status).toBe("absent");
    expect(r.unpaidLeaveDays).toBe(0.5);
    expect(r.paidLeaveDays).toBe(0);
    expect(r.minutes.shortfall).toBe(480);
    // 유급 반차인데 나오지 않은 날은 나머지 반(오후 5시간)만 부족이다
    expect(judgeDay(day({ date: "2026-12-01", leave: { type: "paid", unit: "am" } })).minutes.shortfall).toBe(300);
    // 무급 오전 반차 + 오후 근무: 부족 = 480 − 300 = 180(무급으로 쉰 오전 3시간). 유급이면 0
    const worked = punch("2026-12-01", hm(13), hm(18));
    expect(judgeDay(day({ date: "2026-12-01", leave: { type: "unpaid", unit: "am" }, punch: worked })).minutes).toMatchObject({ worked: 300, regular: 300, shortfall: 180, late: 0 });
    expect(judgeDay(day({ date: "2026-12-01", leave: { type: "annual", unit: "am" }, punch: worked })).minutes).toMatchObject({ worked: 300, shortfall: 0 });
    // 종일 무급휴가: 부족 = 소정 전체. 앞날·오늘의 무급휴가도 그 휴가분만큼은 부족으로 센다(무급휴가 일수와 같은 날에 잡힌다)
    expect(judgeDay(day({ date: "2026-12-01", leave: { type: "unpaid", unit: "full" } }))).toMatchObject({ status: "leave", unpaidLeaveDays: 1, minutes: { shortfall: 480 } });
    expect(judgeDay(day({ date: "2026-12-01", today: "2026-11-30", leave: { type: "unpaid", unit: "pm" } }))).toMatchObject({ status: "upcoming", unpaidLeaveDays: 0.5, minutes: { shortfall: 300 } });
    expect(judgeDay(day({ date: "2026-12-01", today: "2026-11-30", leave: { type: "annual", unit: "pm" } })).minutes.shortfall).toBe(0);
  });

  it("휴가일 근무: 반차가 덮는 시간대에 인정 근로가 걸치면 표시한다(반차 밖의 연장은 아니다)", () => {
    const pmLeave = { type: "annual", unit: "pm" } as const;
    // 오후 반차인데 18:00 까지 근무: 유급휴가 0.5일과 근로가 함께 잡힌다
    const stayed = judgeDay(day({ date: "2026-12-01", leave: pmLeave, punch: punch("2026-12-01", hm(9), hm(18)) }));
    expect(stayed).toMatchObject({ paidLeaveDays: 0.5, flags: { workedOnLeave: true }, minutes: { worked: 480, regular: 180, withinLegal: 300 } });
    // 휴게 시간(12:00~13:00) 안에 퇴근하면 휴가 시간대의 근로는 0
    expect(judgeDay(day({ date: "2026-12-01", leave: pmLeave, punch: punch("2026-12-01", hm(9), hm(12, 40)) })).flags.workedOnLeave).toBe(false);
    const amLeave = { type: "annual", unit: "am" } as const;
    expect(judgeDay(day({ date: "2026-12-01", leave: amLeave, punch: punch("2026-12-01", hm(13), hm(19)) })).flags.workedOnLeave).toBe(false);
    expect(judgeDay(day({ date: "2026-12-01", leave: amLeave, punch: punch("2026-12-01", hm(11), hm(18)) })).flags.workedOnLeave).toBe(true);
    // 소정 종료 뒤만 인정이면 13:00 전의 출근은 잘리므로 휴가 시간대의 근로가 없다
    expect(judgeDay(day({ date: "2026-12-01", settings: { ...SETTINGS, overtimeRecognition: "after_scheduled_end" }, leave: amLeave, punch: punch("2026-12-01", hm(11), hm(18)) })).flags.workedOnLeave).toBe(false);
    expect(judgeDay(day({ date: "2026-12-01", punch: punch("2026-12-01", hm(9), hm(18)) })).flags.workedOnLeave).toBe(false);
  });
});

describe("야간·자정 넘김", () => {
  /** 14:00~23:00, 휴게 22:00~22:30(소정 8시간 30분) */
  const EVENING: WorkTermSpec = { ...TERM, startMin: hm(14), endMin: hm(23), breakStartMin: hm(22), breakEndMin: hm(22, 30) };

  it("자정을 넘긴 근로: 출근일의 기록이고, 야간은 휴게와 겹친 만큼을 뺀다", () => {
    const r = judgeDay(day({ date: "2026-12-01", term: EVENING, punch: punch("2026-12-01", hm(14), 1440 + hm(2)) }));
    expect(r.flags.crossMidnight).toBe(true);
    // 720분 − 휴게 30 = 690. 야간 22:00~02:00 = 240 − 휴게 30 = 210. 정규는 일 법정(480)까지, 나머지 210 은 연장.
    expect(r.minutes).toMatchObject({ worked: 690, night: 210, regular: 480, withinLegal: 0, overtimeDaily: 210 });
  });

  it("새벽 출근의 야간(전날 22시 ~ 당일 06시 구간)", () => {
    const r = judgeDay(day({ date: "2026-12-01", punch: punch("2026-12-01", hm(5, 13), hm(18)) }));
    expect(r.minutes.night).toBe(47);
    expect(judgeDay(day({ date: "2026-12-01", settings: { ...SETTINGS, overtimeRecognition: "after_scheduled_end" }, punch: punch("2026-12-01", hm(5, 13), hm(18)) })).minutes.night).toBe(0);
  });

  it("자정을 넘지 않는 야간 시간대 설정도 된다", () => {
    const s = { ...SETTINGS, nightStartMin: hm(1), nightEndMin: hm(5) };
    expect(judgeDay(day({ date: "2026-12-01", settings: s, punch: punch("2026-12-01", hm(4, 30), hm(18)) })).minutes.night).toBe(30);
  });

  it("토 20시 ~ 일 04시는 전부 토요일의 근로다(일요일 휴일 근로 0) — 문서화한 한계", () => {
    const r = judgeDay(day({ date: "2026-12-05", punch: punch("2026-12-05", hm(20), 1440 + hm(4)) }));
    expect(r.status).toBe("holiday_work");
    expect(r.holidayType).toBe(false);
    expect(r.minutes).toMatchObject({ worked: 480, holiday: 0, withinLegal: 480, night: 360 });
    expect(r.flags.crossMidnight).toBe(true);
  });
});

describe("휴일 근로와 날의 종류", () => {
  it("주휴일의 근로: 일 법정 이내는 휴일, 넘으면 휴일초과", () => {
    const r = judgeDay(day({ date: "2026-12-06", punch: punch("2026-12-06", hm(9), hm(20)) }));
    expect(r.status).toBe("holiday_work");
    expect(r.minutes).toMatchObject({ worked: 600, holiday: 480, holidayOver: 120, regular: 0, withinLegal: 0, overtimeDaily: 0, shortfall: 0 });
  });

  it("유급 회사 휴일의 근로는 휴일 근로, 무급 회사 휴일의 근로는 법내 연장·연장", () => {
    const p = punch("2026-12-02", hm(9), hm(20));
    const paid = judgeDay(day({ date: "2026-12-02", holiday: { isPaid: true }, punch: p }));
    expect(paid.minutes).toMatchObject({ holiday: 480, holidayOver: 120, withinLegal: 0 });
    const unpaid = judgeDay(day({ date: "2026-12-02", holiday: { isPaid: false }, punch: p }));
    expect(unpaid.status).toBe("holiday_work");
    expect(unpaid.minutes).toMatchObject({ holiday: 0, regular: 0, withinLegal: 480, overtimeDaily: 120 });
  });

  it("기록이 없는 날의 판정", () => {
    expect(judgeDay(day({ date: "2025-12-31" })).status).toBe("out_of_scope");
    expect(judgeDay(day({ date: "2026-12-01", hiredOn: "2026-12-02" })).status).toBe("not_employed");
    expect(judgeDay(day({ date: "2026-12-02", resignedOn: "2026-12-01" })).status).toBe("not_employed");
    expect(judgeDay(day({ date: "2026-12-01", resignedOn: "2026-12-01", punch: punch("2026-12-01", hm(9), hm(18)) })).status).toBe("normal");
    expect(judgeDay(day({ date: "2026-12-01", term: null })).status).toBe("no_term");
    expect(judgeDay(day({ date: "2026-12-05" })).status).toBe("off");
    expect(judgeDay(day({ date: "2026-12-02", holiday: { isPaid: true } })).status).toBe("holiday");
    expect(judgeDay(day({ date: "2026-12-02", leave: { type: "annual", unit: "full" } }))).toMatchObject({ status: "leave", paidLeaveDays: 1, minutes: { shortfall: 0 } });
    // 회사 휴일·휴무에는 휴가가 걸리지 않는다
    expect(judgeDay(day({ date: "2026-12-02", holiday: { isPaid: true }, leave: { type: "annual", unit: "full" } }))).toMatchObject({ status: "holiday", paidLeaveDays: 0 });
    expect(judgeDay(day({ date: "2026-12-05", leave: { type: "annual", unit: "full" } }))).toMatchObject({ status: "off", paidLeaveDays: 0 });
  });

  it("결근(지난 소정근로일) · 미출근(오늘) · 예정(앞날)", () => {
    const absent = judgeDay(day({ date: "2026-12-01", today: "2026-12-03" }));
    expect(absent).toMatchObject({ status: "absent", flags: { absent: true }, minutes: { shortfall: 480 } });
    expect(judgeDay(day({ date: "2026-12-03", today: "2026-12-03" })).status).toBe("not_in");
    expect(judgeDay(day({ date: "2026-12-04", today: "2026-12-03" })).status).toBe("upcoming");
  });
});

describe("열린 기록과 긴 기록", () => {
  it("오늘 출근해 아직 퇴근 전이면 근무 중, max_shift_hours 를 넘기면 퇴근 누락", () => {
    const open = punch("2026-12-01", hm(9, 4), null);
    expect(judgeDay(day({ date: "2026-12-01", today: "2026-12-01", nowMin: hm(12), punch: open }))).toMatchObject({ status: "working", flags: { late: true, missingOut: false } });
    // 다음 날 01:04 = 정확히 16시간 → 아직 닫을 수 있다. 01:05 부터 누락.
    expect(judgeDay(day({ date: "2026-12-01", today: "2026-12-02", nowMin: hm(1, 4), punch: open })).status).toBe("working");
    const missing = judgeDay(day({ date: "2026-12-01", today: "2026-12-02", nowMin: hm(1, 5), punch: open }));
    expect(missing).toMatchObject({ status: "missing_out", flags: { missingOut: true }, minutes: { worked: 0, shortfall: 0 } });
  });

  it("퇴근 − 출근이 max_shift_hours 를 넘는 닫힌 기록은 이상으로 표시한다", () => {
    const r = judgeDay(day({ date: "2026-12-01", punch: punch("2026-12-01", hm(6), hm(22, 1)) }));
    expect(r.flags.overMaxShift).toBe(true);
    expect(judgeDay(day({ date: "2026-12-01", punch: punch("2026-12-01", hm(6), hm(22)) })).flags.overMaxShift).toBe(false);
    expect(judgeDay(day({ date: "2026-12-01", settings: { ...SETTINGS, maxShiftHours: 10 }, punch: punch("2026-12-01", hm(6), hm(18)) })).flags.overMaxShift).toBe(true);
  });

  it("종일 휴가인 날의 기록은 휴가로 두고 따로 표시한다", () => {
    const r = judgeDay(day({ date: "2026-12-01", leave: { type: "annual", unit: "full" }, punch: punch("2026-12-01", hm(9), hm(11)) }));
    expect(r).toMatchObject({ status: "leave", flags: { workedOnLeave: true, late: false, early: false }, minutes: { worked: 120, regular: 0, withinLegal: 120, shortfall: 0 } });
  });
});

describe("주 법정 누적", () => {
  const base = (punches: PunchSpec[], extra: Partial<EmployeeCalcInput> = {}): EmployeeCalcInput => ({
    hiredOn: null,
    resignedOn: null,
    terms: [TERM],
    punches,
    leaves: [],
    holidays: [],
    settings: SETTINGS,
    today: "2026-12-31",
    nowMin: hm(12),
    ...extra,
  });
  const fullDay = (date: string) => punch(date, hm(9), hm(18));
  const WEEK = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];

  it("월~금 8시간 + 토 4시간: 토요일의 4시간이 연장(주)로 옮겨진다", () => {
    const days = judgeRange(base([...WEEK.map(fullDay), punch("2026-12-05", hm(9), hm(14))]), "2026-11-30", "2026-12-06");
    const sat = days.find((d) => d.date === "2026-12-05")!;
    expect(sat.minutes).toMatchObject({ worked: 240, withinLegal: 0, regular: 0, overtimeWeekly: 240, overtimeDaily: 0 });
    const total = summarize(days);
    expect(total).toMatchObject({ workDays: 6, regular: 2400, withinLegal: 0, overtime: 240, worked: 2640 });
  });

  it("주 법정과 정확히 같으면 옮기지 않고, 1분 넘으면 1분만 옮긴다", () => {
    const exact = judgeRange(base(WEEK.map(fullDay)), "2026-11-30", "2026-12-06");
    expect(summarize(exact)).toMatchObject({ regular: 2400, overtime: 0 });
    const plusOne = judgeRange(base([...WEEK.map(fullDay), punch("2026-12-05", hm(9), hm(9, 1))]), "2026-11-30", "2026-12-06");
    expect(summarize(plusOne)).toMatchObject({ regular: 2400, withinLegal: 0, overtime: 1 });
  });

  it("이미 일 연장으로 센 분은 주 누적에 다시 넣지 않는다", () => {
    // 월~목 10시간(일 연장 2시간씩) + 금 8시간: 누적은 정규 480 × 5 = 2400 → 주 연장 0, 연장은 일 연장 480 뿐
    const punches = [...WEEK.slice(0, 4).map((d) => punch(d, hm(9), hm(20))), fullDay("2026-12-04")];
    expect(summarize(judgeRange(base(punches), "2026-11-30", "2026-12-06"))).toMatchObject({ regular: 2400, overtime: 480 });
  });

  it("휴일 근로와 유급휴가는 주 누적에 넣지 않는다", () => {
    const punches = [...WEEK.slice(0, 4).map(fullDay), punch("2026-12-05", hm(9), hm(14)), punch("2026-12-06", hm(9), hm(18))];
    const days = judgeRange(base(punches, { leaves: [{ startOn: "2026-12-04", endOn: "2026-12-04", unit: "full", type: "annual" }] }), "2026-11-30", "2026-12-06");
    // 누적 = 480 × 4 + 토 240 = 2160 < 2400 → 옮길 것 없음. 일요일 8시간은 휴일.
    expect(summarize(days)).toMatchObject({ regular: 1920, withinLegal: 240, overtime: 0, holiday: 480, paidLeaveDays: 1 });
  });

  it("소정 7시간 × 6일(월~토): 토요일에 정규에서 2시간이 연장(주)로 간다", () => {
    const sixDays: WorkTermSpec = { ...TERM_7H, workdays: [false, true, true, true, true, true, true] };
    const dates = [...WEEK, "2026-12-05"];
    const days = judgeRange(base(dates.map((d) => punch(d, hm(9), hm(17))), { terms: [sixDays] }), "2026-11-30", "2026-12-06");
    expect(days.find((d) => d.date === "2026-12-05")!.minutes).toMatchObject({ regular: 300, overtimeWeekly: 120 });
    expect(summarize(days)).toMatchObject({ regular: 2400, overtime: 120 });
  });

  it("주가 달을 넘으면 전월 기록을 읽는다: 12월 집계가 11-30(월)의 8시간을 누적에 넣는다", () => {
    const punches = [...WEEK.map(fullDay), punch("2026-12-05", hm(9), hm(14))];
    const december = judgeRange(base(punches), "2026-12-01", "2026-12-31");
    expect(december[0].date).toBe("2026-12-01");
    expect(summarize(december)).toMatchObject({ workDays: 5, regular: 1920, overtime: 240 });
    // 전월 기록을 넘기지 않으면 누적이 모자라 토요일이 법내 연장으로 남는다(그래서 조회가 주의 월요일부터 읽는다)
    const withoutNovember = judgeRange(base(punches.filter((p) => p.workDate >= "2026-12-01")), "2026-12-01", "2026-12-31");
    expect(summarize(withoutNovember)).toMatchObject({ regular: 1920, withinLegal: 240, overtime: 0 });
  });

  it("applyWeeklyOvertime: 주가 바뀌면 누적을 새로 센다", () => {
    const days = judgeRange(base([...WEEK.map(fullDay), punch("2026-12-05", hm(9), hm(14)), fullDay("2026-12-07")]), "2026-11-30", "2026-12-07");
    expect(days.at(-1)!.minutes).toMatchObject({ regular: 480, overtimeWeekly: 0 });
    expect(applyWeeklyOvertime([], 2400)).toEqual([]);
  });

  it("집계: 지각·조퇴·결근·누락·정정·유급/무급 휴가", () => {
    const days = judgeRange(
      base(
        [punch("2026-11-30", hm(9, 20), hm(18)), punch("2026-12-01", hm(9), hm(17), { corrected: true }), punch("2026-12-03", hm(9), null)],
        { leaves: [{ startOn: "2026-12-04", endOn: "2026-12-04", unit: "pm", type: "unpaid" }], today: "2026-12-10" },
      ),
      "2026-11-30",
      "2026-12-06",
    );
    expect(summarize(days)).toMatchObject({
      workDays: 2, lateCount: 1, lateMinutes: 20, earlyCount: 1, earlyMinutes: 60, absentDays: 2, missingOutCount: 1, correctedCount: 1, unpaidLeaveDays: 0.5, paidLeaveDays: 0,
      // 11-30 20분 + 12-01 60분 + 12-02 결근 480 + 12-04 무급 오후 반차 뒤 결근 480(무급휴가분 300 포함 — 유급휴가분만 뺀다)
      shortfall: 20 + 60 + 480 + 480,
    });
  });
});

describe("휴가 일수", () => {
  const holidays = new Set(["2026-12-02"]);

  it("기간 안의 소정근로일만 센다(휴무·회사 휴일 제외)", () => {
    const dates = leaveWorkDates({ startOn: "2026-11-30", endOn: "2026-12-07" }, [TERM], holidays);
    expect(dates).toEqual(["2026-11-30", "2026-12-01", "2026-12-03", "2026-12-04", "2026-12-07"]);
    expect(leaveDayCount("full", dates)).toBe(5);
  });

  it("반차는 0.5, 소정근로일이 아닌 날의 반차는 0", () => {
    expect(leaveDayCount("am", leaveWorkDates({ startOn: "2026-12-01", endOn: "2026-12-01" }, [TERM], holidays))).toBe(0.5);
    expect(leaveDayCount("pm", leaveWorkDates({ startOn: "2026-12-05", endOn: "2026-12-05" }, [TERM], holidays))).toBe(0);
    expect(leaveDayCount("am", leaveWorkDates({ startOn: "2026-12-02", endOn: "2026-12-02" }, [TERM], holidays))).toBe(0);
  });

  it("근무 형태가 바뀌면 날짜마다 그 날의 근무 형태로 센다. 근무 형태가 없는 날·퇴사일 뒤는 뺀다", () => {
    const later: WorkTermSpec = { ...TERM, effectiveFrom: "2026-12-03", workdays: [false, false, false, false, true, false, true] };
    expect(leaveWorkDates({ startOn: "2026-12-01", endOn: "2026-12-06" }, [TERM, later], new Set())).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-05"]);
    expect(leaveWorkDates({ startOn: "2025-12-29", endOn: "2026-01-02" }, [TERM], new Set())).toEqual(["2026-01-01", "2026-01-02"]);
    expect(leaveWorkDates({ startOn: "2026-11-30", endOn: "2026-12-04" }, [TERM], new Set(), { resignedOn: "2026-12-02" })).toEqual(["2026-11-30", "2026-12-01", "2026-12-02"]);
  });
});

describe("연차 잔여와 귀속", () => {
  const g2026 = { id: 1, days: 15, grantedOn: "2026-01-01", expiresOn: "2026-12-31" };
  const g2027 = { id: 2, days: 15, grantedOn: "2027-01-01", expiresOn: "2027-12-31" };

  it("부여 − 사용", () => {
    const b = computeLeaveBalance([g2026], [{ date: "2026-03-02", days: 1 }, { date: "2026-03-03", days: 0.5 }], "2026-06-01");
    expect(b).toMatchObject({ granted: 15, used: 1.5, remaining: 13.5, overuse: 0 });
  });

  it("해가 바뀌어 새로 부여하면 잔여는 새 부여 그대로다(지난해에 남은 것·초과 사용이 새 부여를 건드리지 않는다)", () => {
    const uses = [{ date: "2026-05-04", days: 3 }];
    expect(computeLeaveBalance([g2026, g2027], uses, "2027-01-02")).toMatchObject({ granted: 15, used: 0, remaining: 15, overuse: 0 });
    const over = Array.from({ length: 17 }, (_, i) => ({ date: `2026-06-${String(i + 1).padStart(2, "0")}`, days: 1 }));
    expect(computeLeaveBalance([g2026, g2027], over, "2027-01-02")).toMatchObject({ remaining: 15, overuse: 2 });
    expect(computeLeaveBalance([g2026, g2027], over, "2026-12-01")).toMatchObject({ granted: 15, remaining: 0, overuse: 2 });
  });

  it("만료가 빠른 부여부터 차감하고, 만료된 부여의 남은 일수는 잔여에 넣지 않는다", () => {
    const carry = { id: 3, days: 2, grantedOn: "2026-01-01", expiresOn: "2026-03-31" };
    const b = computeLeaveBalance([g2026, carry], [{ date: "2026-02-02", days: 1 }], "2026-02-10");
    expect(b.buckets.find((x) => x.id === 3)).toMatchObject({ used: 1, remaining: 1 });
    expect(b.remaining).toBe(16);
    expect(computeLeaveBalance([g2026, carry], [{ date: "2026-02-02", days: 1 }], "2026-04-01")).toMatchObject({ remaining: 15, granted: 15 });
    // 만료 뒤의 사용은 만료된 부여에 귀속되지 않는다
    expect(computeLeaveBalance([carry], [{ date: "2026-04-01", days: 1 }], "2026-04-02")).toMatchObject({ remaining: 0, overuse: 1 });
  });

  it("만료 없는 부여는 맨 뒤에 쓴다. 부여일 전의 사용은 귀속되지 않는다", () => {
    const opening = { id: 4, days: 3, grantedOn: "2026-01-01", expiresOn: null };
    const b = computeLeaveBalance([opening, g2026], [{ date: "2026-02-02", days: 1 }], "2026-02-10");
    expect(b.buckets.find((x) => x.id === 1)!.used).toBe(1);
    expect(b.buckets.find((x) => x.id === 4)!.used).toBe(0);
    expect(computeLeaveBalance([g2027], [{ date: "2026-12-30", days: 1 }], "2027-01-05")).toMatchObject({ remaining: 15, overuse: 1 });
  });

  it("조정(adjust): 양수는 부여처럼 더하고, 음수는 조정일의 사용처럼 뺀다", () => {
    const plus = { id: 5, days: 1.5, grantedOn: "2026-02-01", expiresOn: "2026-12-31" };
    expect(computeLeaveBalance([g2026, plus], [], "2026-03-01")).toMatchObject({ granted: 16.5, remaining: 16.5 });
    const minus = { id: 6, days: -2, grantedOn: "2026-02-01", expiresOn: null };
    expect(computeLeaveBalance([g2026, minus], [{ date: "2026-03-02", days: 1 }], "2026-03-10")).toMatchObject({ granted: 15, used: 3, remaining: 12, overuse: 0 });
    // 깎을 부여가 없으면 초과로 남는다
    expect(computeLeaveBalance([minus], [], "2026-03-10")).toMatchObject({ remaining: 0, overuse: 2 });
  });

  it("앞날의 승인된 휴가도 잔여에서 뺀다. 아직 시작하지 않은 부여는 잔여에 넣지 않는다", () => {
    expect(computeLeaveBalance([g2026], [{ date: "2026-12-24", days: 1 }], "2026-06-01").remaining).toBe(14);
    expect(computeLeaveBalance([g2026, g2027], [{ date: "2027-01-04", days: 1 }], "2026-12-01")).toMatchObject({ granted: 15, remaining: 15 });
    expect(computeLeaveBalance([g2026, g2027], [{ date: "2027-01-04", days: 1 }], "2027-01-01")).toMatchObject({ granted: 15, remaining: 14 });
  });

  it("퇴사일 뒤의 휴가 일자는 사용에서 빠진다(leaveWorkDates 의 bounds)", () => {
    const dates = leaveWorkDates({ startOn: "2026-12-01", endOn: "2026-12-04" }, [TERM], new Set(), { resignedOn: "2026-12-02" });
    const b = computeLeaveBalance([g2026], dates.map((date) => ({ date, days: 1 })), "2026-12-10");
    expect(b).toMatchObject({ used: 2, remaining: 13 });
  });
});

describe("주별 근로시간 표(시급제 직원의 주휴 판단 자료)", () => {
  const input = (punches: PunchSpec[], extra: Partial<EmployeeCalcInput> = {}): EmployeeCalcInput => ({ hiredOn: null, resignedOn: null, terms: [TERM], punches, leaves: [], holidays: [], settings: SETTINGS, today: "2026-12-31", nowMin: hm(12), ...extra });
  const table = (punches: PunchSpec[], month: string, extra: Partial<EmployeeCalcInput> = {}) => {
    const range = weeklyReadRange(month);
    const calc = input(punches, extra);
    return weeklyTable(judgeRange(calc, range.from, range.to), calc.terms, month, calc.today);
  };

  it("읽는 범위는 1일이 속한 주의 월요일부터 말일이 속한 주의 일요일까지다", () => {
    // 2026-11-01 = 일, 11-30 = 월
    expect(weeklyReadRange("2026-11")).toEqual({ from: "2026-10-26", to: "2026-12-06" });
    expect(weekEndOf("2026-11-30")).toBe("2026-12-06");
    expect(weeklyReadRange("2027-02")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
  });

  it("달을 넘는 주는 주휴일이 속한 달에 한 번만 실리고, 앞 달의 날까지 함께 센다", () => {
    const punches = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((d) => punch(d, hm(9), hm(18)));
    const november = table(punches, "2026-11");
    const december = table(punches, "2026-12");
    // 11/30(월) 주의 주휴일은 12/6 → 12월 표에만 있다
    expect(november.map((w) => w.restDate)).toEqual(["2026-11-01", "2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29"]);
    expect(december.map((w) => w.restDate)).toEqual(["2026-12-06", "2026-12-13", "2026-12-20", "2026-12-27"]);
    expect(december[0]).toEqual({ weekStart: "2026-11-30", weekEnd: "2026-12-06", restDate: "2026-12-06", scheduledDays: 5, workDays: 5, worked: 2400, absentDays: 0, unpaidLeaveDays: 0, paidLeaveDays: 0, missingOutCount: 0, perfect: true });
    // 11월 첫 줄은 10/26 주(주휴일 11/1): 기록이 없어 5일 결근
    expect(november[0]).toMatchObject({ weekStart: "2026-10-26", scheduledDays: 5, workDays: 0, absentDays: 5, perfect: false });
  });

  it("정각이 아닌 기록: 실근로 분을 그대로 더한다(반올림하지 않는다)", () => {
    // 월 09:07~17:53(휴게 60분 → 466분), 화 08:58~18:11(찍힌 대로 인정하는 설정 → 493분), 수~금 정시
    const rows = table([punch("2026-12-07", hm(9, 7), hm(17, 53)), punch("2026-12-08", hm(8, 58), hm(18, 11)), ...["2026-12-09", "2026-12-10", "2026-12-11"].map((d) => punch(d, hm(9), hm(18)))], "2026-12");
    const week = rows.find((w) => w.weekStart === "2026-12-07")!;
    expect(week).toMatchObject({ workDays: 5, worked: 466 + 493 + 480 * 3, absentDays: 0, perfect: true });
  });

  it("개근 판정: 결근·무급휴가가 있으면 아니고, 유급휴가·회사 휴일은 개근을 깨지 않으며, 퇴근 누락·아직 오지 않은 날이 있으면 보류한다", () => {
    const four = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"].map((d) => punch(d, hm(9), hm(18)));
    const weekOf = (rows: ReturnType<typeof table>) => rows.find((w) => w.weekStart === "2026-12-07")!;
    expect(weekOf(table(four, "2026-12"))).toMatchObject({ workDays: 4, absentDays: 1, perfect: false });
    const leave = (type: "annual" | "unpaid") => ({ leaves: [{ startOn: "2026-12-11", endOn: "2026-12-11", unit: "full" as const, type }] });
    expect(weekOf(table(four, "2026-12", leave("annual")))).toMatchObject({ workDays: 4, paidLeaveDays: 1, absentDays: 0, perfect: true });
    expect(weekOf(table(four, "2026-12", leave("unpaid")))).toMatchObject({ unpaidLeaveDays: 1, perfect: false });
    expect(weekOf(table(four, "2026-12", { holidays: [{ date: "2026-12-11", isPaid: true }] }))).toMatchObject({ scheduledDays: 4, workDays: 4, perfect: true });
    expect(weekOf(table([...four, punch("2026-12-11", hm(9), null)], "2026-12"))).toMatchObject({ missingOutCount: 1, perfect: null });
    // 오늘이 수요일이면 목·금은 아직 오지 않았다
    expect(weekOf(table(four.slice(0, 2), "2026-12", { today: "2026-12-09", nowMin: hm(8) }))).toMatchObject({ workDays: 2, perfect: null });
  });

  it("근무 형태가 없는 주는 표에 없다", () => {
    const rows = table([], "2026-12", { terms: [{ ...TERM, effectiveFrom: "2026-12-14" }] });
    expect(rows.map((w) => w.weekStart)).toEqual(["2026-12-14", "2026-12-21"]);
  });
});
