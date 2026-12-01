import { createElement } from "react";
import { Document, Page, Text, View, renderToBuffer } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDF_FONT_FAMILY, registerPdfFonts, splitForLineBreak } from "@/pdf/fonts";
import {
  renderSpikePdf,
  SPIKE_BOLD_SENTENCES,
  SPIKE_EXPECTED_TEXTS,
  SPIKE_PARAGRAPHS,
  SPIKE_TITLE,
} from "@/pdf/SpikeDocument";

/**
 * 한글 PDF 스파이크: 서버에서 @react-pdf/renderer 로 렌더한 PDF 를 pdfjs-dist 로 다시 읽어
 * 원문 한글이 그대로 추출되는지 확인한다. DB 는 쓰지 않는다.
 */
/** x: 조각의 왼쪽 끝, width: 조각의 폭(둘 다 pt) */
type TextRun = { str: string; fontName: string; x: number; width: number };

/** 줄바꿈·쪽 넘김으로 문장이 잘리므로 공백을 모두 지우고 NFC 로 맞춘 뒤 비교한다. */
function squash(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, "");
}

/** 쪽마다 아래에 찍히는 쪽 번호("1 / 2"). 쪽을 넘는 문장 사이에 끼어들므로 본문 비교에서는 뺀다. */
const PAGE_NUMBER = /^\d+ \/ \d+$/;

function bodyText(runs: TextRun[]): string {
  return squash(
    runs
      .filter((run) => !PAGE_NUMBER.test(run.str.trim()))
      .map((run) => run.str)
      .join(""),
  );
}

async function extractPages(pdf: Buffer): Promise<TextRun[][]> {
  const loading = getDocument({ data: new Uint8Array(pdf) });
  try {
    const doc = await loading.promise;
    const pages: TextRun[][] = [];
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
      const page = await doc.getPage(pageNo);
      const content = await page.getTextContent();
      const runs: TextRun[] = [];
      for (const item of content.items) {
        if ("str" in item) {
          runs.push({ str: item.str, fontName: item.fontName, x: Number(item.transform[4]), width: item.width });
        }
      }
      pages.push(runs);
    }
    return pages;
  } finally {
    await loading.destroy();
  }
}

describe("한글 PDF 스파이크", () => {
  it("렌더한 PDF 가 2쪽 이상이고 원문 한글 문장이 모두 추출된다", async () => {
    const pdf = await renderSpikePdf();
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");

    const pages = await extractPages(pdf);
    expect(pages.length).toBeGreaterThanOrEqual(2);

    const fullText = pages.map(bodyText).join("");

    // 원문에 한글이 실제로 들어 있는지부터 확인한다(빈 목록으로 통과하지 않게).
    expect(SPIKE_EXPECTED_TEXTS.length).toBeGreaterThan(50);
    expect(SPIKE_EXPECTED_TEXTS.every((text) => text.length > 0)).toBe(true);
    expect(SPIKE_PARAGRAPHS.flat().every((sentence) => /[가-힣]/.test(sentence))).toBe(true);

    const missing = SPIKE_EXPECTED_TEXTS.filter((text) => !fullText.includes(squash(text)));
    expect(missing).toEqual([]);

    // 쪽 번호(fixed + render)도 찍힌다.
    pages.forEach((runs, index) => {
      expect(runs.filter((run) => PAGE_NUMBER.test(run.str.trim())).map((run) => run.str.trim())).toEqual([
        `${index + 1} / ${pages.length}`,
      ]);
    });
  });

  it("한 문단이 쪽 경계를 넘어 두 쪽에 걸친다", async () => {
    const pages = await extractPages(await renderSpikePdf());
    const pageTexts = pages.map(bodyText);

    const straddling = SPIKE_PARAGRAPHS.filter((sentences) => {
      const first = squash(sentences[0]);
      const last = squash(sentences[sentences.length - 1]);
      const startPage = pageTexts.findIndex((text) => text.includes(first));
      const endPage = pageTexts.findIndex((text) => text.includes(last));
      return startPage >= 0 && endPage > startPage;
    });
    expect(straddling.length).toBeGreaterThanOrEqual(1);
  });

  it("굵은 글씨는 본문과 다른 글꼴로 찍힌다", async () => {
    const pages = await extractPages(await renderSpikePdf());
    const runs = pages.flat().filter((run) => run.str.trim() !== "");

    const fontsOf = (needle: string): Set<string> => {
      const head = squash(needle).slice(0, 8);
      return new Set(runs.filter((run) => squash(run.str).includes(head)).map((run) => run.fontName));
    };

    const titleFonts = fontsOf(SPIKE_TITLE);
    const boldFonts = fontsOf(SPIKE_BOLD_SENTENCES[0]);
    const bodyFonts = fontsOf(SPIKE_PARAGRAPHS[0][0]);
    expect(titleFonts.size).toBe(1);
    expect(boldFonts.size).toBe(1);
    expect(bodyFonts.size).toBe(1);

    const [boldFont] = [...boldFonts];
    const [bodyFont] = [...bodyFonts];
    expect([...titleFonts][0]).toBe(boldFont);
    expect(boldFont).not.toBe(bodyFont);
    expect(new Set(runs.map((run) => run.fontName)).size).toBe(2);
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
