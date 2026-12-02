import { expect, test, type Page } from "@playwright/test";
import { e2eQuery, expectNoHorizontalOverflow, login, logout, setTestNow } from "./helpers";
import { cleanupHr, employeeIdOf, HR_TEST_SOURCE } from "./hr-helpers";

/**
 * M13 근태·휴가(1440): 설정이 없으면 "설정 필요" → 관리 부서장이 설정·근무 형태·회사 휴일·연차를 넣는다 →
 * 직원이 /today 에서 출근·퇴근하고 휴가를 신청한다 → 부서장이 승인한다 → 정정 → 월 집계표와 CSV.
 * 설정값은 테스트용 값이다(법정값이 아니다). E2E DB 에는 근태 자료가 없으므로 전부 여기서 만들고 끝에 지운다.
 */
const REASON = "[E2E] 개인 사유";
const HOLIDAY = "[E2E] 회사 휴일";

/** 성공 문구는 토스트로 뜬다. 여기서는 결과(표의 줄 수)로 확인한다. */
async function addWorkTerm(page: Page, employeeId: number, expectedRows: number): Promise<void> {
  const card = page.getByTestId("hr-terms-card");
  await page.locator("#term-employee").selectOption(String(employeeId));
  await card.getByLabel("시작 시각").fill("09:00");
  await card.getByLabel("종료 시각").fill("18:00");
  await card.getByLabel("휴게 시작").fill("12:00");
  await card.getByLabel("휴게 끝").fill("13:00");
  await card.getByLabel("주휴일").selectOption("0");
  for (const weekday of [1, 2, 3, 4, 5]) await card.getByTestId(`term-w${weekday}`).check();
  await card.getByTestId("term-save").click();
  await expect(page.getByTestId("hr-terms-table").locator("tbody tr")).toHaveCount(expectedRows);
}

