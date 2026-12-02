import { dec, toAmount } from "@/lib/decimal";

/**
 * 이카운트(ECOUNT ERP) "웹자료올리기"에 붙여넣을 자료의 순수 로직. import 는 lib/decimal 뿐이라 클라이언트·서버·단위 테스트가 함께 쓴다.
 *
 * 이카운트의 판매입력·구매입력 > [웹자료올리기]는 파일을 받지 않는다. 엑셀 서식의 **2행부터(머리글 제외)** 셀을 복사해 붙여넣는다
 * (= 탭으로 칸, 줄바꿈으로 줄을 나눈 글). 서식의 열 구성은 회사 계정마다 달라서 여기서 정하지 않는다:
 * 사용자가 자기 서식의 머리글 줄을 붙여넣으면(`parseHeaderPaste`) 머리글마다 넣을 값을 별칭 표로 짝짓고(`matchHeader`),
 * 그 열 배열(`EcountColumn[]`)을 app_setting 에 저장해 두었다가 그 순서대로 내보낸다.
 *
 * 규칙(정본. docs/export-formats.md 의 "이카운트 올리기 자료"에 같은 내용을 적는다)
 * - **열의 위치가 곧 뜻이다.** 머리글이 비었거나 같은 이름이 두 번 나와도 열을 지우거나 합치지 않는다(오른쪽 열이 밀린다).
 *   맨 뒤의 빈 칸만 버린다.
 * - 짝짓기는 공백·괄호·대소문자를 지운 뒤의 **완전 일치**다("단가(vat포함)" ≠ "단가", "거래처코드" ≠ "거래처").
 *   못 찾은 머리글은 "비워 둠"(빈 칸)이다. 뜻이 모호한 머리글("거래처"·"품목"·"구분"·"창고")은 값을 **제안만** 하고
 *   사람이 확인해야 저장된다(`needsConfirm`·`unconfirmedColumns`).
 * - 일자는 8자리(YYYYMMDD). 순번은 자료 안에서 1부터, 같은 전표(판매 = 매출 1건, 구매 = 같은 입고번호)의 줄은 같은 순번.
 *   전표가 9,999건을 넘으면 만들지 않는다(순번은 4자리).
 * - 원화 금액은 정수다: 줄마다 원 단위로 반올림(사사오입)하고, **전표의 마지막 줄에서 전표 합계(머리 금액의 반올림)와 맞춘다.**
 *   원화 매출·매입은 줄 금액이 이미 원 단위라 저장된 값 그대로다. 외화 매출만 줄의 원화 환산에 원 미만이 있어 이 규칙이 실제로 쓰인다.
 * - 원화 전표는 통화·환율·외화금액 칸을 비운다. 외화 전표의 단가는 외화 단가, 공급가액은 원화 환산이다.
 * - 영세율 = 해외 거래처이면서 전표의 부가세가 0. 거래처 지역과 부가세가 어긋나면(국내·부가세 0, 해외·부가세 있음) 과세 코드를 넣고 경고한다.
 *   거래유형 코드는 판매·구매가 따로다(이카운트의 부가세유형 선택지가 판매입력과 구매입력에서 다르다).
 * - 칸 안의 탭·줄바꿈은 빈칸으로 바꾼다. 수식 방지용 ' 는 붙이지 않는다(이카운트에 글자로 들어간다).
 *   큰따옴표는 바꾸지 않되, 큰따옴표로 시작하는 칸이 있는 줄에는 경고를 붙인다(`quoteWarnings`).
 */
export const ECOUNT_KINDS = ["sales", "purchases"] as const;
export type EcountKind = (typeof ECOUNT_KINDS)[number];
export const ECOUNT_KIND_LABELS: Record<EcountKind, string> = { sales: "판매", purchases: "구매" };

export function isEcountKind(value: unknown): value is EcountKind {
  return typeof value === "string" && (ECOUNT_KINDS as readonly string[]).includes(value);
}

