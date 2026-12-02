import { asc, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { attachment, certification, companyHistory, companyProfile, exhibition, exportRecord, intellectualProperty, item } from "@/db/schema";
import { seedDemo } from "@/db/seed/demo";
import { getFile, sniffFileType } from "@/lib/storage";
import { getBrochureData, loadBrochureImages } from "@/modules/company/brochure";
import { renderCompanyProfilePdf } from "@/pdf/CompanyProfile";
import { resetAndSeed, testDb, TEST_SEED } from "../helpers/db";
import { pdfText, squash } from "./pdf-text";

/** 기본 시드 — 회사정보(src/db/seed/company.ts). 이 파일은 M1 갈래가 고친다(시드를 늘리면 여기의 기대값도 함께). */
describe("기본 시드: 회사정보", () => {
  beforeAll(async () => {
    await resetAndSeed();
  });

  it("회사정보: 싱글턴 1행과 [샘플] 행만 있고, 사실로 읽힐 날짜·번호는 비어 있다", async () => {
    const db = testDb();
    const profiles = await db.select().from(companyProfile);
    expect(profiles).toHaveLength(1);
    expect(profiles[0]).toMatchObject({ id: 1, bizRegNo: null, ceoName: null, foundedOn: null, address: null });
    for (const text of [profiles[0].businessType, profiles[0].businessSummary, profiles[0].vision]) {
      expect(text?.startsWith("[샘플]"), String(text)).toBe(true);
    }

    const histories = await db.select().from(companyHistory);
    expect(histories.length).toBeGreaterThan(0);
    expect(histories.every((h) => h.eventDate === null)).toBe(true);
    const certifications = await db.select().from(certification);
    expect(certifications.length).toBeGreaterThan(0);
    expect(certifications.every((c) => c.certNo === null && c.issuedOn === null && c.expiresOn === null)).toBe(true);
    const ips = await db.select().from(intellectualProperty);
    expect(ips.length).toBeGreaterThan(0);
    expect(ips.every((i) => i.applicationNo === null && i.registrationNo === null && i.appliedOn === null)).toBe(true);
    const exhibitions = await db.select().from(exhibition);
    expect(exhibitions.length).toBeGreaterThan(0);
    expect(exhibitions.every((e) => e.startOn === null && e.endOn === null)).toBe(true);
    // 연도가 필수인 수출 실적은 시드하지 않는다.
    expect(await db.select().from(exportRecord)).toHaveLength(0);
  });

  it("이름·문구는 모두 [샘플] 이다", async () => {
    const db = testDb();
    const names = [
      ...(await db.select({ name: companyHistory.title }).from(companyHistory)),
      ...(await db.select({ name: certification.name }).from(certification)),
      ...(await db.select({ name: intellectualProperty.title }).from(intellectualProperty)),
      ...(await db.select({ name: exhibition.name }).from(exhibition)),
    ].map((r) => r.name);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(name.startsWith("[샘플]"), name).toBe(true);
  });

  it("기본 시드만으로 회사소개서가 만들어지고 [샘플] 내용이 구역마다 들어간다", async () => {
    const data = await getBrochureData({ asOf: TEST_SEED.startedOn, canViewAmount: true }, testDb());
    expect(data.history.map((h) => h.title)).toEqual(["[샘플] 연혁 항목 1", "[샘플] 연혁 항목 2"]);
    expect(data.history.every((h) => h.period === "")).toBe(true);
    expect(data.certifications.map((c) => c.name)).toEqual(["[샘플] 인증 1", "[샘플] 인증 2"]);
    expect(data.intellectualProperties.map((i) => [i.type, i.status])).toEqual([["상표", "출원"], ["특허", "등록"]]);
    expect(data.exhibitions.map((e) => e.place)).toEqual(["국내", "해외 · [샘플] 도시"]);
    expect(data.exports).toEqual([]);
    // 제품은 분류별 묶음이다(기본 시드의 두 제품은 분류가 다르다. 묶음 순서 = 품목 코드 순)
    expect(data.productGroups.map((g) => [g.category, g.products.map((p) => p.name)])).toEqual([
      ["[샘플] 냉동식품", ["[샘플] 제품 1"]],
      ["[샘플] 냉장식품", ["[샘플] 제품 2"]],
    ]);
    expect(data.productGroups.map((g) => g.layout)).toEqual(["list", "list"]);
    expect(data.partners).toEqual([
      { region: "국내", names: ["[샘플] 거래처 A"] },
      { region: "해외", names: ["[샘플] 해외 거래처 B"] },
    ]);
    expect(data.logo).toBeNull();

    const text = await pdfText(await renderCompanyProfilePdf(data, await loadBrochureImages(data)));
    for (const title of ["회사 개요", "사업 소개", "비전", "연혁", "인증 현황", "특허·상표", "전시회 참가", "제품 소개", "주요 거래처"]) {
      expect(text, title).toContain(squash(title));
    }
    expect(text).toContain(squash("[샘플] 연혁 항목 2"));
    expect(text).not.toContain(squash("[샘플] 연혁 항목 3"));
    expect(text).not.toContain(squash("수출 실적"));
  });

  it("시연 시드는 [샘플] 로고와 제품 사진 1장을 올리고, 다시 돌려도 그대로다", async () => {
    const db = testDb();
    await seedDemo(db, TEST_SEED);
    const first = await db.select().from(attachment).orderBy(asc(attachment.id));
    expect(first.map((a) => [a.ownerTable, a.kind, a.mimeType, a.fileName])).toEqual([
      ["company_profile", "logo", "image/png", "[샘플] 로고.png"],
      ["item", "brochure_photo", "image/png", "[샘플] 제품 사진.png"],
    ]);
    const [product] = await db.select({ code: item.code }).from(item).where(eq(item.id, first[1].ownerId));
    expect(product.code).toBe("FG-001");
    for (const row of first) {
      const bytes = await getFile(row.storageKey);
      expect(bytes?.length, row.storageKey).toBe(row.sizeBytes);
      expect(sniffFileType(bytes!)).toBe("image/png");
    }

    await seedDemo(db, TEST_SEED);
    expect(await db.select().from(attachment).orderBy(asc(attachment.id))).toEqual(first);

    const data = await getBrochureData({ asOf: TEST_SEED.startedOn, canViewAmount: false }, db);
    const images = await loadBrochureImages(data);
    expect(Object.keys(images).sort()).toEqual([data.logo!.storageKey, data.productGroups[0].products[0].photo!.storageKey].sort());
    const withImages = await renderCompanyProfilePdf(data, images);
    const withoutImages = await renderCompanyProfilePdf(data, {});
    expect(withImages.length).toBeGreaterThan(withoutImages.length);
  });
});
