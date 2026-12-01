import { expect, test, type Locator, type Page } from "@playwright/test";
import { e2eQuery, login } from "./helpers";

/**
 * 기준정보의 부서·거래처·창고·직원 탭: 등록 → 목록 표시 → 수정이 브라우저에서 끝까지 되는지 확인한다
 * (품목 탭은 master.desktop.spec.ts). 각 스펙은 자기 코드(E2E-…)의 행만 만들고 finally 에서 지운다.
 */
async function auditActions(table: string, id: number): Promise<string[]> {
  const rows = await e2eQuery<{ action: string }>(
    "select action from audit_log where entity_table = $1 and entity_id = $2 order by id",
    [table, String(id)],
  );
  return rows.map((r) => r.action);
}

async function openTab(page: Page, tab: string): Promise<void> {
  await page.goto(`/master?tab=${tab}`);
  await expect(page).toHaveURL(new RegExp(`/master\\?tab=${tab}$`));
}

function save(panel: Locator): Promise<void> {
  return panel.getByRole("button", { name: "저장", exact: true }).click();
}

test("기준정보: 부서를 등록하고 수정하고 사용 중지한다", async ({ page }) => {
  const CODE = "E2E-D1";
  await e2eQuery("delete from department where code = $1", [CODE]);
  try {
    await login(page, "adminManager");
    await openTab(page, "departments");

    await page.getByRole("button", { name: "부서 등록" }).click();
    const create = page.getByRole("dialog", { name: "부서 등록" });
    await create.getByLabel("부서 코드").fill(CODE.toLowerCase());
    await create.getByLabel("부서명").fill("[샘플] E2E 품질팀");
    await create.getByLabel("부서 기능").selectOption("logistics");
    await create.getByLabel("정렬 순서").fill("95");
    await save(create);
    await expect(create).toBeHidden();

    const row = page.getByRole("row", { name: new RegExp(CODE) });
    await expect(row).toContainText("[샘플] E2E 품질팀");
    await expect(row).toContainText("물류");

    await page.getByRole("button", { name: "[샘플] E2E 품질팀" }).click();
    const edit = page.getByRole("dialog", { name: "부서 정보" });
    await expect(edit.getByLabel("부서 코드")).toHaveValue(CODE);
    await edit.getByLabel("부서명").fill("[샘플] E2E 품질관리팀");
    await edit.getByLabel("부서 기능").selectOption("production");
    await save(edit);
    await expect(edit).toBeHidden();
    await expect(row).toContainText("[샘플] E2E 품질관리팀");
    await expect(row).toContainText("생산");

    const [saved] = await e2eQuery<{ id: number; name: string; function: string; sort_order: number; is_active: boolean }>(
      "select id, name, function, sort_order, is_active from department where code = $1",
      [CODE],
    );
    expect(saved).toMatchObject({ name: "[샘플] E2E 품질관리팀", function: "production", sort_order: 95, is_active: true });

    await page.getByRole("button", { name: "[샘플] E2E 품질관리팀" }).click();
    await page.getByRole("dialog", { name: "부서 정보" }).getByRole("button", { name: "사용 중지" }).click();
    await expect(row).toContainText("사용 안 함");
    expect(await auditActions("department", saved.id)).toEqual(["create", "update", "status"]);
  } finally {
    await e2eQuery("delete from department where code = $1", [CODE]);
  }
});