test("근태·휴가: 설정 필요 → 설정·근무 형태 → 출퇴근 → 휴가 신청·승인 → 정정 → 월 집계표·CSV", async ({ page }) => {
  await cleanupHr();
  const staffId = await employeeIdOf("S4002");
  const prodStaffId = await employeeIdOf("S2002");
  try {
    // ── 1. 설정이 없으면 계산하지 않고 "설정 필요"를 보여 준다 ──
    await login(page, "adminManager");
    await page.goto("/hr?tab=summary&month=2026-12");
    await expect(page.getByRole("heading", { name: "근태·휴가", level: 1 })).toBeVisible();
    await expect(page.getByTestId("hr-summary-note")).toContainText("세무사·노무사에게 넘기는 자료");
    await expect(page.getByTestId("hr-setup-needed")).toBeVisible();
    await expect(page.getByTestId("hr-summary-download")).toHaveCount(0);
    // 주소로 직접 오면 409 와 함께 무엇이 빠졌는지 글로 알려 준다(빈 응답이 아니다)
    const blocked = await page.request.get("/api/hr/summary?month=2026-12");
    expect(blocked.status()).toBe(409);
    expect(await blocked.text()).toContain("근태 설정이 빠져 있습니다");
    // 근무 형태가 없는 관리 담당 본인에게는 "문의" 대신 설정 탭으로 가는 길을 보여 준다
    await page.goto("/hr");
    await expect(page.getByTestId("hr-go-setup")).toHaveAttribute("href", "/hr?tab=setup");
    // 근무 형태가 없으면 현황판에 근태 패널이 없다
    await page.goto("/dashboard");
    await expect(page.getByTestId("panel-attendance")).toHaveCount(0);

    // ── 2. 설정: 출처·기준연도와 함께 넣는다 ──
    await page.goto("/hr?tab=setup");
    await expect(page.getByTestId("hr-setup-notice")).toContainText("노무사 확인 뒤 입력");
    await expect(page.getByTestId("hr-setup-notice")).toContainText("docs/hr-setup.md");
    // 처음 쓰는 순서가 화면에 있다(설정 → 근무 형태 → 회사 휴일 → 연차 부여)
    await expect(page.getByTestId("hr-setup-steps").locator("li")).toHaveCount(5);
    await expect(page.getByTestId("hr-setup-steps").locator("li").first()).toContainText("근태 설정");
    await expect(page.getByTestId("hr-settings-missing")).toBeVisible();
    const settings = page.getByTestId("hr-settings-card");
    // 법정 근거 값의 칸에는 미리 채운 값도 예시(placeholder)도 없다
    for (const id of ["set-daily", "set-weekly", "set-night-start", "set-night-end"]) {
      await expect(page.locator(`#${id}`)).toHaveValue("");
      expect(await page.locator(`#${id}`).getAttribute("placeholder")).toBeNull();
    }
    await page.locator("#set-daily").fill("480");
    await page.locator("#set-weekly").fill("2400");
    await page.locator("#set-night-start").fill("22:00");
    await page.locator("#set-night-end").fill("06:00");
    for (const prefix of ["daily", "weekly", "night"]) {
      await page.locator(`#set-${prefix}-source`).fill(HR_TEST_SOURCE);
      await page.locator(`#set-${prefix}-year`).fill("2026");
    }
    await page.locator("#set-start-on").fill("2026-12-01");
    await page.locator("#set-recognition").selectOption("after_scheduled_end");
    await page.locator("#set-unit").fill("30");
    await page.locator("#set-grace").fill("5");
    await page.locator("#set-max-shift").fill("16");
    await settings.getByTestId("settings-save").click();
    await expect(page.getByRole("status").filter({ hasText: "근태 설정을 저장했습니다." })).toBeVisible();
    await expect(page.getByTestId("hr-settings-missing")).toHaveCount(0);

    // ── 3. 근무 형태 2명, 회사 휴일, 연차 부여 ──
    await addWorkTerm(page, staffId, 1);
    await addWorkTerm(page, prodStaffId, 2);
    await expect(page.getByTestId("hr-terms-table").locator("tbody tr")).toHaveCount(2);

    const holidays = page.getByTestId("hr-holidays-card");
    await page.locator("#holiday-on").fill("2026-12-04");
    await page.locator("#holiday-name").fill(HOLIDAY);
    await holidays.getByLabel("유급·무급").selectOption("paid");
    await holidays.getByTestId("holiday-save").click();
    await expect(page.getByTestId("hr-holidays-table")).toContainText(HOLIDAY);

    const grants = page.getByTestId("hr-grants-card");
    await page.locator("#grant-employee").selectOption(String(staffId));
    await grants.getByLabel("일수").fill("5");
    await grants.getByTestId("grant-save").click();
    await expect(page.getByTestId("hr-grants-table").locator("tbody tr")).toHaveCount(1);
    await expectNoHorizontalOverflow(page);

    // ── 4. 직원: /today 에서 출근 → (시계가 그대로면 퇴근 거부) → 퇴근, 휴가 신청 ──
    await logout(page);
    await login(page, "adminStaff");
    await page.goto("/today");
    await expect(page.getByTestId("punch-card")).toBeVisible();
    await expect(page.getByTestId("punch-out")).toBeDisabled();
    await page.getByTestId("punch-in").click();
    await expect(page.getByTestId("punch-message")).toContainText("09:00 · 출근");
    await expect(page.getByTestId("punch-status")).toContainText("근무 중");
    await expect(page.getByTestId("punch-in")).toBeDisabled();
    await page.getByTestId("punch-out").click();
    await expect(page.getByTestId("punch-message")).toContainText("퇴근 시각은 출근 시각보다 늦어야 합니다");
    await setTestNow("2026-12-01T18:40:00+09:00");
    await page.reload();
    await page.getByTestId("punch-out").click();
    await expect(page.getByTestId("punch-message")).toContainText("18:40 · 퇴근");
    await expect(page.getByTestId("punch-status")).toContainText("퇴근");

    await page.goto("/hr");
    await expect(page.getByTestId("hr-day-2026-12-01")).toHaveAttribute("data-status", "normal");
    await expect(page.getByTestId("hr-day-2026-12-04")).toHaveAttribute("data-status", "holiday");
    // 관리 담당(직원)은 설정 화면을 보지만 근태 설정은 읽기 전용이다(저장은 관리 부서장)
    await page.goto("/hr?tab=setup");
    await expect(page.getByTestId("hr-settings-readonly")).toContainText(HR_TEST_SOURCE);
    await expect(page.getByTestId("settings-save")).toHaveCount(0);

    await page.goto("/hr?tab=leave");
    await expect(page.getByTestId("leave-remaining")).toHaveText("5");
    await page.locator("#leave-req-start").fill("2026-12-07");
    await page.locator("#leave-req-reason").fill(REASON);
    await page.getByTestId("leave-request-submit").click();
    await expect(page.getByRole("status").filter({ hasText: "휴가 1일을 신청했습니다" })).toBeVisible();
    await expect(page.getByTestId("leave-my-table").locator("tbody tr")).toHaveCount(1);
    await expectNoHorizontalOverflow(page);

    // ── 5. 부서장: 승인. 잔여가 줄고, 사유는 감사 기록·알림에 남지 않는다 ──
    await logout(page);
    await login(page, "adminManager");
    await page.goto("/hr?tab=leave");
    const pending = page.getByTestId("leave-pending-table");
    await expect(pending).toContainText(REASON);
    // 승인 대기 건은 "승인을 기다리는 휴가"에만 있다(부서 휴가 표에 같은 건의 승인 버튼이 또 나오지 않는다)
    await expect(page.getByTestId("leave-approve")).toHaveCount(1);
    await pending.getByTestId("leave-approve").click();
    await expect(page.getByTestId("leave-pending-card")).toHaveCount(0);
    await expect(page.getByTestId("leave-team-table").locator('tr[data-status="approved"]')).toHaveCount(1);
    const [leak] = await e2eQuery<{ n: number }>(
      `select ((select count(*) from audit_log where coalesce(before::text, '') like $1 or coalesce(after::text, '') like $1 or coalesce(reason, '') like $1)
             + (select count(*) from notification where title like $1 or coalesce(body, '') like $1))::int as n`,
      [`%${REASON}%`],
    );
    expect(leak.n).toBe(0);
    await page.goto("/hr?tab=setup");
    await expect(page.getByTestId("hr-balances-table").locator("tbody tr").filter({ hasText: "S4002" })).toContainText("4");

    // ── 6. 정정: 생산 담당의 빠진 출근을 넣는다(사유 필수) → 지각으로 판정 ──
    await page.goto("/hr?tab=team&date=2026-12-01");
    await expect(page.getByTestId("hr-team-S4002")).toHaveAttribute("data-status", "normal");
    await expect(page.getByTestId("hr-team-S2002")).toHaveAttribute("data-status", "not_in");
    const fix = page.getByTestId("hr-correction-card");
    await page.locator("#fix-employee").selectOption(String(prodStaffId));
    await fix.getByLabel("출근 시각").fill("09:20");
    await fix.getByLabel("퇴근 시각").fill("18:00");
    await fix.getByTestId("fix-save").click();
    await expect(fix.getByTestId("form-message")).toBeVisible(); // 사유가 없으면 저장되지 않는다
    await expect(page.getByTestId("hr-team-S2002")).toHaveAttribute("data-status", "not_in");
    await fix.getByLabel("정정 사유").fill("[E2E] 출근 누락 정정");
    await fix.getByTestId("fix-save").click();
    await expect(page.getByTestId("hr-team-S2002")).toHaveAttribute("data-status", "late");
    await expectNoHorizontalOverflow(page);

    // ── 7. 월 집계표와 CSV(금액 없음) ──
    await page.goto("/hr?tab=summary&month=2026-12");
    await expect(page.getByTestId("hr-summary-table").locator("tbody tr")).toHaveCount(3); // 2명 + 합계
    await expect(page.getByTestId("hr-summary-S4002")).toBeVisible();
    await expect(page.getByTestId("hr-summary-S2002")).toBeVisible();
    await expect(page.getByTestId("hr-corrected-count")).toHaveText("1");
    await expect(page.getByTestId("hr-summary-download")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    const csv = await page.request.get("/api/hr/summary?month=2026-12");
    expect(csv.status()).toBe(200);
    expect(csv.headers()["content-type"]).toContain("text/csv");
    const body = await csv.body();
    expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = body.toString("utf8");
    expect(text).toContain("S4002");
    expect(text).toContain("S2002");
    expect(text).not.toMatch(/금액|급여|원\b/);

    // 현황판에 "오늘 근태" 패널
    await page.goto("/dashboard");
    await expect(page.getByTestId("panel-attendance")).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // ── 8. 권한: 생산 부서장은 부서 근태만(집계표·설정·정정·CSV 없음), 생산 담당은 CSV 403 ──
    await logout(page);
    await login(page, "productionManager");
    await page.goto("/hr?tab=team&date=2026-12-01");
    await expect(page.getByTestId("hr-team-S2002")).toBeVisible();
    await expect(page.getByTestId("hr-team-S4002")).toHaveCount(0);
    await expect(page.getByTestId("hr-correction-card")).toHaveCount(0);
    await page.goto("/hr?tab=summary");
    await expect(page.getByTestId("hr-summary-note")).toHaveCount(0);
    expect((await page.request.get("/api/hr/summary?month=2026-12")).status()).toBe(403);
  } finally {
    await cleanupHr();
  }
});
