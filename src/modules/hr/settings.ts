import { like } from "drizzle-orm";
import { appSetting } from "@/db/schema";
import { getDb, type DbOrTx } from "@/lib/db";
import { resolveSettings, type AttendanceSettings, type OvertimeRecognition, type RawAttendanceSettings, type SettingField } from "./calc";
import { ATTENDANCE_KEYS, missingSettingLabels } from "./labels";

/**
 * 근태 설정 읽기(app_setting 의 `attendance_%`). 기본 시드에 없고, 코드에 기본값도 없다 — 없는 값은 null 로 돌려준다.
 * 법정 근거가 있는 값(일·주 법정 근로시간, 야간 시간대)은 { value, source, baseYear } 로 저장돼 있다.
 */
export type LegalMeta = { source: string; baseYear: number };

export type AttendanceSettingsView = {
  raw: RawAttendanceSettings;
  /** 모두 채워졌을 때만 있다 */
  settings: AttendanceSettings | null;
  missing: SettingField[];
  /** 빠진 항목의 화면 이름 */
  missingLabels: string[];
  legal: { dailyStatutory: LegalMeta | null; weeklyStatutory: LegalMeta | null; nightWindow: LegalMeta | null };
};

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

function legalOf(value: unknown): { value: unknown; meta: LegalMeta } | null {
  if (typeof value !== "object" || value === null) return null;
  const { value: inner, source, baseYear } = value as Record<string, unknown>;
  if (typeof source !== "string" || source.trim() === "" || !isInt(baseYear, 1900, 9999)) return null;
  return { value: inner, meta: { source, baseYear } };
}

/** 저장된 값들 → 설정. 모양이 맞지 않는 값은 없는 것으로 본다(잘못된 값으로 계산하지 않는다). */
export function parseAttendanceSettings(stored: ReadonlyMap<string, unknown>): AttendanceSettingsView {
  const daily = legalOf(stored.get(ATTENDANCE_KEYS.dailyStatutory));
  const weekly = legalOf(stored.get(ATTENDANCE_KEYS.weeklyStatutory));
  const night = legalOf(stored.get(ATTENDANCE_KEYS.nightWindow));
  const nightValue = (night?.value ?? null) as { startMin?: unknown; endMin?: unknown } | null;
  const nightOk = nightValue !== null && isInt(nightValue.startMin, 0, 1439) && isInt(nightValue.endMin, 0, 1439) && nightValue.startMin !== nightValue.endMin;
  const startOn = stored.get(ATTENDANCE_KEYS.startOn);
  const recognition = stored.get(ATTENDANCE_KEYS.overtimeRecognition);
  const unit = stored.get(ATTENDANCE_KEYS.overtimeUnit);
  const grace = stored.get(ATTENDANCE_KEYS.lateGrace);
  const maxShift = stored.get(ATTENDANCE_KEYS.maxShiftHours);
  const raw: RawAttendanceSettings = {
    startOn: typeof startOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(startOn) ? startOn : null,
    dailyStatutoryMin: daily && isInt(daily.value, 1, 1440) ? daily.value : null,
    weeklyStatutoryMin: weekly && isInt(weekly.value, 1, 10080) ? weekly.value : null,
    nightStartMin: nightOk ? (nightValue.startMin as number) : null,
    nightEndMin: nightOk ? (nightValue.endMin as number) : null,
    overtimeRecognition: recognition === "as_punched" || recognition === "after_scheduled_end" ? (recognition as OvertimeRecognition) : null,
    overtimeUnitMin: isInt(unit, 1, 240) ? unit : null,
    lateGraceMin: isInt(grace, 0, 240) ? grace : null,
    maxShiftHours: isInt(maxShift, 1, 48) ? maxShift : null,
  };
  const { settings, missing } = resolveSettings(raw);
  return {
    raw,
    settings,
    missing,
    missingLabels: missingSettingLabels(missing),
    legal: {
      dailyStatutory: raw.dailyStatutoryMin !== null ? (daily?.meta ?? null) : null,
      weeklyStatutory: raw.weeklyStatutoryMin !== null ? (weekly?.meta ?? null) : null,
      nightWindow: nightOk ? (night?.meta ?? null) : null,
    },
  };
}

export async function getAttendanceSettings(db: DbOrTx = getDb()): Promise<AttendanceSettingsView> {
  const rows = await db.select({ key: appSetting.key, value: appSetting.value }).from(appSetting).where(like(appSetting.key, "attendance\\_%"));
  return parseAttendanceSettings(new Map(rows.map((r) => [r.key, r.value])));
}
