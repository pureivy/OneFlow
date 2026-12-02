import { createElement } from "react";
import { Document, Page, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { makeSamplePng } from "@/db/seed/demo-company";
import type { BrochureData, BrochureImages } from "@/modules/company/brochure";
import { brochureGroupLayout, groupByBrochureCategory } from "@/modules/company/brochure-groups";
import { renderCompanyProfilePdf } from "@/pdf/CompanyProfile";
import { NARROW_RUN_MAX, PDF_FONT_FAMILY, registerPdfFonts, splitForLineBreak, splitForNarrowColumn } from "@/pdf/fonts";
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

type Product = BrochureData["productGroups"][number]["products"][number];

/** 제품 묶음. 배치(layout)는 손으로 적지 않고 조립(getBrochureData)과 같은 순수 함수로 정한다. */
function group(category: string | null, products: Product[]): BrochureData["productGroups"][number] {
  return { category, layout: brochureGroupLayout(products), products };
}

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
    group("[샘플] 분류 가", [{ name: "[샘플] 제품 하나", spec: "1kg × 10", text: "[샘플] 제품 하나의 소개 문구입니다.", photo: { storageKey: "item/photo-1.png" } }]),
    group("[샘플] 분류 나", [{ name: "[샘플] 제품 둘", spec: null, text: null, photo: null }]),
    // 사진·소개 문구가 없는 묶음(2단으로 찍힌다)
    group("[샘플] 분류 다", [
      { name: "[샘플] 제품 셋", spec: "[샘플] 규격 셋", text: null, photo: null },
      { name: "[샘플] 제품 넷", spec: null, text: null, photo: null },
      { name: "[샘플] 제품 다섯", spec: "[샘플] 규격 다섯", text: null, photo: null },
    ]),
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
        group(null, [
          { name: "[샘플] 사진 있는 제품", spec: null, text: null, photo: { storageKey: "item/a.jpg" } },
          { name: "[샘플] 파일이 사라진 제품", spec: null, text: null, photo: { storageKey: "item/missing.png" } },
        ]),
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
        productGroups: [group(null, [{ name: "[샘플] 그림이 깨진 제품", spec: null, text: "[샘플] 소개 문구", photo: { storageKey: "bad" } }])],
      });
      const pdf = await renderCompanyProfilePdf(data, { bad: image });
      const text = (await extractPages(pdf)).map(bodyText).join("");
      expect(text, String(index)).toContain(squash("[샘플] 그림이 깨진 제품"));
      expect(text, String(index)).toContain(squash("[샘플] 소개 문구"));
    }
  });
});

