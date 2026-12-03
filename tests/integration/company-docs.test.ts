import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { and, asc, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  appUser,
  attachment,
  auditLog,
  certification,
  companyHistory,
  companyProfile,
  department,
  employee,
  exhibition,
  exportRecord,
  intellectualProperty,
  item,
  itemBarcode,
  partner,
  position,
  positionAssignment,
} from "@/db/schema";
import { SEED_DEPARTMENTS, SEED_EMPLOYEES, SEED_ITEMS, SEED_POSITIONS } from "@/db/seed/base";
import {
  DOC_CEO,
  DOC_CERTIFICATIONS,
  DOC_COMPANY_PROFILE,
  DOC_DEPARTMENTS,
  DOC_EXPORT_RECORDS,
  DOC_HISTORY,
  DOC_INTELLECTUAL_PROPERTIES,
  DOC_PRODUCTS,
  docProductCode,
  docProductInput,
  docProductMarker,
  docProductNote,
  docEmployeeMarker,
  docEmployeeNo,
  docPositionCode,
  docProductPhotoFile,
  importCompanyDocs,
} from "@/db/seed/company-docs";
import { seedDemoCompany } from "@/db/seed/demo-company";
import { dec } from "@/lib/decimal";
import { deleteAttachments, getAttachment, removeFiles } from "@/lib/storage";
import { formatExportAmount, getBrochureData, getBrochureIncludeOrg, loadBrochureImages } from "@/modules/company/brochure";
import { BROCHURE_PHOTO_KIND, CERTIFICATE_KIND, LOGO_OWNER } from "@/modules/company/queries";
import { setBrochureIncludeOrg } from "@/modules/company/service";
import { saveItem } from "@/modules/inventory/service";
import { itemSchema } from "@/modules/inventory/validators";
import { listFloorWorkers } from "@/modules/org/floor-auth";
import { getOrgChart } from "@/modules/org/position-queries";
import { employeeSchema } from "@/modules/org/validators";
import { renderCompanyProfilePdf } from "@/pdf/CompanyProfile";
import { resetAndSeed, testDb } from "../helpers/db";
import { pdfText, squash } from "./pdf-text";

/**
 * 회사가 준 자료의 가져오기(src/db/seed/company-docs.ts, `pnpm db:import:company-docs`). 기본 시드 + 시연 시드의 [샘플] 로고·제품 사진 위에 넣는다.
 * 자료 폴더(Downloads)에 기대지 않는다: 사본은 임시 폴더에 PDF 머리만 있는 가짜를 만들어 쓴다.
 */
