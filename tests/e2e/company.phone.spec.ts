import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login } from "./helpers";

const TABS = ["profile", "history", "certifications", "ip", "exhibitions", "exports", "products", "partners", "brochure"] as const;

/** 390 폭: /company 의 모든 탭과 등록 패널이 화면 폭을 넘지 않는다. */
test("회사정보: 폰 폭에서 탭 9개와 패널이 넘치지 않고, 소개서는 새 탭 링크로 연다", async ({ page }) => {
  await login(page, "adminManager");
  for (const tab of TABS) {
    await page.goto(`/company?tab=${tab}`);
    await expect(page.getByRole("heading", { name: "회사정보" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "탭" }).locator('[aria-current="page"]')).toHaveCount(1);
    await expectNoHorizontalOverflow(page);
  }

  // 소개서 탭: 폰에서는 화면 안 미리보기를 숨기고 새 탭 링크를 쓴다.
  await expect(page.getByTestId("brochure-frame")).toBeHidden();
  const open = page.getByTestId("brochure-open");
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute("target", "_blank");
  await expect(page.getByTestId("brochure-download")).toBeVisible();
  const pdf = await page.request.get((await open.getAttribute("href"))!);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");

  // 등록 패널(전체 화면)도 넘치지 않는다.
  await page.goto("/company?tab=certifications");
  await page.getByRole("button", { name: "인증 등록" }).click();
  await expect(page.getByRole("dialog", { name: "인증 등록" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button", { name: "닫기", exact: true }).click();

  await page.goto("/company?tab=exports");
  await page.getByRole("button", { name: "수출 실적 등록" }).click();
  await expect(page.getByRole("dialog", { name: "수출 실적 등록" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
