import { expect, test, type Page } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, expectNoHorizontalOverflow, login, logout, setTestNow } from "./helpers";

/**
 * M3 일일업무·현황판(390 폭).
 * - 대표가 업무지시 → 직원이 알림을 보고 /today 에서 한 번 눌러 완료 → 대표 현황판의 완료율이 바뀐다.
 * - /today 한 줄 추가·완료 취소·삭제·업무일지, /tasks 주·월 보기, 직무의 정기업무 탭.
 * DB 를 다른 스펙과 함께 쓰므로 자기가 만든 업무(제목으로 구분)만 세고, 끝나면 지운다.
 */
const SALES = "[샘플] 영업팀";

type Counts = { done: number; total: number };

async function departmentCounts(page: Page, department: string): Promise<Counts & { text: string }> {
  await page.goto("/dashboard");
  const row = page.locator(`[data-testid="progress-department"][data-department="${department}"]`);
  await expect(row).toBeVisible();
  return {
    done: Number(await row.getAttribute("data-done")),
    total: Number(await row.getAttribute("data-total")),
    text: (await row.locator("summary").innerText()).replace(/\s+/g, " "),
  };
}

const rateText = (c: Counts) => (c.total === 0 ? "—" : `${Math.round((c.done / c.total) * 1000) / 10}%`);

/** 화면에서 일어난 클릭 수를 센다(진입 후 몇 번 눌렀는지 확인용). */
async function countClicks(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { __clicks: number };
    w.__clicks = 0;
    document.addEventListener("click", () => (w.__clicks += 1), true);
  });
  return () => page.evaluate(() => (window as unknown as { __clicks: number }).__clicks);
}

async function removeTasks(titlePrefix: string): Promise<void> {
  await e2eQuery("delete from notification where title like $1", [`%${titlePrefix}%`]);
  await e2eQuery("delete from task where title like $1", [`${titlePrefix}%`]);
}

