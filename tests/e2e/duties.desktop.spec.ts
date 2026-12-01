import { expect, test } from "@playwright/test";
import { e2eQuery, expectNoHorizontalOverflow, login, logout } from "./helpers";

/**
 * M2 조직·직무(1440): 담당자 교체 → 새 담당자가 로그인하면 그 직무의 업무분장·매뉴얼이 보인다.
 * 기본 시드의 "[샘플] 생산 담당"(P20-01, 담당자 S2002)을 물류 직원(S3002)에게 넘긴다. 끝나면 배정을 원래대로 되돌린다.
 */
const POSITION_CODE = "P20-01";
const POSITION_NAME = "[샘플] 생산 담당";
const MANUAL_TITLE = "[샘플] 생산 담당 매뉴얼";
const DUTY_TITLE = "[샘플] 생산 업무분장 항목 1";
const NOTE = "[샘플] E2E 인계 메모: 주간 생산 계획표는 매뉴얼 2번 절차";

async function positionId(): Promise<number> {
  const rows = await e2eQuery<{ id: number }>("select id from position where code = $1", [POSITION_CODE]);
  return rows[0].id;
}

/** 이 스펙이 만든 배정 행을 지우고 시드의 배정(S2002)을 다시 연다. */
async function restore(): Promise<void> {
  const id = await positionId();
  await e2eQuery(
    `delete from audit_log where entity_table = 'position_assignment'
       and entity_id in (select pa.id::text from position_assignment pa where pa.position_id = $1)`,
    [id],
  );
  await e2eQuery(
    `delete from position_assignment where position_id = $1
       and employee_id <> (select id from employee where employee_no = 'S2002')`,
    [id],
  );
  await e2eQuery(
    `update position_assignment set ended_on = null, end_reason = null, handover_note = null,
            handover_to_employee_id = null, handover_drafted_at = null, handover_confirmed_at = null
      where position_id = $1`,
    [id],
  );
}

