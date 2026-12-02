import { expect, test, type Page } from "@playwright/test";
import { e2eQuery, expectNoHorizontalOverflow, login, logout, pdfTextOf, seedPassword, setTestNow } from "./helpers";
import { employeeIdOf, insertHrSettings, insertWorkTerm } from "./hr-helpers";
import { cleanupPayroll, slipIdOf } from "./payroll-helpers";

/**
 * M14 급여(1440): 대표가 급여 담당자를 지정한다 → 담당자가 급여 월을 만들고 명세를 입력·CSV 로 가져온다 → 달이 끝난 뒤 확정한다 →
 * 직원이 자기 명세와 PDF 를 본다(남의 명세는 404) → 그 달의 근태 정정이 거부된다 → 대표가 마감을 해제한다.
 * 금액은 [E2E] 테스트용 숫자다(계산한 값이 아니다). E2E DB 에는 급여 자료가 없으므로 전부 여기서 만들고 끝에 지운다.
 */
const PAY_LABEL = "[E2E] 지급 항목";
const DED_LABEL = "[E2E] 공제 항목";
const HEADER = "사번,구분,항목,금액,계산방법";
const csvFile = (name: string, lines: string[]) => ({ name, mimeType: "text/csv", buffer: Buffer.from(`﻿${[HEADER, ...lines].join("\r\n")}\r\n`, "utf8") });

async function openRun(page: Page): Promise<void> {
  await page.goto("/payroll?tab=run");
  await expect(page.getByTestId("run-detail")).toBeVisible();
}