/** 열에 넣을 수 있는 OneFlow 값 */
export const ECOUNT_SOURCES = [
  "date",
  "seq",
  "partnerCode",
  "partnerName",
  "warehouse",
  "vatType",
  "currency",
  "exchangeRate",
  "itemCode",
  "itemName",
  "spec",
  "qty",
  "unitPrice",
  "unitPriceVat",
  "supplyForeign",
  "supplyKrw",
  "vat",
  "note",
  "docNo",
] as const;
export type EcountSource = (typeof ECOUNT_SOURCES)[number];

export const ECOUNT_SOURCE_LABELS: Record<EcountSource, string> = {
  date: "일자(8자리)",
  seq: "순번",
  partnerCode: "거래처코드",
  partnerName: "거래처명",
  warehouse: "창고코드(이카운트)",
  vatType: "거래유형 코드",
  currency: "통화 코드",
  exchangeRate: "환율",
  itemCode: "품목코드",
  itemName: "품목명",
  spec: "규격",
  qty: "수량",
  unitPrice: "단가",
  unitPriceVat: "단가(부가세 포함)",
  supplyForeign: "외화금액",
  supplyKrw: "공급가액(원화)",
  vat: "부가세",
  note: "적요(OneFlow 문서번호)",
  docNo: "OneFlow 문서번호",
};

/** 머리글 → 값의 별칭 표. 비교는 `normalizeHeader` 를 거친 완전 일치다. `docNo` 는 자동으로 짝짓지 않는다(직접 고를 때만). */
const ALIASES: Partial<Record<EcountSource, string[]>> = {
  date: ["일자", "판매일자", "구매일자", "전표일자"],
  seq: ["순번"],
  partnerCode: ["거래처코드"],
  partnerName: ["거래처명", "거래처"],
  warehouse: ["출하창고", "입고창고", "창고", "창고코드"],
  vatType: ["거래유형", "구분(거래유형)", "구분"],
  currency: ["통화", "외화종류"],
  exchangeRate: ["환율"],
  itemCode: ["품목코드"],
  itemName: ["품목명", "품목"],
  spec: ["규격"],
  qty: ["수량"],
  unitPrice: ["단가"],
  unitPriceVat: ["단가(vat포함)"],
  supplyKrw: ["공급가액", "공급가액(원화)"],
  supplyForeign: ["외화금액", "공급가액[외화]", "공급가액(외화)"],
  vat: ["부가세"],
  note: ["적요"],
};

/** 공백(전각·줄바꿈 없는 공백 포함)과 괄호(반각·전각)를 지우고 소문자로 맞춘다. */
export function normalizeHeader(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\s ​﻿]+/g, "")
    .replace(/[()[\]{}<>〔〕【】「」]/g, "")
    .toLowerCase();
}

const ALIAS_INDEX: Map<string, EcountSource> = new Map(
  (Object.entries(ALIASES) as [EcountSource, string[]][]).flatMap(([source, names]) => names.map((name) => [normalizeHeader(name), source] as const)),
);

/** 머리글 하나에 넣을 값. 별칭 표에 없으면 null("비워 둠") */
export function matchHeader(header: string): EcountSource | null {
  return ALIAS_INDEX.get(normalizeHeader(header)) ?? null;
}

/**
 * 뜻이 모호한 머리글: 코드를 받는 칸인지 이름을 받는 칸인지(거래처·품목·창고), 무엇의 구분인지(구분) 머리글만으로는 알 수 없다.
 * 별칭 표의 값을 **제안**하되 사람이 확인하기 전에는 저장하지 않는다.
 */
const AMBIGUOUS_HEADERS: ReadonlySet<string> = new Set(["거래처", "품목", "구분", "창고"].map((name) => normalizeHeader(name)));

export function isAmbiguousHeader(header: string): boolean {
  return AMBIGUOUS_HEADERS.has(normalizeHeader(header));
}

