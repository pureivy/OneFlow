import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DOC_PRODUCT_PHOTO_DIR, DOC_PRODUCTS, docProductPhotoFile } from "@/db/seed/company-docs";
import { run } from "./_env";

/**
 * 회사소개서 PDF(자료 폴더의 `회사소개서_(주)알앤알코리아.pdf`)에서 제품 45건의 사진을 꺼내
 * `<자료 폴더>/제품사진/NN.jpg`로 쓴다. 그 뒤 `pnpm db:import:company-docs --dir "<자료 폴더>"`가 품목의 소개서 사진으로 올린다.
 *
 *   pnpm db:extract:product-photos --dir "<자료 폴더>"            # 없는 파일만 만든다
 *   pnpm db:extract:product-photos --dir "<자료 폴더>" --force    # 모두 다시 만든다
 *
 * 이 Mac 에서 한 번 돌리는 도구다(poppler 의 `pdftoppm`·`pdfimages`와 `ffmpeg`가 필요하다 — brew 로 설치돼 있다). DB 에는 닿지 않는다.
 *
 * 사진을 고른 기준(2026-12-03 사용자 결정: 이름 옆의 연출 사진. 포장 사진만 있는 제품은 그 사진):
 * - `crop`: 소개서에 보이는 그대로 잘라 낸다(쪽 좌표 pt, 왼쪽 위 원점. 그림에 걸린 잘림 영역 = 보이는 사진 칸). 300dpi 로 그린다.
 * - `object`: 배경을 오려 낸 사진(반죽 봉투·구황작물빵)은 쪽을 잘라 내면 옆의 글자가 함께 찍히므로,
 *   PDF 안의 원본 사진(그 객체 번호)과 투명 마스크를 꺼내 흰 바탕에 합성하고 흰 여백으로 4:3 을 맞춘다(원본 해상도 그대로 — 200~380px 로 작다).
 * 좌표·객체 번호는 pdfjs 로 그림이 그려지는 위치와 잘림 영역을 읽어 제품 이름의 위치와 짝지은 뒤 쪽 그림과 맞춰 본 값이다.
 */
type PhotoSource = { no: number; page: number } & ({ crop: [number, number, number, number] } | { object: number });

export const PRODUCT_PHOTO_SOURCES: PhotoSource[] = [
  { no: 1, page: 7, crop: [490, 19, 657, 132] },
  { no: 2, page: 7, crop: [490, 150, 657, 263] },
  { no: 3, page: 7, crop: [490, 278, 657, 391] },
  { no: 4, page: 7, crop: [490, 407, 657, 520] },
  { no: 5, page: 8, crop: [490, 269, 657, 382] },
  { no: 6, page: 8, crop: [490, 399, 657, 512] },
  { no: 7, page: 11, object: 161 },
  { no: 8, page: 11, object: 158 },
  { no: 9, page: 11, object: 163 },
  { no: 10, page: 11, object: 165 },
  { no: 11, page: 11, object: 167 },
  { no: 12, page: 11, object: 169 },
  { no: 13, page: 12, object: 178 },
  { no: 14, page: 12, object: 180 },
  { no: 15, page: 12, object: 176 },
  { no: 16, page: 12, object: 174 },
  { no: 17, page: 12, object: 182 }, // 1kg 봉투(옆의 5kg 봉투 셋은 쓰지 않는다)
  { no: 18, page: 14, object: 206 },
  { no: 19, page: 14, object: 208 },
  { no: 20, page: 14, object: 210 },
  { no: 21, page: 14, object: 212 },
  { no: 22, page: 14, object: 214 },
  { no: 23, page: 14, object: 216 },
  { no: 24, page: 17, crop: [490, 276, 657, 390] },
  { no: 25, page: 18, crop: [490, 19, 657, 132] },
  { no: 26, page: 18, crop: [490, 148, 657, 262] },
  { no: 27, page: 18, crop: [490, 278, 657, 391] },
  { no: 28, page: 18, crop: [490, 406, 657, 519] },
  { no: 29, page: 19, crop: [18, 20, 185, 133] },
  { no: 30, page: 19, crop: [490, 20, 657, 133] },
  { no: 31, page: 19, crop: [18, 149, 185, 262] },
  { no: 32, page: 19, crop: [490, 150, 657, 263] },
  { no: 33, page: 19, crop: [18, 278, 185, 392] },
  { no: 34, page: 19, crop: [490, 279, 657, 392] },
  { no: 35, page: 19, crop: [18, 408, 185, 521] },
  { no: 36, page: 19, crop: [490, 408, 657, 522] },
  { no: 37, page: 20, crop: [18, 19, 185, 132] },
  { no: 38, page: 20, crop: [490, 20, 657, 133] },
  { no: 39, page: 20, crop: [18, 149, 185, 262] },
  { no: 40, page: 20, crop: [490, 150, 657, 263] },
  { no: 41, page: 20, crop: [18, 278, 185, 391] },
  { no: 42, page: 20, crop: [490, 279, 657, 392] },
  { no: 43, page: 20, crop: [18, 407, 185, 520] },
  { no: 44, page: 20, crop: [490, 408, 657, 522] },
  { no: 45, page: 21, crop: [18, 19, 185, 132] },
];

