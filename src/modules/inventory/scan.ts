/**
 * LOT 번호·라벨 값·스캔 해석 규칙(순수 함수. 클라이언트 컴포넌트와 단위 테스트가 함께 쓴다).
 * 이 파일은 아무것도 import 하지 않는다. lib/clock 은 DB 풀을 끌고 오므로 날짜 더하기도 여기서 직접 한다.
 *
 * 라벨 값 규칙(M4 에서 정함)
 * - LOT 라벨 = 숫자 **정확히 10자리**: LOT id 를 0 으로 채운 9자리 + 검증 숫자 1자리(Luhn).
 *   한/영 상태와 무관하게 스캐너가 그대로 입력하도록 숫자만 쓴다(docs/devices.md).
 * - 품목 바코드(item_barcode)는 10자리를 쓸 수 없다(saveItem 이 거부). 그래서 길이만으로 둘이 구분된다.
 * - 10자리인데 검증 숫자가 틀리면 "알 수 없음"이다(손으로 잘못 친 번호가 다른 LOT 으로 읽히지 않게).
 */
export const LOT_LABEL_LENGTH = 10;
const LOT_LABEL_ID_DIGITS = LOT_LABEL_LENGTH - 1;
export const MAX_LABEL_LOT_ID = 10 ** LOT_LABEL_ID_DIGITS - 1;

/** Luhn 검증 숫자(오른쪽 끝에 붙일 한 자리) */
function luhnCheckDigit(payload: string): number {
  let total = 0;
  for (let i = 0; i < payload.length; i++) {
    let digit = payload.charCodeAt(payload.length - 1 - i) - 48;
    if (i % 2 === 0) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    total += digit;
  }
  return (10 - (total % 10)) % 10;
}

/** LOT id → 라벨에 찍는 숫자 10자리 */
export function lotLabelValue(lotId: number): string {
  if (!Number.isInteger(lotId) || lotId < 1 || lotId > MAX_LABEL_LOT_ID) {
    throw new Error(`라벨 값을 만들 수 없는 LOT id 입니다: ${lotId}`);
  }
  const payload = String(lotId).padStart(LOT_LABEL_ID_DIGITS, "0");
  return payload + String(luhnCheckDigit(payload));
}

/** 품목 바코드로 쓸 수 없는 모양인가(LOT 라벨 전용 길이) */
export function isLotLabelShape(value: string): boolean {
  return new RegExp(`^[0-9]{${LOT_LABEL_LENGTH}}$`).test(value);
}

export type ScanResult =
  | { kind: "lot"; barcode: string; lotId: number }
  | { kind: "item"; barcode: string }
  | { kind: "unknown"; raw: string };

/**
 * 스캔(또는 손 입력) 문자열을 해석한다. 모양만 본다(DB 조회는 호출하는 쪽이 한다).
 * - 숫자 10자리 + 검증 숫자 일치 → LOT 라벨
 * - 그 밖의 숫자(1~30자리) → 품목 바코드
 * - 나머지(빈 값, 글자 섞임, 검증 숫자 틀린 10자리) → 알 수 없음
 */
export function parseScan(input: string): ScanResult {
  const raw = input.trim();
  if (isLotLabelShape(raw)) {
    const payload = raw.slice(0, LOT_LABEL_ID_DIGITS);
    const lotId = Number(payload);
    if (lotId >= 1 && luhnCheckDigit(payload) === Number(raw[LOT_LABEL_LENGTH - 1])) return { kind: "lot", barcode: raw, lotId };
    return { kind: "unknown", raw };
  }
  if (/^[0-9]{1,30}$/.test(raw)) return { kind: "item", barcode: raw };
  return { kind: "unknown", raw };
}

// ── LOT 번호 ────────────────────────────────────────────────────────────────

/** "2026-11-10" → "261110" */
export function yymmdd(dateStr: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) throw new Error(`날짜 형식이 아닙니다: "${dateStr}"`);
  return dateStr.slice(2, 4) + dateStr.slice(5, 7) + dateStr.slice(8, 10);
}