/** 한 열의 설정: 머리글(사용자 서식의 글자 그대로)과 넣을 값. `blank` = 비워 둠, `fixed` = 모든 줄에 같은 글자. `confirmed` = 모호한 머리글의 제안을 사람이 확인했다 */
export type EcountColumn = { header: string; source: EcountSource | "blank" | "fixed"; fixed?: string; confirmed?: true };

/** 모호한 머리글에 별칭 표의 제안이 그대로 들어 있는 열인가(다른 값을 직접 골랐거나 비워 둔 열은 확인이 필요 없다). */
export function needsConfirm(column: EcountColumn): boolean {
  return isAmbiguousHeader(column.header) && column.source === matchHeader(column.header);
}

/** 확인하지 않은 모호한 열의 위치(0부터). 하나라도 있으면 저장하지 않는다. */
export function unconfirmedColumns(columns: readonly EcountColumn[]): number[] {
  return columns.flatMap((c, index) => (needsConfirm(c) && c.confirmed !== true ? [index] : []));
}

export const ECOUNT_MAX_COLUMNS = 80;
export const ECOUNT_MAX_HEADER_LENGTH = 100;
export const ECOUNT_MAX_FIXED_LENGTH = 100;

/**
 * 붙여넣은 글을 엑셀 클립보드 규칙으로 줄·칸으로 나눈다. 칸이 큰따옴표로 **시작하고** 닫는 따옴표 바로 뒤가 탭·줄바꿈·글의 끝이면
 * 따옴표 칸이다(안의 탭·줄바꿈은 칸의 일부, `""` 는 `"`). 짝이 맞지 않으면 따옴표를 글자 그대로 읽는다.
 */
function tokenizePaste(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let i = 0;
  const n = text.length;
  for (;;) {
    let cell: string | null = null;
    if (text[i] === '"') {
      let j = i + 1;
      let buf = "";
      while (j < n) {
        if (text[j] === '"') {
          if (text[j + 1] === '"') {
            buf += '"';
            j += 2;
            continue;
          }
          break;
        }
        buf += text[j];
        j += 1;
      }
      if (j < n && (j + 1 === n || text[j + 1] === "\t" || text[j + 1] === "\r" || text[j + 1] === "\n")) {
        cell = buf;
        i = j + 1;
      }
    }
    if (cell === null) {
      let j = i;
      while (j < n && text[j] !== "\t" && text[j] !== "\r" && text[j] !== "\n") j += 1;
      cell = text.slice(i, j);
      i = j;
    }
    row.push(cell);
    if (i >= n) break;
    if (text[i] === "\t") {
      i += 1;
      continue;
    }
    i += text[i] === "\r" && text[i + 1] === "\n" ? 2 : 1;
    rows.push(row);
    row = [];
  }
  rows.push(row);
  return rows;
}

/**
 * 붙여넣은 머리글 글 → 머리글 배열.
 * - 칸이 둘 이상인(탭이 든) 줄이 있으면 **그 첫 줄만** 머리글 한 줄로 읽는다(자료 줄까지 함께 복사한 경우 나머지는 버리고 `ignoredLines` 로 알린다).
 * - 탭이 하나도 없으면 줄마다 머리글 하나로 읽는다(빈 줄은 건너뛴다).
 * - 엑셀은 칸 안에 줄바꿈이 있는 머리글(예: "일자⏎(YYYYMMDD)")을 큰따옴표로 감싸 복사한다. 그런 칸은 한 칸으로 읽고 안의 줄바꿈은 빈칸으로 바꾼다.
 * - 칸마다 앞뒤 공백을 지운다. 가운데의 빈 칸은 열로 남기고 맨 뒤의 빈 칸만 버린다.
 */
