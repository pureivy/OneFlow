import { existsSync } from "node:fs";
import { importCompanyDocs } from "@/db/seed/company-docs";
import { now } from "@/lib/clock";
import { closeDb, getDb } from "@/lib/db";
import { assertSafeDatabaseUrl } from "@/lib/db-guard";
import { resolveTarget, run } from "./_env";

/**
 * (주)알앤알코리아가 준 자료의 회사정보(기본현황·연혁·인증·특허·상표·수출 실적), 회사소개서의 제품 45건(임시 코드의 품목),
 * 조직도의 부서·직원·직무(임시 사번, 계정 없음)를 넣는다. 다시 돌려도 중복되지 않는다.
 *
 *   pnpm db:import:company-docs --dir "<자료 폴더>"                       # 인증서 사본 PDF 와 제품 사진(제품사진/NN.jpg)도 올린다(HACCP 은 생년월일을 가린 사본)
 *   pnpm db:import:company-docs --dir "<자료 폴더>" --include-personal    # HACCP 도 가리지 않은 원본을 올린다(HACCP 에 사본이 아직 없을 때만)
 *   pnpm db:import:company-docs                                            # 사본 없이 내용만
 *
 * 기본 시드(pnpm db:seed)가 먼저 들어가 있어야 한다(대표 계정이 감사 기록의 행위자다). 시연 시드를 쓸 때는 그 뒤에 돌린다.
 *
 * 개인정보: HACCP 인증서 1쪽에는 대표자 생년월일이 찍혀 있고, 인증서 사본은 `company.view`(사무 전원)가 내려받을 수 있다.
 * 그래서 HACCP 은 폴더의 가린 사본(`…_생년월일가림.pdf`)을 올리고, 그 파일이 없으면 사본 없이 둔다. 원본은 `--include-personal` 을
 * 붙였을 때만 올린다(인증 행 자체는 항상 들어간다. 생년월일은 어디에도 넣지 않는다).
 * 나머지 5건(이노비즈·벤처기업·기업부설연구소·실라리안·가족친화)의 사본에는 생년월일·주민등록번호·집 주소가 없다.
 */
run(async () => {
  const argv = process.argv.slice(2);
  const { url } = resolveTarget(argv);
  const { database } = assertSafeDatabaseUrl(url);
  const dirIndex = argv.indexOf("--dir");
  const dir = dirIndex >= 0 ? argv[dirIndex + 1] : undefined;
  if (dirIndex >= 0 && (!dir || !existsSync(dir))) throw new Error(`--dir 폴더를 찾을 수 없습니다: ${dir ?? "(없음)"}`);
  try {
    const includePersonal = argv.includes("--include-personal");
    const r = await importCompanyDocs(getDb(), { now: await now(), dir, includePersonal });
    console.log(`회사 자료 반영 완료: ${database}`);
    console.log(`  기본현황 ${r.profile === "filled" ? "채움" : "그대로 둠(이미 입력돼 있음)"}`);
    console.log(`  새로 넣은 것 — 연혁 ${r.history}, 인증 ${r.certifications}, 특허·상표 ${r.intellectualProperties}, 수출 실적 ${r.exportRecords}`);
    console.log(`  제품(품목) ${r.products}건 넣음(임시 코드 TMP-001 ~ TMP-045 · 단위 "개" 임시. 코드는 /master 품목에서 바꾸고, 코드를 확정하기 전에는 재고를 만들지 않습니다)`);
    for (const skipped of r.skippedProducts) console.log(`  넣지 않은 제품: ${skipped} — 이 임시 코드를 다른 품목이 이미 쓰고 있습니다`);
    console.log(`  조직 — 부서 ${r.departments}, 직원 ${r.employees}, 직무 ${r.positions}, 담당자 지정 ${r.assignments}(사번은 임시 TMP-E00 ~ TMP-E20 · 로그인 계정과 패드 PIN 은 만들지 않았습니다. 실제 사번을 정한 뒤 /master 직원에서 고치고 발급합니다)`);
    for (const skipped of r.skippedEmployees) console.log(`  넣지 않은 직원: ${skipped} — 비고의 [자료 조직도 NN] 표식은 없지만 같은 사람으로 보이는 직원이 이미 있습니다`);
    for (const skipped of r.skippedAssignments) console.log(`  담당자를 지정하지 않은 직원: ${skipped} — 이 직무에 이미 담당 이력이 있습니다`);
    console.log(`  제품 사진 ${r.productPhotos}장 올림${dir ? "" : "(--dir 없음: 사진은 올리지 않았습니다)"}`);
    if (r.missingProductPhotos.length > 0) {
      console.log(`  사진 파일이 없어 올리지 않은 제품 ${r.missingProductPhotos.length}건 — 먼저 pnpm db:extract:product-photos --dir "<자료 폴더>" 를 돌립니다`);
    }
    console.log(`  인증서 사본 ${r.certificateFiles}건 올림${dir ? "" : "(--dir 없음: 사본은 올리지 않았습니다)"}`);
    if (r.missingFiles.length > 0) console.log(`  찾지 못한 사본: ${r.missingFiles.join(", ")}`);
    for (const masked of r.maskedFiles) console.log(`  개인정보를 가린 사본을 올렸습니다: ${masked}`);
    for (const skipped of r.skippedPersonalFiles) {
      console.log(`  올리지 않은 사본(개인정보): ${skipped}. 가린 사본이 폴더에 없어 올리지 않았습니다(사본은 사무 전원이 봅니다. 원본은 --include-personal 로 올릴 수 있습니다)`);
    }
    if (r.samplesHidden > 0) console.log(`  [샘플] 행 ${r.samplesHidden}건의 소개서 노출을 껐습니다(연혁·인증·특허·전시회·품목·거래처)`);
    if (r.sampleLogoRemoved) console.log("  [샘플] 로고를 지웠습니다(실제 로고는 /company 기본현황에서 올립니다)");
    console.log(
      r.organization === "off"
        ? "  회사소개서의 조직 구역을 껐습니다([샘플] 부서·직무가 실제 조직과 함께 남아 있어 켜면 섞여 나옵니다. /company 회사소개서 탭에서 다시 켤 수 있습니다)"
        : "  회사소개서의 조직 구역 설정은 그대로 뒀습니다(이미 정해진 값)",
    );
  } finally {
    await closeDb();
  }
});
