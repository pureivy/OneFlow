import { and, eq, inArray } from "drizzle-orm";
import type { z } from "zod";
import { item, partner, stockLedger, warehouse } from "@/db/schema";
import { parseCsv } from "@/lib/csv";
import type { Db, Tx } from "@/lib/db";
import { UserError } from "@/lib/errors";
import { partnerSchema } from "@/modules/company/validators";
import { savePartner } from "@/modules/company/service";
import { normalizeDate } from "@/modules/inventory/opening-paste";
import { lockItems, receiveStock } from "@/modules/inventory/service";
import { itemSchema, openingLineSchema } from "@/modules/inventory/validators";
import { saveItem } from "@/modules/inventory/service";
import { IMPORT_HEADERS, IMPORT_LABELS, MAX_IMPORT_CHARS, MAX_IMPORT_ROWS, type ImportKind, type ImportResult, type ImportRowResult } from "./import-format";
import { ITEM_TYPE_LABELS, PARTNER_REGION_LABELS, STORAGE_CONDITION_LABELS } from "./labels";

/**
 * 가져오기(M11): 고정 양식 CSV → 품목·거래처·기초재고. Next API 를 쓰지 않는다(통합 테스트가 직접 부른다).
 *
 * - 미리보기와 확정이 **같은 함수**다(`commit` 만 다르다). 한 트랜잭션에서 CSV 를 다시 읽어 줄마다 검증하고 실제 service
 *   (`saveItem`·`savePartner`·`receiveStock({ kind: "opening" })`)를 부른 뒤, 미리보기이거나 오류가 하나라도 있으면 통째로 되돌린다.
 *   그래서 미리보기가 통과한 파일은 확정에서도 같은 검사를 다시 거치고, 한 줄이라도 틀리면 한 건도 남지 않는다.
 * - 자연키(품목코드·거래처코드)가 이미 있으면 갱신하지 않고 그 줄을 오류로 돌려준다. 파일 안의 중복도 오류다.
 * - 기초재고는 원장을 쓰므로 같은 파일을 두 번 올리면 재고가 두 배가 된다. 그래서 이미 기초재고(opening)가 있는 (품목, 창고)는 받지 않는다.
 *   그 검사는 품목 잠금(`lockItems`) 뒤에 읽는다 — 동시에 확정한 두 요청이 함께 통과하지 않게.
 * - 품목·거래처는 줄마다 세이브포인트 안에서 저장한다(한 줄의 업무 오류가 다른 줄의 검사를 막지 않게).
 */
type Actor = { id: number; actingEmployeeId?: number | null };

export type ImportArgs = {
  kind: ImportKind;
  /** CSV 글(BOM 있어도 됨) */
  text: string;
  actor: Actor;
  /** 기초재고의 단가를 적을 수 있는가(= view_amount). 없으면 단가 칸을 버린다 */
  canCost: boolean;
  /** false 면 미리보기(검증만 하고 되돌린다) */
  commit: boolean;
  today: string;
  now: Date;
};

class RollbackImport extends Error {
  constructor(readonly result: ImportResult) {
    super("가져오기를 되돌립니다");
  }
}

export async function importCsv(db: Db, args: ImportArgs): Promise<ImportResult> {
  try {
    return await db.transaction(async (tx) => {
      const result = await runImport(tx, args);
      if (!args.commit || result.errorCount > 0 || result.fileErrors.length > 0 || result.total === 0) throw new RollbackImport(result);
      return { ...result, committed: true };
    });
  } catch (error) {
    if (error instanceof RollbackImport) return error.result;
    throw error;
  }
}

const issueMessages = (error: z.ZodError): string[] => [...new Set(error.issues.map((i) => i.message))];
const byLabel = <T extends string>(labels: Record<T, string>, text: string): T | null => (Object.entries(labels) as [T, string][]).find(([, label]) => label === text.trim())?.[0] ?? null;
const flag = (text: string): boolean | null => (/^(y|yes|o|true|1|예)$/i.test(text.trim()) ? true : /^(n|no|x|false|0|아니오|)$/i.test(text.trim()) ? false : null);