export function parseHeaderPaste(text: string): { headers: string[]; ignoredLines: number } {
  const rows = tokenizePaste(text.replace(/^\uFEFF/, "")).map((row) => row.map(cleanCell));
  const nonEmpty = rows.filter((row) => row.some((cell) => cell !== ""));
  if (nonEmpty.length === 0) return { headers: [], ignoredLines: 0 };
  const tabbed = nonEmpty.find((row) => row.length > 1);
  let headers: string[];
  let ignoredLines = 0;
  if (tabbed !== undefined) {
    headers = [...tabbed];
    ignoredLines = nonEmpty.length - 1;
  } else {
    headers = nonEmpty.map((row) => row[0]);
  }
  while (headers.length > 0 && headers[headers.length - 1] === "") headers.pop();
  return { headers, ignoredLines };
}

/** 머리글 배열 → 열 설정(자동 짝짓기). 같은 머리글이 두 번 나와도 각각 열로 남고 같은 값이 들어간다. 모호한 머리글은 제안만 들어가고 `confirmed` 가 없다. */
export function columnsFromHeaders(headers: readonly string[]): EcountColumn[] {
  return headers.map((header) => ({ header, source: matchHeader(header) ?? "blank" }));
}

/** 두 번 이상 나온 머리글(화면 안내용). 빈 머리글은 세지 않는다. */
export function duplicateHeaders(columns: readonly EcountColumn[]): string[] {
  const seen = new Map<string, { header: string; count: number }>();
  for (const c of columns) {
    const key = normalizeHeader(c.header);
    if (key === "") continue;
    const entry = seen.get(key) ?? { header: c.header, count: 0 };
    entry.count += 1;
    seen.set(key, entry);
  }
  return [...seen.values()].filter((e) => e.count > 1).map((e) => e.header);
}

/** 저장 전 기본 열 구성. **추정이다** — 실제 서식은 회사 계정마다 다르다(화면에 그렇게 적는다). */
export const DEFAULT_ECOUNT_HEADERS = ["일자", "순번", "거래처코드", "거래처명", "창고", "거래유형", "통화", "환율", "품목코드", "품목명", "규격", "수량", "단가", "외화금액", "공급가액", "부가세", "적요"] as const;
export const DEFAULT_ECOUNT_COLUMNS: readonly EcountColumn[] = columnsFromHeaders(DEFAULT_ECOUNT_HEADERS);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** 저장된(또는 폼이 보낸) 열 배열을 확인한다. 모양이 맞지 않으면 null(부르는 쪽이 기본 구성으로 돌아간다). */
export function sanitizeColumns(value: unknown): EcountColumn[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > ECOUNT_MAX_COLUMNS) return null;
  const out: EcountColumn[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.header !== "string" || typeof raw.source !== "string") return null;
    const header = cleanCell(raw.header);
    if (header.length > ECOUNT_MAX_HEADER_LENGTH) return null;
    if (raw.source === "blank") out.push({ header, source: "blank" });
    else if (raw.source === "fixed") {
      if (typeof raw.fixed !== "string") return null;
      const fixed = cleanCell(raw.fixed);
      if (fixed.length > ECOUNT_MAX_FIXED_LENGTH) return null;
      out.push({ header, source: "fixed", fixed });
    } else if ((ECOUNT_SOURCES as readonly string[]).includes(raw.source)) {
      const column: EcountColumn = { header, source: raw.source as EcountSource };
      // 확인 표시는 필요한 열(모호한 머리글 + 제안 그대로)에만 남긴다
      if (raw.confirmed === true && needsConfirm(column)) column.confirmed = true;
      out.push(column);
    } else return null;
  }
  return out;
}

export type EcountVatCodes = { taxable: string; zero: string };