/** 글이 정확히 text 인 조각들의 위치(쪽 번호는 0부터) */
function locate(pages: TextRun[][], match: (text: string) => boolean): { page: number; x: number; y: number; width: number; str: string }[] {
  return pages.flatMap((runs, page) => runs.filter((run) => match(run.str.trim())).map((run) => ({ page, x: run.x, y: run.y, width: run.width, str: run.str.trim() })));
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
      // (소개 문구를 넣어 1단으로 찍는다. 문구가 없으면 2단이 되어 60건이 두 쪽을 채우지 못한다)
      productGroups: [group(null, Array.from({ length: 60 }, (_, i) => ({ name: `[샘플] 제품 ${i}`, spec: null, text: `[샘플] 소개 문구 ${i}`, photo: null })))],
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
    groupByBrochureCategory(items).map((grouped) => group(grouped.category, grouped.items.map((row) => product(row.name))));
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
      const data = emptyData({ productGroups: [group(category, [product("PRDFIRSTZ"), product("PRDNEXTZ")])] });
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

  it("소제목은 쪽 끝에 홀로 남지 않고(첫 줄과 같은 쪽), 구역 제목도 첫 소제목과 같은 쪽에 찍힌다 — 1단·2단 묶음이 섞여도", async () => {
    let movedTitles = 0;
    let compactFirst = 0;
    // 묶음의 첫 제품에 사진이 있을 때(줄 높이가 사진 높이로 정해진다)와 없을 때를 번갈아 본다
    const photoImages: BrochureImages = { "item/first.png": { data: makeSamplePng(120, 90, [[29, 78, 216], [219, 234, 254]]), format: "png" } };
    for (let history = 0; history <= 44; history += 1) {
      const withPhoto = history % 2 === 1;
      // 묶음 1(5건)·4(4건)는 언제나 사진·문구가 없고(2단), 묶음 0 은 세 번에 한 번 2단이다(구역 제목 바로 아래가 2단인 경우).
      // 묶음 2 는 1건짜리(1단), 나머지는 문구·사진이 섞인 1단이다.
      const plain = (g: number) => g === 1 || g === 4 || (g === 0 && history % 3 === 0);
      const data = emptyData({
        history: Array.from({ length: history }, (_, i) => ({ period: "1999", title: `[샘플] 연혁 ${i}`, description: null })),
        productGroups: Array.from({ length: 6 }, (_, g) =>
          group(
            `GRP${g}Z`,
            Array.from({ length: g === 2 ? 1 : g === 1 ? 5 : 4 }, (_, i) => ({
              name: `PRD${g}_${i}Z`,
              spec: i % 2 === 1 ? "1kg" : null,
              text: !plain(g) && (g + i) % 3 === 0 ? "[샘플] 소개 문구입니다 가나다라마바사아자차카타파하 ".repeat(1 + ((history + i) % 9)) : null,
              photo: !plain(g) && withPhoto && i === 0 ? { storageKey: "item/first.png" } : null,
            })),
          ),
        ),
      });
      expect(data.productGroups.map((g) => g.layout), `연혁 ${history}`).toEqual([history % 3 === 0 ? "compact" : "list", "compact", "list", "list", "compact", "list"]);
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
        if (data.productGroups[g].layout === "compact") {
          // 2단 묶음의 첫 줄은 두 건이다: 둘째 제품도 소제목과 같은 쪽, 첫 제품과 같은 높이
          const seconds = locate(pages, (text) => text === `PRD${g}_1Z`);
          expect(seconds, `연혁 ${history} 묶음 ${g} 둘째 제품`).toHaveLength(1);
          expect(seconds[0].page, `연혁 ${history} 묶음 ${g}`).toBe(titles[0].page);
          expect(Math.abs(seconds[0].y - firsts[0].y), `연혁 ${history} 묶음 ${g}`).toBeLessThan(0.5);
        }
        // 제품이 빠지거나 두 번 찍히지 않는다
        for (let i = 0; i < data.productGroups[g].products.length; i += 1) {
          expect(locate(pages, (text) => text === `PRD${g}_${i}Z`), `연혁 ${history} PRD${g}_${i}Z`).toHaveLength(1);
        }
        firstTitlePages.push(titles[0].page);
      }
      const sectionTitle = locate(pages, (text) => text === "제품 소개");
      expect(sectionTitle, `연혁 ${history}`).toHaveLength(1);
      expect(sectionTitle[0].page, `연혁 ${history}`).toBe(firstTitlePages[0]);
      if (new Set(firstTitlePages).size > 1) movedTitles += 1;
      if (data.productGroups[0].layout === "compact") compactFirst += 1;
    }
    // 훑는 동안 묶음이 실제로 여러 쪽에 흩어졌고, 첫 묶음이 2단인 경우도 지나갔다
    expect(movedTitles).toBeGreaterThan(20);
    expect(compactFirst).toBe(15);
  }, 120_000);
});

