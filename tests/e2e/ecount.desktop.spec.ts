import { expect, test } from "@playwright/test";
import { E2E_START_NOW, e2eQuery, expectNoHorizontalOverflow, login, logout, setTestNow } from "./helpers";

/**
 * 이카운트 올리기 자료(보고 > 이카운트 올리기, 1440 + 390 넘침 확인).
 * 다른 스펙이 쓰지 않는 기간(2031-03)에 [E2E] 매입 3건을 SQL 로 넣어 그 줄만 단언하고, 끝에 매입·입고·설정을 지운다
 * (LOT·원장을 만들지 않으므로 재고 숫자는 건드리지 않는다).
 */
const RECEIPT_1 = "E2E-EC-0001";
const RECEIPT_2 = "E2E-EC-0002";
const PAGE_URL = "/reports?tab=ecount&kind=purchases&from=2031-03-01&to=2031-03-31";

async function cleanup(): Promise<void> {
  await e2eQuery("delete from purchase_invoice where purchase_receipt_id in (select id from purchase_receipt where receipt_no like 'E2E-EC-%')");
  await e2eQuery("delete from purchase_receipt where receipt_no like 'E2E-EC-%'");
  await e2eQuery("delete from app_setting where key like 'ecount_%'");
}

async function insertPurchase(receiptNo: string, itemCode: string, qty: string, unitPrice: string, day: string, supply: string, vat: string): Promise<void> {
  const [receipt] = await e2eQuery<{ id: number; partner_id: number }>(
    `insert into purchase_receipt (receipt_no, partner_id, item_id, warehouse_id, qty, unit_price, received_on, note)
     select $1, p.id, i.id, w.id, $3::numeric, $4::numeric, $5::date, '[E2E] 이카운트'
       from partner p, item i, warehouse w where p.code = 'V001' and i.code = $2 and w.code = 'WH-C'
     returning id, partner_id`,
    [receiptNo, itemCode, qty, unitPrice, day],
  );
  await e2eQuery("insert into purchase_invoice (purchase_receipt_id, partner_id, invoiced_on, supply_amount, vat_amount, total_amount) values ($1, $2, $3::date, $4::numeric, $5::numeric, $4::numeric + $5::numeric)", [receipt.id, receipt.partner_id, day, supply, vat]);
}