describe("회사 자료 가져오기", () => {
  const NOW = new Date("2026-12-02T09:00:00+09:00");
  let dir: string;
  const prevStorage = process.env.STORAGE_DIR;
  const haccp = DOC_CERTIFICATIONS.find((c) => c.personalInfo !== undefined)!;
  const withoutPersonal = DOC_CERTIFICATIONS.filter((c) => c.personalInfo === undefined);
  /** 임시 폴더에 사본을 둔 인증: 개인정보가 있는 HACCP 1건 + 없는 것 2건(나머지 3건은 "찾지 못한 사본"으로 보고돼야 한다) */
  const withFile = [haccp, ...withoutPersonal.slice(0, 2)];
  /** 가짜 사본의 내용: 원본과 가린 사본을 바이트로 가른다 */
  const ORIGINAL_BYTES = "%PDF-1.4\n% test\n";
  const MASKED_BYTES = "%PDF-1.4\n% masked\n";
  const maskedPath = () => path.join(dir, "docs", haccp.maskedFile!);
  const haccpFiles = async () => {
    const db = testDb();
    const [row] = await db.select().from(certification).where(eq(certification.certNo, haccp.certNo));
    return db.select().from(attachment).where(and(eq(attachment.ownerTable, "certification"), eq(attachment.ownerId, row.id)));
  };

  async function storedFiles(): Promise<string[]> {
    const root = process.env.STORAGE_DIR!;
    const folders = await readdir(root).catch(() => []);
    const all: string[] = [];
    for (const folder of folders) for (const name of await readdir(path.join(root, folder))) all.push(`${folder}/${name}`);
    return all.sort();
  }

  async function brochureText(canViewAmount: boolean): Promise<string> {
    const data = await getBrochureData({ asOf: "2026-12-02", canViewAmount }, testDb());
    return pdfText(await renderCompanyProfilePdf(data, await loadBrochureImages(data)));
  }

  beforeAll(async () => {
    await resetAndSeed();
    dir = await mkdtemp(path.join(os.tmpdir(), "oneflow-docs-"));
    process.env.STORAGE_DIR = path.join(dir, "storage");
    await seedDemoCompany(testDb());
    for (const doc of withFile) {
      const file = path.join(dir, "docs", doc.file);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, ORIGINAL_BYTES);
    }
    // 가린 HACCP 사본은 아직 두지 않는다(없을 때의 동작을 먼저 본다)
  });
  afterAll(async () => {
    if (prevStorage === undefined) delete process.env.STORAGE_DIR;
    else process.env.STORAGE_DIR = prevStorage;
    await rm(dir, { recursive: true, force: true });
  });

  it("개인정보가 찍힌 사본은 HACCP 하나이고, 인증번호·표식은 서로 겹치지 않는다", () => {
    expect(DOC_CERTIFICATIONS.filter((c) => c.personalInfo !== undefined).map((c) => c.certNo)).toEqual(["제 2020-4-0015 호"]);
    expect(new Set(DOC_CERTIFICATIONS.map((c) => c.certNo)).size).toBe(DOC_CERTIFICATIONS.length);
    const markers = DOC_EXPORT_RECORDS.map((r) => r.note.slice(0, r.note.indexOf("]") + 1));
    expect(markers.every((m) => m.startsWith("[자료 "))).toBe(true);
    expect(new Set(markers).size).toBe(markers.length);
    // 어느 표식도 다른 표식의 앞부분이 아니다(like '표식%' 로 찾는다)
    expect(markers.some((m) => markers.some((other) => other !== m && other.startsWith(m)))).toBe(false);
    // 비고는 500자 안, 2026년 줄은 7월 22일까지의 실적임을 밝힌다
    expect(DOC_EXPORT_RECORDS.every((r) => r.note.length <= 500)).toBe(true);
    expect(DOC_EXPORT_RECORDS.filter((r) => r.year === 2026).every((r) => r.note.includes("7월 22일까지"))).toBe(true);
    // 0 실적 줄은 없다
    expect(DOC_EXPORT_RECORDS.every((r) => dec(r.amount).gt(0))).toBe(true);
    // 구매확인서라고 적는 것은 별지로 확인되는 2022·2024년뿐이다
    expect(DOC_EXPORT_RECORDS.filter((r) => r.note.includes("간접수출(구매확인서)")).map((r) => r.year)).toEqual([2022, 2024]);
    // 인증 비고마다 issuedOn 의 기준(증서 날짜)이 적혀 있다
    expect(DOC_CERTIFICATIONS.every((c) => c.note?.includes(`증서 날짜 ${c.issuedOn}`))).toBe(true);
    // 가린 사본은 개인정보가 찍힌 인증에만 있고 원본과 다른 파일이다
    expect(DOC_CERTIFICATIONS.filter((c) => c.maskedFile !== undefined)).toEqual([haccp]);
    expect(haccp.maskedFile).not.toBe(haccp.file);
    expect(haccp.maskedFile).toContain("생년월일가림");
    // 2016 연혁: 제목만 문서의 낱말("시작")이고, 문서를 줄여 쓴 설명은 두지 않는다
    expect(DOC_HISTORY.find((h) => h.period === "2016")).toMatchObject({ title: "(주)알앤알코리아 시작", description: null });
  });

  it("제품 45건: 번호·표식·임시 코드가 겹치지 않고, 화면의 품목 스키마를 그대로 통과한다(글자 수 한도 포함)", () => {
    expect(DOC_PRODUCTS).toHaveLength(45);
    expect(DOC_PRODUCTS.map((p) => p.no)).toEqual(Array.from({ length: 45 }, (_, i) => i + 1));
    expect(docProductCode(1)).toBe("TMP-001");
    expect(docProductCode(45)).toBe("TMP-045");
    expect(docProductMarker(7)).toBe("[자료 회사소개서 제품 07]");
    expect(new Set(DOC_PRODUCTS.map((p) => docProductMarker(p.no))).size).toBe(45);
    for (const p of DOC_PRODUCTS) {
      const input = itemSchema.parse(docProductInput(p));
      // 스키마가 값을 바꾸지 않는다(자르거나 다듬지 않는다): 이름·규격·분류·문구는 자료 표기 그대로 들어간다
      expect(input).toMatchObject({
        code: docProductCode(p.no),
        name: p.name,
        itemType: "finished",
        category: p.category,
        unit: "개",
        spec: p.spec,
        storageCondition: "frozen",
        safetyStock: "0.000",
        shelfLifeDays: p.shelfLifeDays,
        showInBrochure: true,
        brochureText: p.taste,
        barcodes: [],
      });
      const note = docProductNote(p);
      expect(input.note).toBe(note);
      expect(note.startsWith(docProductMarker(p.no))).toBe(true);
      // 덧붙인 글은 조각마다 " · " 로 나뉜다(앞 문구와 "원문 메모:" 가 붙어 나가지 않는다).
      expect(note).not.toMatch(/(?<! · )원문 메모:/);
      expect(note).not.toMatch(/(?<! · )분류는 추정/);
      expect(note).toContain("임시 코드·단위 임시");
      expect(note).toContain(`소비기한 원문 "${p.shelfLife}"`);
      expect(note).toContain(`회사소개서 ${p.page}쪽`);
      expect(`${p.name}${p.category}${p.taste ?? ""}${note}`).not.toContain("샘플");
    }
    // 소비기한 일수는 원문에서 환산한 값이다
    const days: Record<string, number> = { "제조일로부터 1년": 365, "제조일로부터 12개월": 365, "제조일로부터 9개월": 270, "제조일로부터 6개월": 180 };
    expect(DOC_PRODUCTS.every((p) => days[p.shelfLife] === p.shelfLifeDays)).toBe(true);
    // 맛 설명 표가 있는 구역(7·8·11·12·14쪽)만 소개 문구가 있다. 문장을 만들어 넣지 않는다
    expect(DOC_PRODUCTS.filter((p) => p.taste !== null).map((p) => p.no)).toEqual(Array.from({ length: 23 }, (_, i) => i + 1));
    // 원문이 어긋나는 곳은 고치지 않고 비고에 적는다
    expect(docProductNote(DOC_PRODUCTS[9])).toContain("서로 바뀐 것으로 보이나");
    expect(docProductNote(DOC_PRODUCTS[21])).toContain("총 내용량 300 g");
    expect(docProductNote(DOC_PRODUCTS[28])).toContain("분류는 추정");
  });

  it("조직 21명: 표식·임시 사번·직무 코드가 겹치지 않고, 기본 시드의 키와도 겹치지 않는다. 화면의 직원 스키마를 그대로 통과한다", () => {
    const members = [DOC_CEO, ...DOC_DEPARTMENTS.flatMap((d) => d.members)];
    expect(members).toHaveLength(21);
    expect(members.map((m) => m.no)).toEqual(Array.from({ length: 21 }, (_, i) => i));
    expect(new Set(members.map((m) => m.name)).size).toBe(21);
    expect(docEmployeeNo(0)).toBe("TMP-E00");
    expect(docEmployeeMarker(5)).toBe("[자료 조직도 05]");
    for (const m of members) {
      const input = employeeSchema.parse({ employeeNo: docEmployeeNo(m.no), name: m.name, jobTitle: m.jobTitle, note: docEmployeeMarker(m.no) });
      expect(input).toMatchObject({ employeeNo: docEmployeeNo(m.no), name: m.name, jobTitle: m.jobTitle });
    }
    // 부서마다 부서장 직무가 정확히 하나이고 맨 앞이다. 직무 코드는 부서 안에서 00, 01, … 로 겹치지 않는다
    for (const d of DOC_DEPARTMENTS) {
      expect(d.members.filter((m) => m.head).length, d.name).toBe(1);
      expect(d.members[0].head, d.name).toBe(true);
    }
    const positionCodes = DOC_DEPARTMENTS.flatMap((d) => d.members.map((_, i) => docPositionCode(d.code, i)));
    expect(new Set(positionCodes).size).toBe(20);
    expect(new Set(DOC_DEPARTMENTS.flatMap((d) => d.members.map((m) => m.position))).size).toBe(20);
    // 기본 시드는 부서·직무·사번 키로 upsert 하므로, 겹치면 pnpm db:seed 가 실제 값을 [샘플] 로 덮는다
    const seedKeys = new Set([...SEED_DEPARTMENTS.map((d) => d.code), ...SEED_POSITIONS.map((p) => p.code), ...SEED_EMPLOYEES.map((e) => e.employeeNo)]);
    for (const key of [...DOC_DEPARTMENTS.map((d) => d.code), ...positionCodes, ...members.map((m) => docEmployeeNo(m.no))]) expect(seedKeys.has(key), key).toBe(false);
    // 물류는 영업관리 온라인이 맡는다(사용자 결정): 영업·물류 기능은 온라인 하나, 물류만인 부서는 없다
    expect(DOC_DEPARTMENTS.map((d) => [d.name, d.function])).toEqual([
      ["기업부설연구소", "other"],
      ["경영지원", "admin"],
      ["영업관리(온라인)", "sales_logistics"],
      ["영업관리(오프라인)", "sales"],
      ["생산관리", "production"],
    ]);
  });

  it("수출 금액 표기: 외화 줄은 문서의 원화 금액을 괄호로 함께, 원화가 없으면 외화만, 원화 줄은 한 번만", () => {
    expect(formatExportAmount("1315.87", "USD", "1748000.00")).toBe("USD 1,315.87 (KRW 1,748,000)");
    expect(formatExportAmount("165.00", "USD", null)).toBe("USD 165");
    expect(formatExportAmount("524340.00", "KRW", "524340.00")).toBe("KRW 524,340");
    expect(formatExportAmount(null, "USD", "1.00")).toBeNull();
  });

  it("자료의 값이 들어가고 [샘플] 은 소개서에서 빠진다. 개인정보가 찍힌 사본은 올리지 않는다", async () => {
    const db = testDb();
    expect(await getAttachment(LOGO_OWNER, db)).not.toBeNull();
    const r = await importCompanyDocs(db, { now: NOW, dir: path.join(dir, "docs") });
    expect(r).toMatchObject({
      profile: "filled",
      history: DOC_HISTORY.length,
      certifications: DOC_CERTIFICATIONS.length,
      intellectualProperties: DOC_INTELLECTUAL_PROPERTIES.length,
      exportRecords: DOC_EXPORT_RECORDS.length,
      products: 45,
      skippedProducts: [],
      certificateFiles: 2,
      productPhotos: 0,
      sampleLogoRemoved: true,
      organization: "off",
      departments: 5,
      employees: 21,
      positions: 20,
      assignments: 20,
      skippedEmployees: [],
      skippedAssignments: [],
    });
    expect(r.missingFiles).toHaveLength(DOC_CERTIFICATIONS.length - withFile.length);
    // 제품 사진 폴더가 아직 없다: 45건 모두 "사진 파일 없음"으로 알린다(사진 없이도 품목은 들어간다)
    expect(r.missingProductPhotos).toHaveLength(45);
    expect(r.missingProductPhotos[0]).toBe("01 커피콩빵");
    // 가린 사본이 폴더에 없다: 원본으로 넘어가지 않고 사본 없이 둔다
    expect(r.maskedFiles).toHaveLength(0);
    expect(r.skippedPersonalFiles).toHaveLength(1);
    expect(r.skippedPersonalFiles[0]).toContain("HACCP");
    expect(r.skippedPersonalFiles[0]).toContain("생년월일");
    // 기본 시드의 [샘플]: 연혁 2 + 인증 2 + 특허·상표 2 + 전시회 2 + 품목 2 + 거래처 2
    expect(r.samplesHidden).toBe(12);

    const [profile] = await db.select().from(companyProfile);
    expect(profile).toMatchObject({
      nameEn: "Agricultural RNRKOREA Co., Ltd",
      bizRegNo: "657-86-01100",
      ceoName: "최지훈",
      foundedOn: null,
      email: null,
      businessType: null,
      phone: "054-432-8808",
      fax: "054-432-8809",
      address: "경상북도 김천시 어모면 산업단지6로 92",
    });

    const haccpRow = (await db.select().from(certification).where(eq(certification.certNo, haccp.certNo)))[0];
    expect(haccpRow).toMatchObject({ issuedOn: "2026-01-30", expiresOn: "2029-02-11", showInBrochure: true });
    const files = await db.select().from(attachment).where(eq(attachment.ownerTable, "certification"));
    expect(files).toHaveLength(2);
    expect(files.every((f) => f.mimeType === "application/pdf")).toBe(true);
    expect(files.some((f) => f.ownerId === haccpRow.id)).toBe(false);
    // [샘플] 로고는 행과 파일이 모두 지워지고, 제품 사진(품목 첨부)은 그대로 남는다
    expect(await getAttachment(LOGO_OWNER, db)).toBeNull();
    expect((await storedFiles()).map((f) => f.split("/")[0])).toEqual(["certification", "certification", "item"]);

    const ips = await db.select().from(intellectualProperty).where(eq(intellectualProperty.status, "registered"));
    expect(ips.filter((i) => i.registrationNo !== null).every((i) => i.expiresOn === null)).toBe(true);

    // 수출 실적: 2025년 달러 합 = 간접 8,140.04 + (14,019.35 + 5,088.32 + 13,015.55) + 직접 33,252.
    // 증명서의 "총계 USD 32,123.21"은 세 줄의 합(32,123.22)과 0.01 다르다 — 줄마다 적힌 값을 그대로 넣었다.
    const exports = await db.select().from(exportRecord);
    const sum = (rows: typeof exports, pick: (e: (typeof exports)[number]) => string | null) =>
      rows.reduce((total, e) => total.plus(pick(e) ?? "0"), dec(0)).toFixed(2);
    const y2025 = exports.filter((e) => e.year === 2025);
    expect(sum(y2025, (e) => e.amount)).toBe("73515.26");
    expect(sum(y2025, (e) => e.amountKrw)).toBe("105721600.00");
    expect(exports.find((e) => e.year === 2022)).toMatchObject({ currency: "KRW", amount: "524340.00", amountKrw: "524340.00", month: null });
    expect(exports.find((e) => e.year === 2024 && e.month === 8)).toMatchObject({ currency: "USD", amount: "165.00", amountKrw: null });
    expect(exports.find((e) => e.year === 2024 && e.month === 9)).toMatchObject({ productDesc: "알앤알 커피콩빵 (소) 90g *30", amount: "1315.87", amountKrw: "1748000.00" });
    // 2026년 6월: 란 두 줄의 합이 증명서의 $5,354 · 8,200,000원이고, 포장용 랩 줄은 소개서에 나가지 않는다
    const y2026 = exports.filter((e) => e.year === 2026);
    expect(y2026.every((e) => e.month === 6 && e.country === "GUAM")).toBe(true);
    expect(sum(y2026, (e) => e.amount)).toBe("5354.00");
    expect(sum(y2026, (e) => e.amountKrw)).toBe("8200000.00");
    expect(y2026.filter((e) => !e.showInBrochure).map((e) => e.productDesc)).toEqual(["STRETCH WRAP 8EA"]);
    expect(exports.some((e) => e.year === 2023)).toBe(false);

    // [샘플] 품목·거래처: 노출만 꺼지고 나머지 값과 바코드는 그대로다
    const items = await db.select().from(item);
    expect(items.filter((i) => i.showInBrochure && i.name.startsWith("[샘플]"))).toHaveLength(0);
    // 제품 45건: 임시 코드의 품목으로 들어가고 소개서에 나간다. 바코드·사진·재고는 만들지 않는다
    const products = items.filter((i) => i.code.startsWith("TMP-")).sort((a, b) => a.code.localeCompare(b.code));
    expect(products).toHaveLength(45);
    expect(items).toHaveLength(SEED_ITEMS.length + 45);
    expect(products.every((i) => i.showInBrochure && i.isActive && i.itemType === "finished" && i.storageCondition === "frozen" && i.unit === "개")).toBe(true);
    expect(products.every((i) => i.safetyStock === "0.000")).toBe(true);
    expect(products.map((i) => i.name)).toEqual(DOC_PRODUCTS.map((p) => p.name));
    expect(products[0]).toMatchObject({
      code: "TMP-001",
      name: "커피콩빵",
      category: "알앤알 커피콩빵",
      spec: "90 g / 450 g",
      shelfLifeDays: 365,
      brochureText: "기분 좋은 커피향이 입안 가득 퍼지는 맛",
    });
    expect(products[0].note).toBe('[자료 회사소개서 제품 01] 임시 코드·단위 임시 · 소비기한 원문 "제조일로부터 1년"(일수는 환산값) · 보관 원문 "냉동보관(-18℃)" · 회사소개서 7쪽 · ' + DOC_PRODUCTS[0].memo);
    expect(products[35]).toMatchObject({ code: "TMP-036", name: "바질햄치즈 크로크무슈", category: "완/반제 디저트류", spec: "180 g", shelfLifeDays: 270, brochureText: null });
    expect(products[43]).toMatchObject({ code: "TMP-044", name: "통밀깜빠뉴", spec: "700 g (350 g x 2개)", shelfLifeDays: 365 });
    expect(products[44]).toMatchObject({ code: "TMP-045", name: "메이플피칸파이", shelfLifeDays: 180 });
    expect(JSON.stringify(products)).not.toContain("샘플");
    const productIds = new Set(products.map((i) => i.id));
    expect((await db.select().from(itemBarcode)).filter((b) => productIds.has(b.itemId))).toHaveLength(0);
    expect((await db.select().from(attachment).where(eq(attachment.ownerTable, "item"))).filter((a) => productIds.has(a.ownerId))).toHaveLength(0);
    for (const seed of SEED_ITEMS) {
      const row = items.find((i) => i.code === seed.code)!;
      expect(row).toMatchObject({ name: seed.name, category: seed.category, safetyStock: seed.safetyStock, brochureText: seed.brochureText, isActive: true });
      const barcodes = await db.select({ barcode: itemBarcode.barcode }).from(itemBarcode).where(eq(itemBarcode.itemId, row.id));
      expect(barcodes.map((b) => b.barcode)).toEqual([seed.barcode]);
    }
    const partners = await db.select().from(partner);
    expect(partners.filter((p) => p.showInBrochure)).toHaveLength(0);
    expect(partners.find((p) => p.code === "C002")).toMatchObject({ name: "[샘플] 해외 거래처 B", region: "overseas", currency: "USD", isCustomer: true, isActive: true });
    expect(await getBrochureIncludeOrg(db)).toBe(false);

    // 소개서 데이터: [샘플] 이 한 줄도 없다
    const data = await getBrochureData({ asOf: "2026-12-02", canViewAmount: true }, db);
    const names = [...data.history.map((h) => h.title), ...data.certifications.map((c) => c.name), ...data.intellectualProperties.map((i) => i.title)];
    expect(names.length).toBe(DOC_HISTORY.length + DOC_CERTIFICATIONS.length + DOC_INTELLECTUAL_PROPERTIES.length);
    expect(data.exports).toHaveLength(DOC_EXPORT_RECORDS.length - 1);
    // 인증의 기간 칸 = 증서 날짜 ~ 만료일(소개서는 이 칸을 "취득일 ~ 만료일"이라 부른다)
    const period = (certNo: string) => data.certifications.find((c) => c.certNo === certNo)?.period;
    expect(period("제 2020-4-0015 호")).toBe("2026. 01. 30 ~ 2029. 02. 11");
    expect(period("제 20250422030032 호")).toBe("2025. 04. 22 ~ 2028. 04. 15");
    expect(period("제 2022111133 호")).toBe("2025. 04. 29 ~ 2028. 04. 15");
    // 수출 금액: 원화가 문서에 있는 외화 줄은 둘 다, 2024-08 직접수출(원화 칸 없는 서식)은 달러만, 2022 구매확인서는 원화만
    const amounts = data.exports.map((e) => `${e.period} ${e.amount}`);
    expect(amounts).toContain("2024년 9월 USD 1,315.87 (KRW 1,748,000)");
    expect(amounts).toContain("2025년 12월 USD 33,252 (KRW 49,046,000)");
    expect(amounts).toContain("2024년 8월 USD 165");
    expect(amounts).toContain("2022년 KRW 524,340");
    expect(data.exhibitions).toHaveLength(0);
    // 제품 구역: 45건이 소개서 순서(임시 코드 순)대로, 이름·규격(중량)·맛 설명만. 사진은 없다
    // 자료의 구역 제목(분류)별 묶음 7개로 나가고, 묶음을 이어 붙이면 소개서 순서 그대로다(자료의 분류는 코드상 이어져 있다)
    const brochureProducts = data.productGroups.flatMap((g) => g.products);
    expect(brochureProducts).toHaveLength(45);
    expect(brochureProducts.map((p) => p.name)).toEqual(DOC_PRODUCTS.map((p) => p.name));
    expect(brochureProducts[0]).toEqual({ name: "커피콩빵", spec: "90 g / 450 g", text: "기분 좋은 커피향이 입안 가득 퍼지는 맛", photo: null });
    expect(brochureProducts.every((p) => p.photo === null)).toBe(true);
    expect(data.productGroups.map((g) => [g.category, g.products.length])).toEqual([
      ["알앤알 커피콩빵", 4],
      ["하루단백 커피콩빵", 2],
      ["알앤알 커피콩빵 반죽", 6],
      ["알앤알 디저트 반죽", 5],
      ["알앤알 구황작물빵", 6],
      ["꼬소당 쌀땅콩빵", 1],
      ["완/반제 디저트류", 21],
    ]);
    expect(data.productGroups.map((g) => g.category)).toEqual([...new Set(DOC_PRODUCTS.map((p) => p.category))]);
    // 배치: 맛 설명이 하나도 없는 여러 건짜리 묶음(완/반제 디저트류)만 2단이다. 1건짜리 묶음은 문구가 없어도 1단이다
    expect(data.productGroups.map((g) => g.layout)).toEqual(["list", "list", "list", "list", "list", "list", "compact"]);
    expect(data.productGroups[5].products.every((p) => p.text === null)).toBe(true);
    expect(data.partners).toHaveLength(0);
    expect(data.organization).toHaveLength(0);
    expect(data.logo).toBeNull();
    expect(JSON.stringify(data)).not.toContain("샘플");
    expect(await db.select().from(exhibition)).not.toHaveLength(0);

    // 감사 기록이 남는다
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.entityTable, "certification"), eq(auditLog.action, "create")));
    expect(audits).toHaveLength(DOC_CERTIFICATIONS.length);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.entityTable, "item"), eq(auditLog.action, "update")))).toHaveLength(2);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.entityTable, "item"), eq(auditLog.action, "create")))).toHaveLength(45);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.entityTable, "partner"), eq(auditLog.action, "update")))).toHaveLength(2);
  });

  it("조직: 부서 5·직원 21·직무 20 이 조직도대로 들어가고, 계정·PIN 은 만들지 않는다. [샘플] 조직은 그대로다", async () => {
    const db = testDb();
    const depts = await db.select().from(department).where(like(department.code, "R%")).orderBy(asc(department.sortOrder));
    expect(depts.map((d) => [d.code, d.name, d.function, d.isActive])).toEqual(DOC_DEPARTMENTS.map((d) => [d.code, d.name, d.function, true]));
    const people = await db.select().from(employee).where(like(employee.note, "[자료 조직도 %")).orderBy(asc(employee.employeeNo));
    expect(people).toHaveLength(21);
    expect(people.every((p) => p.hiredOn === null && p.phone === null && p.email === null && p.pinHash === null && p.status === "active")).toBe(true);
    const ceoRow = people.find((p) => p.employeeNo === "TMP-E00")!;
    expect(ceoRow).toMatchObject({ name: "최지훈", jobTitle: "대표이사", departmentId: null, isFieldWorker: false });
    // 현장 작업자는 생산관리 사원 7명. PIN 이 없어 패드 타일에는 아직 나오지 않는다
    expect(people.filter((p) => p.isFieldWorker).map((p) => p.name)).toEqual(["공미령", "강인숙", "황인순", "최경숙", "최경희", "강준철", "이정길"]);
    expect((await listFloorWorkers(db)).some((w) => people.some((p) => p.id === w.id))).toBe(false);
    // 로그인 계정이 하나도 없다(실제 사번을 정한 뒤 발급)
    const accounts = await db.select({ employeeId: appUser.employeeId }).from(appUser);
    expect(accounts.some((a) => people.some((p) => p.id === a.employeeId))).toBe(false);

    // 조직도: 부서장과 담당자가 자료대로
    const chart = (await getOrgChart({}, db)).filter((d) => d.code.startsWith("R"));
    expect(chart.map((d) => [d.name, d.headName])).toEqual([
      ["기업부설연구소", "전용진"],
      ["경영지원", "전규진"],
      ["영업관리(온라인)", "고종석"],
      ["영업관리(오프라인)", "장정호"],
      ["생산관리", "박신자"],
    ]);
    for (const [i, d] of chart.entries()) {
      expect(d.positions.map((p) => [p.name, p.holder?.name, p.holder?.jobTitle, p.holder?.startedOn]), d.name).toEqual(
        DOC_DEPARTMENTS[i].members.map((m) => [m.position, m.name, m.jobTitle, "2026-12-02"]),
      );
    }

    // [샘플] 부서·직원은 이름·기능·사용 여부가 그대로다(정리는 운영 시작 때 정하기로 보류)
    const samples = await db.select().from(department).where(like(department.code, "D%")).orderBy(asc(department.code));
    expect(samples.map((d) => [d.code, d.name, d.function, d.isActive])).toEqual(SEED_DEPARTMENTS.map((d) => [d.code, d.name, d.function, true]));
    expect((await db.select().from(employee).where(like(employee.name, "[샘플]%"))).length).toBe(SEED_EMPLOYEES.length);
    // 감사 기록: 직원 생성 21건이 대표 계정 이름으로 남는다
    const created = await db.select().from(auditLog).where(and(eq(auditLog.entityTable, "employee"), eq(auditLog.action, "create")));
    expect(created.filter((a) => people.some((p) => String(p.id) === a.entityId))).toHaveLength(21);
  });

  it("조직의 멱등 키는 비고의 표식이다: 사번을 바꿔도, 표식이 지워져도(임시 사번·같은 부서 같은 이름으로 알아본다) 다시 돌려 늘지 않고 멈추지도 않는다", async () => {
    const db = testDb();
    const [ko] = await db.select().from(employee).where(like(employee.note, `${docEmployeeMarker(5)}%`));
    const [lee] = await db.select().from(employee).where(like(employee.note, `${docEmployeeMarker(6)}%`));
    const [ceoRow] = await db.select().from(employee).where(like(employee.note, `${docEmployeeMarker(0)}%`));
    const total = async () => (await db.select().from(employee)).length;
    const before = await total();
    // 고종석: 사번만 실제 값으로(표식은 남김) → 표식으로 찾는다
    await db.update(employee).set({ employeeNo: "R3001" }).where(eq(employee.id, ko.id));
    // 이유주: 비고를 통째로 지움(사번은 임시 그대로) → 임시 사번으로 찾아 건너뛴다(가져오기 전체가 멈추지 않는다)
    await db.update(employee).set({ note: null }).where(eq(employee.id, lee.id));
    // 대표: 사번을 바꾸고 비고도 지움 → 부서 없는 같은 이름으로 찾아 건너뛴다(한 번 더 생기지 않는다)
    await db.update(employee).set({ employeeNo: "R0001", note: null }).where(eq(employee.id, ceoRow.id));
    try {
      const r = await importCompanyDocs(db, { now: NOW });
      expect(r).toMatchObject({ departments: 0, employees: 0, positions: 0, assignments: 0, skippedAssignments: [] });
      expect(r.skippedEmployees).toEqual(["최지훈 — R0001", "이유주 — TMP-E06"]);
      expect(r.products).toBe(0);
      expect(await total()).toBe(before);
    } finally {
      await db.update(employee).set({ employeeNo: ko.employeeNo }).where(eq(employee.id, ko.id));
      await db.update(employee).set({ note: lee.note }).where(eq(employee.id, lee.id));
      await db.update(employee).set({ employeeNo: ceoRow.employeeNo, note: ceoRow.note }).where(eq(employee.id, ceoRow.id));
    }
  });

  it("회사소개서 PDF: 실제 사업자번호·대표자가 찍힌 문서에 [샘플] 글자가 없다(금액 권한이 있을 때와 없을 때 모두)", async () => {
    for (const canViewAmount of [true, false]) {
      const text = await brochureText(canViewAmount);
      expect(text).toContain("657-86-01100");
      expect(text).toContain("최지훈");
      expect(text).toContain(squash(DOC_COMPANY_PROFILE.nameEn));
      expect(text).toContain(squash("식품안전관리인증기준(HACCP) 적용업소 인증"));
      expect(text).toContain(squash("GALBI MARINADE (10KG) 236EA"));
      expect(text).not.toContain("STRETCH");
      expect(text).not.toContain("샘플");
      // 제품 구역: 45건의 이름·중량과 맛 설명(있는 것)이 찍힌다. 임시 코드·비고는 찍히지 않는다
      expect(text).toContain(squash("제품 소개"));
      // 분류 소제목 7개가 자료의 순서대로 찍힌다(1건짜리 묶음 "꼬소당 쌀땅콩빵"도)
      const categories = [...new Set(DOC_PRODUCTS.map((p) => p.category))];
      expect(categories).toHaveLength(7);
      const productsFrom = text.indexOf(squash("제품 소개"));
      const titleAt = categories.map((c) => text.indexOf(squash(c), productsFrom));
      expect(titleAt.every((at) => at > productsFrom)).toBe(true);
      expect(titleAt).toEqual([...titleAt].sort((a, b) => a - b));
      for (const p of DOC_PRODUCTS) {
        expect(text).toContain(squash(p.name));
        expect(text).toContain(squash(p.spec));
        if (p.taste) expect(text).toContain(squash(p.taste));
      }
      expect(text).not.toContain("TMP-");
      expect(text).not.toContain(squash("임시 코드"));
      expect(text.includes(squash("USD 5,239 (KRW 8,024,000)"))).toBe(canViewAmount);
      // 인증 표: 앞 날짜가 증서 날짜라 "유효기간"이라 부르지 않는다(HACCP·벤처의 유효기간 시작일은 증서 날짜와 다르고 연구소는 시작일이 없다)
      expect(text).toContain(squash("취득일 ~ 만료일"));
      expect(text).not.toContain("유효기간");
      expect(text).toContain(squash("2026. 01. 30 ~ 2029. 02. 11"));
    }
  });

  it("다시 돌려도 아무것도 늘지 않고, 화면에서 고친 값을 덮지 않는다. 파일도 쌓이지 않는다", async () => {
    const db = testDb();
    await db.update(companyProfile).set({ phone: "000-0000" }).where(eq(companyProfile.id, 1));
    const count = async () => ({
      history: (await db.select().from(companyHistory)).length,
      cert: (await db.select().from(certification)).length,
      ip: (await db.select().from(intellectualProperty)).length,
      exp: (await db.select().from(exportRecord)).length,
      item: (await db.select().from(item)).length,
      department: (await db.select().from(department)).length,
      employee: (await db.select().from(employee)).length,
      position: (await db.select().from(position)).length,
      assignment: (await db.select().from(positionAssignment)).length,
      attach: (await db.select().from(attachment)).length,
      audit: (await db.select().from(auditLog)).length,
    });
    const before = await count();
    const filesBefore = await storedFiles();
    const r = await importCompanyDocs(db, { now: NOW, dir: path.join(dir, "docs") });
    expect(r).toMatchObject({
      profile: "kept",
      history: 0,
      certifications: 0,
      intellectualProperties: 0,
      exportRecords: 0,
      products: 0,
      skippedProducts: [],
      certificateFiles: 0,
      samplesHidden: 0,
      sampleLogoRemoved: false,
      organization: "kept",
      departments: 0,
      employees: 0,
      positions: 0,
      assignments: 0,
      skippedEmployees: [],
      skippedAssignments: [],
    });
    expect(r.skippedPersonalFiles).toHaveLength(1);
    expect(r.maskedFiles).toHaveLength(0);
    expect(await count()).toEqual(before);
    expect(await storedFiles()).toEqual(filesBefore);
    expect((await db.select().from(companyProfile))[0].phone).toBe("000-0000");
  });

  it("제품의 멱등 키는 코드가 아니라 비고의 표식이다: 코드·이름을 바꾼 뒤 다시 돌려도 0건이고, 임시 코드가 이미 쓰이고 있으면 그 줄만 건너뛴다", async () => {
    const db = testDb();
    const [ceo] = await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.role, "ceo")).limit(1);
    const total = async () => (await db.select().from(item)).length;
    const before = await total();
    const [first] = await db.select().from(item).where(eq(item.code, "TMP-001"));
    const [second] = await db.select().from(item).where(eq(item.code, "TMP-002"));
    // ① 사람이 화면에서 코드를 이카운트 코드로, 이름·규격도 바꿨다(비고는 그대로)
    await db.update(item).set({ code: "EC-10001", name: "커피콩빵 450g", spec: "450 g", showInBrochure: false }).where(eq(item.id, first.id));
    try {
      const r = await importCompanyDocs(db, { now: NOW });
      expect(r).toMatchObject({ products: 0, skippedProducts: [] });
      expect(await total()).toBe(before);
      expect(await db.select().from(item).where(eq(item.code, "TMP-001"))).toHaveLength(0);
      expect((await db.select().from(item).where(eq(item.id, first.id)))[0]).toMatchObject({ code: "EC-10001", name: "커피콩빵 450g", spec: "450 g", showInBrochure: false });

      // ② 표식이 지워진 품목은 다시 들어가야 하지만, 그 임시 코드를 다른 품목이 쓰고 있으면 넣지 않고 알린다(코드를 바꿔 넣지 않는다)
      await db.update(item).set({ note: "사람이 고친 비고" }).where(eq(item.id, second.id));
      const blocked = await importCompanyDocs(db, { now: NOW });
      expect(blocked).toMatchObject({ products: 0, skippedProducts: ["TMP-002 플레인콩빵"] });
      expect(await total()).toBe(before);
      expect((await db.select().from(item).where(eq(item.id, second.id)))[0].note).toBe("사람이 고친 비고");

      // ③ 그 품목의 코드가 바뀌어 임시 코드가 비면 그 한 건만 새로 들어간다(표식을 지우면 다시 들어간다는 뜻이기도 하다)
      await db.update(item).set({ code: "EC-10002" }).where(eq(item.id, second.id));
      const again = await importCompanyDocs(db, { now: NOW });
      expect(again).toMatchObject({ products: 1, skippedProducts: [] });
      expect(await total()).toBe(before + 1);
      const [created] = await db.select().from(item).where(eq(item.code, "TMP-002"));
      expect(created).toMatchObject({ name: "플레인콩빵", note: docProductNote(DOC_PRODUCTS[1]) });
      expect(created.id).not.toBe(second.id);
    } finally {
      // 뒤의 테스트를 위해 처음 상태로: 새로 생긴 줄을 지우고 두 품목을 되돌린다
      const extra = await db.select().from(item).where(and(eq(item.code, "TMP-002"), like(item.note, `${docProductMarker(2)}%`)));
      for (const row of extra) if (row.id !== second.id) await db.delete(item).where(eq(item.id, row.id));
      await db.update(item).set({ code: first.code, name: first.name, spec: first.spec, showInBrochure: true }).where(eq(item.id, first.id));
      await db.update(item).set({ code: second.code, note: second.note }).where(eq(item.id, second.id));
    }
    expect(await total()).toBe(before);
    expect((await importCompanyDocs(db, { now: NOW })).products).toBe(0);
    // 화면의 저장(saveItem)으로 코드를 바꿔도 같다: 비고를 그대로 두는 한 다시 들어가지 않는다
    const [third] = await db.select().from(item).where(eq(item.code, "TMP-003"));
    const edit = itemSchema.parse({ ...docProductInput(DOC_PRODUCTS[2]), id: third.id, code: "ec-10003" });
    await db.transaction((tx) => saveItem(tx, { actor: ceo, input: edit, now: NOW }));
    try {
      expect((await importCompanyDocs(db, { now: NOW })).products).toBe(0);
      expect((await db.select().from(item).where(eq(item.id, third.id)))[0].code).toBe("EC-10003");
      expect(await total()).toBe(before);
    } finally {
      await db.update(item).set({ code: "TMP-003" }).where(eq(item.id, third.id));
    }
  });

  it("사람이 조직 구역을 다시 켰으면 그대로 둔다. [샘플] 이 아닌 품목·거래처의 노출도 건드리지 않는다", async () => {
    const db = testDb();
    const [ceo] = await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.role, "ceo")).limit(1);
    await db.transaction((tx) => setBrochureIncludeOrg(tx, { actor: ceo, includeOrg: true }));
    // 사람이 이름을 실제 값으로 바꾸고 노출을 켠 품목·거래처
    await db.update(item).set({ name: "커피콩빵", showInBrochure: true, brochureText: null }).where(eq(item.code, "FG-001"));
    await db.update(partner).set({ name: "실제 거래처", showInBrochure: true }).where(eq(partner.code, "C001"));
    // 사람이 다시 켠 [샘플] 품목은 실제 자료와 섞이지 않게 또 꺼진다
    await db.update(item).set({ showInBrochure: true }).where(eq(item.code, "FG-002"));
    try {
      const r = await importCompanyDocs(db, { now: NOW });
      expect(r).toMatchObject({ organization: "kept", samplesHidden: 1, certificateFiles: 0 });
      expect(r.skippedPersonalFiles).toHaveLength(0);
      expect(await getBrochureIncludeOrg(db)).toBe(true);
      // 노출이 켜진 품목: 사람이 이름을 바꾼 FG-001 과 자료의 제품 45건(다시 켠 [샘플] FG-002 는 꺼졌다)
      const shown = await db.select().from(item).where(eq(item.showInBrochure, true)).orderBy(asc(item.code));
      expect(shown.map((i) => i.code)).toEqual(["FG-001", ...DOC_PRODUCTS.map((p) => docProductCode(p.no))]);
      expect((await db.select().from(partner).where(eq(partner.showInBrochure, true))).map((p) => p.code)).toEqual(["C001"]);
    } finally {
      await db.transaction((tx) => setBrochureIncludeOrg(tx, { actor: ceo, includeOrg: false }));
      await db.update(item).set({ name: "[샘플] 제품 1", showInBrochure: false, brochureText: "[샘플] 제품 1 소개 문구" }).where(eq(item.code, "FG-001"));
      await db.update(partner).set({ name: "[샘플] 거래처 A", showInBrochure: false }).where(eq(partner.code, "C001"));
    }
  });

  it("가린 HACCP 사본이 폴더에 있으면 원본 대신 그것을 올린다. 다시 돌려도, --include-personal 을 붙여도 바뀌지 않는다", async () => {
    const db = testDb();
    await writeFile(maskedPath(), MASKED_BYTES);
    const r = await importCompanyDocs(db, { now: NOW, dir: path.join(dir, "docs") });
    expect(r).toMatchObject({ certificateFiles: 1, certifications: 0 });
    expect(r.maskedFiles).toEqual([haccp.maskedFile]);
    expect(r.skippedPersonalFiles).toHaveLength(0);
    const [file] = await haccpFiles();
    expect(await haccpFiles()).toHaveLength(1);
    expect(file.fileName).toBe(path.basename(haccp.maskedFile!).normalize("NFC"));
    expect(await readFile(path.join(process.env.STORAGE_DIR!, file.storageKey), "utf8")).toBe(MASKED_BYTES);
    const filesAfter = await storedFiles();
    expect(filesAfter.filter((f) => f.startsWith("certification/"))).toHaveLength(3);

    // 이미 사본이 있으면 그대로 둔다(원본으로 바꿔 올리지 않는다)
    for (const includePersonal of [false, true]) {
      const again = await importCompanyDocs(db, { now: NOW, dir: path.join(dir, "docs"), includePersonal });
      expect(again).toMatchObject({ certificateFiles: 0 });
      expect(again.maskedFiles).toHaveLength(0);
      expect(again.skippedPersonalFiles).toHaveLength(0);
    }
    expect(await storedFiles()).toEqual(filesAfter);
    expect((await haccpFiles())[0].storageKey).toBe(file.storageKey);
  });

  it("--include-personal: 사본이 없는 HACCP 에 원본을 올린다(가린 사본이 있어도)", async () => {
    const db = testDb();
    const [ceo] = await db.select({ id: appUser.id }).from(appUser).where(eq(appUser.role, "ceo")).limit(1);
    const [row] = await db.select().from(certification).where(eq(certification.certNo, haccp.certNo));
    await removeFiles(await db.transaction((tx) => deleteAttachments(tx, { actor: ceo, ownerTable: "certification", ownerId: row.id, kind: CERTIFICATE_KIND })));
    expect(await haccpFiles()).toHaveLength(0);

    const r = await importCompanyDocs(db, { now: NOW, dir: path.join(dir, "docs"), includePersonal: true });
    expect(r).toMatchObject({ certificateFiles: 1 });
    expect(r.maskedFiles).toHaveLength(0);
    const [file] = await haccpFiles();
    expect(file.fileName).toBe(path.basename(haccp.file).normalize("NFC"));
    expect(await readFile(path.join(process.env.STORAGE_DIR!, file.storageKey), "utf8")).toBe(ORIGINAL_BYTES);
    expect(await db.select().from(attachment).where(like(attachment.storageKey, "certification/%"))).toHaveLength(3);
  });

  it("제품 사진: 폴더의 제품사진/NN.jpg 를 그 품목의 소개서 사진으로 올린다. 사진이 이미 있는 품목은 그대로 두고, 다시 돌려도 쌓이지 않는다", async () => {
    const db = testDb();
    // JPEG 머리(FF D8 FF)만 있는 가짜. 형식은 파일 앞머리로 판별한다
    const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
    const withPhoto = [1, 7, 30];
    for (const no of withPhoto) {
      const file = path.join(dir, "docs", docProductPhotoFile(no));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JPEG);
    }
    expect(docProductPhotoFile(7)).toBe("제품사진/07.jpg");
    const itemOf = async (no: number) => (await db.select().from(item).where(like(item.note, `${docProductMarker(no)}%`)))[0];
    // 30번 품목에는 사람이 이미 다른 사진을 올렸다고 친다(그 행을 그대로 둬야 한다)
    const item30 = await itemOf(30);
    await db.insert(attachment).values({
      ownerTable: "item",
      ownerId: item30.id,
      kind: BROCHURE_PHOTO_KIND,
      fileName: "사람이 올린 사진.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 1,
      storageKey: "item/manual.jpg",
    });

    const r = await importCompanyDocs(db, { now: NOW, dir: path.join(dir, "docs") });
    expect(r).toMatchObject({ products: 0, productPhotos: 2 });
    expect(r.missingProductPhotos).toHaveLength(45 - 3);
    for (const no of [1, 7]) {
      const photo = await getAttachment({ ownerTable: "item", ownerId: (await itemOf(no)).id, kind: BROCHURE_PHOTO_KIND }, db);
      expect(photo).toMatchObject({ mimeType: "image/jpeg", fileName: `${DOC_PRODUCTS[no - 1].name} (회사소개서 ${DOC_PRODUCTS[no - 1].page}쪽).jpg` });
      expect(new Uint8Array(await readFile(path.join(process.env.STORAGE_DIR!, photo!.storageKey)))).toEqual(JPEG);
    }
    expect((await getAttachment({ ownerTable: "item", ownerId: item30.id, kind: BROCHURE_PHOTO_KIND }, db))?.fileName).toBe("사람이 올린 사진.jpg");
    // 사진 올리기는 감사 기록을 남긴다
    const photo1 = await getAttachment({ ownerTable: "item", ownerId: (await itemOf(1)).id, kind: BROCHURE_PHOTO_KIND }, db);
    expect(
      await db.select().from(auditLog).where(and(eq(auditLog.entityTable, "attachment"), eq(auditLog.action, "create"), eq(auditLog.entityId, String(photo1!.id)))),
    ).toHaveLength(1);

    // 소개서: 사진이 있는 제품의 묶음은 1단이 된다(완/반제 디저트류 — 30번에 사진이 생겼다)
    const data = await getBrochureData({ asOf: "2026-12-02", canViewAmount: false }, db);
    expect(data.productGroups.map((g) => g.layout)).toEqual(["list", "list", "list", "list", "list", "list", "list"]);
    expect(data.productGroups.flatMap((g) => g.products).filter((p) => p.photo !== null)).toHaveLength(3);

    const photos = async () => db.select().from(attachment).where(and(eq(attachment.ownerTable, "item"), eq(attachment.kind, BROCHURE_PHOTO_KIND)));
    const before = await photos();
    const filesBefore = await storedFiles();
    const again = await importCompanyDocs(db, { now: NOW, dir: path.join(dir, "docs") });
    expect(again).toMatchObject({ productPhotos: 0 });
    expect(await photos()).toEqual(before);
    expect(await storedFiles()).toEqual(filesBefore);
    await db.delete(attachment).where(eq(attachment.storageKey, "item/manual.jpg"));
  });
});