describe("제품 소개의 2단 배치(사진·소개 문구가 없는 묶음)", () => {
  // src/pdf/CompanyProfile.tsx 의 COMPACT_WIDTH + COMPACT_GAP: 오른쪽 칸은 왼쪽 칸에서 (495 − 18) / 2 + 18 pt 떨어져 있다
  const COLUMN_STEP = (495 - 18) / 2 + 18;
  const COLUMN_WIDTH = (495 - 18) / 2;
  const plain = (name: string, spec: string | null = null): Product => ({ name, spec, text: null, photo: null });
  const one = (pages: TextRun[][], name: string) => {
    const hits = locate(pages, (text) => text === name);
    expect(hits, name).toHaveLength(1);
    return hits[0];
  };
  const render = async (data: BrochureData, images: BrochureImages = {}) => extractPages(await renderCompanyProfilePdf(data, images));

  it("2단 묶음은 한 줄에 두 건씩 가로 먼저(1 2 / 3 4 …) 찍히고, 이름이 받은 순서(코드 순)대로 한 번씩 나온다", async () => {
    const names = Array.from({ length: 6 }, (_, i) => `CMP${i}Z`);
    const data = emptyData({ productGroups: [group("[샘플] 2단 분류", names.map((name, i) => plain(name, `[샘플] 규격 ${i}`)))] });
    expect(data.productGroups[0].layout).toBe("compact");
    const pages = await render(data);
    // 추출한 글의 순서 = 찍힌 순서
    const text = pages.map(bodyText).join("");
    expect(text.slice(text.indexOf(squash("제품 소개")))).toBe(squash("제품 소개 [샘플] 2단 분류 " + names.map((name, i) => `${name} [샘플] 규격 ${i}`).join(" ")));
    const at = names.map((name) => one(pages, name));
    for (let row = 0; row < 3; row += 1) {
      const [left, right] = [at[row * 2], at[row * 2 + 1]];
      // 한 줄의 두 건: 같은 높이, 오른쪽 칸은 정해진 만큼 오른쪽
      expect(Math.abs(left.y - right.y), `${row}번째 줄`).toBeLessThan(0.5);
      expect(right.x - left.x, `${row}번째 줄`).toBeCloseTo(COLUMN_STEP, 0);
      // 왼쪽 칸은 모두 같은 x, 줄은 아래로 내려간다
      expect(left.x).toBeCloseTo(at[0].x, 1);
      if (row > 0) expect(at[(row - 1) * 2].y - left.y, `${row}번째 줄`).toBeGreaterThan(20);
    }
    // 규격(둘째 줄 글)도 제 칸에 찍힌다
    const specs = names.map((_, i) => one(pages, `[샘플] 규격 ${i}`));
    specs.forEach((spec, i) => {
      expect(spec.x, `규격 ${i}`).toBeCloseTo(at[i].x, 1);
      expect(at[i].y - spec.y, `규격 ${i}`).toBeGreaterThan(8);
      expect(at[i].y - spec.y, `규격 ${i}`).toBeLessThan(20);
    });
  });

  it("홀수 건수면 마지막 줄은 왼쪽 칸 하나만 찍힌다(그 높이에 다른 제품이 없다)", async () => {
    const names = Array.from({ length: 5 }, (_, i) => `ODD${i}Z`);
    const pages = await render(emptyData({ productGroups: [group("[샘플] 홀수 분류", names.map((name) => plain(name)))] }));
    const at = names.map((name) => one(pages, name));
    expect(Math.abs(at[0].y - at[1].y)).toBeLessThan(0.5);
    expect(Math.abs(at[2].y - at[3].y)).toBeLessThan(0.5);
    expect(at[4].x).toBeCloseTo(at[0].x, 1);
    expect(at[3].y - at[4].y).toBeGreaterThan(20);
    // 마지막 줄의 높이에는 그 제품 하나뿐이다
    expect(pages[at[4].page].filter((run) => run.str.trim() !== "" && Math.abs(run.y - at[4].y) < 5).map((run) => run.str.trim())).toEqual(["ODD4Z"]);
  });

  it("소개 문구나 사진이 한 건에라도 있는 묶음은 1단 그대로다(제품마다 다른 높이, 같은 x)", async () => {
    const images: BrochureImages = { "item/p.png": { data: makeSamplePng(120, 90, [[29, 78, 216], [219, 234, 254]]), format: "png" } };
    const withText = ["TXT0Z", "TXT1Z", "TXT2Z", "TXT3Z"].map((name, i) => ({ ...plain(name), text: i === 2 ? "[샘플] 셋째 제품에만 있는 소개 문구" : null }));
    const withPhoto = ["PHO0Z", "PHO1Z", "PHO2Z", "PHO3Z"].map((name, i) => ({ ...plain(name), photo: i === 3 ? { storageKey: "item/p.png" } : null }));
    const blankText = ["BLK0Z", "BLK1Z"].map((name) => ({ ...plain(name), text: "  " }));
    const data = emptyData({ productGroups: [group("[샘플] 문구 분류", withText), group("[샘플] 사진 분류", withPhoto), group("[샘플] 빈 문구 분류", blankText)] });
    expect(data.productGroups.map((g) => g.layout)).toEqual(["list", "list", "compact"]);
    const pages = await render(data, images);
    for (const names of [withText.map((p) => p.name), withPhoto.map((p) => p.name)]) {
      const at = names.map((name) => one(pages, name));
      for (let i = 1; i < at.length; i += 1) expect(at[i - 1].y - at[i].y, names[i]).toBeGreaterThan(20);
      // 사진이 있는 제품만 사진 폭만큼 오른쪽에서 시작한다
      for (const hit of at.slice(0, 3)) expect(hit.x).toBeCloseTo(at[0].x, 1);
    }
    expect(one(pages, "PHO3Z").x - one(pages, "PHO0Z").x).toBeCloseTo(132, 0);
    expect(pages.map(bodyText).join("")).toContain(squash("[샘플] 셋째 제품에만 있는 소개 문구"));
    // 공백뿐인 문구는 없는 것이라 2단이다
    expect(Math.abs(one(pages, "BLK0Z").y - one(pages, "BLK1Z").y)).toBeLessThan(0.5);
  });

  it("1건짜리 묶음은 사진·문구가 없어도 전폭 한 줄(1단)로 찍힌다", async () => {
    const data = emptyData({ productGroups: [group("[샘플] 여러 건", [plain("MANY0Z"), plain("MANY1Z")]), group("[샘플] 한 건", [plain("SOLOZ", "[샘플] 한 건의 규격")])] });
    expect(data.productGroups.map((g) => g.layout)).toEqual(["compact", "list"]);
    const pages = await render(data);
    expect(one(pages, "SOLOZ").x).toBeCloseTo(one(pages, "MANY0Z").x, 1);
    expect(one(pages, "[샘플] 한 건의 규격").x).toBeCloseTo(one(pages, "SOLOZ").x, 1);
  });

  it("반폭 칸에서 이름이 두 줄이 되어도 옆 칸을 넘지 않고, 다음 줄과 겹치지 않는다", async () => {
    // 11.5pt 굵은 글씨로 반폭(238.5pt)을 넘는 이름: 한글 30자(약 345pt)
    const long = "긴".repeat(30);
    const data = emptyData({ productGroups: [group("[샘플] 긴 이름 분류", [plain(long, "[샘플] 긴 이름의 규격"), plain("SHORTZ"), plain("NEXT0Z"), plain("NEXT1Z")])] });
    const pages = await render(data);
    const longRuns = locate(pages, (text) => /^긴+$/.test(text));
    const lines = [...new Set(longRuns.map((run) => Math.round(run.y)))];
    expect(lines).toHaveLength(2);
    expect(longRuns.reduce((sum, run) => sum + run.str.length, 0)).toBe(30);
    const short = one(pages, "SHORTZ");
    const left = Math.min(...longRuns.map((run) => run.x));
    // 긴 이름의 모든 줄이 왼쪽 칸 안에서 끝난다(오른쪽 칸의 시작보다 칸 사이 간격만큼 앞)
    for (const run of longRuns) expect(run.x + run.width, run.str).toBeLessThanOrEqual(left + COLUMN_WIDTH + 0.5);
    expect(short.x - left).toBeCloseTo(COLUMN_STEP, 0);
    // 옆 칸의 짧은 이름은 긴 이름의 첫 줄과 같은 높이에서 시작한다
    expect(Math.abs(short.y - Math.max(...longRuns.map((run) => run.y)))).toBeLessThan(0.5);
    // 다음 줄은 긴 이름의 규격(셋째 줄)보다 아래에 있고, 두 칸이 같은 높이다(줄 전체가 높은 칸만큼 내려간다)
    const spec = one(pages, "[샘플] 긴 이름의 규격");
    const [next0, next1] = [one(pages, "NEXT0Z"), one(pages, "NEXT1Z")];
    expect(spec.y).toBeLessThan(Math.min(...longRuns.map((run) => run.y)));
    expect(spec.y - next0.y).toBeGreaterThan(20);
    expect(Math.abs(next0.y - next1.y)).toBeLessThan(0.5);
  });

  it("첫 묶음이 2단일 때 구역 제목·소제목이 첫 줄(두 건)과 같은 쪽에 찍힌다 — 앞 내용의 길이를 약 1.5pt 씩 바꿔 가며 훑는다", async () => {
    // 첫 줄의 높이는 두 칸 중 높은 쪽(규격이 있는 둘째 칸)으로 정해진다. 자리 확보를 첫 칸만으로 어림하면 구역 제목만 쪽 끝에 남는다.
    // 개요 + 비전이 19줄일 때와 20줄일 때(한 줄 ≈ 24pt 차이)를 이어서 훑어 쪽 끝 언저리 약 50pt 를 지나간다.
    const seen = { first: 0, second: 0 };
    for (const [total, vision] of [19, 20].flatMap((t) => Array.from({ length: t + 1 }, (_, v) => [t, v]))) {
      const label = `합계 ${total}·비전 ${vision}문단`;
      const data = emptyData({
        overview: Array.from({ length: total - vision }, (_, i) => ({ label: `[샘플] 항목 ${i}`, value: "[샘플] 값" })),
        vision: vision > 0 ? Array.from({ length: vision }, (_, i) => `[샘플] 비전 ${i}`).join("\n") : null,
        productGroups: [group("KEEPGRPZ", [plain("KEEP0Z"), plain("KEEP1Z", "[샘플] 둘째 칸에만 있는 규격"), plain("KEEP2Z")])],
      });
      const pages = await render(data);
      const [section, title, first, second, spec] = ["제품 소개", "KEEPGRPZ", "KEEP0Z", "KEEP1Z", "[샘플] 둘째 칸에만 있는 규격"].map((text) => one(pages, text));
      for (const hit of [title, first, second, spec]) expect(hit.page, label).toBe(section.page);
      expect(Math.abs(first.y - second.y), label).toBeLessThan(0.5);
      if (section.page === 0) seen.first += 1;
      else seen.second += 1;
    }
    // 검사가 헛돌지 않게: 제목이 첫 쪽 끝에 남은 경우와 통째로 넘어간 경우를 모두 지나갔다
    expect(seen.first).toBeGreaterThan(3);
    expect(seen.second).toBeGreaterThan(3);
  }, 60_000);

  it("분류가 하나도 없는 묶음(소제목 없음)도 같은 규칙으로 2단이 된다", async () => {
    const data = emptyData({ productGroups: [group(null, [plain("NOCAT0Z"), plain("NOCAT1Z"), plain("NOCAT2Z")])] });
    const pages = await render(data);
    expect(Math.abs(one(pages, "NOCAT0Z").y - one(pages, "NOCAT1Z").y)).toBeLessThan(0.5);
    expect(one(pages, "NOCAT1Z").y - one(pages, "NOCAT2Z").y).toBeGreaterThan(20);
  });

  it("2단 묶음이 쪽을 넘어가도 줄이 쪼개지지 않는다(한 줄의 두 건은 언제나 같은 쪽·같은 높이)", async () => {
    const names = Array.from({ length: 121 }, (_, i) => `ROW${i}Z`);
    const pages = await render(emptyData({ productGroups: [group("[샘플] 긴 2단 분류", names.map((name, i) => plain(name, i % 4 === 0 ? "[샘플] 규격" : null)))] }));
    expect(pages.length).toBeGreaterThanOrEqual(3);
    const at = names.map((name) => one(pages, name));
    for (let i = 0; i + 1 < at.length; i += 2) {
      expect(at[i + 1].page, names[i]).toBe(at[i].page);
      expect(Math.abs(at[i + 1].y - at[i].y), names[i]).toBeLessThan(0.5);
    }
    // 쪽 번호와 겹치지 않는다(아래 여백 60pt 위에서 끝난다)
    for (const hit of at) expect(hit.y).toBeGreaterThan(60);
  });

  it("2단 줄은 쪽 경계에서 쪼개지지 않는다 — 제품마다 이름과 규격이 같은 쪽이다(앞 내용의 길이를 바꿔 가며 훑는다)", async () => {
    // 줄(두 칸)의 wrap={false}가 빠지면 쪽 끝에 걸린 줄의 이름은 앞 쪽에, 규격은 다음 쪽에 찍힌다.
    // 그것은 앞 내용의 길이에 따라 드물게만 드러나므로 모든 제품에 규격을 주고 비전 문단 수(한 문단 ≈ 23pt)를 16단계로 훑는다.
    const products = Array.from({ length: 101 }, (_, i) => plain(`ROW${i}Z`, `SPEC${i}Z`));
    const firstPageCounts = new Set<number>();
    for (let lead = 0; lead < 16; lead += 1) {
      const label = `비전 ${lead}문단`;
      const data = emptyData({
        vision: lead > 0 ? Array.from({ length: lead }, (_, i) => `[샘플] 비전 ${i}`).join("\n") : null,
        productGroups: [group("[샘플] 긴 2단 분류", products)],
      });
      const pages = await render(data);
      const pageOf = new Map<string, number[]>();
      pages.forEach((runs, page) => {
        for (const run of runs) pageOf.set(run.str.trim(), [...(pageOf.get(run.str.trim()) ?? []), page]);
      });
      const at = products.map((product) => {
        const [name, spec] = [pageOf.get(product.name) ?? [], pageOf.get(product.spec ?? "") ?? []];
        expect(name, `${label} ${product.name}`).toHaveLength(1);
        expect(spec, `${label} ${product.spec}`).toHaveLength(1);
        expect(spec[0], `${label} ${product.name}의 규격`).toBe(name[0]);
        return name[0];
      });
      for (let i = 0; i + 1 < at.length; i += 2) expect(at[i + 1], `${label} ${products[i].name}의 옆 칸`).toBe(at[i]);
      expect(pages.length, label).toBeGreaterThanOrEqual(3);
      firstPageCounts.add(at.filter((page) => page === 0).length);
    }
    // 검사가 헛돌지 않게: 훑는 동안 쪽 경계에 걸리는 줄이 실제로 바뀌었다(첫 쪽에 찍힌 제품 수가 여러 가지다)
    expect(firstPageCounts.size).toBeGreaterThan(5);
  }, 120_000);

  it("반폭 칸에서는 띄어쓰기 없는 긴 영문·숫자 이름·규격도 칸 안에서 줄을 바꾼다(옆 칸을 덮지 않고, 글자가 빠지거나 '-'가 끼지 않는다)", async () => {
    // 전역 줄바꿈 규칙은 영문·숫자 덩어리를 쪼개지 않는다. 이 이름은 1단(전폭)에서는 한 줄에 들어가지만 반폭 칸(238.5pt)보다 길다.
    const english = "FROZEN-CROISSANT-PREMIUM-EDITION-2100G-BULK-PACK-EXPORT";
    const wide = "W".repeat(47);
    const digits = "9".repeat(70);
    const data = emptyData({
      productGroups: [group("[샘플] 영문 이름 분류", [plain(english), plain("RIGHT0Z"), plain("LEFT1Z"), plain(english.toLowerCase(), digits), plain(wide), plain("RIGHT2Z")])],
    });
    expect(data.productGroups[0].layout).toBe("compact");
    const pages = await render(data);
    const left = one(pages, "LEFT1Z").x;
    const right = one(pages, "RIGHT0Z").x;
    expect(right - left).toBeCloseTo(COLUMN_STEP, 0);
    const check = (text: string, columnX: number) => {
      const runs = locate(pages, (str) => str !== "" && text.includes(str) && str.length >= 3);
      // 조각을 이으면 원문 그대로다(빠진 글자도, 줄 끝에 더해진 '-'도 없다)
      expect(runs.map((run) => run.str).join(""), text).toBe(text);
      expect(runs.length, text).toBeGreaterThanOrEqual(2);
      for (const run of runs) {
        expect(run.x, run.str).toBeCloseTo(columnX, 0);
        expect(run.x + run.width, run.str).toBeLessThanOrEqual(columnX + COLUMN_WIDTH + 0.5);
      }
      // 줄은 아래로 이어진다(겹쳐 찍히지 않는다)
      for (let i = 1; i < runs.length; i += 1) expect(runs[i - 1].y - runs[i].y, text).toBeGreaterThan(8);
      return runs;
    };
    const englishRuns = check(english, left);
    check(english.toLowerCase(), right);
    check(digits, right);
    check(wide, left);
    // 옆 칸의 짧은 이름은 긴 이름의 첫 줄과 같은 높이에 그대로 찍힌다
    expect(Math.abs(one(pages, "RIGHT0Z").y - englishRuns[0].y)).toBeLessThan(0.5);
    // 다음 줄은 긴 이름의 마지막 줄보다 아래다
    expect(englishRuns[englishRuns.length - 1].y - one(pages, "LEFT1Z").y).toBeGreaterThan(15);
  });
});

