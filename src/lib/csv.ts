/**
 * CSV 쓰기·읽기(순수 함수. import 가 없어 서버·클라이언트·테스트가 함께 쓴다).
 *
 * 쓰기(`toCsv`): 엑셀에서 한글이 깨지지 않게 **UTF-8 BOM** 으로 시작하고 줄 끝은 CRLF 다. 쉼표·큰따옴표·줄바꿈이 든 칸은
 * 큰따옴표로 감싸고 안의 큰따옴표는 두 번 쓴다(RFC 4180). 숫자는 천 단위 구분 없이 그대로 쓴다(회계프로그램이 읽을 수 있게).
 * 글자 칸이 `=`·`+`·`-`·`@` 로 시작하면 엑셀이 수식으로 실행하지 않도록 앞에 작은따옴표를 붙인다(숫자 모양은 그대로 둔다).
 *
 * 읽기(`parseCsv`): BOM 을 떼고, 따옴표 안의 쉼표·줄바꿈·`""` 를 해석한다. 빈 줄은 건너뛴다.
 */
export const CSV_BOM = "﻿";

export type CsvCell = string | number | null | undefined;

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)$/;

function escapeCell(value: CsvCell): string {
  if (value === null || value === undefined) return "";
  let text = typeof value === "number" ? String(value) : value;
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text) && !NUMERIC.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) || text !== text.trim() ? `"${text.replace(/"/g, '""')}"` : text;
}

/** 머리글 1줄 + 행들 → CSV 글(BOM 포함, CRLF). */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvCell[])[]): string {
  const lines = [header, ...rows].map((row) => row.map(escapeCell).join(","));
  return `${CSV_BOM}${lines.join("\r\n")}\r\n`;
}

/** CSV 글 → 칸의 2차원 배열(머리글 포함). 따옴표가 닫히지 않으면 null. */
export function parseCsv(text: string): string[][] | null {
  const source = text.startsWith(CSV_BOM) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  const endCell = () => {
    row.push(wasQuoted ? cell : cell.trim());
    cell = "";
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    if (row.some((c) => c !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell.trim() === "") {
      quoted = true;
      wasQuoted = true;
      cell = "";
    } else if (ch === ",") endCell();
    else if (ch === "\n") endRow();
    else if (ch === "\r") {
      if (source[i + 1] === "\n") i += 1;
      endRow();
    } else cell += ch;
  }
  if (quoted) return null;
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}

/**
 * 올린 파일의 바이트 → 글. UTF-8(BOM 있어도 됨)로 읽고, UTF-8 이 아니면 한국어 엑셀의 기본 "CSV" 저장 형식인 CP949(EUC-KR)로 읽는다.
 * 어느 쪽으로도 읽을 수 없으면 null(깨진 글자를 그대로 가져오지 않는다).
 */
export function decodeCsvBytes(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder("euc-kr", { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  }
}
