/**
 * 기초재고 등록의 "엑셀에서 붙여넣기" 해석(순수 함수).
 * 엑셀에서 복사하면 칸은 탭, 줄은 줄바꿈으로 온다. 열 순서: 품목 | 창고 | 수량 | 제조일자 | 소비기한 | 단가
 * (제조일자부터는 비워도 된다). 품목·창고는 코드나 이름으로 적는다. 첫 줄이 제목 줄이면 건너뛴다.
 */
export type PasteOption = { id: number; code: string; name: string };

export type PastedLine = {
  itemId: number;
  warehouseId: number;
  qty: string;
  manufacturedOn: string;
  expiresOn: string;
  unitCost: string;
};

export const OPENING_PASTE_COLUMNS = ["품목", "창고", "수량", "제조일자", "소비기한", "단가"] as const;

/** "2026.11.10", "2026/11/10", "20261110" → "2026-11-10". 비어 있으면 "", 날짜가 아니면 null */
export function normalizeDate(value: string): string | null {
  const text = value.trim();
  if (text === "") return "";
  const match = /^(\d{4})[-./]?(\d{1,2})[-./]?(\d{1,2})\.?$/.exec(text);
  if (!match) return null;
  const iso = `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

function findOption(options: readonly PasteOption[], text: string): PasteOption | undefined {
  const needle = text.trim().toLowerCase();
  return options.find((o) => o.code.toLowerCase() === needle) ?? options.find((o) => o.name.trim().toLowerCase() === needle);
}

const numberText = (value: string): string => value.replace(/,/g, "").trim();

export function parseOpeningPaste(
  text: string,
  items: readonly PasteOption[],
  warehouses: readonly PasteOption[],
): { lines: PastedLine[]; errors: string[] } {
  const lines: PastedLine[] = [];
  const errors: string[] = [];
  const rows = text.replace(/\r\n?/g, "\n").split("\n");
  rows.forEach((row, index) => {
    if (row.trim() === "") return;
    const cells = row.split("\t").map((c) => c.trim());
    if (index === 0 && /^품목\s*(코드|명)?$/.test(cells[0] ?? "")) return; // 제목 줄
    const label = `${index + 1}번째 줄`;
    if (cells.length < 3) {
      errors.push(`${label}: 품목·창고·수량 세 칸이 필요합니다(엑셀에서 칸을 복사해 붙여 주세요).`);
      return;
    }
    const [itemText, warehouseText, qtyText, mfgText = "", expText = "", costText = ""] = cells;
    const item = findOption(items, itemText);
    const warehouse = findOption(warehouses, warehouseText);
    const qty = numberText(qtyText);
    const manufacturedOn = normalizeDate(mfgText);
    const expiresOn = normalizeDate(expText);
    const unitCost = numberText(costText);
    const problems: string[] = [];
    if (!item) problems.push(`품목 "${itemText}" 을(를) 찾을 수 없습니다`);
    if (!warehouse) problems.push(`창고 "${warehouseText}" 을(를) 찾을 수 없습니다`);
    if (!/^\d+(\.\d{1,3})?$/.test(qty) || Number(qty) <= 0) problems.push(`수량 "${qtyText}" 이(가) 올바르지 않습니다`);
    if (manufacturedOn === null) problems.push(`제조일자 "${mfgText}" 이(가) 날짜가 아닙니다`);
    if (expiresOn === null) problems.push(`소비기한 "${expText}" 이(가) 날짜가 아닙니다`);
    if (unitCost !== "" && !/^\d+(\.\d{1,2})?$/.test(unitCost)) problems.push(`단가 "${costText}" 이(가) 올바르지 않습니다`);
    if (problems.length > 0 || !item || !warehouse || manufacturedOn === null || expiresOn === null) {
      errors.push(`${label}: ${problems.join(", ")}`);
      return;
    }
    lines.push({ itemId: item.id, warehouseId: warehouse.id, qty, manufacturedOn, expiresOn, unitCost });
  });
  return { lines, errors };
}