test("담당자를 바꾸면 새 담당자가 로그인했을 때 그 직무의 업무분장과 매뉴얼이 보인다", async ({ page }) => {
  await restore();
  const id = await positionId();
  const counts = async () =>
    (
      await e2eQuery<{ duties: string; manuals: string; versions: string }>(
        `select (select count(*) from position_duty) as duties, (select count(*) from manual) as manuals,
                (select count(*) from manual_version) as versions`,
      )
    )[0];
  const before = await counts();

  try {
    // 바꾸기 전: 물류 직원의 담당업무에는 생산 담당 직무가 없다.
    await login(page, "logisticsStaff");
    await page.goto("/duties?tab=people");
    const mineBefore = page.getByTestId("employee-duties-S3002");
    await expect(mineBefore).toBeVisible();
    await expect(mineBefore).toContainText("[샘플] 물류 담당");
    await expect(mineBefore).not.toContainText(POSITION_NAME);
    await expect(mineBefore).not.toContainText(MANUAL_TITLE);
    // 직원은 담당자를 바꿀 수 없다(버튼이 없다).
    await page.goto(`/duties/${id}`);
    await expect(page.getByTestId("holder-name")).toHaveText("[샘플] 생산 직원");
    await expect(page.getByRole("button", { name: "담당자 변경" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "업무분장 추가" })).toHaveCount(0);
    await logout(page);

    // 현재 담당자가 인계 메모를 작성한다(담당자는 아직 바뀌지 않는다).
    await login(page, "productionStaff");
    await page.goto(`/duties/${id}`);
    await page.getByRole("button", { name: "인계 작성" }).click();
    const draft = page.getByRole("dialog", { name: "인계 작성" });
    // 후임만 먼저 정해 두고 메모는 비워 저장해도 "작성 중"이다.
    await draft.getByLabel("후임").selectOption({ label: "[샘플] 물류 직원 (S3002 · [샘플] 물류팀)" });
    await draft.getByRole("button", { name: "인계 저장" }).click();
    await expect(draft).toBeHidden();
    await expect(page.getByTestId("handover-draft")).toContainText("후임 [샘플] 물류 직원");
    await expect(page.getByTestId("handover-draft")).toContainText("인계 메모는 아직 없습니다.");
    // 메모를 채워 다시 저장한다.
    await page.getByRole("button", { name: "인계 수정" }).click();
    await draft.getByLabel("인계 메모").fill(NOTE);
    await draft.getByRole("button", { name: "인계 저장" }).click();
    await expect(draft).toBeHidden();
    await expect(page.getByTestId("handover-draft")).toContainText(NOTE);
    await expect(page.getByTestId("handover-draft")).toContainText("후임 [샘플] 물류 직원");
    await expect(page.getByTestId("holder-name")).toHaveText("[샘플] 생산 직원");
    await logout(page);

    // 다른 부서 부서장에게는 변경 버튼이 없다.
    await login(page, "salesManager");
    await page.goto(`/duties/${id}`);
    await expect(page.getByTestId("handover-draft")).toBeVisible();
    await expect(page.getByRole("button", { name: "담당자 변경" })).toHaveCount(0);
    await logout(page);

    // 생산 부서장이 조직도에서 들어가 확정한다. 작성해 둔 후임과 메모가 채워져 있다.
    await login(page, "productionManager");
    await page.goto("/duties");
    await expectNoHorizontalOverflow(page);
    const card = page.getByTestId("department-D20");
    await expect(card).toContainText("부서장 [샘플] 생산팀장");
    await expect(card).toContainText("인계 작성 중");
    await expect(card).toContainText("[샘플] 생산팀 공통 매뉴얼");
    await card.getByRole("link", { name: POSITION_NAME }).click();
    await expect(page).toHaveURL(new RegExp(`/duties/${id}$`));
    await page.getByRole("button", { name: "담당자 변경" }).click();
    const confirm = page.getByRole("dialog", { name: "담당자 변경(인수인계)" });
    await expect(confirm.getByLabel("후임 지정")).toBeChecked();
    await expect(confirm.getByLabel("인계 메모")).toHaveValue(NOTE);
    await expect(confirm.locator('select[name="toEmployeeId"] option:checked')).toHaveText("[샘플] 물류 직원 (S3002 · [샘플] 물류팀)");
    await confirm.getByRole("button", { name: "인계 확정" }).click();
    await expect(confirm).toBeHidden();
    await expect(page.getByTestId("holder-name")).toHaveText("[샘플] 물류 직원");
    await expect(page.getByTestId("received-handover")).toContainText("인수 확인 전");
    await expect(page.getByTestId("history-card")).toContainText("인수인계");
    await expectNoHorizontalOverflow(page);
    await logout(page);

    // 업무분장·매뉴얼 행 수는 그대로다(직무에 붙어 있다).
    expect(await counts()).toEqual(before);

    // 새 담당자가 로그인하면 인수 확인 안내와 함께 업무분장·매뉴얼이 보인다.
    await login(page, "logisticsStaff");
    await page.goto("/duties");
    await expect(page.getByTestId("pending-acknowledge")).toContainText(POSITION_NAME);
    await page.goto("/duties?tab=people");
    const mine = page.getByTestId("employee-duties-S3002");
    await expect(mine).toContainText(POSITION_NAME);
    await expect(mine).toContainText(DUTY_TITLE);
    await expect(mine.getByRole("link", { name: MANUAL_TITLE })).toBeVisible();
    // 전임자에게서는 빠졌다.
    await expect(page.getByTestId("employee-duties-S2002")).not.toContainText(POSITION_NAME);

    await mine.getByRole("link", { name: MANUAL_TITLE }).click();
    await expect(page.getByRole("heading", { name: MANUAL_TITLE })).toBeVisible();
    await expect(page.getByTestId("manual-content")).toContainText("[샘플] 매뉴얼 본문");
    await expect(page.getByRole("button", { name: "개정" })).toHaveCount(0);

    await page.goto(`/duties/${id}`);
    await expect(page.getByTestId("received-handover")).toContainText(NOTE);
    await page.getByRole("button", { name: "인수 확인" }).click();
    await expect(page.getByTestId("received-handover")).not.toContainText("인수 확인 전");
    await expect(page.getByRole("button", { name: "인수 확인" })).toHaveCount(0);
    await page.goto("/duties");
    await expect(page.getByTestId("pending-acknowledge")).toHaveCount(0);

    const rows = await e2eQuery<{ employee_no: string; started_on: string; ended_on: string | null; confirmed: boolean; note: string | null }>(
      `select e.employee_no, pa.started_on::text as started_on, pa.ended_on::text as ended_on,
              pa.handover_confirmed_at is not null as confirmed, pa.handover_note as note
         from position_assignment pa join employee e on e.id = pa.employee_id
        where pa.position_id = $1 order by pa.id`,
      [id],
    );
    expect(rows).toEqual([
      { employee_no: "S2002", started_on: rows[0].started_on, ended_on: "2026-12-01", confirmed: false, note: NOTE },
      { employee_no: "S3002", started_on: "2026-12-01", ended_on: null, confirmed: true, note: null },
    ]);
  } finally {
    await restore();
  }
});

