import { createElement } from "react";
import { Document, Page, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { makeSamplePng } from "@/db/seed/demo-company";
import type { BrochureData, BrochureImages } from "@/modules/company/brochure";
import { groupByBrochureCategory } from "@/modules/company/brochure-groups";
import { renderCompanyProfilePdf } from "@/pdf/CompanyProfile";
import { PDF_FONT_FAMILY, registerPdfFonts, splitForLineBreak } from "@/pdf/fonts";
import { bodyText, extractPages, PAGE_NUMBER, squash, type TextRun } from "./pdf-text";

/**
 * 회사소개서 PDF 렌더러(src/pdf/CompanyProfile.tsx). DB 를 쓰지 않고 손으로 만든 데이터로 그린다.
 * M0 한글 PDF 스파이크의 검증(한글 추출, 쪽 넘김, 굵은 글씨, 긴 한글 줄바꿈)을 여기로 옮겼다.
 * DB 에서 조립한 데이터로 그리는 검사는 company.test.ts 에 있다.
 */
const SENTENCES = [
  "발주가 들어오면 영업 담당자가 품목과 수량, 납기를 등록합니다.",
  "등록된 발주는 생산팀 현황판에 바로 나타나고, 가용재고로 채울 수 없는 수량만 생산 필요수량으로 계산됩니다.",
  "생산 실적을 등록하면 자재 출고와 완제품 입고가 한 번에 기록됩니다.",
  "완제품은 제조일자별 LOT로 묶이고, 품질 확인이 끝나기 전까지는 출고할 수 없는 격리 상태로 남습니다.",
  "물류 담당자는 출고 계획에 따라 LOT 바코드를 스캔하고 수량을 입력합니다.",
  "출고를 확정하면 재고가 줄고 거래명세서가 자동으로 만들어집니다.",
];

/** 문장마다 번호가 달라 서로 구별된다. 한 문단이 스무 줄 안팎이라 쪽 경계에서 둘로 나뉜다. */
function paragraph(no: number): string[] {
  return Array.from({ length: 4 }, (_, round) => SENTENCES.map((s, i) => `(${no}문단 ${round + 1}-${i + 1}) ${s}`)).flat();
}

const SUMMARY_PARAGRAPHS = [paragraph(1), paragraph(2), paragraph(3)];

function emptyData(overrides: Partial<BrochureData> = {}): BrochureData {
  return {
    companyName: "[샘플] 테스트 회사",
    asOf: "2026-12-01",
    nameEn: null,
    businessType: null,
    logo: null,
    overview: [],
    businessSummary: null,
    vision: null,
    history: [],
    certifications: [],
    intellectualProperties: [],
    exhibitions: [],
    exports: [],
    showExportAmount: false,
    productGroups: [],
    partners: [],
    organization: [],
    ...overrides,
  };
}

const FULL: BrochureData = emptyData({
  nameEn: "[Sample] Test Company",
  businessType: "[샘플] 식품 제조업",
  overview: [
    { label: "회사명", value: "[샘플] 테스트 회사" },
    { label: "대표자", value: "[샘플] 대표자 이름" },
    { label: "주소", value: "[샘플] 띄어쓰기없이아주길게이어지는주소문자열입니다가나다라마바사아자차카타파하" },
  ],
  businessSummary: SUMMARY_PARAGRAPHS.map((sentences) => sentences.join(" ")).join("\n"),
  vision: "[샘플] 비전 문구입니다.",
  history: Array.from({ length: 12 }, (_, i) => ({
    period: i % 2 === 0 ? "1999. 0" + ((i % 9) + 1) : "",
    title: `[샘플] 연혁 제목 ${i + 1}번`,
    description: i % 3 === 0 ? `[샘플] 연혁 설명 ${i + 1}번` : null,
  })),
  certifications: [
    { name: "[샘플] 인증 가", category: "[샘플] 식품안전", certNo: "[샘플] 번호-가", issuer: "[샘플] 인증기관", period: "1999. 01. 01 ~ 1999. 12. 31", scope: "[샘플] 인증 범위" },
    { name: "[샘플] 인증 나", category: null, certNo: null, issuer: null, period: "", scope: null },
  ],
  intellectualProperties: [{ type: "상표", title: "[샘플] 상표 명칭", number: "[샘플] 등록-1", country: "KR", status: "등록", date: "1999. 03. 02" }],
  exhibitions: [{ name: "[샘플] 식품 박람회", place: "해외 · [샘플] 국가", period: "1999. 05. 01 ~ 1999. 05. 03", resultSummary: "[샘플] 상담 실적 요약" }],
  exports: [{ period: "1999년", country: "[샘플] 수출국", product: "[샘플] 수출 품목", partner: "[샘플] 해외 거래처", amount: "USD 12,345.60" }],
  showExportAmount: true,
  productGroups: [
    { category: "[샘플] 분류 가", products: [{ name: "[샘플] 제품 하나", spec: "1kg × 10", text: "[샘플] 제품 하나의 소개 문구입니다.", photo: { storageKey: "item/photo-1.png" } }] },
    { category: "[샘플] 분류 나", products: [{ name: "[샘플] 제품 둘", spec: null, text: null, photo: null }] },
  ],
  partners: [
    { region: "국내", names: ["[샘플] 거래처 갑", "[샘플] 거래처 을"] },
    { region: "해외", names: ["[샘플] 해외 거래처 병"] },
  ],
  organization: [
    { department: "[샘플] 영업 부서", position: "[샘플] 영업 총괄", role: "부서장", holder: "[샘플] 담당자 하나", jobTitle: "[샘플] 직위 가" },
    { department: "[샘플] 영업 부서", position: "[샘플] 해외 영업", role: null, holder: "[샘플] 담당자 둘", jobTitle: null },
    { department: "[샘플] 생산 부서", position: "[샘플] 생산 관리", role: "부서장", holder: "[샘플] 담당자 셋", jobTitle: null },
  ],
});

/** PDF 에 그대로 나와야 하는 글 전부 */
const EXPECTED_TEXTS: string[] = [
  "회사소개서",
  FULL.companyName,
  FULL.nameEn!,
  FULL.businessType!,
  "작성 기준일 2026. 12. 01",
  "회사 개요",
  ...FULL.overview.flatMap((r) => [r.label, r.value]),
  "사업 소개",
  ...SUMMARY_PARAGRAPHS.flat(),
  "비전",
  FULL.vision!,
  "연혁",
  ...FULL.history.flatMap((r) => [r.title, ...(r.description ? [r.description] : [])]),
  "인증 현황",
  "인증명",
  "취득일 ~ 만료일",
  ...FULL.certifications.flatMap((r) => [r.name, r.category, r.certNo, r.issuer, r.period, r.scope].filter((v): v is string => !!v)),
  "특허·상표",
  ...Object.values(FULL.intellectualProperties[0]).filter((v): v is string => !!v),
  "전시회 참가",
  ...Object.values(FULL.exhibitions[0]).filter((v): v is string => !!v),
  "수출 실적",
  "금액",
  ...Object.values(FULL.exports[0]).filter((v): v is string => !!v),
  "제품 소개",
  ...FULL.productGroups.flatMap((g) => [g.category!, ...g.products.flatMap((r) => [r.name, r.spec, r.text].filter((v): v is string => !!v))]),
  "주요 거래처",
  "국내",
  "해외",
  ...FULL.partners.flatMap((g) => g.names),
  "조직 및 부서별 담당자",
  "부서",
  "직무",
  "담당자",
  "직위",
  "부서장",
  ...FULL.organization.flatMap((r) => [r.department, r.position, r.holder, r.jobTitle].filter((v): v is string => !!v)),
];

// sips 로 만든 16×16 JPEG(기준선 방식, SOF0)
const SAMPLE_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAEKADAAQAAAABAAAAEAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAEAAQAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMABAQEBAQEBgQEBgkGBgYJDAkJCQkMDwwMDAwMDxIPDw8PDw8SEhISEhISEhUVFRUVFRkZGRkZHBwcHBwcHBwcHP/bAEMBBAUFBwcHDAcHDB0UEBQdHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHf/dAAQAAf/aAAwDAQACEQMRAD8A4uiiivjz+jD/2Q==",
  "base64",
);

