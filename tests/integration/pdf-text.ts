import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * PDF 텍스트 추출 도우미(통합 테스트 전용. 테스트 파일이 아니다).
 * 서버에서 렌더한 PDF 를 pdfjs-dist 로 다시 읽어 글자가 그대로 나오는지 확인할 때 쓴다.
 */
/** x: 조각의 왼쪽 끝, width: 조각의 폭, y: 글자 기준선의 높이(모두 pt. y 는 쪽 아래가 0 이라 위에 찍힌 글일수록 크다) */
export type TextRun = { str: string; fontName: string; x: number; y: number; width: number };

/** 줄바꿈·쪽 넘김으로 문장이 잘리므로 공백을 모두 지우고 NFC 로 맞춘 뒤 비교한다. */
export function squash(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, "");
}

/** 쪽마다 아래에 찍히는 쪽 번호("1 / 2"). 쪽을 넘는 문장 사이에 끼어들므로 본문 비교에서는 뺀다. */
export const PAGE_NUMBER = /^\d+ \/ \d+$/;

export function bodyText(runs: TextRun[]): string {
  return squash(
    runs
      .filter((run) => !PAGE_NUMBER.test(run.str.trim()))
      .map((run) => run.str)
      .join(""),
  );
}

/** 쪽별 텍스트 조각. pdfjs 에는 Buffer 가 아니라 Uint8Array 를 넘긴다. */
export async function extractPages(pdf: Uint8Array): Promise<TextRun[][]> {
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
          runs.push({ str: item.str, fontName: item.fontName, x: Number(item.transform[4]), y: Number(item.transform[5]), width: item.width });
        }
      }
      pages.push(runs);
    }
    return pages;
  } finally {
    await loading.destroy();
  }
}

/** PDF 전체의 본문 글자(공백 제거) */
export async function pdfText(pdf: Uint8Array): Promise<string> {
  return (await extractPages(pdf)).map(bodyText).join("");
}