/** 공통 설정(이카운트 쪽 코드). 비운 값은 그 칸을 비워 이카운트의 기본값이 적용되게 한다. */
export type EcountCommon = {
  /** 이카운트 창고코드 기본값 */
  defaultWarehouse: string;
  /** OneFlow 창고코드 → 이카운트 창고코드(없으면 기본값) */
  warehouseMap: Record<string, string>;
  /**
   * 거래유형(부가세유형) 코드. **판매와 구매가 따로다**(이카운트의 선택지가 판매입력과 구매입력에서 다르다).
   * `taxable` = 과세, `zero` = 부가세 0 인 해외 거래처 전표(판매는 영세율, 구매는 해외 공급처 매입 — 수입 등)
   */
  vatType: Record<EcountKind, EcountVatCodes>;
  /** OneFlow 통화 코드 → 이카운트 외화 코드(없으면 OneFlow 코드 그대로) */
  currencyMap: Record<string, string>;
};

export const DEFAULT_ECOUNT_COMMON: EcountCommon = { defaultWarehouse: "", warehouseMap: {}, vatType: { sales: { taxable: "", zero: "" }, purchases: { taxable: "", zero: "" } }, currencyMap: {} };
export const ECOUNT_MAX_CODE_LENGTH = 30;
const MAX_MAP_ENTRIES = 100;

function sanitizeCode(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const text = cleanCell(value);
  return text.length > ECOUNT_MAX_CODE_LENGTH ? null : text;
}

function sanitizeMap(value: unknown): Record<string, string> | null {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_MAP_ENTRIES) return null;
  const out: Record<string, string> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = cleanCell(rawKey);
    const code = sanitizeCode(rawValue);
    if (key === "" || key.length > ECOUNT_MAX_CODE_LENGTH || code === null) return null;
    if (code !== "") out[key] = code;
  }
  return out;
}

/** 저장된(또는 폼이 보낸) 공통 설정을 확인한다. 모양이 맞지 않으면 null. */
export function sanitizeCommon(value: unknown): EcountCommon | null {
  if (!isRecord(value)) return null;
  const defaultWarehouse = sanitizeCode(value.defaultWarehouse);
  const warehouseMap = sanitizeMap(value.warehouseMap);
  const currencyMap = sanitizeMap(value.currencyMap);
  if (value.vatType !== undefined && value.vatType !== null && !isRecord(value.vatType)) return null;
  const rawVat = isRecord(value.vatType) ? value.vatType : {};
  const vatCodes = (raw: unknown): EcountVatCodes | null => {
    if (raw === undefined || raw === null) return { taxable: "", zero: "" };
    if (!isRecord(raw)) return null;
    const taxable = sanitizeCode(raw.taxable);
    const zero = sanitizeCode(raw.zero);
    return taxable === null || zero === null ? null : { taxable, zero };
  };
  const sales = vatCodes(rawVat.sales);
  const purchases = vatCodes(rawVat.purchases);
  if (defaultWarehouse === null || sales === null || purchases === null || warehouseMap === null || currencyMap === null) return null;
  return { defaultWarehouse, warehouseMap, vatType: { sales, purchases }, currencyMap };
}

// ───────────────────────── 줄 만들기 ─────────────────────────

/** 전표의 줄 1개(판매 = 매출의 품목 줄, 구매 = 매입 1건). 금액·수량은 DB 의 숫자 문자열 */
export type EcountDocLine = {
  itemCode: string;
  itemName: string;
  spec: string | null;
  qty: string;
  /** 문서 통화 단가 */
  unitPrice: string;
  /** 문서 통화 공급가·부가세 */
  supplyAmount: string;
  vatAmount: string;
  /** 공급가의 원화 환산(원화 문서는 supplyAmount 와 같다) */
  supplyAmountKrw: string;
  /** 이 줄이 나간(들어온) OneFlow 창고코드. 판매 줄은 여러 창고에서 나갔을 수 있다 */
  warehouseCodes: string[];
};

