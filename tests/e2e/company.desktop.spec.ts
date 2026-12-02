import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { expect, test, type APIResponse } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { e2eQuery, expectNoHorizontalOverflow, login, logout } from "./helpers";

/** M1 회사정보·회사소개서(1440). 만든 행은 finally 에서 지운다(다른 스펙과 DB 를 함께 쓴다). */
const HISTORY_TITLE = "[샘플] E2E 연혁 항목";
const CERT_NAME = "[샘플] E2E 인증";
const PDF_PATH = "/api/company/profile.pdf";

// 1×1 PNG
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** PDF 응답의 글자를 공백 없이 이어 붙인다(줄·쪽에서 잘리므로). */
async function pdfTextOf(response: APIResponse): Promise<string> {
  const loading = getDocument({ data: new Uint8Array(await response.body()) });
  try {
    const doc = await loading.promise;
    let text = "";
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
      const content = await (await doc.getPage(pageNo)).getTextContent();
      text += content.items.map((item) => ("str" in item ? item.str : "")).join("");
    }
    return text.normalize("NFC").replace(/\s+/g, "");
  } finally {
    await loading.destroy();
  }
}

const squash = (text: string) => text.normalize("NFC").replace(/\s+/g, "");

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
  return out;
}

/** 압축되지 않는 잡음 PNG(큰 사진 대신 쓴다). */
function noisePng(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const raw = randomBytes((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) raw[y * (width * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, { level: 1 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function cleanup(): Promise<void> {
  await e2eQuery("delete from company_history where title like $1", [`${HISTORY_TITLE}%`]);
  await e2eQuery("delete from attachment where owner_table = 'certification' and owner_id in (select id from certification where name = $1)", [CERT_NAME]);
  await e2eQuery("delete from certification where name = $1", [CERT_NAME]);
}

test("회사정보: 연혁을 추가하면 소개서 탭의 PDF 에 들어가고, 직원은 볼 수만 있다", async ({ page }) => {
  await cleanup();
  try {
    await login(page, "adminManager");
    await page.goto("/company");
    await expect(page.getByRole("heading", { name: "회사정보" })).toBeVisible();
    // 첫 탭은 기본현황. 회사명이 들어 있다.
    await expect(page.getByRole("textbox", { name: "회사명", exact: true })).toHaveValue("(주)알앤알코리아");
    await expectNoHorizontalOverflow(page);

    await page.getByRole("link", { name: "연혁", exact: true }).click();
    await expect(page).toHaveURL(/\/company\?tab=history$/);
    await expect(page.getByRole("row", { name: new RegExp("E2E 연혁") })).toHaveCount(0);

    await page.getByRole("button", { name: "연혁 등록" }).click();
    const panel = page.getByRole("dialog", { name: "연혁 등록" });
    await expect(panel).toBeVisible();
    // 틀린 시기는 그 칸에 오류가 나오고 입력은 남는다.
    await panel.getByLabel("시기").fill("작년");
    await panel.getByLabel("내용").fill(HISTORY_TITLE);
    await panel.getByRole("button", { name: "저장" }).click();
    await expect(panel.getByText("연도(2020), 연-월(2020-03), 연-월-일(2020-03-15) 중 하나로 입력해 주세요.")).toBeVisible();
    await expect(panel.getByLabel("내용")).toHaveValue(HISTORY_TITLE);
    await panel.getByLabel("시기").fill("1999-03");
    await panel.getByLabel("설명").fill("[샘플] E2E 연혁 설명");
    await panel.getByRole("button", { name: "저장" }).click();
    await expect(panel).toBeHidden();

    const row = page.getByRole("row", { name: new RegExp("E2E 연혁 항목") });
    await expect(row).toBeVisible();
    await expect(row).toContainText("1999-03");
    await expect(row).toContainText("노출");

    // 소개서 탭: PC 에서는 PDF 를 화면 안에 띄운다.
    await page.getByRole("link", { name: "회사소개서", exact: true }).click();
    await expect(page).toHaveURL(/\/company\?tab=brochure$/);
    await expect(page.getByTestId("brochure-frame")).toBeVisible();
    await expect(page.getByTestId("brochure-frame")).toHaveAttribute("src", PDF_PATH);
    await expect(page.getByTestId("brochure-open")).toHaveAttribute("href", PDF_PATH);
    await expect(page.getByTestId("brochure-download")).toHaveAttribute("href", `${PDF_PATH}?download=1`);
    await expectNoHorizontalOverflow(page);

    const pdf = await page.request.get(PDF_PATH);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");
    expect(pdf.headers()["content-disposition"]).toMatch(/^inline; /);
    const text = await pdfTextOf(pdf);
    expect(text).toContain(squash("(주)알앤알코리아"));
    expect(text).toContain(squash(HISTORY_TITLE));
    expect(text).toContain(squash("[샘플] E2E 연혁 설명"));
    expect(text).toContain(squash("1999. 03"));
    // 시연 시드의 제품·거래처도 들어 있다.
    expect(text).toContain(squash("[샘플] 제품 1 소개 문구"));
    expect(text).toContain(squash("[샘플] 해외 거래처 B"));
    // 조직 및 부서별 담당자: 조직도의 현재 배정에서 온다. 관리 부서장이 끄면 빠지고, 다시 켜면 돌아온다.
    expect(text).toContain(squash("조직 및 부서별 담당자"));
    expect(text).toContain(squash("[샘플] 영업팀장"));
    const includeOrg = page.getByTestId("brochure-include-org");
    await expect(includeOrg).toBeChecked();
    try {
      await includeOrg.uncheck();
      await page.getByRole("button", { name: "구성 저장" }).click();
      await expect(page.getByTestId("brochure-org-state")).toContainText("빼도록 설정");
      expect(await pdfTextOf(await page.request.get(PDF_PATH))).not.toContain(squash("조직 및 부서별 담당자"));
    } finally {
      await page.getByTestId("brochure-include-org").check();
      await page.getByRole("button", { name: "구성 저장" }).click();
      await expect(page.getByTestId("brochure-org-state")).toContainText("조직도의 현재 배정");
    }
    expect(await pdfTextOf(await page.request.get(PDF_PATH))).toContain(squash("조직 및 부서별 담당자"));

    const download = await page.request.get(`${PDF_PATH}?download=1`);
    expect(download.status()).toBe(200);
    expect(download.headers()["content-disposition"]).toMatch(/^attachment; /);

    // 고치면 다음 PDF 에 바로 반영된다(저장본이 없다).
    await page.goto("/company?tab=history");
    await page.getByRole("button", { name: HISTORY_TITLE }).click();
    const editPanel = page.getByRole("dialog", { name: "연혁", exact: true });
    await editPanel.getByLabel("내용").fill(`${HISTORY_TITLE} 수정`);
    await editPanel.getByRole("button", { name: "저장" }).click();
    await expect(editPanel).toBeHidden();
    const edited = await pdfTextOf(await page.request.get(PDF_PATH));
    expect(edited).toContain(squash(`${HISTORY_TITLE} 수정`));

    // 감사 로그
    const audits = await e2eQuery<{ action: string; login_id: string }>(
      `select a.action, u.login_id from audit_log a join app_user u on u.id = a.user_id
       where a.entity_table = 'company_history' and a.entity_id = (select id::text from company_history where title = $1) order by a.id`,
      [`${HISTORY_TITLE} 수정`],
    );
    expect(audits).toEqual([
      { action: "create", login_id: "S4001" },
      { action: "update", login_id: "S4001" },
    ]);

    // 영업 직원: 메뉴와 화면은 보이지만 등록·저장·삭제 버튼이 없다. PDF 는 받는다.
    await logout(page);
    await login(page, "salesStaff");
    await page.goto("/company?tab=history");
    await expect(page.getByRole("row", { name: new RegExp("E2E 연혁 항목 수정") })).toBeVisible();
    await expect(page.getByRole("button", { name: "연혁 등록" })).toHaveCount(0);
    await page.getByRole("button", { name: `${HISTORY_TITLE} 수정` }).click();
    const viewPanel = page.getByRole("dialog", { name: "연혁", exact: true });
    await expect(viewPanel.getByLabel("내용")).toBeDisabled();
    await expect(viewPanel.getByRole("button", { name: "저장" })).toHaveCount(0);
    await expect(viewPanel.getByRole("button", { name: "삭제" })).toHaveCount(0);
    await page.goto("/company");
    await expect(page.getByTestId("company-profile-view")).toBeVisible();
    await expect(page.getByRole("button", { name: "저장" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "올리기", exact: true })).toHaveCount(0);
    expect((await page.request.get(PDF_PATH)).status()).toBe(200);

    // 관리 부서장이 지운다(확인 대화상자).
    await logout(page);
    await login(page, "adminManager");
    await page.goto("/company?tab=history");
    await page.getByRole("button", { name: `${HISTORY_TITLE} 수정` }).click();
    await page.getByRole("dialog", { name: "연혁", exact: true }).getByRole("button", { name: "삭제" }).click();
    const confirm = page.getByRole("dialog", { name: "이 연혁을(를) 삭제할까요?" });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "삭제" }).click();
    await expect(page.getByRole("row", { name: new RegExp("E2E 연혁") })).toHaveCount(0);
    expect(await pdfTextOf(await page.request.get(PDF_PATH))).not.toContain(squash(HISTORY_TITLE));
  } finally {
    await cleanup();
  }
});

test("회사정보: 인증의 만료 임박 표시와 인증서 사본 올리기·내려받기 권한", async ({ page }) => {
  await cleanup();
  try {
    await login(page, "adminManager");
    await page.goto("/company?tab=certifications");
    await page.getByRole("button", { name: "인증 등록" }).click();
    const panel = page.getByRole("dialog", { name: "인증 등록" });
    await panel.getByLabel("인증명").fill(CERT_NAME);
    // 서버 시계는 2026-12-01. 14일 뒤 만료.
    await panel.getByLabel("유효기간 만료일").fill("2026-12-15");
    await panel.getByRole("button", { name: "저장" }).click();
    await expect(panel).toBeHidden();

    const row = page.getByRole("row", { name: new RegExp("E2E 인증") });
    await expect(row).toContainText("만료 임박 14일");
    await expect(page.getByTestId("cert-attention")).toContainText("만료 임박(60일 이내) 1건");

    // 사본 올리기
    await page.getByRole("button", { name: CERT_NAME }).click();
    const edit = page.getByRole("dialog", { name: "인증", exact: true });
    await edit.locator('input[type="file"]').setInputFiles({ name: "[샘플] 인증서.png", mimeType: "image/png", buffer: TINY_PNG });
    await edit.getByRole("button", { name: "올리기", exact: true }).click();
    const link = edit.getByRole("link", { name: "[샘플] 인증서.png" });
    await expect(link).toBeVisible();
    const href = await link.getAttribute("href");
    expect(href).toMatch(/^\/api\/files\/certification\/[0-9a-f-]{36}\.png$/);
    await expect(row).toContainText("있음");

    const served = await page.request.get(href!);
    expect(served.status()).toBe(200);
    expect(served.headers()["content-type"]).toBe("image/png");
    expect((await served.body()).equals(TINY_PNG)).toBe(true);

    // 큰 사진(900KB 초과)은 브라우저가 줄여서(JPEG) 올린다.
    const big = noisePng(1800, 1200);
    expect(big.length).toBeGreaterThan(2_000_000);
    await edit.locator('input[type="file"]').setInputFiles({ name: "[샘플] 큰 사진.png", mimeType: "image/png", buffer: big });
    await edit.getByRole("button", { name: "올리기", exact: true }).click();
    const shrunk = edit.getByRole("link", { name: "[샘플] 큰 사진.jpg" });
    await expect(shrunk).toBeVisible();
    const stored = await e2eQuery<{ mime_type: string; size_bytes: number; n: string }>(
      `select mime_type, size_bytes, (select count(*) from attachment where owner_table = 'certification' and owner_id = c.id)::text as n
       from attachment a join certification c on c.id = a.owner_id where a.owner_table = 'certification' and c.name = $1`,
      [CERT_NAME],
    );
    expect(stored).toHaveLength(1);
    expect(stored[0].n).toBe("1");
    expect(stored[0].mime_type).toBe("image/jpeg");
    expect(stored[0].size_bytes).toBeLessThanOrEqual(900 * 1024);
    // 바꾸면 이전 파일 주소는 사라진다.
    expect((await page.request.get(href!)).status()).toBe(404);
    const shrunkHref = (await shrunk.getAttribute("href"))!;
    expect((await page.request.get(shrunkHref)).headers()["content-type"]).toBe("image/jpeg");
    // 1MB 를 넘는 PDF(줄이지 않는다)도 올라간다 — Server Action 본문 한도(next.config.ts 의 bodySizeLimit)를 올려 둔 것을 확인한다.
    const pdf2mb = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(2_000_000, 0x20)]);
    await edit.locator('input[type="file"]').setInputFiles({ name: "[샘플] 사본.pdf", mimeType: "application/pdf", buffer: pdf2mb });
    await edit.getByRole("button", { name: "올리기", exact: true }).click();
    const pdfLink = edit.getByRole("link", { name: "[샘플] 사본.pdf" });
    await expect(pdfLink).toBeVisible();
    const currentHref = (await pdfLink.getAttribute("href"))!;
    expect(currentHref).toMatch(/^\/api\/files\/certification\/[0-9a-f-]{36}\.pdf$/);
    expect((await page.request.get(shrunkHref)).status()).toBe(404);
    const servedPdf = await page.request.get(currentHref);
    expect(servedPdf.headers()["content-type"]).toBe("application/pdf");
    // 올린 PDF 는 브라우저 안에서 열지 않고 내려받게 한다(스크립트가 든 PDF 가 우리 출처에서 실행되지 않게). 모든 첨부에 CSP 가 붙는다.
    expect(servedPdf.headers()["content-disposition"]).toMatch(/^attachment; /);
    expect(servedPdf.headers()["content-security-policy"]).toContain("sandbox");
    expect(servedPdf.headers()["x-content-type-options"]).toBe("nosniff");
    expect((await servedPdf.body()).length).toBe(pdf2mb.length);
    // 올리기 한도(5MB)를 넘는 PDF 는 보내지 않고 이유를 보여 준다. 올려 둔 파일은 그대로다.
    const hugePdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(5 * 1024 * 1024, 0x20)]);
    await edit.locator('input[type="file"]').setInputFiles({ name: "큰 문서.pdf", mimeType: "application/pdf", buffer: hugePdf });
    await edit.getByRole("button", { name: "올리기", exact: true }).click();
    await expect(edit.getByTestId("form-message")).toHaveText("파일이 너무 큽니다. 5MB 이하의 파일을 올려 주세요.");
    await expect(pdfLink).toBeVisible();

    // 그림이 아닌 파일은 거부하고 이유를 보여 준다.
    await edit.locator('input[type="file"]').setInputFiles({ name: "가짜.png", mimeType: "image/png", buffer: Buffer.from("그림이 아닙니다") });
    await edit.getByRole("button", { name: "올리기", exact: true }).click();
    await expect(edit.getByTestId("form-message")).toHaveText("PDF·PNG·JPG 파일만 올릴 수 있습니다.");

    // 비로그인은 파일 주소를 알아도 받지 못한다. 현장 단말은 403.
    await logout(page);
    expect((await page.request.get(currentHref, { maxRedirects: 0 })).status()).toBe(401);
    await login(page, "floorTerminal");
    expect((await page.request.get(currentHref, { maxRedirects: 0 })).status()).toBe(403);
    await logout(page);

    // 인증을 지우면 사본도 사라진다.
    await login(page, "adminManager");
    await page.goto("/company?tab=certifications");
    await page.getByRole("button", { name: CERT_NAME }).click();
    await page.getByRole("dialog", { name: "인증", exact: true }).getByRole("button", { name: "삭제" }).click();
    await page.getByRole("dialog", { name: "이 인증을(를) 삭제할까요?" }).getByRole("button", { name: "삭제" }).click();
    await expect(page.getByRole("row", { name: new RegExp("E2E 인증") })).toHaveCount(0);
    expect((await page.request.get(currentHref)).status()).toBe(404);
  } finally {
    await cleanup();
  }
});

