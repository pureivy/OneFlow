import type { DayResult, DayStatus, SettingField } from "./calc";

/**
 * 근태·휴가(M13)의 용어와 설정 키. import 는 `./calc`(순수)의 타입뿐이라 클라이언트 컴포넌트도 쓴다.
 * **법정 수치는 여기에도 없다.** 조사된 참고값은 docs/hr-setup.md 에만 있고, 실제 값은 설정 화면에서 출처·기준연도와 함께 넣는다.
 */
export const HR_SETUP_DOC = "docs/hr-setup.md";

/** app_setting 키. 법정 근거가 있는 값(daily·weekly·night)은 { value, source, baseYear } 모양으로 저장한다 */
export const ATTENDANCE_KEYS = {
  startOn: "attendance_start_on",
  dailyStatutory: "attendance_daily_statutory_minutes",
  weeklyStatutory: "attendance_weekly_statutory_minutes",
  nightWindow: "attendance_night_window",
  overtimeRecognition: "attendance_overtime_recognition",
  overtimeUnit: "attendance_overtime_unit_minutes",
  lateGrace: "attendance_late_grace_minutes",
  maxShiftHours: "attendance_max_shift_hours",
} as const;
export type AttendanceKeyName = keyof typeof ATTENDANCE_KEYS;

export const ATTENDANCE_KEY_LABELS: Record<AttendanceKeyName, string> = {
  startOn: "근태 기록 시작일",
  dailyStatutory: "법정 일 근로시간",
  weeklyStatutory: "법정 주 근로시간",
  nightWindow: "야간 시간대",
  overtimeRecognition: "연장 인정 방식",
  overtimeUnit: "연장 내림 단위",
  lateGrace: "지각 허용 분",
  maxShiftHours: "최대 근무 시간(퇴근 누락 기준)",
};

/** calc 의 설정 필드 → 설정 항목 */
export const SETTING_FIELD_KEY: Record<SettingField, AttendanceKeyName> = {
  startOn: "startOn",
  dailyStatutoryMin: "dailyStatutory",
  weeklyStatutoryMin: "weeklyStatutory",
  nightStartMin: "nightWindow",
  nightEndMin: "nightWindow",
  overtimeRecognition: "overtimeRecognition",
  overtimeUnitMin: "overtimeUnit",
  lateGraceMin: "lateGrace",
  maxShiftHours: "maxShiftHours",
};

/** 빠진 설정 필드 → 화면에 보일 항목 이름(중복 제거) */
export function missingSettingLabels(missing: readonly SettingField[]): string[] {
  return [...new Set(missing.map((field) => ATTENDANCE_KEY_LABELS[SETTING_FIELD_KEY[field]]))];
}

export const OVERTIME_RECOGNITION_LABELS = {
  as_punched: "찍힌 대로 인정",
  after_scheduled_end: "소정 시작 전 출근은 자르고, 종료 뒤만 인정",
} as const;

export const DAY_STATUS_LABELS: Record<DayStatus, string> = {
  out_of_scope: "기록 대상 아님",
  not_employed: "재직 기간 아님",
  no_term: "근무 형태 없음",
  off: "휴무",
  holiday: "회사 휴일",
  upcoming: "예정",
  normal: "정상",
  late: "지각",
  early: "조퇴",
  late_early: "지각·조퇴",
  absent: "결근",
  not_in: "미출근",
  working: "근무 중",
  leave: "휴가",
  holiday_work: "휴일 근무",
  missing_out: "퇴근 누락",
};

export type StatusTone = "neutral" | "primary" | "success" | "warning" | "danger";

export const DAY_STATUS_TONES: Record<DayStatus, StatusTone> = {
  out_of_scope: "neutral",
  not_employed: "neutral",
  no_term: "neutral",
  off: "neutral",
  holiday: "neutral",
  upcoming: "neutral",
  normal: "success",
  late: "warning",
  early: "warning",
  late_early: "warning",
  absent: "danger",
  not_in: "warning",
  working: "primary",
  leave: "primary",
  holiday_work: "primary",
  missing_out: "danger",
};

/** 하루의 판정 문구. 반차는 "반차(오전) · 정상"처럼 근무 판정을 덧붙인다 */
export function dayStatusText(day: Pick<DayResult, "status" | "halfLeave">): string {
  const base = DAY_STATUS_LABELS[day.status];
  if (!day.halfLeave) return base;
  return `반차(${day.halfLeave === "am" ? "오전" : "오후"}) · ${base}`;
}

export const LEAVE_TYPE_LABELS = { annual: "연차", paid: "유급휴가", unpaid: "무급휴가" } as const;
export const LEAVE_UNIT_LABELS = { full: "종일", am: "오전 반차", pm: "오후 반차" } as const;
export const LEAVE_STATUS_LABELS = { requested: "승인 대기", approved: "승인", rejected: "반려", cancelled: "취소" } as const;
export const LEAVE_STATUS_TONES: Record<keyof typeof LEAVE_STATUS_LABELS, StatusTone> = { requested: "warning", approved: "success", rejected: "danger", cancelled: "neutral" };
export const LEAVE_GRANT_KIND_LABELS = { opening: "도입 시점 잔여", grant: "부여", adjust: "조정" } as const;
export const ATTENDANCE_SOURCE_LABELS = { pad: "패드", web: "사무 화면", manual: "정정" } as const;
export const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"] as const;

/** 휴가 사유 입력 칸 아래의 안내(개인정보) */
export const LEAVE_REASON_HINT = "선택 입력입니다. 진단명 등 건강 정보는 적지 마세요.";
export const MISTAKEN_CLOCK_OUT_HINT = "잘못 누른 퇴근은 다시 출근으로 바꿀 수 없습니다. 관리 담당에게 정정을 요청해 주세요.";
export const CORRECTION_REQUEST_MESSAGE = "닫을 수 있는 출근 기록이 없습니다. 관리 담당에게 정정을 요청해 주세요.";

/** 일수 표시: 1 → "1", 0.5 → "0.5", 15.0 → "15" */
export function formatDays(days: number | string): string {
  const n = typeof days === "string" ? Number(days) : days;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}