const BROCHURE_FILE = "회사소개서_(주)알앤알코리아.pdf";
const DPI = 300;

/** `pdfimages -list` 한 쪽에서 객체 번호 → (그림 번호, 마스크 번호). */
function imageNumbers(pdf: string, page: number, object: number): { image: number; mask: number } {
  const out = execFileSync("pdfimages", ["-f", String(page), "-l", String(page), "-list", pdf], { encoding: "utf8" });
  const rows = out
    .split("\n")
    .slice(2)
    .map((line) => line.trim().split(/\s+/))
    .filter((c) => c.length > 10);
  const image = rows.find((c) => c[2] === "image" && Number(c[10]) === object);
  const mask = rows.find((c) => c[2] === "smask" && Number(c[10]) === object);
  if (!image || !mask) throw new Error(`${page}쪽에서 객체 ${object}의 그림·마스크를 찾지 못했습니다.`);
  return { image: Number(image[1]), mask: Number(mask[1]) };
}

run(async () => {
  const argv = process.argv.slice(2);
  const dirIndex = argv.indexOf("--dir");
  const dir = dirIndex >= 0 ? argv[dirIndex + 1] : undefined;
  if (!dir || !existsSync(dir)) throw new Error(`--dir 폴더를 찾을 수 없습니다: ${dir ?? "(없음)"}`);
  const pdf = path.join(dir, BROCHURE_FILE);
  if (!existsSync(pdf)) throw new Error(`회사소개서 PDF 가 없습니다: ${pdf}`);
  const force = argv.includes("--force");
  if (PRODUCT_PHOTO_SOURCES.map((s) => s.no).join() !== DOC_PRODUCTS.map((p) => p.no).join()) {
    throw new Error("사진 출처 표와 제품 목록(DOC_PRODUCTS)의 번호가 맞지 않습니다.");
  }

  const outDir = path.join(dir, DOC_PRODUCT_PHOTO_DIR);
  mkdirSync(outDir, { recursive: true });
  const work = mkdtempSync(path.join(tmpdir(), "product-photos-"));
  let made = 0;
  try {
    for (const source of PRODUCT_PHOTO_SOURCES) {
      const target = path.join(dir, docProductPhotoFile(source.no));
      if (existsSync(target) && !force) continue;
      if ("crop" in source) {
        const [x0, y0, x1, y1] = source.crop;
        const k = DPI / 72;
        const prefix = path.join(work, `crop-${source.no}`);
        execFileSync("pdftoppm", [
          "-jpeg", "-jpegopt", "quality=90", "-r", String(DPI), "-f", String(source.page), "-l", String(source.page),
          "-x", String(Math.round(x0 * k)), "-y", String(Math.round(y0 * k)),
          "-W", String(Math.round((x1 - x0) * k)), "-H", String(Math.round((y1 - y0) * k)),
          "-singlefile", pdf, prefix,
        ]);
        execFileSync("cp", [`${prefix}.jpg`, target]);
      } else {
        const { image, mask } = imageNumbers(pdf, source.page, source.object);
        const prefix = path.join(work, `obj-${source.no}`);
        execFileSync("pdfimages", ["-all", "-f", String(source.page), "-l", String(source.page), pdf, prefix]);
        const files = readdirSync(work);
        const pick = (n: number) => {
          const name = files.find((f) => f.startsWith(`obj-${source.no}-${String(n).padStart(3, "0")}.`));
          if (!name) throw new Error(`${source.page}쪽 그림 ${n}을 꺼내지 못했습니다.`);
          return path.join(work, name);
        };
        // 마스크를 알파로 붙여 흰 바탕에 얹고, 둘레에 흰 여백을 두어 4:3 으로 맞춘다(소개서의 사진 칸이 120×90pt 를 꽉 채워 자르므로
        // 세로로 긴 봉투 사진이 윗부분만 남았다 — 여백을 넣어 칸 안에 통째로 들어가게 한다).
        execFileSync("ffmpeg", [
          "-loglevel", "error", "-y", "-i", pick(image), "-i", pick(mask),
          "-filter_complex",
          "[0:v]format=rgb24[c];[1:v]format=gray[a];[c][a]alphamerge[fg];[fg]split[f1][f2];[f1]drawbox=c=white:t=fill[bg];[bg][f2]overlay=format=auto,pad=w='ceil(max(iw*1.08\\,ih*1.08*4/3))':h='ceil(max(ih*1.08\\,iw*1.08*3/4))':x='(ow-iw)/2':y='(oh-ih)/2':color=white,format=yuvj444p",
          "-frames:v", "1", "-q:v", "2", target,
        ]);
      }
      made += 1;
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`제품 사진 ${made}장을 만들었습니다: ${outDir}${force ? "" : "(이미 있는 파일은 그대로 두었습니다. 다시 만들려면 --force)"}`);
});