describe("연혁의 마지막 두 줄(한 덩어리)", () => {
  const rows = (count: number, described: (i: number) => boolean = () => false): BrochureData["history"] =>
    Array.from({ length: count }, (_, i) => ({ period: "1999", title: `HIS${i}Z`, description: described(i) ? `[샘플] 연혁 설명 ${i}` : null }));
  /** 연혁 제목과 줄마다의 쪽 번호. 줄은 빠지거나 두 번 찍히지 않는다. */
  async function historyPages(data: BrochureData, label: string): Promise<{ title: number; rows: number[] }> {
    const pages = await extractPages(await renderCompanyProfilePdf(data));
    const title = locate(pages, (text) => text === "연혁");
    expect(title, `${label} 제목`).toHaveLength(1);
    const at = data.history.map((row) => {
      const hits = locate(pages, (text) => text === row.title);
      expect(hits, `${label} ${row.title}`).toHaveLength(1);
      return hits[0];
    });
    // 받은 순서대로 찍힌다(쪽이 같으면 아래로)
    for (let i = 1; i < at.length; i += 1) {
      expect(at[i].page, `${label} ${i}번째 줄`).toBeGreaterThanOrEqual(at[i - 1].page);
      if (at[i].page === at[i - 1].page) expect(at[i].y, `${label} ${i}번째 줄`).toBeLessThan(at[i - 1].y);
    }
    return { title: title[0].page, rows: at.map((hit) => hit.page) };
  }

  it("마지막 한 줄만 다음 쪽으로 넘어가지 않는다 — 줄 수를 한 줄씩 늘려 가며 훑는다", async () => {
    for (const described of [() => false, (i: number) => i % 3 === 0]) {
      const firstPageRows: number[] = [];
      for (let count = 1; count <= 45; count += 1) {
        const label = `연혁 ${count}건${described(0) ? "(설명 섞임)" : ""}`;
        const { title, rows: pagesOfRows } = await historyPages(emptyData({ history: rows(count, described) }), label);
        expect(title, label).toBe(pagesOfRows[0]);
        if (count >= 2) expect(pagesOfRows[count - 1], label).toBe(pagesOfRows[count - 2]);
        firstPageRows[count] = pagesOfRows.filter((page) => page === 0).length;
      }
      // 첫 쪽에 들어가는 줄 수(줄이 충분히 많을 때)
      const capacity = firstPageRows[45];
      expect(capacity).toBeGreaterThan(10);
      expect(capacity).toBeLessThan(43);
      // 한 줄만 넘어갈 자리(줄 수 = 들어가는 수 + 1)에서는 끝에서 둘째 줄이 함께 넘어가 첫 쪽에 한 줄 덜 찍힌다
      expect(firstPageRows[capacity]).toBe(capacity);
      expect(firstPageRows[capacity + 1]).toBe(capacity - 1);
      expect(firstPageRows[capacity + 2]).toBe(capacity);
    }
  }, 120_000);

  it("연혁이 1·2·3건일 때 제목만 쪽 끝에 남지 않는다 — 앞 내용의 길이를 조금씩(약 1.5pt) 바꿔 가며 훑는다", async () => {
    // 회사 개요 한 줄을 비전 한 문단으로 바꿀 때마다 연혁의 시작 위치가 약 1.5pt 올라간다(개요 줄 24.8pt, 비전 문단 23.3pt).
    // 합계 20줄이면 연혁 제목이 첫 쪽의 끝 언저리에 온다.
    const TOTAL = 20;
    const seen = { titleOnFirst: 0, titleOnSecond: 0, split: 0 };
    for (const count of [1, 2, 3]) {
      for (const described of [false, true]) {
        for (let vision = 0; vision <= TOTAL; vision += 1) {
          const label = `연혁 ${count}건${described ? "(설명)" : ""}·비전 ${vision}문단`;
          const data = emptyData({
            overview: Array.from({ length: TOTAL - vision }, (_, i) => ({ label: `[샘플] 항목 ${i}`, value: "[샘플] 값" })),
            vision: vision > 0 ? Array.from({ length: vision }, (_, i) => `[샘플] 비전 ${i}`).join("\n") : null,
            history: rows(count, () => described),
          });
          const { title, rows: pagesOfRows } = await historyPages(data, label);
          expect(title, label).toBe(pagesOfRows[0]);
          if (count >= 2) expect(pagesOfRows[count - 1], label).toBe(pagesOfRows[count - 2]);
          if (title === 0) seen.titleOnFirst += 1;
          else seen.titleOnSecond += 1;
          if (pagesOfRows[0] !== pagesOfRows[count - 1]) seen.split += 1;
        }
      }
    }
    // 검사가 헛돌지 않게: 제목이 첫 쪽에 남은 경우와 통째로 넘어간 경우, 3건에서 첫 줄만 남고 마지막 두 줄이 넘어간 경우를 모두 지나갔다
    expect(seen.titleOnFirst).toBeGreaterThan(20);
    expect(seen.titleOnSecond).toBeGreaterThan(20);
    expect(seen.split).toBeGreaterThan(5);
  }, 120_000);
});