/** 전표 1건(판매 = 매출 1건, 구매 = 같은 입고번호의 매입들) */
export type EcountDoc = {
  /** YYYY-MM-DD */
  date: string;
  /** OneFlow 문서번호(매출번호·입고번호) */
  docNo: string;
  /** 적요에 넣을 글 */
  note: string;
  partnerCode: string;
  partnerName: string;
  currency: string;
  exchangeRate: string;
  /** 해외 거래처인가(지금의 거래처 기준정보). 영세율 = 해외이면서 전표의 부가세가 0 */
  overseas: boolean;
  /** 머리의 원화 공급가·부가세(줄 합을 맞추는 기준) */
  supplyAmountKrw: string;
  vatAmountKrw: string;
  lines: EcountDocLine[];
};

export type EcountRow = { values: Record<EcountSource, string>; warnings: string[] };
export type EcountSummary = { lineCount: number; voucherCount: number; supply: string; vat: string; total: string };
export type EcountBuild = { ok: true; rows: EcountRow[]; summary: EcountSummary } | { ok: false; error: string };

export const ECOUNT_MAX_SEQ = 9999;
export const ECOUNT_SEQ_OVERFLOW_MESSAGE = `전표가 ${ECOUNT_MAX_SEQ.toLocaleString("ko-KR")}건을 넘습니다. 이카운트의 순번은 4자리까지라 한 번에 올릴 수 없습니다. 기간을 나눠 만들어 주세요.`;
/** 구매 수량의 소수 자릿수 한도(이카운트 Open API 기준. 엑셀 서식의 한도는 확인하지 못했다) */
export const ECOUNT_PURCHASE_QTY_SCALE = 2;

/** "2026-12-01" → "20261201" */
export function ecountDate(day: string): string {
  return day.replace(/-/g, "");
}

/** 숫자 문자열에서 뒤의 0 을 뗀다("30000.00" → "30000", "1.250" → "1.25"). 천 단위 쉼표 없음 */
export function plainNumber(value: string): string {
  return dec(value).toString();
}

const wonOf = (value: string | ReturnType<typeof dec>) => dec(value).round(0, 1);
const decimalsOf = (value: string) => {
  const text = plainNumber(value);
  const dot = text.indexOf(".");
  return dot < 0 ? 0 : text.length - dot - 1;
};

/**
 * 줄 금액(원 단위 반올림)의 합이 `target`(전표 머리 금액의 원 단위 반올림)과 같아지도록 마지막 줄에서 차이를 맞춘다.
 * 원화 문서는 줄 금액이 이미 원 단위이고 머리가 줄의 합이라 아무것도 바뀌지 않는다.
 */
export function allocateWon(lineAmounts: readonly string[], target: string): string[] {
  const rounded = lineAmounts.map((a) => wonOf(a));
  if (rounded.length === 0) return [];
  const sum = rounded.reduce((s, a) => s.plus(a), dec(0));
  const last = rounded.length - 1;
  rounded[last] = rounded[last].plus(wonOf(target).minus(sum));
  return rounded.map((a) => a.toString());
}

function warehouseOf(codes: readonly string[], common: EcountCommon): { code: string; mixed: boolean } {
  const mapped = [...new Set(codes.map((c) => common.warehouseMap[c] || common.defaultWarehouse))];
  if (mapped.length === 1) return { code: mapped[0], mixed: false };
  if (mapped.length === 0) return { code: common.defaultWarehouse, mixed: false };
  return { code: common.defaultWarehouse, mixed: true };
}

