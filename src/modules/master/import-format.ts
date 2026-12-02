import { toCsv } from "@/lib/csv";

/**
 * 가져오기(M11)의 고정 양식. 순수 데이터라 서버·클라이언트·테스트가 함께 쓴다.
 * - 첫 줄은 아래 머리글과 **글자까지 같아야** 한다(열 순서 고정). 둘째 줄부터 한 줄에 한 건.
 * - 가져오기는 **새로 등록만** 한다. 이미 있는 코드는 갱신하지 않고 그 줄을 오류로 돌려준다.
 * - 한 줄이라도 오류가 있으면 한 건도 등록하지 않는다(전부 성공 또는 전부 실패).
 */
export const IMPORT_KINDS = ["item", "partner", "opening"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export const IMPORT_LABELS: Record<ImportKind, string> = { item: "품목", partner: "거래처", opening: "기초재고" };

export const IMPORT_HEADERS: Record<ImportKind, readonly string[]> = {
  item: ["품목코드", "품목명", "유형", "분류", "단위", "규격", "보관조건", "안전재고", "소비기한일수", "바코드", "비고"],
  partner: ["거래처코드", "거래처명", "국내해외", "매출처", "매입처", "통화", "국가", "사업자번호", "대표자", "주소", "담당자", "전화", "이메일", "비고"],
  opening: ["품목코드", "창고코드", "수량", "제조일자", "소비기한", "단가"],
};

/** 양식에 넣어 주는 예시 한 줄(지우고 쓴다). 기초재고 예시는 품목 예시(IMPORT-001)를 먼저 가져온 뒤에 들어간다. */
export const IMPORT_EXAMPLES: Record<ImportKind, readonly string[]> = {
  item: ["IMPORT-001", "[샘플] 가져오기 품목", "원재료", "", "kg", "", "냉장", "0", "", "", "예시 줄입니다. 지우고 쓰세요."],
  partner: ["IMPORT-P01", "[샘플] 가져오기 거래처", "국내", "Y", "N", "KRW", "", "", "", "", "", "", "", "예시 줄입니다. 지우고 쓰세요."],
  opening: ["IMPORT-001", "WH-C", "10", "", "", "1000"],
};

export const IMPORT_HINTS: Record<ImportKind, string> = {
  item: "유형: 원재료·부재료·포장재·반제품·완제품 / 보관조건: 상온·냉장·냉동 / 바코드는 숫자만, 여러 개면 빈칸으로 나눕니다.",
  partner: "국내해외: 국내·해외 / 매출처·매입처: Y 또는 N(둘 중 하나는 Y) / 통화: KRW 같은 영문 3자리.",
  opening: "품목코드·창고코드는 기준정보에 등록된 코드 / 날짜는 2026-01-31 모양 / 소비기한을 비우면 제조일자 + 품목의 소비기한일수 / 이미 기초재고가 있는 품목·창고는 받지 않습니다.",
};

/** 한 번에 받는 줄 수 */
export const MAX_IMPORT_ROWS = 500;
/** 올리는 글의 최대 길이(글자). Server Action 본문 한도(6MB)보다 한참 작다 */
export const MAX_IMPORT_CHARS = 1_000_000;

/** 양식 파일의 내용(BOM + 머리글 + 예시 한 줄) */
export function importTemplateCsv(kind: ImportKind): string {
  return toCsv(IMPORT_HEADERS[kind], [IMPORT_EXAMPLES[kind]]);
}

export function importTemplateName(kind: ImportKind): string {
  return `가져오기 양식 - ${IMPORT_LABELS[kind]}.csv`;
}

export type ImportRowResult = { /** 파일의 줄 번호(머리글이 1) */ line: number; label: string; errors: string[] };
export type ImportResult = {
  kind: ImportKind;
  /** 자료 줄 수(머리글 제외) */
  total: number;
  okCount: number;
  errorCount: number;
  /** 줄과 무관한 오류(머리글이 다름, 줄이 없음 등) */
  fileErrors: string[];
  rows: ImportRowResult[];
  /** 실제로 등록했는가(확정이고 오류가 하나도 없을 때만 true) */
  committed: boolean;
};

/**
 * 고른 파일이 읽어 볼 것도 없이 너무 큰가(바이트). 글자 수 한도(`MAX_IMPORT_CHARS`)의 글자가 모두 UTF-8 3바이트(한글)라고 쳐도
 * 이 크기를 넘지 않는다. 브라우저가 수백 MB 파일을 통째로 읽다 멈추지 않게, 읽기 전에 `File.size` 로 먼저 거른다.
 */
export const MAX_IMPORT_FILE_BYTES = MAX_IMPORT_CHARS * 3;
export function importFileTooLarge(sizeBytes: number): boolean {
  return sizeBytes > MAX_IMPORT_FILE_BYTES;
}
export const IMPORT_TOO_LARGE_MESSAGE = "파일이 너무 큽니다. 나눠서 올려 주세요.";