test("급여: 담당자 지정 → 급여 월·입력·CSV → 다음 달 확정 → 본인 명세·PDF → 근태 잠금 → 마감 해제", async ({ page }) => {
  test.setTimeout(180_000);
  await cleanupPayroll();
  try {
    // 근태 요약이 명세에 얼도록 근태 설정과 생산 담당의 근무 형태를 넣어 둔다(테스트용 값)
    await insertHrSettings();
    await insertWorkTerm("S2002");
    const prodStaffId = await employeeIdOf("S2002");
    // 감사 기록은 지우지 않으므로(추가 전용) 다시 돌려도 맞도록 전 값과의 차이로 본다
    const exportsBefore = (await e2eQuery<{ n: number }>("select count(*)::int as n from audit_log where action = 'export' and entity_table = 'payroll_run'"))[0].n;

    // ── 1. 지정 전: 시스템 관리자인 관리팀장에게도 급여 입력·급여대장이 없다 ──
    await login(page, "adminManager");
    await page.goto("/payroll?tab=run");
    await expect(page.getByRole("heading", { name: "급여", level: 1 })).toBeVisible();
    await expect(page.getByTestId("run-create-card")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "급여 입력" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "급여대장" })).toHaveCount(0);
    await expect(page.getByText("등록된 급여명세서가 없습니다")).toBeVisible();
    expect((await page.request.post("/api/payroll/ledger", { data: { month: "2026-12", password: seedPassword() } })).status()).toBe(404);
    await logout(page);

    // ── 2. 대표가 관리팀장을 급여 담당자로 지정한다 ──
    await login(page, "ceo");
    await page.goto("/payroll?tab=setup");
    await expect(page.getByTestId("payroll-setup-notice")).toContainText("대표와 여기서 지정한 급여 담당자만");
    const officerRow = page.getByTestId("officer-row-S4001");
    await officerRow.getByRole("button", { name: /담당자로 지정/ }).click();
    await expect(officerRow.getByText("담당자", { exact: true })).toBeVisible();
    await expect(officerRow.getByRole("button", { name: /지정 해제/ })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await logout(page);

    // ── 3. 담당자: 급여 월을 만들고 한 사람의 명세를 입력한다 ──
    await login(page, "adminManager");
    await page.goto("/payroll?tab=run");
    await expect(page.getByTestId("payroll-guide").locator("li")).toHaveCount(5);
    await expect(page.getByTestId("payroll-guide")).toContainText("금액을 계산하지 않고");
    // 담당자에게는 담당자 지정 탭이 없다
    await expect(page.getByRole("link", { name: "담당자", exact: true })).toHaveCount(0);
    await page.locator("#run-month").fill("2026-12");
    await page.locator("#run-pay-on").fill("2027-01-10");
    await page.getByTestId("run-create").click();
    // 만든 달의 상세가 바로 열린다(주소에 그 급여 월이 실린다 — 다른 달의 상세가 떠 있는 채로 CSV 를 올리지 않게)
    await expect(page).toHaveURL(/\/payroll\?tab=run&run=\d+$/);
    await expect(page.getByTestId("run-detail")).toBeVisible();
    await expect(page.getByTestId("run-detail")).toContainText("2026년 12월 급여");
    await expect(page.getByTestId("run-status")).toHaveText("입력 중");
    // 담당자 본인의 줄은 입력할 수 없다(대표가 입력)
    await expect(page.getByTestId("run-row-S4001").getByTestId("run-own-blocked")).toBeVisible();
    await expect(page.getByTestId("slip-edit-S4001")).toHaveCount(0);

    await page.getByTestId("slip-edit-S2002").click();
    const editor = page.getByTestId("slip-editor");
    await expect(editor).toBeVisible();
    const payRow = editor.getByTestId("slip-pay").getByTestId("slip-item").first();
    await payRow.getByPlaceholder("항목 이름").fill(PAY_LABEL);
    await payRow.getByPlaceholder("금액").fill("3000000");
    await payRow.getByPlaceholder("계산방법(선택)").fill("[E2E] 받은 자료 그대로");
    const dedRow = editor.getByTestId("slip-deduction").getByTestId("slip-item").first();
    await dedRow.getByPlaceholder("항목 이름").fill(DED_LABEL);
    await dedRow.getByPlaceholder("금액").fill("300000");
    await expect(editor.getByTestId("slip-total-net")).toHaveText("2,700,000");
    // 대조용 실지급액이 합계와 다르면 저장되지 않는다(문구에 금액이 없다)
    await page.locator("#slip-expected-net").fill("2700001");
    await editor.getByTestId("slip-save").click();
    await expect(editor.getByTestId("form-message")).toContainText("입력한 실지급액과 다릅니다");
    await expect(editor.getByTestId("form-message")).not.toContainText("2,700");
    await page.locator("#slip-expected-net").fill("2700000");
    await editor.getByTestId("slip-save").click();
    await expect(page.getByTestId("slip-editor")).toHaveCount(0);
    await expect(page.getByTestId("run-net-S2002")).toHaveText("2,700,000");
    await expectNoHorizontalOverflow(page);

    // ── 4. CSV 가져오기: 오류가 있으면 한 줄도 들어가지 않고, 통과하면 초안 줄을 통째로 바꾼다 ──
    await page.getByTestId("payroll-import-file").setInputFiles(csvFile("bad.csv", [`S4002,지급,${PAY_LABEL},2500000,`, "S4002,실지급,,1,", "NOPE,지급,x,1,", "S4001,지급,x,1,"]));
    await expect(page.getByTestId("payroll-import-summary")).toContainText("오류가 있습니다");
    await expect(page.getByTestId("payroll-import-errors")).toContainText("급여 담당자 본인의 명세는 대표만");
    await expect(page.getByTestId("payroll-import-commit")).toHaveCount(0);
    await page.getByTestId("payroll-import-file").setInputFiles(
      csvFile("good.csv", [`S2002,지급,${PAY_LABEL},3000000,[E2E] 받은 자료 그대로`, `S2002,공제,${DED_LABEL},300000,`, `S4002,지급,${PAY_LABEL},2500000,`, `S4002,공제,${DED_LABEL},200000,`, "S4002,실지급,,2300000,"]),
    );
    await expect(page.getByTestId("payroll-import-summary")).toContainText("5줄(직원 2명)에 오류가 없습니다");
    // 미리보기는 아무것도 바꾸지 않는다
    expect((await e2eQuery<{ n: number }>("select count(*)::int as n from payroll_slip"))[0].n).toBe(1);
    await page.getByTestId("payroll-import-commit").click();
    await expect(page.getByTestId("payroll-import-summary")).toContainText("직원 2명의 명세를 가져왔습니다");
    await expect(page.getByTestId("run-net-S4002")).toHaveText("2,300,000");
    await expect(page.getByTestId("run-net-S2002")).toHaveText("2,700,000");
    await expect(page.getByTestId("run-totals-net")).toHaveText("5,000,000");

    // 그 달이 끝나기 전에는 확정할 수 없다
    await expect(page.getByTestId("run-check-date")).toHaveAttribute("data-ok", "false");
    await expect(page.getByTestId("run-confirm")).toBeDisabled();
    // 확정 전에는 직원에게 아무것도 보이지 않는다
    await logout(page);
    await login(page, "productionStaff");
    await page.goto("/payroll");
    await expect(page.getByText("등록된 급여명세서가 없습니다")).toBeVisible();
    await logout(page);

    // ── 5. 다음 달: 확정 ──
    await setTestNow("2027-01-04T09:00:00+09:00");
    await login(page, "adminManager");
    await openRun(page);
    await expect(page.getByTestId("run-check-date")).toHaveAttribute("data-ok", "true");
    await expect(page.getByTestId("run-check-missing")).toHaveAttribute("data-ok", "true");
    // 근태 요약이 직원 줄에 보인다(생산 담당은 근무 형태가 있다 — 12월 기록이 없어 0일)
    await expect(page.getByTestId("run-row-S2002")).toContainText("0일");
    await page.getByTestId("run-confirm").click();
    await expect(page.getByTestId("run-status")).toHaveText("확정");
    await expect(page.getByTestId("run-unlock")).toHaveCount(0); // 담당자는 마감을 해제할 수 없다
    await expect(page.getByTestId("run-unlock-note")).toBeVisible();
    await expect(page.getByTestId("slip-edit-S2002")).toHaveCount(0);
    const [confirmed] = await e2eQuery<{ status: string; revision: number }>("select status, revision from payroll_run");
    expect(confirmed).toEqual({ status: "confirmed", revision: 1 });
    // 알림 본문에 금액이 없다
    const notes = await e2eQuery<{ title: string; body: string | null }>("select title, body from notification where kind = 'payroll'");
    expect(notes.some((n) => n.title === "12월 급여명세서가 등록되었습니다")).toBe(true);
    expect(JSON.stringify(notes)).not.toMatch(/2700000|2,700,000|2300000|5000000/);

    // ── 6. 급여대장: 합계, 비밀번호를 다시 넣어야 CSV 를 받는다 ──
    await page.goto("/payroll?tab=ledger");
    await expect(page.getByTestId("ledger-note")).toContainText("1차 확정본");
    await expect(page.getByTestId("ledger-totals-net")).toHaveText("5,000,000");
    await expect(page.getByTestId("ledger-row-S2002")).toBeVisible();
    await expect(page.getByTestId("ledger-row-S4002")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.getByTestId("ledger-download").click();
    await page.locator("#ledger-password").fill("wrong-password");
    await page.getByTestId("ledger-download-submit").click();
    await expect(page.getByTestId("ledger-download-error")).toHaveText("비밀번호가 맞지 않습니다.");
    await page.locator("#ledger-password").fill(seedPassword());
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("ledger-download-submit").click()]);
    expect(download.suggestedFilename()).toBe("급여대장 2026-12.csv");
    const ledgerCsv = await page.request.post("/api/payroll/ledger", { data: { month: "2026-12", password: seedPassword() } });
    expect(ledgerCsv.status()).toBe(200);
    expect(ledgerCsv.headers()["cache-control"]).toBe("no-store");
    expect(ledgerCsv.headers()["content-disposition"]).toContain("oneflow-payroll-202612.csv");
    const csvBody = await ledgerCsv.body();
    expect([...csvBody.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(csvBody.toString("utf8")).toContain(`S2002,[샘플] 생산 직원`);
    expect(csvBody.toString("utf8")).toMatch(/합계,실지급[^,]*,2700000\.00/);
    // 주소를 여는 것만으로는(GET) 받을 수 없다
    expect((await page.request.get("/api/payroll/ledger")).status()).toBe(405);
    const exportsAfter = await e2eQuery<{ n: number }>("select count(*)::int as n from audit_log where action = 'export' and entity_table = 'payroll_run'");
    expect(exportsAfter[0].n - exportsBefore).toBe(2);

    // ── 7. 근태 잠금: 확정된 달의 정정은 거부된다 ──
    await page.goto("/hr?tab=team&date=2026-12-01");
    await expect(page.getByTestId("hr-payroll-locked")).toContainText("급여 확정됨(잠김)");
    const fix = page.getByTestId("hr-correction-card");
    await page.locator("#fix-employee").selectOption(String(prodStaffId));
    await fix.getByLabel("출근 시각").fill("09:00");
    await fix.getByLabel("퇴근 시각").fill("18:00");
    await fix.getByLabel("정정 사유").fill("[E2E] 잠긴 달의 정정");
    await fix.getByTestId("fix-save").click();
    await expect(fix.getByTestId("form-message")).toHaveText("12월은 급여가 확정되어 근태를 고칠 수 없습니다. 대표에게 마감 해제를 요청하세요.");
    expect((await e2eQuery<{ n: number }>("select count(*)::int as n from attendance_record"))[0].n).toBe(0);
    await logout(page);

    // ── 8. 직원 본인: 자기 명세와 PDF. 남의 명세·급여대장은 없는 것으로 답한다 ──
    await login(page, "productionStaff");
    await page.goto("/payroll");
    await expect(page.getByRole("link", { name: "급여 입력" })).toHaveCount(0);
    const mine = page.getByTestId("my-slip");
    await expect(mine).toContainText("2026년 12월 급여명세서");
    await expect(mine.getByTestId("my-slip-totals-net")).toHaveText("2,700,000");
    await expect(mine.getByTestId("slip-items-pay")).toContainText(PAY_LABEL);
    await expect(mine.getByTestId("slip-items-pay")).toContainText("[E2E] 받은 자료 그대로");
    await expect(mine.getByTestId("my-slip-attendance")).toContainText("근로일수");
    await expectNoHorizontalOverflow(page);
    const pdfHref = await mine.getByTestId("my-slip-pdf").getAttribute("href");
    const pdf = await page.request.get(pdfHref as string);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toBe("application/pdf");
    expect(pdf.headers()["cache-control"]).toBe("no-store");
    expect(pdf.headers()["content-disposition"]).not.toContain(encodeURIComponent("생산 직원"));
    const pdfText = await pdfTextOf(pdf);
    for (const expected of ["급여명세서", "2026년12월분", "S2002", "[샘플]생산직원", "2027-01-10", "3,000,000", "300,000", "2,700,000", "근로일수"]) expect(pdfText, expected).toContain(expected);
    expect((await page.request.get(`/api/payroll/slips/${await slipIdOf("S4002", 1)}/payslip.pdf`)).status()).toBe(404);
    expect((await page.request.post("/api/payroll/ledger", { data: { month: "2026-12", password: seedPassword() } })).status()).toBe(404);
    // 급여 탭 주소로 와도 내 명세만 나온다
    await page.goto("/payroll?tab=ledger&month=2026-12");
    await expect(page.getByTestId("ledger-table")).toHaveCount(0);
    await expect(page.getByTestId("my-slip")).toBeVisible();

    // 로그아웃한 뒤 뒤로 가기를 눌러도 급여 글자가 보이지 않는다
    await page.getByRole("button", { name: "로그아웃" }).click();
    await page.waitForURL((url) => url.pathname === "/login");
    await page.goBack();
    await expect(page.getByRole("heading", { name: "로그인", level: 1 })).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText("2,700,000")).toHaveCount(0);
    await expect(page.getByTestId("my-slip")).toHaveCount(0);

    // ── 9. 대표: 마감 해제(사유 필수) → 다시 입력 중, 직원에게는 직전 확정본이 그대로 보인다 ──
    await login(page, "ceo");
    await openRun(page);
    // 담당자 본인의 명세는 대표가 입력할 수 있다(확정 상태라 지금은 버튼이 없다)
    await page.getByTestId("run-unlock").click();
    await page.getByTestId("run-unlock-confirm").click();
    await expect(page.getByRole("dialog").getByText("마감 해제 사유를 입력해 주세요.")).toBeVisible();
    await page.locator("#unlock-reason").fill("[E2E] 항목 정정");
    await page.getByTestId("run-unlock-confirm").click();
    await expect(page.getByTestId("run-status")).toHaveText("입력 중");
    await expect(page.getByTestId("slip-edit-S4001")).toBeVisible();
    const slips = await e2eQuery<{ revision: number; n: number }>("select revision, count(*)::int as n from payroll_slip group by revision order by revision");
    expect(slips).toEqual([{ revision: 1, n: 2 }, { revision: 2, n: 2 }]);
    await page.goto("/hr?tab=team&date=2026-12-01");
    await expect(page.getByTestId("hr-payroll-locked")).toHaveCount(0);
    await logout(page);
    await login(page, "productionStaff");
    await page.goto("/payroll");
    await expect(page.getByTestId("my-slip-totals-net")).toHaveText("2,700,000");

    // 감사 기록에 금액·항목 이름·사유가 없다
    const audits = await e2eQuery<{ dump: string }>("select coalesce(before::text, '') || coalesce(after::text, '') || coalesce(reason, '') as dump from audit_log where entity_table in ('payroll_run', 'payroll_slip')");
    expect(audits.length).toBeGreaterThan(5);
    expect(audits.map((a) => a.dump).join("\n")).not.toMatch(/3000000|2700000|2300000|지급 항목|항목 정정/);
  } finally {
    await cleanupPayroll();
  }
});