async function runImport(tx: Tx, args: ImportArgs): Promise<ImportResult> {
  const { kind } = args;
  const empty = (fileErrors: string[]): ImportResult => ({ kind, total: 0, okCount: 0, errorCount: 0, fileErrors, rows: [], committed: false });
  if (args.text.length > MAX_IMPORT_CHARS) return empty(["파일이 너무 큽니다. 나눠서 올려 주세요."]);
  const table = parseCsv(args.text);
  if (table === null) return empty(["CSV 를 읽을 수 없습니다(큰따옴표가 닫히지 않았습니다)."]);
  if (table.length === 0) return empty(["파일이 비어 있습니다."]);
  const header = IMPORT_HEADERS[kind];
  const first = table[0].map((c) => c.trim());
  while (first.length > header.length && first[first.length - 1] === "") first.pop();
  if (first.length !== header.length || first.some((c, i) => c !== header[i])) {
    return empty([`첫 줄(머리글)이 ${IMPORT_LABELS[kind]} 양식과 다릅니다. 양식을 내려받아 그 열 순서대로 채워 주세요: ${header.join(", ")}`]);
  }
  const body = table.slice(1);
  if (body.length === 0) return empty(["머리글 아래에 자료가 한 줄도 없습니다."]);
  if (body.length > MAX_IMPORT_ROWS) return empty([`한 번에 ${MAX_IMPORT_ROWS}줄까지 가져올 수 있습니다(지금 ${body.length}줄). 나눠서 올려 주세요.`]);

  // 줄 번호: 빈 줄을 건너뛰고 세므로 엑셀의 행 번호와 다를 수 있다 — "자료 n번째 줄(머리글 다음부터)" 대신 파일의 순서(머리글 = 1)로 적는다.
  const rows: ImportRowResult[] = body.map((cells, index) => ({ line: index + 2, label: cells[0] ?? "", errors: cells.length > header.length && cells.slice(header.length).some((c) => c !== "") ? [`칸이 ${header.length}개보다 많습니다.`] : [] }));
  const cellsOf = (index: number) => header.map((_, i) => (body[index][i] ?? "").trim());
  const fileErrors: string[] = [];

  if (kind === "item") await importItems(tx, args, rows, cellsOf);
  else if (kind === "partner") await importPartners(tx, args, rows, cellsOf);
  else await importOpening(tx, args, rows, cellsOf, fileErrors);

  const errorCount = rows.filter((r) => r.errors.length > 0).length;
  return { kind, total: rows.length, okCount: rows.length - errorCount, errorCount, fileErrors, rows, committed: false };
}

/** 파일 안에서 같은 키가 두 번 나오면 뒤의 줄에 오류를 단다. */
function markDuplicates(rows: ImportRowResult[], keys: (string | null)[], name: string): void {
  const seen = new Map<string, number>();
  keys.forEach((key, index) => {
    if (key === null || key === "") return;
    const firstLine = seen.get(key);
    if (firstLine === undefined) seen.set(key, rows[index].line);
    else rows[index].errors.push(`파일 안에 같은 ${name}(${key})가 ${firstLine}번째 줄에도 있습니다.`);
  });
}

async function saveRow(tx: Tx, row: ImportRowResult, save: (inner: Tx) => Promise<unknown>): Promise<void> {
  try {
    await tx.transaction(async (inner) => {
      await save(inner);
    });
  } catch (error) {
    if (error instanceof UserError) row.errors.push(error.message);
    else throw error;
  }
}