/** 쪽마다 그려진 그림(XObject) 수 */
async function countImages(pdf: Buffer): Promise<number> {
  const loading = getDocument({ data: new Uint8Array(pdf) });
  try {
    const doc = await loading.promise;
    let count = 0;
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
      const ops = await (await doc.getPage(pageNo)).getOperatorList();
      count += ops.fnArray.filter((fn) => fn === OPS.paintImageXObject).length;
    }
    return count;
  } finally {
    await loading.destroy();
  }
}

describe("회사소개서 PDF 렌더러", () => {
  it("여러 쪽으로 렌더되고 넣은 한글이 모두 추출된다", async () => {
    const pdf = await renderCompanyProfilePdf(FULL);
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");

    const pages = await extractPages(pdf);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    const fullText = pages.map(bodyText).join("");

    // 기대 목록에 한글이 실제로 들어 있는지부터 확인한다(빈 목록으로 통과하지 않게).
    expect(EXPECTED_TEXTS.length).toBeGreaterThan(100);
    expect(EXPECTED_TEXTS.every((text) => text.length > 0)).toBe(true);
    expect(SUMMARY_PARAGRAPHS.flat().every((sentence) => /[가-힣]/.test(sentence))).toBe(true);

    const missing = EXPECTED_TEXTS.filter((text) => !fullText.includes(squash(text)));
    expect(missing).toEqual([]);

    // 쪽 번호(fixed + render)가 쪽마다 한 번 찍힌다.
    pages.forEach((runs, index) => {
      expect(runs.filter((run) => PAGE_NUMBER.test(run.str.trim())).map((run) => run.str.trim())).toEqual([`${index + 1} / ${pages.length}`]);
    });
  });

  it("긴 본문 문단은 쪽 경계를 넘어 두 쪽에 걸친다", async () => {
    const pageTexts = (await extractPages(await renderCompanyProfilePdf(FULL))).map(bodyText);
    const straddling = SUMMARY_PARAGRAPHS.filter((sentences) => {
      const startPage = pageTexts.findIndex((text) => text.includes(squash(sentences[0])));
      const endPage = pageTexts.findIndex((text) => text.includes(squash(sentences[sentences.length - 1])));
      return startPage >= 0 && endPage > startPage;
    });
    expect(straddling.length).toBeGreaterThanOrEqual(1);
  });

  it("제목·표 머리글은 굵은 글꼴, 본문은 보통 글꼴로 찍힌다(글꼴 두 가지)", async () => {
    const runs = (await extractPages(await renderCompanyProfilePdf(FULL))).flat().filter((run) => run.str.trim() !== "");
    const fontsOf = (needle: string): Set<string> => {
      const head = squash(needle).slice(0, 8);
      return new Set(runs.filter((run) => squash(run.str).includes(head)).map((run) => run.fontName));
    };
    const titleFonts = fontsOf("회사 개요");
    const productNameFonts = fontsOf("[샘플] 제품 하나");
    expect(fontsOf("[샘플] 분류 가")).toEqual(titleFonts);
    const bodyFonts = fontsOf(SUMMARY_PARAGRAPHS[0][0]);
    expect(titleFonts.size).toBe(1);
    expect(bodyFonts.size).toBe(1);
    const [boldFont] = [...titleFonts];
    const [bodyFont] = [...bodyFonts];
    expect(boldFont).not.toBe(bodyFont);
    expect(productNameFonts.has(boldFont)).toBe(true);
    expect(new Set(runs.map((run) => run.fontName)).size).toBe(2);
  });

  it("내용이 없는 구역은 제목까지 빠진다", async () => {
    const onlyHistory = emptyData({ history: [{ period: "", title: "[샘플] 하나뿐인 연혁", description: null }] });
    const pages = await extractPages(await renderCompanyProfilePdf(onlyHistory));
    expect(pages).toHaveLength(1);
    const text = bodyText(pages[0]);
    expect(text).toContain(squash("[샘플] 테스트 회사"));
    expect(text).toContain(squash("연혁"));
    expect(text).toContain(squash("[샘플] 하나뿐인 연혁"));
    for (const title of ["회사 개요", "사업 소개", "비전", "인증 현황", "특허·상표", "전시회 참가", "수출 실적", "제품 소개", "주요 거래처", "조직 및 부서별 담당자"]) {
      expect(text, title).not.toContain(squash(title));
    }

    // 아무 내용이 없어도 머리(회사명)만 있는 한 쪽이 나온다.
    const blank = await extractPages(await renderCompanyProfilePdf(emptyData()));
    expect(blank).toHaveLength(1);
    expect(bodyText(blank[0])).toBe(squash("작성 기준일 2026. 12. 01회사소개서[샘플] 테스트 회사"));
  });

  it("금액 열은 showExportAmount 일 때만 찍힌다", async () => {
    const withAmount = (await extractPages(await renderCompanyProfilePdf(FULL))).map(bodyText).join("");
    expect(withAmount).toContain(squash("USD 12,345.60"));
    const hidden = emptyData({ exports: [{ ...FULL.exports[0], amount: null }], showExportAmount: false });
    const withoutAmount = (await extractPages(await renderCompanyProfilePdf(hidden))).map(bodyText).join("");
    expect(withoutAmount).toContain(squash("[샘플] 수출 품목"));
    expect(withoutAmount).not.toContain("금액");
    expect(withoutAmount).not.toContain("12,345");
  });

  it("PNG 와 JPEG 그림이 들어가고, 바이트가 없는 그림은 건너뛴다", async () => {
    const data = emptyData({
      logo: { storageKey: "company/logo.png" },
      productGroups: [
        {
          category: null,
          products: [
            { name: "[샘플] 사진 있는 제품", spec: null, text: null, photo: { storageKey: "item/a.jpg" } },
            { name: "[샘플] 파일이 사라진 제품", spec: null, text: null, photo: { storageKey: "item/missing.png" } },
          ],
        },
      ],
    });
    const images: BrochureImages = {
      "company/logo.png": { data: makeSamplePng(120, 80, [[29, 78, 216], [219, 234, 254]]), format: "png" },
      "item/a.jpg": { data: SAMPLE_JPEG, format: "jpg" },
    };
    const withImages = await renderCompanyProfilePdf(data, images);
    expect(await countImages(withImages)).toBe(2);
    const text = (await extractPages(withImages)).map(bodyText).join("");
    expect(text).toContain(squash("[샘플] 파일이 사라진 제품"));

    expect(await countImages(await renderCompanyProfilePdf(data, {}))).toBe(0);
  });

  it("깨진 그림 파일(잘린 JPEG, 앞머리만 JPEG 인 파일, 잘린 PNG)이 걸려 있어도 소개서는 만들어진다", async () => {
    const png = makeSamplePng(120, 80, [[29, 78, 216], [219, 234, 254]]);
    const broken: BrochureImages[string][] = [
      { data: SAMPLE_JPEG.subarray(0, 200), format: "jpg" },
      { data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from("garbage".repeat(10))]), format: "jpg" },
      { data: Buffer.concat([png.subarray(0, 40), Buffer.from("garbage".repeat(4))]), format: "png" },
    ];
    for (const [index, image] of broken.entries()) {
      const data = emptyData({
        logo: { storageKey: "bad" },
        productGroups: [{ category: null, products: [{ name: "[샘플] 그림이 깨진 제품", spec: null, text: "[샘플] 소개 문구", photo: { storageKey: "bad" } }] }],
      });
      const pdf = await renderCompanyProfilePdf(data, { bad: image });
      const text = (await extractPages(pdf)).map(bodyText).join("");
      expect(text, String(index)).toContain(squash("[샘플] 그림이 깨진 제품"));
      expect(text, String(index)).toContain(squash("[샘플] 소개 문구"));
    }
  });
});