test("매뉴얼을 개정하면 새 버전이 쌓이고 이전 버전을 열어 볼 수 있다", async ({ page }) => {
  const TITLE = "[샘플] E2E 매뉴얼";
  const cleanup = async () => {
    await e2eQuery("delete from audit_log where entity_table = 'manual' and entity_id in (select id::text from manual where title = $1)", [TITLE]);
    await e2eQuery("delete from manual_version where manual_id in (select id from manual where title = $1)", [TITLE]);
    await e2eQuery("delete from manual where title = $1", [TITLE]);
  };
  await cleanup();
  const id = await positionId();
  try {
    await login(page, "productionManager");
    await page.goto(`/duties/${id}`);
    await page.getByRole("button", { name: "매뉴얼 작성" }).click();
    const create = page.getByRole("dialog", { name: "매뉴얼 작성" });
    await create.getByLabel("제목").fill(TITLE);
    await create.getByRole("button", { name: "작성", exact: true }).click();
    await expect(create.getByText("매뉴얼 내용을 입력해 주세요.")).toBeVisible();
    await create.getByLabel("내용").fill("[샘플] 1판 본문");
    await create.getByRole("button", { name: "작성", exact: true }).click();
    await expect(page).toHaveURL(/\/duties\/manuals\/\d+$/);
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    await expect(page.getByTestId("manual-content")).toHaveText("[샘플] 1판 본문");

    await page.getByRole("button", { name: "개정" }).click();
    const revise = page.getByRole("dialog", { name: "매뉴얼 개정" });
    await revise.getByLabel("내용").fill("[샘플] 2판 본문");
    await revise.getByLabel("개정 사유").fill("[샘플] 절차 변경");
    await revise.getByRole("button", { name: "개정 저장" }).click();
    await expect(revise).toBeHidden();
    await expect(page.getByTestId("manual-content")).toHaveText("[샘플] 2판 본문");
    await expect(page.getByTestId("manual-versions").getByRole("listitem")).toHaveCount(2);

    // 이전 버전 열람: 1판 본문이 그대로 남아 있고, 이전 버전에서는 개정 버튼이 없다.
    await page.getByTestId("manual-versions").getByRole("link", { name: "1판" }).click();
    await expect(page).toHaveURL(/\?v=1$/);
    await expect(page.getByTestId("manual-old-version")).toBeVisible();
    await expect(page.getByTestId("manual-content")).toHaveText("[샘플] 1판 본문");
    await expect(page.getByRole("button", { name: "개정" })).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    // 직무 상세의 매뉴얼 목록에 2판으로 보인다.
    await page.goto(`/duties/${id}`);
    await expect(page.getByTestId("manual-card").getByRole("listitem").filter({ hasText: TITLE })).toContainText("2판");
  } finally {
    await cleanup();
  }
});

test("기준정보 직원 패널: 담당 직무와 퇴사 전 인수인계 안내가 보이고, 퇴사한 직원을 재직으로 되돌릴 수 있다", async ({ page }) => {
  const NO = "E2E-BACK-01";
  const cleanup = async () => {
    await e2eQuery("delete from audit_log where entity_table = 'employee' and entity_id in (select id::text from employee where employee_no = $1)", [NO]);
    await e2eQuery("delete from employee where employee_no = $1", [NO]);
  };
  await cleanup();
  const id = await positionId();
  try {
    await e2eQuery(
      `insert into employee (employee_no, name, status, resigned_on, department_id)
       values ($1, '[샘플] E2E 복귀 직원', 'resigned', '2026-11-30', (select id from department where code = 'D20'))`,
      [NO],
    );
    await login(page, "adminManager");
    await page.goto("/master?tab=employees");

    // 직무를 맡고 있는 직원: 담당 직무가 보이고, 퇴사 처리 위에 인수인계로 가는 안내가 나온다.
    await page.getByRole("button", { name: "[샘플] 생산 직원", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "직원 정보" });
    await expect(panel.getByTestId("employee-positions")).toContainText("[샘플] 생산 담당");
    const guide = panel.getByTestId("resign-open-positions");
    await expect(guide).toContainText("먼저 인수인계를 해 주세요");
    await expect(guide.getByRole("link", { name: /생산 담당/ })).toHaveAttribute("href", `/duties/${id}`);
    await expect(panel.getByRole("button", { name: "재직으로 되돌리기" })).toHaveCount(0);
    await panel.getByRole("button", { name: "닫기", exact: true }).click();

    // 퇴사한 직원: 재직으로 되돌린다.
    await page.getByRole("button", { name: "[샘플] E2E 복귀 직원", exact: true }).click();
    await expect(panel.getByRole("button", { name: "퇴사 처리" })).toHaveCount(0);
    await panel.getByRole("button", { name: "재직으로 되돌리기" }).click();
    await expect(panel).toBeHidden();
    await expect(page.getByRole("row", { name: new RegExp(NO) })).toContainText("재직");
    const rows = await e2eQuery<{ status: string; resigned_on: string | null }>("select status, resigned_on::text as resigned_on from employee where employee_no = $1", [NO]);
    expect(rows).toEqual([{ status: "active", resigned_on: null }]);
    const audits = await e2eQuery<{ action: string }>(
      "select action from audit_log where entity_table = 'employee' and entity_id = (select id::text from employee where employee_no = $1)",
      [NO],
    );
    expect(audits.map((a) => a.action)).toEqual(["reinstate"]);
  } finally {
    await cleanup();
  }
});