describe("연혁의 마지막 두 줄 — 아주 긴 줄", () => {
  it("제목·설명이 입력 한도(200자·1,000자)만큼 길어도 글자가 모두 찍히고 쪽 아래로 흘러내리지 않는다", async () => {
    // 줄마다 글자가 달라 어느 줄의 글이 빠졌는지 알 수 있다
    const longRow = (mark: string) => ({ period: "1999", title: `${mark}제목 `.repeat(40).trim(), description: `${mark}설명 글 `.repeat(200).trim() });
    for (const count of [1, 2, 3, 4]) {
      const history = ["가", "나", "다", "라"].slice(0, count).map(longRow);
      expect(history[0].title.length).toBeGreaterThan(150);
      expect(history[0].description.length).toBeGreaterThan(900);
      const data = emptyData({ overview: Array.from({ length: 12 }, (_, i) => ({ label: `[샘플] 항목 ${i}`, value: "[샘플] 값" })), history });
      const pages = await extractPages(await renderCompanyProfilePdf(data));
      const text = pages.map(bodyText).join("");
      for (const row of history) {
        expect(text, `${count}건 ${row.title.slice(0, 3)}`).toContain(squash(row.title));
        expect(text, `${count}건 ${row.description.slice(0, 3)}`).toContain(squash(row.description));
      }
      // 글이 쪽 아래 여백(쪽 번호 자리)으로 흘러내리지 않는다
      for (const runs of pages) for (const run of runs) if (!PAGE_NUMBER.test(run.str.trim()) && run.str.trim() !== "") expect(run.y, `${count}건 ${run.str.slice(0, 10)}`).toBeGreaterThan(55);
      expect(locate(pages, (t) => t === "연혁"), `${count}건`).toHaveLength(1);
    }
  }, 60_000);
});

