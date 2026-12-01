import { expect, test } from "@playwright/test";
import {
  e2eQuery,
  enterWorkerPin,
  expectFloorTargets,
  expectNoHorizontalOverflow,
  FLOOR_WORKERS,
  login,
  loginFloorWorker,
  resetWorkerPinState,
  seedPin,
  wrongPin,
} from "./helpers";

/** 이 브라우저(단말)의 세션에 적힌 작업자. 단말 계정의 가장 최근 세션을 본다. */
async function actingWorkerName(): Promise<string | null> {
  const rows = await e2eQuery<{ name: string | null }>(
    `select e.name from session s
       join app_user u on u.id = s.user_id
       left join employee e on e.id = s.acting_employee_id
      where u.login_id = 'PAD01' order by s.id desc limit 1`,
  );
  return rows[0]?.name ?? null;
}

test.afterEach(async () => {
  await resetWorkerPinState();
});

test("현장 단말 로그인 → 작업자 선택 → PIN → 현장 홈, 잠금으로 작업자만 바꾼다", async ({ page }) => {
  await login(page, "floorTerminal");
  await expect(page).toHaveURL(/\/floor$/);

  // 작업자가 정해지기 전에는 이름 타일만 보인다.
  await expect(page.getByTestId("floor-worker-select")).toBeVisible();
  for (const name of [FLOOR_WORKERS.first, FLOOR_WORKERS.second]) {
    await expect(page.getByTestId("floor-worker-tile").and(page.getByRole("button", { name, exact: true }))).toBeVisible();
  }
  await expect(page.getByTestId("floor-worker-name")).toHaveCount(0);
  expect(await actingWorkerName()).toBeNull();
  await expectFloorTargets(page);

  // 잘못된 PIN 은 거부되고 키패드에 머문다.
  await enterWorkerPin(page, FLOOR_WORKERS.first, wrongPin());
  await expect(page.getByTestId("floor-pin-message")).toContainText("PIN 이 맞지 않습니다.");
  await expect(page.getByTestId("floor-pin-dots")).toHaveAttribute("data-filled", "0");
  await expect(page.getByTestId("floor-worker-name")).toHaveCount(0);
  expect(await actingWorkerName()).toBeNull();
  await expectFloorTargets(page);
  await expectNoHorizontalOverflow(page);

  // 맞는 PIN 이면 현장 홈: 작업자 이름 + 잠금.
  await enterWorkerPin(page, FLOOR_WORKERS.first, seedPin());
  await expect(page.getByTestId("floor-worker-name")).toHaveText(FLOOR_WORKERS.first);
  await expect(page.getByRole("heading", { name: "현장 홈" })).toBeVisible();
  await expect(page.getByTestId("floor-terminal-name")).toHaveText("[샘플] 현장 단말 1");
  expect(await actingWorkerName()).toBe(FLOOR_WORKERS.first);
  await expectFloorTargets(page);
  await expectNoHorizontalOverflow(page);

  // 새로 고쳐도 작업자가 유지된다(서버 세션).
  await page.reload();
  await expect(page.getByTestId("floor-worker-name")).toHaveText(FLOOR_WORKERS.first);

  // 잠금 → 작업자 선택으로 돌아가고 단말 로그인은 그대로다. 다른 작업자로 바꾼다.
  await page.getByRole("button", { name: "잠금" }).click();
  await expect(page.getByTestId("floor-worker-select")).toBeVisible();
  await expect(page).toHaveURL(/\/floor$/);
  expect(await actingWorkerName()).toBeNull();
  await enterWorkerPin(page, FLOOR_WORKERS.second, seedPin());
  await expect(page.getByTestId("floor-worker-name")).toHaveText(FLOOR_WORKERS.second);
  expect(await actingWorkerName()).toBe(FLOOR_WORKERS.second);
});

test("10분 동안 조작이 없으면 작업자만 잠기고 단말 로그인은 유지된다", async ({ page }) => {
  await loginFloorWorker(page);
  // 마지막 조작 시각을 11분 전으로 옮긴다(서브세션 만료는 실제 시각 기준).
  await e2eQuery(
    `update session set acting_started_at = now() - interval '11 minutes'
      where acting_employee_id is not null and user_id = (select id from app_user where login_id = 'PAD01')`,
  );
  await page.reload();
  await expect(page).toHaveURL(/\/floor$/);
  await expect(page.getByTestId("floor-worker-select")).toBeVisible();
  await expect(page.getByTestId("floor-worker-name")).toHaveCount(0);
  await expect(page.getByTestId("floor-terminal-name")).toHaveText("[샘플] 현장 단말 1");

  // PIN 을 다시 넣으면 이어서 쓴다.
  await enterWorkerPin(page, FLOOR_WORKERS.first, seedPin());
  await expect(page.getByTestId("floor-worker-name")).toHaveText(FLOOR_WORKERS.first);
});

