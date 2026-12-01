import path from "node:path";
import { Font } from "@react-pdf/renderer";

/**
 * PDF 용 한글 폰트 등록.
 *
 * - 폰트 파일은 npm `pretendard` 패키지의 정적 OTF(`dist/public/static/`)를 `assets/fonts/`에 복사한 것이다.
 *   라이선스(SIL OFL 1.1)는 `assets/fonts/LICENSE.txt`.
 * - 경로는 `process.cwd()` 기준이다. Next 가 Route Handler 를 번들하면 `import.meta`·`__dirname`이
 *   소스 위치를 가리키지 않으므로 쓰지 않는다. 서버(`next dev`·`next start`)와 vitest 는 저장소 루트에서 실행한다.
 * - 등록한 굵기는 400(Regular)과 700(Bold) 둘뿐이다. 다른 굵기는 가까운 쪽으로 대체된다
 *   (확인: 500 → Regular, 600 → Bold). 기울임꼴은 없다.
 * - 이 파일은 통합 테스트와 스크립트가 직접 import 하므로 `server-only`·`next/*`를 쓰지 않는다.
 */
export const PDF_FONT_FAMILY = "Pretendard";

const FONT_DIR = path.join(process.cwd(), "assets", "fonts");

const CJK = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/;
/** 줄 첫머리에 오면 안 되는 문자(닫는 괄호·문장부호). 앞 글자에 붙인다. */
const NO_LINE_START = /^[)\]}>,.!?:;%~…·、。」』》〉’”]+$/;
/** 줄 끝에 오면 안 되는 문자(여는 괄호). 뒤 글자에 붙인다. */
const NO_LINE_END = /^[(\[{<「『《〈‘“]+$/;

/**
 * 한 단어(띄어쓰기 없는 문자열)에서 줄을 바꿔도 되는 조각을 돌려준다.
 *
 * @react-pdf 의 기본 처리는 영어 음절 규칙으로 단어를 쪼개 줄 끝에 "-"를 넣고, 한글은 띄어쓰기에서만
 * 줄을 바꾼다. 그래서 띄어쓰기 없는 긴 한글(품목명 등)은 표 칸과 쪽 밖으로 넘친다(스파이크에서 확인).
 * 여기서는 한글·한자·가나 글자마다 줄바꿈을 허용하고, 영문·숫자 덩어리(`1kg`, `LOT`)는 쪼개지 않는다.
 * 한글이 없는 단어는 그대로 둔다.
 */
export function splitForLineBreak(word: string): string[] {
  if (!CJK.test(word)) return [word];

  const tokens: string[] = [];
  let run = "";
  for (const char of word) {
    if (CJK.test(char)) {
      if (run) tokens.push(run);
      run = "";
      tokens.push(char);
    } else {
      run += char;
    }
  }
  if (run) tokens.push(run);

  const parts: string[] = [];
  let prefix = "";
  for (const token of tokens) {
    if (NO_LINE_START.test(token) && parts.length > 0) {
      parts[parts.length - 1] += token;
    } else if (NO_LINE_END.test(token)) {
      prefix += token;
    } else {
      parts.push(prefix + token);
      prefix = "";
    }
  }
  if (prefix) {
    if (parts.length > 0) parts[parts.length - 1] += prefix;
    else parts.push(prefix);
  }
  return parts;
}

let registered = false;

/** 여러 번 불러도 한 번만 등록한다. PDF 문서 컴포넌트를 렌더하기 전에 부른다. */
export function registerPdfFonts(): void {
  if (registered) return;
  Font.register({
    family: PDF_FONT_FAMILY,
    fonts: [
      { src: path.join(FONT_DIR, "Pretendard-Regular.otf"), fontWeight: 400 },
      { src: path.join(FONT_DIR, "Pretendard-Bold.otf"), fontWeight: 700 },
    ],
  });
  // `hyphen: null` 은 "이 조각 뒤에서 줄을 바꿔도 되고, 바꿔도 `-`를 찍지 않는다"는 뜻이다.
  Font.registerHyphenationCallback((word) => splitForLineBreak(word).map((part) => ({ string: part, hyphen: null })));
  registered = true;
}