describe("연혁의 묶음·자리 확보 상한(HISTORY_TAIL_MAX · KEEP_MAX)", () => {
  const rows = (count: number): BrochureData["history"] => Array.from({ length: Math.max(0, count) }, (_, i) => ({ period: "1999", title: `HIS${i}Z`, description: null }));
  /** 본문 글 조각(쪽 번호·빈 조각 제외)의 가장 낮은 기준선 */
  const lowestY = (pages: TextRun[][]) => Math.min(...pages.flatMap((runs) => runs.filter((run) => run.str.trim() !== "" && !PAGE_NUMBER.test(run.str.trim())).map((run) => run.y)));
  const pageOf = (pages: TextRun[][], text: string) => {
    const hits = locate(pages, (str) => str === text);
    expect(hits, text).toHaveLength(1);
    return hits[0].page;
  };

  it("각각은 한 쪽에 들어가지만 묶으면 한 쪽을 넘는 마지막 두 줄은 묶지 않는다(쪽 아래로 흘러내리지 않는다)", async () => {
    // 설명이 34줄(줄바꿈)인 연혁 한 줄 = 470pt(렌더해 잰 값). 두 줄을 쪼개지지 않는 한 칸으로 묶으면 940pt 로 본문 높이(약 734pt)를 넘고,
    // react-pdf 는 쪽보다 큰 쪼개지지 않는 칸을 그 자리에 그대로 찍어 쪽 아래로 넘긴다(상한을 없애면 이 테스트가 실패한다).
    const tall = (mark: string) => ({ period: "1999", title: `TALL${mark}Z`, description: Array.from({ length: 34 }, (_, i) => `${mark}설명${i}줄`).join("\n") });
    for (const count of [2, 3]) {
      const history = [...rows(count - 2), tall("가"), tall("나")];
      const pages = await extractPages(await renderCompanyProfilePdf(emptyData({ history })));
      const text = pages.map(bodyText).join("");
      for (const row of history) if (row.description) expect(text, `${count}건 ${row.title}`).toContain(squash(row.description));
      expect(lowestY(pages), `${count}건`).toBeGreaterThan(55);
      // 묶지 않았으므로 두 줄은 서로 다른 쪽에 찍힌다(둘을 합치면 한 쪽에 들어가지 않는다)
      expect(pageOf(pages, "TALL나Z"), `${count}건`).toBe(pageOf(pages, "TALL가Z") + 1);
      // 마지막 설명 줄이 그 줄의 제목과 같은 쪽에 있다(한 줄은 쪼개지지 않는다)
      for (const mark of ["가", "나"]) expect(pageOf(pages, `${mark}설명33줄`), `${count}건 ${mark}`).toBe(pageOf(pages, `TALL${mark}Z`));
    }
  });

  it("첫 줄의 어림 높이가 한 쪽보다 커도 제목 칸을 쪽보다 크게 만들지 않는다(실제로는 들어가는 첫 줄이 제목과 같은 쪽에 찍힌다)", async () => {
    // 한글 45자짜리 줄 20개(줄바꿈으로 이음): 실제로는 줄마다 1줄(합쳐 약 290pt)인데 어림은 3줄씩(약 783pt)으로 잡힌다.
    // 자리 확보에 상한이 없으면 제목 칸(쪼개지지 않는다)이 본문 높이(약 734pt)보다 커지고, react-pdf 는 그 칸만 쪽에 남기고
    // 뒤의 내용을 모두 다음 쪽으로 보낸다 — 자리가 넉넉한데도 제목만 첫 쪽에 남는다. 연혁이 쪽을 넘어갈 때(구역이 둘로
    // 나뉠 때)만 드러나므로 뒤에 짧은 줄을 넉넉히 붙인다.
    const description = Array.from({ length: 20 }, (_, i) => `${String.fromCharCode(0xac00 + i)}`.repeat(45)).join("\n");
    for (const count of [31, 45]) {
      const history = [{ period: "1999", title: "BIGFIRSTZ", description }, ...rows(count - 1)];
      const pages = await extractPages(await renderCompanyProfilePdf(emptyData({ history })));
      expect(pages.map(bodyText).join(""), `${count}건`).toContain(squash(description));
      expect(pageOf(pages, "BIGFIRSTZ"), `${count}건`).toBe(pageOf(pages, "연혁"));
      expect(pageOf(pages, "연혁"), `${count}건`).toBe(0);
      expect(pages.length, `${count}건`).toBeGreaterThanOrEqual(2);
      expect(lowestY(pages), `${count}건`).toBeGreaterThan(55);
    }
  });
});