/** 전표들 → 줄(값은 모두 글자). 전표 순서대로 순번 1, 2, … 를 준다. */
export function buildEcountRows(kind: EcountKind, docs: readonly EcountDoc[], common: EcountCommon): EcountBuild {
  if (docs.length > ECOUNT_MAX_SEQ) return { ok: false, error: ECOUNT_SEQ_OVERFLOW_MESSAGE };
  const rows: EcountRow[] = [];
  let supply = dec(0);
  let vat = dec(0);
  let vouchers = 0;
  for (const doc of docs) {
    if (doc.lines.length === 0) continue;
    vouchers += 1;
    const foreign = doc.currency !== "KRW";
    const vatZero = dec(doc.vatAmountKrw).eq(0);
    const zeroRated = doc.overseas && vatZero;
    // 거래처 지역(지금의 기준정보)과 얼어 있는 부가세가 어긋난 전표: 영세율 코드를 넣지 않고 첫 줄에서 알린다
    const vatMismatch = doc.overseas && !vatZero ? "해외 거래처인데 부가세가 있는 전표입니다. 과세 거래유형 코드를 넣었습니다 — 거래유형을 확인하세요." : !doc.overseas && vatZero && !dec(doc.supplyAmountKrw).eq(0) ? "국내 거래처인데 부가세가 0 인 전표입니다. 과세 거래유형 코드를 넣었습니다 — 거래유형을 확인하세요." : null;
    const codes = common.vatType[kind];
    const supplies = allocateWon(doc.lines.map((l) => l.supplyAmountKrw), doc.supplyAmountKrw);
    const vats = allocateWon(doc.lines.map((l) => dec(l.vatAmount).times(doc.exchangeRate).toString()), doc.vatAmountKrw);
    doc.lines.forEach((line, index) => {
      const warnings: string[] = [];
      if (index === 0 && vatMismatch) warnings.push(vatMismatch);
      const wh = warehouseOf(line.warehouseCodes, common);
      if (wh.mixed) warnings.push("이카운트 창고가 다른 여러 창고에서 나간 줄입니다. 기본 창고코드를 넣었습니다.");
      if (kind === "purchases" && decimalsOf(line.qty) > ECOUNT_PURCHASE_QTY_SCALE) warnings.push(`수량 ${plainNumber(line.qty)} 이 소수 ${ECOUNT_PURCHASE_QTY_SCALE}자리를 넘습니다. 이카운트가 받지 않을 수 있습니다.`);
      if (!foreign && decimalsOf(line.unitPrice) > 0) warnings.push(`원화 단가 ${plainNumber(line.unitPrice)} 에 소수가 있습니다.`);
      const taxed = !zeroRated && !dec(line.vatAmount).eq(0);
      // 부가세 포함 단가: 원화는 원 단위(이카운트의 원화 단가는 정수), 외화는 소수 둘째 자리
      const priceVat = taxed ? dec(line.unitPrice).times("1.1").round(foreign ? 2 : 0, 1).toString() : plainNumber(line.unitPrice);
      supply = supply.plus(supplies[index]);
      vat = vat.plus(vats[index]);
      rows.push({
        warnings,
        values: {
          date: ecountDate(doc.date),
          seq: String(vouchers),
          partnerCode: doc.partnerCode,
          partnerName: doc.partnerName,
          warehouse: wh.code,
          vatType: zeroRated ? codes.zero : codes.taxable,
          currency: foreign ? common.currencyMap[doc.currency] || doc.currency : "",
          exchangeRate: foreign ? plainNumber(doc.exchangeRate) : "",
          itemCode: line.itemCode,
          itemName: line.itemName,
          spec: line.spec ?? "",
          qty: plainNumber(line.qty),
          unitPrice: plainNumber(line.unitPrice),
          unitPriceVat: priceVat,
          supplyForeign: foreign ? plainNumber(line.supplyAmount) : "",
          supplyKrw: supplies[index],
          vat: vats[index],
          note: doc.note,
          docNo: doc.docNo,
        },
      });
    });
  }
  return { ok: true, rows, summary: { lineCount: rows.length, voucherCount: vouchers, supply: toAmount(supply), vat: toAmount(vat), total: toAmount(supply.plus(vat)) } };
}

// ───────────────────────── 내보내는 글 ─────────────────────────

/** 칸 안의 탭·줄바꿈을 빈칸으로 바꾸고 앞뒤 공백을 지운다(탭·줄바꿈이 남으면 붙여넣을 때 칸·줄이 밀린다). */
export function cleanCell(value: string): string {
  return value.replace(/[\t\r\n\v\f]+/g, " ").trim();
}

