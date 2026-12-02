import { expect, test } from "@playwright/test";
import { e2eQuery, expectFloorTargets, expectNoHorizontalOverflow, FLOOR_WORKERS, loginFloorWorker, resetWorkerPinState, setTestNow } from "./helpers";
import { cleanupHr, insertHrSettings, insertWorkTerm } from "./hr-helpers";

/**
 * M13 패드 출퇴근(1024, 1280×853): PIN 으로 확인된 작업자가 현장 홈에서 출근·퇴근을 누른다.
 * 근무 형태가 없는 작업자에게는 버튼이 없다. 누른 뒤 "이름 · 시각 · 출근"을 크게 보여 준다.
 */
test("패드: 근무 형태가 있는 작업자만 출근·퇴근 버튼이 보이고, 누르면 이름·시각이 확인된다", async ({ page }) => {
  await cleanupHr();
  try {
    await loginFloorWorker(page);
    await expect(page.getByRole("heading", { name: "현장 홈" })).toBeVisible();
    await expect(page.getByTestId("floor-punch")).toHaveCount(0);

    await insertHrSettings();
    await insertWorkTerm("S2011");
    await page.reload();
    await expect(page.getByTestId("floor-punch")).toBeVisible();
    await expect(page.getByTestId("floor-punch-status")).toHaveText("오늘 출근 기록이 없습니다.");
    await expect(page.getByTestId("floor-punch-out")).toBeDisabled();
    await expectFloorTargets(page);
    await expectNoHorizontalOverflow(page);

    await page.getByTestId("floor-punch-in").click();
    await expect(page.getByTestId("floor-punch-message")).toHaveText(`${FLOOR_WORKERS.first} · 09:00 · 출근`);
    await expect(page.getByTestId("floor-punch-status")).toContainText("출근 09:00 · 근무 중");
    await expect(page.getByTestId("floor-punch-in")).toBeDisabled();
    await expectFloorTargets(page);

    await setTestNow("2026-12-01T18:10:00+09:00");
    await page.reload();
    await expect(page.getByTestId("floor-punch-out")).toBeEnabled();
    await page.getByTestId("floor-punch-out").click();
    await expect(page.getByTestId("floor-punch-message")).toHaveText(`${FLOOR_WORKERS.first} · 18:10 · 퇴근`);
    await expect(page.getByTestId("floor-punch-status")).toContainText("퇴근 18:10");
    await expectNoHorizontalOverflow(page);

    const records = await e2eQuery<{ in_source: string; out_source: string | null; employee_no: string }>(
      "select r.in_source, r.out_source, e.employee_no from attendance_record r join employee e on e.id = r.employee_id",
    );
    expect(records).toEqual([{ in_source: "pad", out_source: "pad", employee_no: "S2011" }]);
  } finally {
    await cleanupHr();
    await resetWorkerPinState();
  }
});