describe("한글 줄바꿈(src/pdf/fonts.ts)", () => {
  it("좁은 칸용 조각(splitForNarrowColumn): 긴 영문·숫자 덩어리만 더 끊고 나머지는 splitForLineBreak 와 같다", () => {
    // 16자 이하의 덩어리와 한글은 그대로
    for (const word of ["Statement", "1,250", "(1차)품목명1kg입니다.", "[샘플]", "ABCDEFGHIJKLMNOP"]) expect(splitForNarrowColumn(word), word).toEqual(splitForLineBreak(word));
    // 구분 문자 뒤에서 먼저 끊는다(문자는 앞 조각에 남는다)
    expect(splitForNarrowColumn("FROZEN-CROISSANT-PREMIUM")).toEqual(["FROZEN-", "CROISSANT-", "PREMIUM"]);
    // 구분 문자가 없으면 16자씩
    expect(splitForNarrowColumn("W".repeat(40))).toEqual(["W".repeat(16), "W".repeat(16), "W".repeat(8)]);
    // 한글 사이의 긴 덩어리도 같은 규칙이고, 조각을 이으면 원문이다
    const mixed = "가" + "A".repeat(20) + "나/B-" + "9".repeat(17);
    expect(splitForNarrowColumn(mixed).join("")).toBe(mixed);
    expect(Math.max(...splitForNarrowColumn(mixed).map((part) => part.length))).toBeLessThanOrEqual(NARROW_RUN_MAX + 1);
    expect(splitForNarrowColumn("A".repeat(10), 4)).toEqual(["AAAA", "AAAA", "AA"]);
  });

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
