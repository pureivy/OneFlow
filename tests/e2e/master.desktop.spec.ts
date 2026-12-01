import { expect, test } from "@playwright/test";
import { e2eQuery, expectNoHorizontalOverflow, login, logout } from "./helpers";

const CODE = "E2E-ITEM-01";
const NAME = "[샘플] E2E 등록 품목";

test("기준정보: 품목을 등록하면 목록에 표시되고, 수정 권한이 없으면 등록·저장 버튼이 없다", async ({ page }) => {
  await e2eQuery("delete from item where code = $1", [CODE]);
  try {
    // 관리 부서장(시스템 관리자)이 등록한다.
    await login(page, "adminManager");
    await page.goto("/master?tab=items");
    await expectNoHorizontalOverflow(page);
    await expect(page.getByRole("row", { name: new RegExp(CODE) })).toHaveCount(0);

    await page.getByRole("button", { name: "품목 등록" }).click();
    const panel = page.getByRole("dialog", { name: "품목 등록" });
    await expect(panel).toBeVisible();

    // 이미 있는 코드로 저장하면 한국어 오류가 나오고 입력값은 그대로 남는다.
    await panel.getByLabel("품목 코드").fill("fg-001");
    await panel.getByLabel("품목명").fill(NAME);
    await panel.getByLabel("품목 유형").selectOption("finished");
    await panel.getByLabel("단위").fill("박스");
    await panel.getByLabel("보관 조건").selectOption("frozen");
    await panel.getByLabel("안전재고").fill("25.5");
    await panel.getByLabel("소비기한 기준일수").fill("270");
    await panel.getByLabel("바코드").fill("990000000001\n990000000002");
    await panel.getByLabel("회사소개서에 노출").check();
    await panel.getByLabel("소개서 문구").fill("[샘플] E2E 소개 문구");
    await panel.getByRole("button", { name: "저장" }).click();
    await expect(panel.getByTestId("form-message")).toHaveText("품목 코드 FG-001는 이미 쓰고 있습니다.");
    await expect(panel.getByLabel("품목명")).toHaveValue(NAME);
    await expect(panel.getByLabel("바코드")).toHaveValue("990000000001\n990000000002");

    // 바코드에 글자가 섞이면 그 칸 아래에 오류가 나온다.
    await panel.getByLabel("품목 코드").fill(CODE.toLowerCase());
    await panel.getByLabel("바코드").fill("99-0001");
    await panel.getByRole("button", { name: "저장" }).click();
    await expect(panel.getByText("바코드는 숫자만 30자리까지 입력할 수 있습니다.")).toBeVisible();

    await panel.getByLabel("바코드").fill("990000000001\n990000000002");
    await panel.getByRole("button", { name: "저장" }).click();
    await expect(panel).toBeHidden();

    // 목록을 떠나지 않고 새 행이 보인다.
    await expect(page).toHaveURL(/\/master\?tab=items$/);
    const row = page.getByRole("row", { name: new RegExp(CODE) });
    await expect(row).toBeVisible();
    await expect(row).toContainText(NAME);
    await expect(row).toContainText("완제품");
    await expect(row).toContainText("냉동");
    await expect(row).toContainText("25.5 박스");
    await expect(row).toContainText("270");
    await expect(row).toContainText("990000000001 외 1");
    await expect(row).toContainText("노출");
    await expect(row).toContainText("사용");

    // DB 에 품목·바코드·감사 로그가 남았다.
    const items = await e2eQuery<{ id: number; safety_stock: string; shelf_life_days: number; show_in_brochure: boolean; brochure_text: string }>(
      "select id, safety_stock, shelf_life_days, show_in_brochure, brochure_text from item where code = $1",
      [CODE],
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ safety_stock: "25.500", shelf_life_days: 270, show_in_brochure: true, brochure_text: "[샘플] E2E 소개 문구" });
    const barcodes = await e2eQuery<{ barcode: string }>("select barcode from item_barcode where item_id = $1 order by barcode", [items[0].id]);
    expect(barcodes.map((b) => b.barcode)).toEqual(["990000000001", "990000000002"]);
    const audits = await e2eQuery<{ action: string; login_id: string }>(
      `select a.action, u.login_id from audit_log a join app_user u on u.id = a.user_id
       where a.entity_table = 'item' and a.entity_id = $1 order by a.id`,
      [String(items[0].id)],
    );
    expect(audits).toEqual([{ action: "create", login_id: "S4001" }]);

    // 바코드로 검색하면 그 품목만 나온다.
    await page.getByRole("textbox", { name: "검색어" }).fill("990000000002");
    await page.getByRole("button", { name: "검색" }).click();
    await expect(page).toHaveURL(/q=990000000002/);
    await expect(page.getByTestId("master-count")).toHaveText("1건");
    await expect(page.getByRole("row", { name: new RegExp(CODE) })).toBeVisible();
    await expect(page.getByRole("cell", { name: "[샘플] 제품 1" })).toHaveCount(0);

    // 영업 직원은 조회만 한다: 등록 버튼이 없고, 패널에는 저장 버튼이 없다.
    await logout(page);
    await login(page, "salesStaff");
    await page.goto(`/master?tab=items&q=${CODE}`);
    await expect(page.getByRole("row", { name: new RegExp(CODE) })).toBeVisible();
    await expect(page.getByRole("button", { name: "품목 등록" })).toHaveCount(0);
    await page.getByRole("button", { name: NAME }).click();
    const viewPanel = page.getByRole("dialog", { name: "품목 정보" });
    await expect(viewPanel.getByLabel("품목명")).toHaveValue(NAME);
    await expect(viewPanel.getByLabel("품목명")).toBeDisabled();
    await expect(viewPanel.getByRole("button", { name: "저장" })).toHaveCount(0);
    await expect(viewPanel.getByRole("button", { name: "사용 중지" })).toHaveCount(0);
  } finally {
    await e2eQuery("delete from item where code = $1", [CODE]);
  }
});