test("이카운트 올리기: 머리글을 붙여넣어 서식을 맞추고 저장한 뒤 자료를 만들어 복사한다. 영업은 보기만, 생산은 들어오지 못한다", async ({ page }) => {
  await setTestNow(E2E_START_NOW);
  await cleanup();
  try {
    await insertPurchase(RECEIPT_1, "RM-001", "10", "4000", "2031-03-05", "40000", "4000");
    await insertPurchase(RECEIPT_1, "PK-001", "5.125", "500", "2031-03-05", "2563", "256");
    await insertPurchase(RECEIPT_2, "SM-001", "3", "1000", "2031-03-09", "3000", "300");

    await login(page, "adminManager");
    await page.goto("/reports");
    await page.getByRole("link", { name: "이카운트 올리기" }).click();
    await expect(page).toHaveURL(/tab=ecount/);
    await expect(page.getByTestId("ecount-guide")).toContainText("[웹자료올리기]");
    await expect(page.getByTestId("ecount-panel")).toContainText("처음에는 1~2건만 올려 전표가 맞게 들어가는지 확인하세요.");
    await expect(page.getByTestId("ecount-panel")).toContainText("같은 기간을 두 번 올리면 이카운트에 중복 전표가 생깁니다(OneFlow 는 올렸는지 알지 못합니다).");

    // 저장한 서식이 없으면 기본 구성(추정)으로 만든다: 17열
    await page.goto(PAGE_URL);
    await expect(page.getByTestId("ecount-default-notice")).toHaveText(/기본 구성은 추정입니다\. 귀사 서식의 머리글을 붙여넣어 맞춘 뒤 쓰세요\./);
    await expect(page.getByTestId("ecount-column")).toHaveCount(17);
    await expect(page.getByTestId("ecount-text")).toHaveValue(
      [
        `20310305\t1\tV001\t[샘플] 공급처 C\t\t\t\t\tRM-001\t[샘플] 원재료 A\t\t10\t4000\t\t40000\t4000\t${RECEIPT_1}`,
        `20310305\t1\tV001\t[샘플] 공급처 C\t\t\t\t\tPK-001\t[샘플] 포장재 박스\t\t5.125\t500\t\t2563\t256\t${RECEIPT_1}`,
        `20310309\t2\tV001\t[샘플] 공급처 C\t\t\t\t\tSM-001\t[샘플] 부재료 B\t\t3\t1000\t\t3000\t300\t${RECEIPT_2}`,
      ].join("\n"),
    );

    // 기본(추정) 구성으로 만든 글이라는 경고가 글상자 바로 위에도 있고, 공통 설정이 비어 거래유형·창고 칸이 비었다고 알린다
    await expect(page.getByTestId("ecount-default-warning")).toContainText("기본(추정) 열 구성 17열로 만든 것입니다");
    await expect(page.getByTestId("ecount-notices")).toContainText("거래유형 칸이 3줄 비어 있습니다");
    await expect(page.getByTestId("ecount-notices")).toContainText("창고 칸이 3줄 비어 있습니다");
    // 기본 구성의 "창고"는 뜻이 모호한 머리글이라 "확인 필요"다
    await expect(page.getByTestId("ecount-column").nth(4)).toContainText("확인 필요");

    // 뜻이 모호한 머리글(거래처)은 값을 제안만 한다: 확인 전에는 저장되지 않는다
    await page.getByTestId("ecount-headers").fill("일자\t거래처\t수량");
    await page.getByTestId("ecount-read-headers").click();
    await expect(page.getByTestId("ecount-read-result")).toContainText("1개는 뜻이 모호해 값을 제안만 했습니다");
    await expect(page.getByTestId("ecount-column").nth(1)).toContainText("확인 필요");
    await expect(page.getByLabel("2열 거래처 에 넣을 값")).toHaveValue("partnerName");
    await expect(page.getByTestId("ecount-unconfirmed")).toContainText('2열 "거래처" → 거래처명');
    await page.getByTestId("ecount-save-columns").click();
    await expect(page.getByTestId("form-message")).toContainText('뜻이 모호한 머리글의 값을 확인해 주세요: 2열 "거래처"');
    expect(await e2eQuery("select 1 from app_setting where key = 'ecount_columns_purchases'")).toHaveLength(0);
    await page.getByRole("button", { name: "2열 거래처 확인" }).click();
    await expect(page.getByTestId("ecount-column").nth(1)).toContainText("확인함");
    await expect(page.getByTestId("ecount-unconfirmed")).toHaveCount(0);
    // 다른 값을 직접 골라도 확인이 필요 없다
    await page.getByLabel("2열 거래처 에 넣을 값").selectOption("partnerCode");
    await expect(page.getByTestId("ecount-column").nth(1)).toContainText("직접 고름");
    await expect(page.getByTestId("ecount-unconfirmed")).toHaveCount(0);

    // ① 머리글 줄을 붙여넣는다 → 짝 표시(짝 없는 머리글은 "비워 둠")
    await page.getByTestId("ecount-headers").fill(" 일자\t순번\t거래처코드\t업체전화번호\t입고창고\t거래유형\t품목코드\t수량\t단가\t공급가액\t부가세\t적요\t\n20310101\t1\tX\n");
    await page.getByTestId("ecount-read-headers").click();
    await expect(page.getByTestId("ecount-read-result")).toContainText("머리글 12개를 읽었습니다. 1개는 짝을 찾지 못해 비워 둡니다");
    await expect(page.getByTestId("ecount-read-result")).toContainText("나머지 1줄은 버렸습니다");
    const columns = page.getByTestId("ecount-column");
    await expect(columns).toHaveCount(12);
    await expect(columns.nth(0)).toContainText("일자");
    await expect(columns.nth(0)).toContainText("자동");
    await expect(columns.nth(3)).toContainText("업체전화번호");
    await expect(columns.nth(3)).toContainText("비워 둠");
    await expect(page.getByLabel("5열 입고창고 에 넣을 값")).toHaveValue("warehouse");
    await expect(page.getByTestId("ecount-blank-count")).toContainText("12열 중 1열을 비워 둡니다");
    // 짝 없는 열에 고정값을 직접 넣는다
    await page.getByLabel("4열 업체전화번호 에 넣을 값").selectOption("fixed");
    await page.getByLabel("4열 고정값").fill("X1");
    await expect(page.getByTestId("ecount-blank-count")).toContainText("12열 중 0열을 비워 둡니다");
    // 저장 전에는 자료가 그대로(기본 구성)다
    await expect(page.getByTestId("ecount-default-notice")).toBeVisible();
    await page.getByTestId("ecount-save-columns").click();
    await expect(page.getByTestId("ecount-saved-notice")).toHaveText("저장된 구매 서식 12열을 쓰고 있습니다.");
    await expect(page.getByTestId("ecount-default-notice")).toHaveCount(0);
    expect((await e2eQuery<{ value: { header: string; source: string }[] }>("select value from app_setting where key = 'ecount_columns_purchases'"))[0].value.map((c) => c.source)).toEqual(["date", "seq", "partnerCode", "fixed", "warehouse", "vatType", "itemCode", "qty", "unitPrice", "supplyKrw", "vat", "note"]);

    // ② 공통 설정: 창고코드·거래유형 코드
    await page.getByLabel("이카운트 창고코드(기본)").fill("100");
    // 거래유형 코드는 판매·구매가 따로다: 구매 줄에는 구매용 코드(11)만 들어간다
    await page.getByLabel("판매 거래유형 코드(과세)").fill("91");
    await page.getByLabel("구매 거래유형 코드(과세)").fill("11");
    await page.getByTestId("ecount-save-common").click();
    await expect(page.getByTestId("ecount-preview").locator("tbody tr").first()).toContainText("100");

    // ③ 자료 만들기 → 글상자(머리글 없음, 탭 구분, 저장한 열 순서)
    await page.getByTestId("ecount-make").click();
    await expect(page).toHaveURL(/kind=purchases&from=2031-03-01&to=2031-03-31/);
    await expect(page.getByTestId("ecount-result-title")).toHaveText("구매 · 2031-03-01 ~ 2031-03-31");
    await expect(page.getByTestId("ecount-text")).toHaveValue(
      [
        `20310305\t1\tV001\tX1\t100\t11\tRM-001\t10\t4000\t40000\t4000\t${RECEIPT_1}`,
        `20310305\t1\tV001\tX1\t100\t11\tPK-001\t5.125\t500\t2563\t256\t${RECEIPT_1}`,
        `20310309\t2\tV001\tX1\t100\t11\tSM-001\t3\t1000\t3000\t300\t${RECEIPT_2}`,
      ].join("\n"),
    );
    await expect(page.getByTestId("ecount-line-count")).toHaveText("3줄");
    await expect(page.getByTestId("ecount-voucher-count")).toHaveText("2건");
    await expect(page.getByTestId("ecount-supply")).toHaveText("45,563원");
    await expect(page.getByTestId("ecount-vat")).toHaveText("4,556원");
    await expect(page.getByTestId("ecount-source-check")).toContainText("45,563원입니다. 공급가액 합과 같습니다.");
    await expect(page.getByTestId("ecount-warnings")).toContainText("2번째 줄: 수량 5.125 이 소수 2자리를 넘습니다");
    // 저장한 서식 + 채운 코드: 기본 구성 경고와 빈 칸 알림이 없다
    await expect(page.getByTestId("ecount-default-warning")).toHaveCount(0);
    await expect(page.getByTestId("ecount-notices")).toHaveCount(0);
    await expect(page.getByTestId("ecount-preview").locator("thead th")).toHaveText(["일자", "순번", "거래처코드", "업체전화번호", "입고창고", "거래유형", "품목코드", "수량", "단가", "공급가액", "부가세", "적요"]);

    // 전체 선택·복사: 글상자 전체가 선택되고(클립보드가 막혀 있으면 Ctrl+C 안내) 안내가 나온다
    await page.getByTestId("ecount-copy").click();
    await expect(page.getByTestId("ecount-copy-message")).toHaveText(/3줄을 복사했습니다|전체를 선택했습니다\. Ctrl\+C 로 복사하세요\./);
    expect(await page.getByTestId("ecount-text").evaluate((el: HTMLTextAreaElement) => el.selectionStart === 0 && el.selectionEnd === el.value.length && el.readOnly)).toBe(true);

    // 머리글 포함 내려받기(CSV): 머리글 1줄 + 같은 줄
    const href = await page.getByTestId("ecount-download").getAttribute("href");
    expect(href).toBe("/api/export/ecount/purchases?from=2031-03-01&to=2031-03-31");
    const res = await page.request.get(href!);
    expect(res.status()).toBe(200);
    expect(res.headers()["content-disposition"]).toContain('attachment; filename="oneflow-ecount-purchases-20310301-20310331.csv"');
    const lines = (await res.body()).toString("utf8").slice(1).split("\r\n");
    expect(lines[0]).toBe("일자,순번,거래처코드,업체전화번호,입고창고,거래유형,품목코드,수량,단가,공급가액,부가세,적요");
    expect(lines[1]).toBe(`20310305,1,V001,X1,100,11,RM-001,10,4000,40000,4000,${RECEIPT_1}`);
    expect((await page.request.get("/api/export/ecount/returns")).status()).toBe(404);
    await expectNoHorizontalOverflow(page);

    // 판매 서식은 따로다(아직 기본 구성). 이 기간에는 매출이 없다
    await page.getByTestId("ecount-kind-sales").click();
    await expect(page).toHaveURL(/kind=sales/);
    await expect(page.getByTestId("ecount-default-notice")).toBeVisible();
    await expect(page.getByTestId("ecount-empty")).toHaveText("이 기간에 올릴 판매 자료가 없습니다.");

    // 390 폭에서도 넘치지 않는다
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(PAGE_URL);
    await expect(page.getByTestId("ecount-text")).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    // 영업 부서장: 자료는 만들지만 서식·공통 설정은 저장하지 못한다
    await logout(page);
    await login(page, "salesManager");
    await page.goto(PAGE_URL);
    await expect(page.getByTestId("ecount-text")).toHaveValue(new RegExp(`^20310305\\t1\\tV001\\tX1\\t100\\t11\\tRM-001`));
    await expect(page.getByTestId("ecount-column")).toHaveCount(12);
    for (const id of ["ecount-headers", "ecount-read-headers", "ecount-save-columns", "ecount-reset-columns", "ecount-save-common"]) await expect(page.getByTestId(id)).toHaveCount(0);
    await expect(page.getByLabel("이카운트 창고코드(기본)")).toBeDisabled();
    expect((await page.request.get(href!)).status()).toBe(200);

    // 생산 부서장: 화면도 내려받기도 막힌다
    await logout(page);
    await login(page, "productionManager");
    await page.goto(PAGE_URL);
    await expect(page.getByTestId("forbidden")).toBeVisible();
    await expect(page.getByTestId("ecount-panel")).toHaveCount(0);
    expect((await page.request.get(href!)).status()).toBe(403);

    // 관리 부서장이 기본 구성으로 되돌린다
    await logout(page);
    await login(page, "adminManager");
    await page.goto(PAGE_URL);
    await page.getByTestId("ecount-reset-columns").click();
    await expect(page.getByTestId("ecount-default-notice")).toBeVisible();
    await expect(page.getByTestId("ecount-column")).toHaveCount(17);
  } finally {
    await cleanup();
  }
});