test("PIN 을 5번 틀리면 그 작업자가 잠겨 맞는 PIN 도 거부되고, 다른 작업자는 들어갈 수 있다", async ({ page }) => {
  await login(page, "floorTerminal");
  for (let attempt = 1; attempt <= 5; attempt++) {
    await enterWorkerPin(page, FLOOR_WORKERS.second, wrongPin());
    await expect(page.getByTestId("floor-pin-message")).toContainText(attempt < 5 ? `${5 - attempt}번 더 틀리면` : "잠겼습니다");
  }
  await enterWorkerPin(page, FLOOR_WORKERS.second, seedPin());
  await expect(page.getByTestId("floor-pin-message")).toContainText("잠겼습니다");
  await expect(page.getByTestId("floor-worker-name")).toHaveCount(0);

  await page.getByRole("button", { name: "다른 작업자 선택" }).click();
  await enterWorkerPin(page, FLOOR_WORKERS.first, seedPin());
  await expect(page.getByTestId("floor-worker-name")).toHaveText(FLOOR_WORKERS.first);
});

const PAD_SESSION = "acting_employee_id is not null and user_id = (select id from app_user where login_id = 'PAD01')";

/** 마지막 조작이 몇 초 전으로 적혀 있는지(실제 시각 기준) */
async function secondsSinceLastActivity(): Promise<number> {
  const rows = await e2eQuery<{ seconds: string }>(
    `select extract(epoch from now() - acting_started_at)::text as seconds from session where ${PAD_SESSION} order by id desc limit 1`,
  );
  return Number(rows[0]?.seconds ?? Number.NaN);
}

test("화면을 그대로 두어도 만료 시각이 되면 브라우저가 스스로 작업자 선택으로 돌아간다(클라이언트 타이머)", async ({ page }) => {
  // 브라우저의 타이머만 가짜 시계로 돌린다. 서버의 만료 판단은 실제 시각이라 DB 의 마지막 조작 시각을 옮긴다.
  await page.clock.install();
  await loginFloorWorker(page);
  await e2eQuery(`update session set acting_started_at = now() - interval '11 minutes' where ${PAD_SESSION}`);

  // 새로 고치지 않으면 화면은 그대로다(타이머는 10분 뒤에 맞춰져 있다).
  await page.clock.fastForward("09:00");
  await expect(page.getByTestId("floor-worker-name")).toHaveText(FLOOR_WORKERS.first);

  // 10분이 지나면 타이머가 화면을 새로 받아 작업자 선택으로 바뀐다. 테스트는 새로 고침·이동을 하지 않는다.
  await page.clock.fastForward("01:05");
  await expect(page.getByTestId("floor-worker-select")).toBeVisible();
  await expect(page.getByTestId("floor-worker-name")).toHaveCount(0);
  await expect(page.getByTestId("floor-terminal-name")).toHaveText("[샘플] 현장 단말 1");
});

test("화면을 만지면 무조작 만료가 뒤로 밀리고, 30초 안의 연속 조작은 서버에 다시 알리지 않는다", async ({ page }) => {
  await page.clock.install();
  await loginFloorWorker(page);
  const fiveMinutesAgo = () => e2eQuery(`update session set acting_started_at = now() - interval '5 minutes' where ${PAD_SESSION}`);
  const touch = () => page.getByRole("heading", { name: "현장 홈" }).click();

  await fiveMinutesAgo();
  await touch();
  await expect.poll(secondsSinceLastActivity).toBeLessThan(60);

  // 바로 이어진 조작은 보내지 않는다(30초 간격).
  await fiveMinutesAgo();
  await touch();
  await page.waitForTimeout(1_000);
  expect(await secondsSinceLastActivity()).toBeGreaterThan(290);

  // 30초가 지난 뒤의 조작은 다시 알린다.
  await page.clock.fastForward(31_000);
  await touch();
  await expect.poll(secondsSinceLastActivity).toBeLessThan(60);
  await expect(page.getByTestId("floor-worker-name")).toHaveText(FLOOR_WORKERS.first);
});