test("회사정보: 제품·주요 거래처 탭은 기준정보에서 노출한 것을 보여 주고 시연 로고·사진이 서빙된다", async ({ page }) => {
  await login(page, "ceo");
  await page.goto("/company?tab=products");
  await expect(page.getByRole("row", { name: /FG-001/ })).toContainText("[샘플] 제품 1 소개 문구");
  await expect(page.getByRole("link", { name: "기준정보 > 품목", exact: true })).toHaveAttribute("href", "/master?tab=items");

  // 제품은 회사소개서 PDF 와 같은 분류 묶음(품목 코드 순으로 분류가 처음 나온 순서)으로 나온다.
  // 기대값은 화면이 아니라 DB 에서 읽는다(다른 스펙이 노출 품목을 남겨도 맞게).
  const shown = await e2eQuery<{ code: string; category: string | null }>(
    `select code, nullif(btrim(coalesce(category, '')), '') as category from item where show_in_brochure and is_active order by code`,
  );
  expect(shown.map((r) => r.code)).toEqual(expect.arrayContaining(["FG-001", "FG-002"]));
  expect(shown.every((r) => r.category !== null)).toBe(true); // 시드의 노출 품목은 모두 분류가 있다("기타" 묶음 없음)
  const expectedGroups: { category: string; codes: string[] }[] = [];
  for (const row of shown) {
    const found = expectedGroups.find((g) => g.category === row.category);
    if (found) found.codes.push(row.code);
    else expectedGroups.push({ category: row.category!, codes: [row.code] });
  }
  expect(expectedGroups.map((g) => g.category)).toEqual(expect.arrayContaining(["[샘플] 냉동식품", "[샘플] 냉장식품"]));
  const groups = page.getByTestId("product-group");
  await expect(groups).toHaveCount(expectedGroups.length);
  await expect(page.getByTestId("product-group-title")).toHaveText(expectedGroups.map((g) => g.category));
  await expect(page.getByTestId("product-group-count")).toHaveText(expectedGroups.map((g) => `${g.codes.length}건`));
  for (const [index, group] of expectedGroups.entries()) {
    const rows = groups.nth(index).getByRole("row");
    await expect(rows).toHaveCount(group.codes.length + 1); // 머리글 1줄 + 품목
    for (const [i, code] of group.codes.entries()) await expect(rows.nth(i + 1)).toContainText(code);
  }
  const frozen = page.getByRole("region", { name: "[샘플] 냉동식품", exact: true });
  await expect(frozen.getByRole("row", { name: /FG-001/ })).toBeVisible();
  await expect(frozen.getByRole("row", { name: /FG-002/ })).toHaveCount(0);
  // 사진·소개 문구가 있는 묶음(시드의 두 품목은 문구가 있다)은 소개서에서 1단이라 "2단 목록" 표시가 없다.
  await expect(frozen.getByTestId("product-group-layout")).toHaveCount(0);
  await expect(page.getByTestId("company-count")).toHaveText(`${shown.length}건`);
  await expect(page.getByTestId("product-group-hint")).toContainText("소개서도 이 묶음 순서로 찍힙니다");

  const photo = page.getByRole("img", { name: "[샘플] 제품 1 사진" });
  await expect(photo).toBeVisible();
  expect((await page.request.get((await photo.getAttribute("src"))!)).status()).toBe(200);
  await page.getByRole("button", { name: "[샘플] 제품 1", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "제품 사진" }).getByRole("button", { name: "올리기", exact: true })).toBeVisible();

  // 묶음마다 표가 따로여도 같은 열은 같은 자리에서 시작하고 폭이 같다(공통 colgroup. 사진 유무·이름 길이와 무관).
  const columnBoxes = await page.getByTestId("product-group").evaluateAll((sections) =>
    sections.map((section) => [...section.querySelectorAll("th")].map((th) => { const box = th.getBoundingClientRect(); return [Math.round(box.left), Math.round(box.width)]; })),
  );
  expect(columnBoxes.length).toBeGreaterThanOrEqual(2);
  expect(columnBoxes[0]).toHaveLength(5);
  for (const boxes of columnBoxes) expect(boxes).toEqual(columnBoxes[0]);

  await page.goto("/company?tab=partners");
  await expect(page.getByRole("row", { name: /C001/ })).toContainText("[샘플] 거래처 A");
  await expect(page.getByRole("row", { name: /V001/ })).toHaveCount(0);
  await expect(page.getByTestId("company-count")).toHaveText("2건");
});