async function importItems(tx: Tx, args: ImportArgs, rows: ImportRowResult[], cellsOf: (index: number) => string[]): Promise<void> {
  const codes = rows.map((_, i) => cellsOf(i)[0].toUpperCase());
  markDuplicates(rows, codes, "품목코드");
  const existing = new Set((await tx.select({ code: item.code }).from(item).where(inArray(item.code, codes.filter((c) => c !== "")))).map((r) => r.code));
  for (const [index, row] of rows.entries()) {
    const [code, name, typeText, category, unit, spec, storageText, safetyStock, shelfLifeDays, barcodes, note] = cellsOf(index);
    row.label = [code, name].filter(Boolean).join(" · ");
    const itemType = byLabel(ITEM_TYPE_LABELS, typeText);
    const storageCondition = byLabel(STORAGE_CONDITION_LABELS, storageText);
    if (itemType === null) row.errors.push(`유형 "${typeText}" 은(는) ${Object.values(ITEM_TYPE_LABELS).join("·")} 중 하나여야 합니다.`);
    if (storageCondition === null) row.errors.push(`보관조건 "${storageText}" 은(는) ${Object.values(STORAGE_CONDITION_LABELS).join("·")} 중 하나여야 합니다.`);
    const parsed = itemSchema.safeParse({ code, name, itemType: itemType ?? "raw", category, unit, spec, storageCondition: storageCondition ?? "ambient", safetyStock: safetyStock.replace(/,/g, ""), shelfLifeDays, brochureText: "", note, barcodes });
    if (!parsed.success) row.errors.push(...issueMessages(parsed.error));
    if (existing.has(codes[index])) row.errors.push(`품목코드 ${codes[index]} 는 이미 등록돼 있습니다(가져오기는 새 품목만 등록합니다).`);
    if (row.errors.length > 0 || !parsed.success) continue;
    await saveRow(tx, row, (inner) => saveItem(inner, { actor: args.actor, input: parsed.data, now: args.now }));
  }
}

async function importPartners(tx: Tx, args: ImportArgs, rows: ImportRowResult[], cellsOf: (index: number) => string[]): Promise<void> {
  const codes = rows.map((_, i) => cellsOf(i)[0].toUpperCase());
  markDuplicates(rows, codes, "거래처코드");
  const existing = new Set((await tx.select({ code: partner.code }).from(partner).where(inArray(partner.code, codes.filter((c) => c !== "")))).map((r) => r.code));
  for (const [index, row] of rows.entries()) {
    const [code, name, regionText, customerText, supplierText, currency, country, bizRegNo, ceoName, address, contactName, phone, email, note] = cellsOf(index);
    row.label = [code, name].filter(Boolean).join(" · ");
    const region = byLabel(PARTNER_REGION_LABELS, regionText);
    const isCustomer = flag(customerText);
    const isSupplier = flag(supplierText);
    if (region === null) row.errors.push(`국내해외 "${regionText}" 은(는) 국내·해외 중 하나여야 합니다.`);
    if (isCustomer === null) row.errors.push(`매출처 "${customerText}" 은(는) Y 또는 N 이어야 합니다.`);
    if (isSupplier === null) row.errors.push(`매입처 "${supplierText}" 은(는) Y 또는 N 이어야 합니다.`);
    const parsed = partnerSchema.safeParse({ code, name, region: region ?? "domestic", isCustomer: isCustomer ?? true, isSupplier: isSupplier ?? false, currency: currency === "" ? "KRW" : currency, country, bizRegNo, ceoName, address, contactName, phone, email, note });
    if (!parsed.success) row.errors.push(...issueMessages(parsed.error));
    if (existing.has(codes[index])) row.errors.push(`거래처코드 ${codes[index]} 는 이미 등록돼 있습니다(가져오기는 새 거래처만 등록합니다).`);
    if (row.errors.length > 0 || !parsed.success) continue;
    await saveRow(tx, row, (inner) => savePartner(inner, { actor: args.actor, input: parsed.data, now: args.now }));
  }
}