/** LOT 번호 앞부분: {품목코드}-{YYMMDD}. 날짜는 제조일자, 모르면 입고일. */
export function lotNoPrefix(itemCode: string, dateStr: string): string {
  return `${itemCode}-${yymmdd(dateStr)}`;
}

/** lot_no = {품목코드}-{YYMMDD}-{seq}. seq 는 2자리로 채운다(100 이상은 그대로). */
export function formatLotNo(itemCode: string, dateStr: string, seq: number): string {
  if (!Number.isInteger(seq) || seq < 1) throw new Error(`LOT 순번이 올바르지 않습니다: ${seq}`);
  return `${lotNoPrefix(itemCode, dateStr)}-${String(seq).padStart(2, "0")}`;
}

/** 같은 앞부분을 가진 기존 LOT 번호들 다음 순번(비어 있으면 1). 형식이 다른 번호는 무시한다. */
export function nextLotSeq(prefix: string, existingLotNos: readonly string[]): number {
  let max = 0;
  for (const lotNo of existingLotNos) {
    if (!lotNo.startsWith(`${prefix}-`)) continue;
    const tail = lotNo.slice(prefix.length + 1);
    if (/^\d{1,9}$/.test(tail)) max = Math.max(max, Number(tail));
  }
  return max + 1;
}

/** 소비기한 자동 제안 = 제조일 + 품목의 소비기한 기준일수. 둘 중 하나라도 없으면 null. */
export function suggestExpiresOn(manufacturedOn: string | null, shelfLifeDays: number | null): string | null {
  if (!manufacturedOn || shelfLifeDays === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(manufacturedOn)) return null;
  const d = new Date(`${manufacturedOn}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + shelfLifeDays);
  return d.toISOString().slice(0, 10);
}

/**
 * 소비기한이 asOf 기준으로 지났는가. 소비기한 당일까지는 쓸 수 있다(다음 날부터 만료). 기한이 없으면 false.
 * 가용재고 판정(queries.ts 의 isExpired·isLotAvailable)과 기초재고 입력 화면의 경고가 이 함수 하나를 쓴다.
 */
export function isExpiredOn(expiresOn: string | null | undefined, asOf: string): boolean {
  return typeof expiresOn === "string" && expiresOn !== "" && expiresOn < asOf;
}

// ── 스캐너 입력 버퍼 ─────────────────────────────────────────────────────────

export type ScanKey = {
  key: string;
  /** 밀리초 시각(event.timeStamp) */
  at: number;
  /** 입력란(input·textarea·select·contenteditable)에 포커스가 있는가 */
  inEditable: boolean;
  /** Ctrl·Alt·Meta 가 함께 눌렸는가 */
  withModifier?: boolean;
};

/**
 * 키보드 방식 스캐너의 입력을 모으는 버퍼(useScanner 의 본체).
 * 규칙
 * - 입력란에 포커스가 있는 동안의 키는 무시하고 버퍼를 비운다(사람이 폼에 치는 중).
 * - 한 글자 키만 모은다. Enter 가 오면 모인 문자열을 돌려주고 비운다(minLength 미만이면 버린다).
 * - 키 사이가 maxGapMs 보다 벌어지면 앞의 것을 버린다(스캐너는 연달아 친다. 오래된 낱글자가 다음 스캔에 붙지 않게).
 */
export function createScanBuffer(options: { maxGapMs?: number; minLength?: number } = {}) {
  const maxGapMs = options.maxGapMs ?? 300;
  const minLength = options.minLength ?? 3;
  let buffer = "";
  let lastAt = 0;
  return {
    /** Enter 로 스캔이 끝났으면 그 문자열, 아니면 null */
    push(event: ScanKey): string | null {
      if (event.inEditable || event.withModifier) {
        buffer = "";
        return null;
      }
      if (buffer !== "" && event.at - lastAt > maxGapMs) buffer = "";
      lastAt = event.at;
      if (event.key === "Enter") {
        const done = buffer;
        buffer = "";
        return done.length >= minLength ? done : null;
      }
      if (event.key.length === 1 && event.key !== " ") buffer += event.key;
      return null;
    },
    peek(): string {
      return buffer;
    },
  };
}