test("대표가 업무지시 → 직원이 /today 에서 한 번 눌러 완료 → 대표 현황판 완료율이 바뀐다", async ({ page }) => {
  const title = `[E2E] 지시 ${Date.now()}`;
  await setTestNow(E2E_START_NOW);
  try {
    // ── 대표: 현황판 첫 화면은 "주의 필요"와 숫자, 넘치지 않는다 ──
    await login(page, "ceo");
    const before = await departmentCounts(page, SALES);
    await expect(page.getByTestId("panel-attention")).toBeVisible();
    await expect(page.getByTestId("panel-task-numbers")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    // 첫 화면(스크롤 전)에 주의 필요와 숫자 패널이 들어온다.
    const numbers = await page.getByTestId("panel-task-numbers").boundingBox();
    expect(numbers!.y + numbers!.height).toBeLessThanOrEqual(page.viewportSize()!.height);

    // ── 대표: 맡은 직무가 없어 /today 는 비어 있다. 빈 화면이 이유와 갈 곳(업무 현황, 조직·직무)을 알려 준다 ──
    await page.goto("/today");
    await expect(page.getByText("맡은 직무가 없습니다")).toBeVisible();
    await expect(page.getByTestId("today-empty-links").getByRole("link", { name: "업무 현황 보기" })).toHaveAttribute("href", "/tasks");
    await expect(page.getByTestId("today-empty-links").getByRole("link", { name: "조직·직무 보기" })).toHaveAttribute("href", "/duties");
    await expect(page.getByTestId("today-todo")).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    // ── 대표: 사람을 골라 지시(직무가 하나면 자동 선택) ──
    await page.goto("/tasks");
    await page.getByTestId("directive-open").click();
    const panel = page.getByRole("dialog", { name: "업무지시" });
    await panel.getByLabel("지시할 업무").fill(title);
    await panel.getByLabel("사람으로 고르기").check();
    await panel.getByLabel("사람", { exact: true }).selectOption({ label: "[샘플] 영업 직원" });
    const target = panel.getByRole("checkbox", { name: /\[샘플\] 영업 담당/ });
    await expect(target).toBeChecked();
    await expect(panel.getByTestId("directive-positions").getByRole("checkbox")).toHaveCount(1);
    await expectNoHorizontalOverflow(page);
    await panel.getByRole("button", { name: "지시", exact: true }).click();
    await expect(panel).toBeHidden();

    // 지시한 업무 보기에서 진행 확인(아직 0/1)
    await page.goto("/tasks?tab=directed");
    const group = page.getByTestId("directive-group").filter({ hasText: title });
    await expect(group).toContainText("0/1 완료");
    await expect(group).toContainText("[샘플] 영업 직원");
    await expectNoHorizontalOverflow(page);

    const directed = await departmentCounts(page, SALES);
    expect(directed).toMatchObject({ done: before.done, total: before.total + 1 });
    expect(directed.text).toContain(rateText(directed));

    // ── 직원: 알림 종 → /today → 한 번 눌러 완료 ──
    await logout(page);
    await login(page, "salesStaff");
    const bell = page.getByTestId("notification-bell").filter({ visible: true });
    await expect(bell.getByTestId("notification-badge")).toBeVisible();
    await bell.getByRole("button", { name: /알림/ }).click();
    const list = page.getByTestId("notification-list");
    await expect(list).toContainText(`업무지시: ${title}`);
    await expectNoHorizontalOverflow(page);
    await list.getByRole("button", { name: new RegExp(title.replace(/[[\]]/g, "\\$&")) }).click();
    await expect(page).toHaveURL(/\/today$/);
    // 누른 알림은 읽음으로 바뀐다.
    await expect.poll(async () => (await e2eQuery("select 1 from notification where title = $1 and read_at is not null", [`업무지시: ${title}`])).length).toBe(1);

    await page.goto("/today");
    const todo = page.getByTestId("today-todo");
    // 지시받은 업무가 맨 위에 "지시" 표시와 함께 나온다.
    await expect(todo.getByTestId("task-item").first()).toContainText(title);
    await expect(todo.getByTestId("task-item").first()).toContainText("지시 · [샘플] 대표");
    await expectNoHorizontalOverflow(page);
    const clicks = await countClicks(page);
    await page.getByRole("checkbox", { name: `${title} 완료`, exact: true }).click();
    await expect(page.getByTestId("today-done")).toContainText(title);
    await expect(todo).not.toContainText(title);
    expect(await clicks(), "/today 진입 후 업무 완료까지 누른 횟수").toBe(1);
    const [row] = await e2eQuery<{ status: string; done_by: string }>(
      "select t.status, e.name as done_by from task t join employee e on e.id = t.done_by_employee_id where t.title = $1",
      [title],
    );
    expect(row).toEqual({ status: "done", done_by: "[샘플] 영업 직원" });

    // ── 대표: 현황판 완료율이 올라갔다 ──
    await logout(page);
    await login(page, "ceo");
    const after = await departmentCounts(page, SALES);
    expect(after).toMatchObject({ done: before.done + 1, total: before.total + 1 });
    expect(after.text).toContain(rateText(after));
    expect(rateText(after)).not.toBe(rateText(directed));
    // 부서를 펼치면 직원 줄에도 반영돼 있다(드릴다운).
    const department = page.locator(`[data-testid="progress-department"][data-department="${SALES}"]`);
    await department.locator("summary").click();
    await expect(department.getByTestId("progress-employee").filter({ hasText: "[샘플] 영업 직원" })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.goto("/tasks?tab=directed");
    await expect(page.getByTestId("directive-group").filter({ hasText: title })).toContainText("1/1 완료");
  } finally {
    await removeTasks(title);
  }
});

test("/today 한 줄 추가·완료 취소·삭제·업무일지와 /tasks 주·월 보기, 정기업무 탭이 390 폭에서 동작한다", async ({ page }) => {
  const prefix = `[E2E] 물류 ${Date.now()}`;
  const issue = `${prefix} 특이사항`;
  await setTestNow(E2E_START_NOW);
  const [position] = await e2eQuery<{ id: number }>("select id from position where code = 'P30-01'");
  try {
    // ── 부서장: 직무의 정기업무 탭에서 매일 업무를 만든다 ──
    await login(page, "logisticsManager");
    await page.goto(`/duties/${position.id}?tab=recurring`);
    const card = page.getByTestId("recurring-card");
    await expect(card.getByTestId("recurring-list")).toContainText("[샘플] 주간 재고 점검");
    await expect(card.getByTestId("recurring-list")).toContainText("매주 화요일");
    await expectNoHorizontalOverflow(page);
    await card.getByRole("button", { name: "정기업무 추가" }).click();
    const form = page.getByRole("dialog", { name: "정기업무 추가" });
    await form.getByLabel("정기업무 이름").fill(`${prefix} 매일 점검`);
    await expectNoHorizontalOverflow(page);
    await form.getByRole("button", { name: "저장", exact: true }).click();
    await expect(form).toBeHidden();
    await expect(card.getByTestId("recurring-list")).toContainText(`${prefix} 매일 점검`);

    // ── 직원: 오늘 업무 ──
    await logout(page);
    await login(page, "logisticsStaff");
    await page.goto("/today");
    const todo = page.getByTestId("today-todo");
    // 방금 만든 정기업무의 오늘분이 바로 생겼다.
    await expect(todo).toContainText(`${prefix} 매일 점검`);
    await expectNoHorizontalOverflow(page);

    // 한 줄 추가(Enter)
    await page.getByLabel("할 일 추가").fill(`${prefix} 한 줄`);
    await page.getByLabel("할 일 추가").press("Enter");
    await expect(todo).toContainText(`${prefix} 한 줄`);
    await expect(page.getByLabel("할 일 추가")).toHaveValue("");

    // 완료 → 완료 취소
    await page.getByRole("checkbox", { name: `${prefix} 한 줄 완료`, exact: true }).click();
    await expect(page.getByTestId("today-done")).toContainText(`${prefix} 한 줄`);
    await page.getByRole("checkbox", { name: `${prefix} 한 줄 완료 취소`, exact: true }).click();
    await expect(todo).toContainText(`${prefix} 한 줄`);

    // 잘못 만든 업무 삭제(두 번 눌러야 지워진다). 정기업무에는 삭제 버튼이 없다.
    await expect(page.getByRole("button", { name: `${prefix} 매일 점검 삭제` })).toHaveCount(0);
    await page.getByRole("button", { name: `${prefix} 한 줄 삭제` }).click();
    await todo.getByRole("button", { name: "삭제", exact: true }).click();
    await expect(todo).not.toContainText(`${prefix} 한 줄`);

    // 업무일지: 특이사항은 바로 보이고 내일 계획은 접혀 있다.
    const report = page.getByTestId("daily-report");
    await expect(report.getByLabel("특이사항")).toBeVisible();
    await expect(report.getByLabel("내일 계획")).toBeHidden();
    await report.getByLabel("특이사항").fill(issue);
    await report.getByLabel("주요 업무보고로 올리기").check();
    await report.getByRole("button", { name: "업무일지 저장" }).click();
    await expect.poll(async () => (await e2eQuery("select 1 from daily_report where issues_text = $1 and is_highlight", [issue])).length).toBe(1);
    await expectNoHorizontalOverflow(page);

    // /tasks: 목록 → 주 → 월
    await page.goto("/tasks");
    await expect(page.getByTestId("task-list")).toContainText(`${prefix} 매일 점검`);
    await expectNoHorizontalOverflow(page);
    await page.getByTestId("view-switch").getByRole("link", { name: "주", exact: true }).click();
    await expect(page.getByTestId("week-view")).toBeVisible();
    await expect(page.locator('[data-testid="week-day"][data-date="2026-12-01"]')).toContainText(`${prefix} 매일 점검`);
    await expect(page.getByTestId("period-plan")).toContainText("11/30 ~ 12/6");
    await page.getByTestId("period-plan").getByLabel("목표").fill(`${prefix} 주간 목표`);
    await page.getByTestId("period-plan").getByRole("button", { name: "메모 저장" }).click();
    await expect.poll(async () => (await e2eQuery("select 1 from period_plan where goals_text = $1", [`${prefix} 주간 목표`])).length).toBe(1);
    await expectNoHorizontalOverflow(page);
    await page.getByTestId("view-switch").getByRole("link", { name: "월", exact: true }).click();
    await expect(page.getByTestId("month-view").getByTestId("month-day")).toHaveCount(31);
    await expect(page.getByTestId("period-plan")).toContainText("2026년 12월");
    expect(Number(await page.locator('[data-testid="month-day"][data-date="2026-12-01"]').getAttribute("data-total"))).toBeGreaterThanOrEqual(1);
    await expectNoHorizontalOverflow(page);
    // 직원에게는 업무지시 버튼과 부서·지시 탭이 없다.
    await expect(page.getByTestId("directive-open")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "지시한 업무" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "부서 업무" })).toHaveCount(0);

    // ── 부서장: 현황판의 주요 업무보고에 올라왔고, 범위는 자기 부서다 ──
    await logout(page);
    await login(page, "logisticsManager");
    await page.goto("/dashboard");
    await expect(page.getByTestId("panel-highlights")).toContainText(issue);
    await expect(page.getByTestId("progress-department")).toHaveCount(1);
    await expect(page.getByTestId("progress-department")).toHaveAttribute("data-department", "[샘플] 물류팀");
    await expectNoHorizontalOverflow(page);
    await page.goto("/tasks?tab=all&view=week");
    await expect(page.getByRole("link", { name: "부서 업무" })).toHaveAttribute("aria-current", "page");
    await expect(page.locator('[data-testid="week-day"][data-date="2026-12-01"]')).toContainText(`${prefix} 매일 점검`);
    await expectNoHorizontalOverflow(page);
  } finally {
    await e2eQuery("delete from daily_report where issues_text = $1", [issue]);
    await e2eQuery("delete from period_plan where goals_text like $1", [`${prefix}%`]);
    await removeTasks(prefix);
    await e2eQuery("delete from recurring_task_template where title like $1", [`${prefix}%`]);
  }
});