async function importOpening(tx: Tx, args: ImportArgs, rows: ImportRowResult[], cellsOf: (index: number) => string[], fileErrors: string[]): Promise<void> {
  const cells = rows.map((_, i) => cellsOf(i));
  const itemCodes = [...new Set(cells.map((c) => c[0].toUpperCase()).filter((c) => c !== ""))];
  const warehouseCodes = [...new Set(cells.map((c) => c[1].toUpperCase()).filter((c) => c !== ""))];
  // 한 트랜잭션(커넥션 하나) 안이라 차례로 읽는다.
  const items = itemCodes.length === 0 ? [] : await tx.select({ id: item.id, code: item.code, isActive: item.isActive }).from(item).where(inArray(item.code, itemCodes));
  const warehouses = warehouseCodes.length === 0 ? [] : await tx.select({ id: warehouse.id, code: warehouse.code, isActive: warehouse.isActive }).from(warehouse).where(inArray(warehouse.code, warehouseCodes));
  // "이미 기초재고가 있는가"를 읽기 전에 대상 품목을 잠근다(id 오름차순). 잠금 없이 읽으면 같은 파일을 두 사람이 함께 확정할 때
  // 둘 다 검사를 통과해 재고가 두 배로 들어간다(원장은 지울 수 없다). 잠금 뒤의 새 문장은 앞선 확정이 커밋한 원장을 본다.
  await lockItems(tx, items.map((i) => i.id));
  const already =
    items.length === 0
      ? []
      : await tx
          .selectDistinct({ itemId: stockLedger.itemId, warehouseId: stockLedger.warehouseId })
          .from(stockLedger)
          .where(and(eq(stockLedger.moveType, "opening"), inArray(stockLedger.itemId, items.map((i) => i.id))));
  markDuplicates(rows, cells.map((c) => (c[0] === "" ? null : c.map((v) => v.toUpperCase()).join(" | "))), "줄");

  const lines: (z.infer<typeof openingLineSchema> | null)[] = rows.map((row, index) => {
    const [itemCode, warehouseCode, qty, mfgText, expText, costText] = cells[index];
    row.label = [itemCode, warehouseCode, qty].filter(Boolean).join(" · ");
    const target = items.find((i) => i.code === itemCode.toUpperCase());
    const place = warehouses.find((w) => w.code === warehouseCode.toUpperCase());
    if (!target) row.errors.push(itemCode === "" ? "품목코드를 입력해 주세요." : `품목코드 ${itemCode} 를 찾을 수 없습니다.`);
    else if (!target.isActive) row.errors.push(`품목 ${itemCode} 는 사용 중지 상태입니다.`);
    if (!place) row.errors.push(warehouseCode === "" ? "창고코드를 입력해 주세요." : `창고코드 ${warehouseCode} 를 찾을 수 없습니다.`);
    else if (!place.isActive) row.errors.push(`창고 ${warehouseCode} 는 사용 중지 상태입니다.`);
    const manufacturedOn = normalizeDate(mfgText);
    const expiresOn = normalizeDate(expText);
    if (manufacturedOn === null) row.errors.push(`제조일자 "${mfgText}" 이(가) 날짜가 아닙니다.`);
    if (expiresOn === null) row.errors.push(`소비기한 "${expText}" 이(가) 날짜가 아닙니다.`);
    if (target && place && already.some((a) => a.itemId === target.id && a.warehouseId === place.id)) {
      row.errors.push(`${itemCode} · ${warehouseCode} 에는 이미 기초재고가 등록돼 있습니다(두 번 올리면 재고가 두 배가 됩니다). 차이는 재고 조정으로 맞춰 주세요.`);
    }
    const parsed = openingLineSchema.safeParse({ itemId: target?.id ?? 1, warehouseId: place?.id ?? 1, qty: qty.replace(/,/g, ""), manufacturedOn: manufacturedOn ?? "", expiresOn: expiresOn ?? "", unitCost: costText.replace(/,/g, "") });
    if (!parsed.success) row.errors.push(...issueMessages(parsed.error));
    return row.errors.length === 0 && parsed.success ? parsed.data : null;
  });
  if (lines.some((l) => l === null)) return;
  try {
    await receiveStock(tx, {
      actor: args.actor,
      kind: "opening",
      lines: lines.map((l) => ({ ...l!, expiresOn: l!.expiresOn ?? undefined, unitCost: args.canCost ? l!.unitCost : null })),
      today: args.today,
      now: args.now,
    });
  } catch (error) {
    if (error instanceof UserError) fileErrors.push(error.message);
    else throw error;
  }
}