/** 글이 정확히 text 인 조각들의 위치(쪽 번호는 0부터) */
function locate(pages: TextRun[][], match: (text: string) => boolean): { page: number; y: number; str: string }[] {
  return pages.flatMap((runs, page) => runs.filter((run) => match(run.str.trim())).map((run) => ({ page, y: run.y, str: run.str.trim() })));
}

describe("표 머리글 반복(DataTable 머리글 줄의 fixed)", () => {
  // 표마다 그 표에만 있는 한 줄짜리 머리글 낱말과, 줄을 알아볼 수 있는 첫 칸의 글
  const TABLES = [
    { head: "인증명", row: /^CERTROW\d+Z/ },
    { head: "명칭", row: /^IPROW\d+Z$/ },
    { head: "직무", row: /^ORGROW\d+Z$/ },
  ];
  const LONG_NAME = " [샘플] 아주 길어서 여러 줄로 넘어가는 인증 이름입니다 가나다라마바사 아자차카타파하 가나다라마바사";

  function tableData(counts: { history: number; cert: number; ip: number; org: number; tallRows?: boolean }): BrochureData {
    return emptyData({
      history: Array.from({ length: counts.history }, (_, i) => ({ period: "1999", title: `[샘플] 연혁 ${i}`, description: null })),
      certifications: Array.from({ length: counts.cert }, (_, i) => ({
        name: `CERTROW${i}Z${counts.tallRows && i % 3 === 0 ? LONG_NAME : ""}`,
        category: null,
        certNo: `[샘플] 번호 ${i}`,
        issuer: null,
        period: "",
        scope: null,
      })),
      intellectualProperties: Array.from({ length: counts.ip }, (_, i) => ({ type: "상표", title: `IPROW${i}Z`, number: null, country: null, status: "등록", date: "" })),
      // 특허·상표 표와 조직 표 사이에 표가 없는 쪽이 두 쪽 넘게 이어지게 한다(끝난 표의 머리글이 뒤쪽에 새어 나오지 않는지 본다)
      productGroups: [{ category: null, products: Array.from({ length: 60 }, (_, i) => ({ name: `[샘플] 제품 ${i}`, spec: null, text: null, photo: null })) }],
      organization: Array.from({ length: counts.org }, (_, i) => ({ department: "[샘플] 부서", position: `ORGROW${i}Z`, role: null, holder: "[샘플] 담당자", jobTitle: null })),
    });
  }

  /** 표마다: 줄이 찍힌 쪽에는 머리글이 정확히 1번(모든 줄보다 위), 줄이 없는 쪽에는 0번. 표가 걸친 쪽 번호를 돌려준다. */
  async function checkHeaders(data: BrochureData, label: string): Promise<{ pageCount: number; spanned: number[][] }> {
    const pages = await extractPages(await renderCompanyProfilePdf(data));
    const spanned = TABLES.map((table, tableIndex) => {
      const heads = locate(pages, (text) => text === table.head);
      const rows = locate(pages, (text) => table.row.test(text));
      const total = [data.certifications.length, data.intellectualProperties.length, data.organization.length][tableIndex];
      // 줄이 빠지거나 두 번 찍히지 않는다(머리글이 줄을 덮거나 밀어내지 않는다)
      expect(new Set(rows.map((row) => row.str.match(/^[A-Z]+\d+Z/)![0])).size, `${label} ${table.head} 줄 수`).toBe(total);
      expect(rows, `${label} ${table.head} 줄 수`).toHaveLength(total);
      pages.forEach((_, page) => {
        const rowsHere = rows.filter((row) => row.page === page);
        const headsHere = heads.filter((head) => head.page === page);
        expect(headsHere, `${label} ${table.head} ${page + 1}쪽(줄 ${rowsHere.length}개)의 머리글`).toHaveLength(rowsHere.length > 0 ? 1 : 0);
        // 머리글은 그 쪽의 모든 줄보다 한 줄 넘게 위에 있다(y 는 위가 크다)
        for (const row of rowsHere) expect(headsHere[0].y - row.y, `${label} ${table.head} ${page + 1}쪽 ${row.str}`).toBeGreaterThan(10);
      });
      return [...new Set(rows.map((row) => row.page))];
    });
    return { pageCount: pages.length, spanned };
  }

  it("쪽을 넘는 표의 머리글은 그 표가 걸친 쪽마다 1번, 그 표가 없는 쪽에는 0번 찍힌다", async () => {
    for (const tallRows of [false, true]) {
      const { pageCount, spanned } = await checkHeaders(tableData({ history: 70, cert: 80, ip: 30, org: 50, tallRows }), tallRows ? "여러 줄" : "한 줄");
      const [cert, ip, org] = spanned;
      // 검사가 헛돌지 않게: 인증 표는 세 쪽 넘게, 나머지 표는 두 쪽 넘게 걸치고, 표가 하나도 없는 쪽이 앞뒤에 있다
      expect(cert.length).toBeGreaterThanOrEqual(3);
      expect(ip.length).toBeGreaterThanOrEqual(2);
      expect(org.length).toBeGreaterThanOrEqual(2);
      expect(Math.min(...cert)).toBeGreaterThanOrEqual(1);
      // 한 줄짜리 줄일 때는 인증 표가 끝난 쪽에서 특허·상표 표가 시작한다(한 쪽에 두 표의 머리글이 한 번씩)
      if (!tallRows) expect(Math.max(...cert)).toBe(Math.min(...ip));
      const withAnyTable = new Set([...cert, ...ip, ...org]);
      expect(pageCount - withAnyTable.size).toBeGreaterThanOrEqual(3);
      expect(Math.min(...org) - Math.max(...ip)).toBeGreaterThanOrEqual(2);
    }
  });

  it("표의 시작·끝이 쪽 경계 어디에 걸려도 머리글만 찍힌 쪽이 없다(앞의 내용 길이를 바꿔 가며 훑는다)", async () => {
    // 연혁 한 줄씩 표의 시작 위치가 밀린다. 제목·머리글만 쪽 끝에 남는 자리, 표가 쪽 끝에서 끝나는 자리를 지나간다.
    let certCrossed = 0;
    let certMovedWhole = 0;
    for (let history = 14; history <= 24; history += 1) {
      for (const cert of [2, 28]) {
        const { spanned } = await checkHeaders(tableData({ history, cert, ip: 3, org: 3, tallRows: history % 2 === 1 }), `연혁 ${history}·인증 ${cert}`);
        if (spanned[0].length > 1) certCrossed += 1;
        if (cert === 2 && spanned[0][0] === 1) certMovedWhole += 1;
      }
    }
    // 훑는 범위 안에서 실제로 쪽을 넘는 경우와, 표가 통째로 다음 쪽으로 넘어간 경우가 모두 나왔다
    expect(certCrossed).toBeGreaterThan(0);
    expect(certMovedWhole).toBeGreaterThan(0);
  }, 120_000);
});