/** 열 설정대로 줄을 칸 배열로 바꾼다(머리글 없음). */
export function renderEcountRows(columns: readonly EcountColumn[], rows: readonly EcountRow[]): string[][] {
  return rows.map((row) => columns.map((c) => cleanCell(c.source === "blank" ? "" : c.source === "fixed" ? (c.fixed ?? "") : row.values[c.source])));
}

/** 붙여넣기 글: 칸은 탭, 줄은 `eol`. 머리글·BOM·따옴표·수식 방지 접두가 없다. 마지막 줄 뒤에는 줄바꿈을 붙이지 않는다. */
export function toPasteText(matrix: readonly (readonly string[])[], eol: "\n" | "\r\n" = "\n"): string {
  return matrix.map((cells) => cells.map(cleanCell).join("\t")).join(eol);
}

/**
 * 큰따옴표로 시작하는 칸이 있는 줄의 경고. 엑셀 방식의 붙여넣기 파서는 `"` 로 시작하는 칸을 따옴표 칸으로 읽어 따옴표를 벗기거나
 * 다음 칸·줄까지 이어 읽을 수 있다. 이카운트가 어떻게 받는지 확인하지 못해 글자는 바꾸지 않고 알리기만 한다.
 */
export function quoteWarnings(matrix: readonly (readonly string[])[]): { row: number; message: string }[] {
  return matrix.flatMap((cells, index) => {
    const quoted = cells.find((cell) => cell.startsWith('"'));
    return quoted === undefined ? [] : [{ row: index + 1, message: `큰따옴표(")로 시작하는 칸이 있습니다(${quoted.length > 20 ? `${quoted.slice(0, 20)}…` : quoted}). 이카운트에 붙여넣은 뒤 이 줄의 칸이 밀리거나 따옴표가 사라지지 않았는지 확인하세요.` }];
  });
}

/**
 * 자료 단위 알림: 열 구성에 거래유형·창고 열이 있는데 공통 설정의 코드가 비어 그 칸이 빈 채로 나가는 줄 수.
 * (줄마다 반복하지 않는다. 그 열이 서식에 없으면 알리지 않는다.)
 */
export function blankCodeNotices(kind: EcountKind, columns: readonly EcountColumn[], rows: readonly EcountRow[]): string[] {
  const has = (source: EcountSource) => columns.some((c) => c.source === source);
  const blank = (source: EcountSource) => rows.filter((r) => r.values[source] === "").length;
  const notices: string[] = [];
  const vat = has("vatType") ? blank("vatType") : 0;
  if (vat > 0) notices.push(`거래유형 칸이 ${vat}줄 비어 있습니다. "② 공통 설정"에 ${ECOUNT_KIND_LABELS[kind]} 거래유형 코드를 적지 않으면 이카운트의 기본 거래유형으로 들어갑니다(과세·영세율이 틀릴 수 있습니다).`);
  const wh = has("warehouse") ? blank("warehouse") : 0;
  if (wh > 0) notices.push(`창고 칸이 ${wh}줄 비어 있습니다. "② 공통 설정"에 이카운트 창고코드를 적지 않으면 이카운트의 기본 창고로 들어갑니다.`);
  return notices;
}

/** 화면의 "같은 기간 화면 합과 같은가" 문구(공급가액 합 옆). 다르면 차이를 원 단위 아래까지 보여 준다. */
export function sourceCheckText(sourceSupply: string, summarySupply: string): string {
  const diff = dec(summarySupply).minus(sourceSupply);
  if (diff.eq(0)) return "공급가액 합과 같습니다.";
  return `외화 전표의 원화 환산을 전표마다 원 단위로 반올림해 공급가액 합과 ${diff.abs().toFixed(2)}원 차이가 납니다(전표당 0.5원 이내).`;
}