test("기준정보: 거래처를 등록하고 수정한다", async ({ page }) => {
  const CODE = "E2E-C1";
  await e2eQuery("delete from partner where code = $1", [CODE]);
  try {
    await login(page, "adminManager");
    await openTab(page, "partners");

    await page.getByRole("button", { name: "거래처 등록" }).click();
    const create = page.getByRole("dialog", { name: "거래처 등록" });
    await create.getByLabel("거래처 코드").fill(CODE);
    await create.getByLabel("거래처명").fill("[샘플] E2E 거래처");
    await create.getByLabel("국내·해외").selectOption("overseas");
    await create.getByLabel("통화").fill("usd");
    await create.getByLabel("매입처").check();
    await create.getByLabel("국가").fill("[샘플] 국가");
    await create.getByLabel("이메일").fill("not-an-email");
    await save(create);
    // 형식이 틀린 칸 아래에 오류가 나오고 입력값은 남는다.
    await expect(create.getByText("이메일 형식이 맞지 않습니다.")).toBeVisible();
    await expect(create.getByLabel("거래처명")).toHaveValue("[샘플] E2E 거래처");
    await create.getByLabel("이메일").fill("sample@example.com");
    await save(create);
    await expect(create).toBeHidden();

    const row = page.getByRole("row", { name: new RegExp(CODE) });
    await expect(row).toContainText("[샘플] E2E 거래처");
    await expect(row).toContainText("해외");

    await page.getByRole("button", { name: "[샘플] E2E 거래처" }).click();
    const edit = page.getByRole("dialog", { name: "거래처 정보" });
    await edit.getByLabel("거래처명").fill("[샘플] E2E 거래처 수정");
    await edit.getByLabel("담당자").fill("[샘플] 담당자");
    await edit.getByLabel("매출처").uncheck();
    await save(edit);
    await expect(edit).toBeHidden();
    await expect(row).toContainText("[샘플] E2E 거래처 수정");

    const [saved] = await e2eQuery<Record<string, unknown> & { id: number }>(
      "select id, name, region, currency, is_customer, is_supplier, country, contact_name, email from partner where code = $1",
      [CODE],
    );
    expect(saved).toMatchObject({
      name: "[샘플] E2E 거래처 수정",
      region: "overseas",
      currency: "USD",
      is_customer: false,
      is_supplier: true,
      country: "[샘플] 국가",
      contact_name: "[샘플] 담당자",
      email: "sample@example.com",
    });
    expect(await auditActions("partner", saved.id)).toEqual(["create", "update"]);
  } finally {
    await e2eQuery("delete from partner where code = $1", [CODE]);
  }
});

test("기준정보: 창고를 등록하고 수정한다", async ({ page }) => {
  const CODE = "E2E-WH1";
  await e2eQuery("delete from warehouse where code = $1", [CODE]);
  try {
    await login(page, "adminManager");
    await openTab(page, "warehouses");

    await page.getByRole("button", { name: "창고 등록" }).click();
    const create = page.getByRole("dialog", { name: "창고 등록" });
    await create.getByLabel("창고 코드").fill(CODE);
    await create.getByLabel("창고명").fill("[샘플] E2E 창고");
    await create.getByLabel("보관 조건").selectOption("chilled");
    await save(create);
    await expect(create).toBeHidden();

    const row = page.getByRole("row", { name: new RegExp(CODE) });
    await expect(row).toContainText("[샘플] E2E 창고");
    await expect(row).toContainText("냉장");

    await page.getByRole("button", { name: "[샘플] E2E 창고" }).click();
    const edit = page.getByRole("dialog", { name: "창고 정보" });
    await edit.getByLabel("창고명").fill("[샘플] E2E 냉동 창고");
    await edit.getByLabel("보관 조건").selectOption("frozen");
    await save(edit);
    await expect(edit).toBeHidden();
    await expect(row).toContainText("[샘플] E2E 냉동 창고");
    await expect(row).toContainText("냉동");

    const [saved] = await e2eQuery<{ id: number; name: string; storage_condition: string }>(
      "select id, name, storage_condition from warehouse where code = $1",
      [CODE],
    );
    expect(saved).toMatchObject({ name: "[샘플] E2E 냉동 창고", storage_condition: "frozen" });
    expect(await auditActions("warehouse", saved.id)).toEqual(["create", "update"]);
  } finally {
    await e2eQuery("delete from warehouse where code = $1", [CODE]);
  }
});