describe("제품 소개의 분류별 묶음", () => {
  const product = (name: string) => ({ name, spec: null, text: null, photo: null });
  const item = (name: string, category: string | null) => ({ ...product(name), category });
  const toGroups = (items: ReturnType<typeof item>[]): BrochureData["productGroups"] =>
    groupByBrochureCategory(items).map((group) => ({ category: group.category, products: group.items.map((row) => product(row.name)) }));
  const productText = async (data: BrochureData) => {
    const text = (await extractPages(await renderCompanyProfilePdf(data))).map(bodyText).join("");
    return text.slice(text.indexOf(squash("제품 소개")));
  };

  it("묶음마다 소제목이 찍히고(1건짜리 묶음도), 순서는 분류가 처음 나온 순서다", async () => {
    const data = emptyData({
      productGroups: toGroups([
        item("PRD-A1", "[샘플] 분류 가"),
        item("PRD-B1", "[샘플] 분류 나"),
        item("PRD-A2", " [샘플] 분류 가 "),
        item("PRD-C1", "[샘플] 한 건짜리 분류"),
      ]),
    });
    expect(await productText(data)).toBe(squash("제품 소개 [샘플] 분류 가 PRD-A1 PRD-A2 [샘플] 분류 나 PRD-B1 [샘플] 한 건짜리 분류 PRD-C1"));
  });

  it("분류가 하나도 없으면 소제목 없이 제품만 찍힌다", async () => {
    const data = emptyData({ productGroups: toGroups([item("PRD-1", null), item("PRD-2", "  "), item("PRD-3", "")]) });
    expect(data.productGroups).toHaveLength(1);
    expect(await productText(data)).toBe(squash("제품 소개 PRD-1 PRD-2 PRD-3"));
  });

  it("분류 있는 제품과 없는 제품이 섞이면 분류 없는 제품은 맨 뒤의 '기타' 묶음으로 찍힌다", async () => {
    const data = emptyData({ productGroups: toGroups([item("PRD-1", null), item("PRD-2", "[샘플] 분류 가"), item("PRD-3", null), item("PRD-4", "[샘플] 분류 나")]) });
    expect(await productText(data)).toBe(squash("제품 소개 [샘플] 분류 가 PRD-2 [샘플] 분류 나 PRD-4 기타 PRD-1 PRD-3"));
  });

  it("소제목이 두 줄이 되어도 첫 제품과 겹치지 않는다(마지막 줄과 첫 제품의 간격이 한 줄짜리 소제목과 같다)", async () => {
    // 분류 한도(50자) 안에서 두 줄이 되는 글: 한글 40자 + 폭 넓은 영문 10자
    const long = "가".repeat(40) + "W".repeat(10);
    const gapOf = async (category: string) => {
      const data = emptyData({ productGroups: [{ category, products: [product("PRDFIRSTZ"), product("PRDNEXTZ")] }] });
      const pages = await extractPages(await renderCompanyProfilePdf(data));
      const first = locate(pages, (text) => text === "PRDFIRSTZ")[0];
      const section = locate(pages, (text) => text === "제품 소개")[0];
      // 구역 제목과 첫 제품 사이에 찍힌 줄 = 소제목의 줄
      const titleLines = [...new Set(pages[first.page].filter((run) => run.str.trim() !== "" && run.y < section.y - 1 && run.y > first.y + 1).map((run) => Math.round(run.y)))];
      return { lines: titleLines.length, gap: Math.min(...titleLines) - first.y };
    };
    const short = await gapOf("[샘플] 분류");
    const wrapped = await gapOf(long);
    expect(short.lines).toBe(1);
    expect(wrapped.lines).toBe(2);
    expect(short.gap).toBeGreaterThan(25);
    expect(Math.abs(wrapped.gap - short.gap)).toBeLessThan(2);
  });

  it("소제목은 쪽 끝에 홀로 남지 않고(첫 제품과 같은 쪽), 구역 제목도 첫 소제목과 같은 쪽에 찍힌다", async () => {
    let movedTitles = 0;
    // 묶음의 첫 제품에 사진이 있을 때(줄 높이가 사진 높이로 정해진다)와 없을 때를 번갈아 본다
    const photoImages: BrochureImages = { "item/first.png": { data: makeSamplePng(120, 90, [[29, 78, 216], [219, 234, 254]]), format: "png" } };
    for (let history = 0; history <= 44; history += 1) {
      const withPhoto = history % 2 === 1;
      const data = emptyData({
        history: Array.from({ length: history }, (_, i) => ({ period: "1999", title: `[샘플] 연혁 ${i}`, description: null })),
        productGroups: Array.from({ length: 6 }, (_, g) => ({
          category: `GRP${g}Z`,
          products: Array.from({ length: g === 2 ? 1 : 4 }, (_, i) => ({
            name: `PRD${g}_${i}Z`,
            spec: i % 2 === 1 ? "1kg" : null,
            text: (g + i) % 3 === 0 ? "[샘플] 소개 문구입니다 가나다라마바사아자차카타파하 ".repeat(1 + ((history + i) % 9)) : null,
            photo: withPhoto && i === 0 ? { storageKey: "item/first.png" } : null,
          })),
        })),
      });
      const pages = await extractPages(await renderCompanyProfilePdf(data, photoImages));
      expect(pages.length, `연혁 ${history}`).toBeGreaterThanOrEqual(2);
      const firstTitlePages: number[] = [];
      for (let g = 0; g < 6; g += 1) {
        const titles = locate(pages, (text) => text === `GRP${g}Z`);
        const firsts = locate(pages, (text) => text === `PRD${g}_0Z`);
        expect(titles, `연혁 ${history} 묶음 ${g} 소제목`).toHaveLength(1);
        expect(firsts, `연혁 ${history} 묶음 ${g} 첫 제품`).toHaveLength(1);
        expect(firsts[0].page, `연혁 ${history} 묶음 ${g}`).toBe(titles[0].page);
        expect(titles[0].y, `연혁 ${history} 묶음 ${g}`).toBeGreaterThan(firsts[0].y);
        firstTitlePages.push(titles[0].page);
      }
      const sectionTitle = locate(pages, (text) => text === "제품 소개");
      expect(sectionTitle, `연혁 ${history}`).toHaveLength(1);
      expect(sectionTitle[0].page, `연혁 ${history}`).toBe(firstTitlePages[0]);
      if (new Set(firstTitlePages).size > 1) movedTitles += 1;
    }
    // 훑는 동안 묶음이 실제로 여러 쪽에 흩어졌다
    expect(movedTitles).toBeGreaterThan(20);
  }, 120_000);
});

