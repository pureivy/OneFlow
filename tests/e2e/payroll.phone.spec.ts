import { expect, test } from "@playwright/test";
import { e2eQuery, expectNoHorizontalOverflow, login, logout } from "./helpers";
import { employeeIdOf } from "./hr-helpers";
import { cleanupPayroll } from "./payroll-helpers";

/**
 * M14 급여(390): 직원의 내 명세, 대표의 급여 입력·급여대장·담당자 탭이 좁은 화면에서 넘치지 않는다.
 * 확정된 급여 월은 SQL 로 만든다(지난달 2026-11. 금액은 [E2E] 테스트용 숫자). 끝에 지운다.
 */
test("390 폭: 내 명세, 대표의 급여 입력·급여대장·담당자", async ({ page }) => {
  await cleanupPayroll();
  try {
    const [ceo] = await e2eQuery<{ id: number }>("select id from app_user where login_id = 'S0001'");
    const staffId = await employeeIdOf("S1002");
    // 기본 시드의 입사일은 2026-12-01 이라 11월 급여 대상이 아니다 — 이 스펙 동안만 앞당긴다
    await e2eQuery("update employee set hired_on = '2026-11-01' where id = $1", [staffId]);
    const [run] = await e2eQuery<{ id: number }>(
      "insert into payroll_run (pay_month, status, revision, pay_on, note, confirmed_at, confirmed_by, created_by) values ('2026-11-01', 'confirmed', 1, '2026-12-10', '[E2E] 급여 월', now(), $1, $1) returning id",
      [ceo.id],
    );
    const items = JSON.stringify([
      { kind: "pay", label: "[E2E] 띄어쓰기없이아주길게적은지급항목이름입니다", amount: "2600000.00", basis: "[E2E] 계산방법을 길게 적은 글입니다. 좁은 화면에서 줄이 바뀌어야 합니다." },
      { kind: "pay", label: "[E2E] 지급 항목 2", amount: "150000.00", basis: null },
      { kind: "deduction", label: "[E2E] 공제 항목", amount: "250000.00", basis: null },
    ]);
    await e2eQuery("insert into payroll_slip (run_id, employee_id, revision, gross_amount, deduction_amount, net_amount, items, created_by, updated_by) values ($1, $2, 1, 2750000, 250000, 2500000, $3::jsonb, $4, $4)", [run.id, staffId, items, ceo.id]);

    await login(page, "salesStaff");
    await page.goto("/payroll");
    await expect(page.getByRole("heading", { name: "급여", level: 1 })).toBeVisible();
    await expect(page.getByTestId("my-slip")).toContainText("2026년 11월 급여명세서");
    await expect(page.getByTestId("my-slip-totals-net")).toHaveText("2,500,000");
    await expect(page.getByTestId("slip-items-deduction")).toContainText("[E2E] 공제 항목");
    await expectNoHorizontalOverflow(page);
    const pdf = await page.request.get((await page.getByTestId("my-slip-pdf").getAttribute("href")) as string);
    expect(pdf.status()).toBe(200);
    await logout(page);

    await login(page, "ceo");
    for (const tab of ["my", "run", "ledger", "setup"]) {
      await page.goto(`/payroll?tab=${tab}`);
      await expect(page.getByRole("heading", { name: "급여", level: 1 })).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }
    await page.goto("/payroll?tab=run");
    await expect(page.getByTestId("run-status")).toHaveText("확정");
    await expect(page.getByTestId("run-unlock")).toBeVisible();
    await page.goto("/payroll?tab=ledger");
    await expect(page.getByTestId("ledger-totals-net")).toHaveText("2,500,000");
    // 기타비용 입력 화면의 안내(급여를 항목으로 넣지 않게)
    await page.goto("/reports?tab=pnl");
    await expect(page.getByTestId("cost-payroll-notice")).toHaveText("급여를 항목으로 넣으면 영업 부서와 AI 보고가 그 금액을 봅니다.");
    await expectNoHorizontalOverflow(page);
  } finally {
    await e2eQuery("update employee set hired_on = '2026-12-01' where employee_no = 'S1002'");
    await cleanupPayroll();
  }
});