test("기준정보: 직원을 등록하고 수정하고, 계정이 없는 직원은 퇴사 처리한다", async ({ page }) => {
  const NO = "E2E-EMP1";
  await e2eQuery("delete from employee where employee_no = $1", [NO]);
  try {
    await login(page, "adminManager");
    await openTab(page, "employees");

    await page.getByRole("button", { name: "직원 등록" }).click();
    const create = page.getByRole("dialog", { name: "직원 등록" });
    await create.getByLabel("사번").fill(NO);
    await create.getByLabel("이름").fill("[샘플] E2E 직원");
    await create.getByLabel("부서", { exact: true }).selectOption({ label: "[샘플] 생산팀" });
    await create.getByLabel("직급").fill("사원");
    await create.getByLabel("입사일").fill("2026-11-02");
    await create.getByLabel("현장 작업자").check();
    await save(create);
    await expect(create).toBeHidden();

    const row = page.getByRole("row", { name: new RegExp(NO) });
    await expect(row).toContainText("[샘플] E2E 직원");
    await expect(row).toContainText("[샘플] 생산팀");
    await expect(row).toContainText("재직");
    await expect(row).toContainText("현장");

    await page.getByRole("button", { name: "[샘플] E2E 직원" }).click();
    const edit = page.getByRole("dialog", { name: "직원 정보" });
    await edit.getByLabel("직급").fill("주임");
    await edit.getByLabel("부서", { exact: true }).selectOption({ label: "[샘플] 물류팀" });
    await edit.getByLabel("재직 상태").selectOption("on_leave");
    await save(edit);
    await expect(edit).toBeHidden();
    await expect(row).toContainText("[샘플] 물류팀");
    await expect(row).toContainText("주임");
    await expect(row).toContainText("휴직");

    // 계정이 없는 직원은 관리 부서장 권한(master.edit)으로 퇴사 처리된다. 오늘(시계 2026-12-01)이 기본 퇴사일이다.
    await page.getByRole("button", { name: "[샘플] E2E 직원" }).click();
    const resign = page.getByRole("dialog", { name: "직원 정보" });
    await expect(resign.getByLabel("퇴사일")).toHaveValue("2026-12-01");
    await resign.getByRole("button", { name: "퇴사 처리" }).click();
    await expect(resign).toBeHidden();
    await expect(row).toContainText("퇴사");

    const [saved] = await e2eQuery<Record<string, unknown> & { id: number }>(
      `select e.id, e.job_title, e.status, e.hired_on::text as hired_on, e.resigned_on::text as resigned_on, e.is_field_worker, d.name as department
         from employee e left join department d on d.id = e.department_id where e.employee_no = $1`,
      [NO],
    );
    expect(saved).toMatchObject({
      job_title: "주임",
      status: "resigned",
      hired_on: "2026-11-02",
      resigned_on: "2026-12-01",
      is_field_worker: true,
      department: "[샘플] 물류팀",
    });
    expect(await auditActions("employee", saved.id)).toEqual(["create", "update", "resign"]);
  } finally {
    await e2eQuery("delete from employee where employee_no = $1", [NO]);
  }
});

test("기준정보: 화면을 연 뒤 권한을 잃으면 저장이 거부되고, 계정 관리 권한이 없으면 계정 있는 직원의 퇴사 버튼이 없다", async ({ page }) => {
  const CODE = "E2E-WH2";
  const restore = () => e2eQuery("update app_user set is_admin = true, role = 'manager' where login_id = 'S4001'");
  await e2eQuery("delete from warehouse where code = $1", [CODE]);
  try {
    await login(page, "adminManager");
    await openTab(page, "warehouses");
    await page.getByRole("button", { name: "창고 등록" }).click();
    const panel = page.getByRole("dialog", { name: "창고 등록" });
    await panel.getByLabel("창고 코드").fill(CODE);
    await panel.getByLabel("창고명").fill("[샘플] E2E 거부될 창고");

    // 폼을 연 채로 권한이 사라진다(시스템 관리자 해제 + 직원으로 변경). 버튼은 아직 화면에 있다.
    await e2eQuery("update app_user set is_admin = false, role = 'staff' where login_id = 'S4001'");
    await save(panel);
    await expect(panel.getByTestId("form-message")).toHaveText("이 작업을 할 권한이 없습니다.");
    expect(await e2eQuery("select 1 from warehouse where code = $1", [CODE])).toHaveLength(0);

    // 시스템 관리자가 아닌 관리 부서장: 기준정보는 고칠 수 있지만 계정이 있는 직원(대표 포함)은 퇴사 처리하지 못한다.
    await e2eQuery("update app_user set is_admin = false, role = 'manager' where login_id = 'S4001'");
    await openTab(page, "employees");
    await page.getByRole("button", { name: "[샘플] 대표", exact: true }).click();
    const ceoPanel = page.getByRole("dialog", { name: "직원 정보" });
    await expect(ceoPanel.getByRole("button", { name: "저장", exact: true })).toBeVisible();
    await expect(ceoPanel.getByTestId("resign-needs-user-manage")).toBeVisible();
    await expect(ceoPanel.getByRole("button", { name: "퇴사 처리" })).toHaveCount(0);
    await ceoPanel.getByRole("button", { name: "닫기", exact: true }).click();

    // 계정이 없는 현장 작업자에게는 퇴사 처리 버튼이 있다.
    await page.getByRole("button", { name: "[샘플] 현장 작업자 1", exact: true }).click();
    const workerPanel = page.getByRole("dialog", { name: "직원 정보" });
    await expect(workerPanel.getByRole("button", { name: "퇴사 처리" })).toBeVisible();
    await expect(workerPanel.getByTestId("resign-needs-user-manage")).toHaveCount(0);
  } finally {
    await restore();
    await e2eQuery("delete from warehouse where code = $1", [CODE]);
  }
});