describe("한글 줄바꿈(src/pdf/fonts.ts)", () => {
  it("띄어쓰기 없는 긴 한글은 칸 안에서 줄을 바꾸고 하이픈을 넣지 않는다", async () => {
    expect(splitForLineBreak("(1차)품목명1kg입니다.")).toEqual(["(1", "차)", "품", "목", "명", "1kg", "입", "니", "다."]);
    expect(splitForLineBreak("[샘플]")).toEqual(["[샘", "플]"]);
    expect(splitForLineBreak("Statement")).toEqual(["Statement"]);
    expect(splitForLineBreak("1,250")).toEqual(["1,250"]);

    const PADDING = 40;
    const CELL_WIDTH = 120;
    const longName = "[샘플]띄어쓰기없이아주길게이어지는품목이름(대형)문자열입니다,가나다라마바사1.2kg아자차카타파하.";

    registerPdfFonts();
    const pdf = await renderToBuffer(
      createElement(
        Document,
        null,
        createElement(
          Page,
          { size: "A4", style: { fontFamily: PDF_FONT_FAMILY, fontSize: 11, padding: PADDING } },
          createElement(View, { style: { width: CELL_WIDTH } }, createElement(Text, null, longName)),
        ),
      ),
    );

    const [runs] = await extractPages(pdf);
    const lines = runs.filter((run) => run.str.trim() !== "");
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(squash(lines.map((line) => line.str).join(""))).toBe(squash(longName));
    for (const line of lines) {
      expect(line.x).toBeGreaterThanOrEqual(PADDING - 0.5);
      expect(line.x + line.width).toBeLessThanOrEqual(PADDING + CELL_WIDTH + 0.5);
      // 닫는 문장부호가 줄 첫머리에 오지 않는다.
      expect(line.str.trim()).not.toMatch(/^[)\].,]/);
    }
  });
});