test("회사정보: 제품 탭 — 분류 없는 품목은 맨 뒤 \"기타\" 묶음이고, 사진·문구가 없는 묶음에는 2단 목록 표시가 붙는다", async ({ page }) => {
  // 분류 없는 노출 품목 2건(문구·사진 없음)을 이 스펙 동안만 둔다. 코드가 시드 품목보다 앞서도("E2E-…" < "FG-…") "기타"는 맨 뒤다.
  const CODES = ["E2E-PG-1", "E2E-PG-2"];
  const cleanup = () => e2eQuery(`delete from item where code = any($1)`, [CODES]);
  await cleanup();
  try {
    await e2eQuery(
      `insert into item (code, name, item_type, category, unit, spec, show_in_brochure, brochure_text)
       values ($1, 'E2E 묶음 제품 1', 'finished', null, '개', '100 g', true, null), ($2, 'E2E 묶음 제품 2', 'finished', '   ', '개', null, true, '  ')`,
      CODES,
    );
    const shown = await e2eQuery<{ code: string; category: string | null }>(
      `select code, nullif(btrim(coalesce(category, '')), '') as category from item where show_in_brochure and is_active order by code`,
    );
    const named = [...new Set(shown.filter((r) => r.category !== null && r.category !== "기타").map((r) => r.category!))];
    const otherCodes = shown.filter((r) => r.category === null || r.category === "기타").map((r) => r.code);
    expect(named.length).toBeGreaterThan(0); // 시드의 분류 있는 품목과 섞여야 "기타"가 생긴다
    expect(otherCodes).toEqual(expect.arrayContaining(CODES));

    await login(page, "ceo");
    await page.goto("/company?tab=products");
    await expect(page.getByTestId("product-group-title")).toHaveText([...named, "기타"]);
    await expect(page.getByTestId("company-count")).toHaveText(`${shown.length}건`);
    const other = page.getByTestId("product-group").last();
    await expect(other.getByTestId("product-group-count")).toHaveText(`${otherCodes.length}건`);
    const rows = other.getByRole("row");
    await expect(rows).toHaveCount(otherCodes.length + 1);
    for (const [i, code] of otherCodes.entries()) await expect(rows.nth(i + 1)).toContainText(code);
    // 2건 모두 사진·문구가 없다(공백뿐인 문구도 없는 것) → 소개서에서 2단. 표시는 이 묶음에만 붙는다.
    await expect(page.getByTestId("product-group-layout")).toHaveCount(1);
    await expect(other.getByTestId("product-group-layout")).toHaveText("소개서: 2단 목록");
    await expect(page.getByTestId("product-group-hint")).toContainText("2단");

    // 묶음 안에서도 행의 동작은 그대로다: 행(버튼이 아닌 칸)을 누르면 그 품목의 사진 패널이 열린다.
    await other.getByRole("row", { name: /E2E-PG-1/ }).getByRole("cell", { name: "100 g", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "제품 사진" });
    await expect(panel).toContainText("E2E-PG-1 · E2E 묶음 제품 1");
    await expect(panel).toContainText("적은 문구가 없습니다.");
    await expect(panel.getByRole("button", { name: "올리기", exact: true })).toBeVisible();
  } finally {
    await cleanup();
  }
});
