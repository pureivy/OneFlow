import { expect, type APIResponse, type Page } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { config as loadEnv } from "dotenv";
import { Client } from "pg";
import { e2eDatabaseUrl } from "../helpers/env";

loadEnv({ path: ".env.local", quiet: true });

/**
 * E2E 공용 헬퍼.
 * - 계정은 기본 시드의 샘플 계정(docs/sample-accounts.md). 비밀번호는 .env.local 의 SEED_PASSWORD.
 * - 날짜를 옮기려면 setTestNow("2026-12-09T09:00:00+09:00"). 서버가 E2E=1 로 떠 있어 다음 요청부터 반영된다.
 * - DB 는 실행 시작 때 한 번 초기화된다. 스펙끼리 데이터를 공유하므로, 합계를 검증하는 스펙은
 *   자기 데이터를 만들고 그 데이터로만 단언한다.
 */
export const ACCOUNTS = {
  ceo: "S0001",
  salesManager: "S1001",
  salesStaff: "S1002",
  productionManager: "S2001",
  productionStaff: "S2002",
  logisticsManager: "S3001",
  logisticsStaff: "S3002",
  adminManager: "S4001",
  adminStaff: "S4002",
  floorTerminal: "PAD01",
} as const;
export type AccountKey = keyof typeof ACCOUNTS;

export const E2E_START_NOW = "2026-12-01T09:00:00+09:00";

export function seedPassword(): string {
  const password = process.env.SEED_PASSWORD;
  if (!password) throw new Error("SEED_PASSWORD 가 설정되지 않았습니다(.env.local 확인).");
  return password;
}

export async function login(page: Page, account: AccountKey, password: string = seedPassword()): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("사번").fill(ACCOUNTS[account]);
  await page.getByLabel("비밀번호").fill(password);
  await page.getByRole("button", { name: "로그인" }).click();
  await page.waitForURL((url) => url.pathname !== "/login");
}

export async function logout(page: Page): Promise<void> {
  await page.context().clearCookies();
}

/**
 * oneflow_e2e 에 직접 SQL 을 실행한다(사전 조건 만들기·결과 검산용).
 * 접속 대상은 매번 e2eDatabaseUrl()(assertExactDatabase: localhost + 정확히 oneflow_e2e, 접속 대상을 바꾸는
 * 쿼리 파라미터 거부)로 확인한다. webServer 의 e2e-prepare 를 거치지 않고 스펙만 돌려도 가드가 걸린다.
 */
export async function e2eQuery<T extends Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: e2eDatabaseUrl() });
  await client.connect();
  try {
    return (await client.query(text, params)).rows as T[];
  } finally {
    await client.end();
  }
}

/** 서버 시계를 옮긴다. ISO 문자열(시간대 포함). */
export async function setTestNow(iso: string): Promise<void> {
  if (Number.isNaN(new Date(iso).getTime())) throw new Error(`시각을 해석할 수 없습니다: ${iso}`);
  await e2eQuery(
    `insert into app_setting (key, value) values ('test_now', to_jsonb($1::text))
     on conflict (key) do update set value = excluded.value, updated_at = now()`,
    [iso],
  );
}

/** 가로 스크롤이 생기지 않는지(페이지가 화면 폭을 넘지 않는지) 확인한다. */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "페이지가 화면 폭을 넘습니다").toBeLessThanOrEqual(0);
}

// ── 현장 패드 ────────────────────────────────────────────────────────────────
export const FLOOR_WORKERS = { first: "[샘플] 현장 작업자 1", second: "[샘플] 현장 작업자 2" } as const;

/** 샘플 현장 작업자의 PIN(.env.local 의 SEED_PIN) */
export function seedPin(): string {
  const pin = process.env.SEED_PIN;
  if (!pin || !/^\d{4}$/.test(pin)) throw new Error("SEED_PIN 이 숫자 4자리가 아닙니다(.env.local 확인).");
  return pin;
}

/** SEED_PIN 과 반드시 다른 4자리 */
export function wrongPin(): string {
  return String((Number(seedPin()) + 1) % 10_000).padStart(4, "0");
}

/** 작업자 타일을 누르고 키패드로 PIN 4자리를 넣는다(넣으면 바로 서버 확인). */
export async function enterWorkerPin(page: Page, workerName: string, pin: string): Promise<void> {
  const pad = page.getByTestId("floor-pin-pad");
  if (!(await pad.isVisible())) await page.getByRole("button", { name: workerName, exact: true }).click();
  await expect(pad.getByRole("heading", { name: workerName })).toBeVisible();
  for (const [index, digit] of [...pin].entries()) {
    await pad.getByRole("button", { name: digit, exact: true }).click();
    if (index < pin.length - 1) await expect(pad.getByTestId("floor-pin-dots")).toHaveAttribute("data-filled", String(index + 1));
  }
}

/** 현장 단말로 로그인하고 PIN 으로 작업자를 확인해 현장 홈까지 간다. */
export async function loginFloorWorker(page: Page, workerName: string = FLOOR_WORKERS.first): Promise<void> {
  await login(page, "floorTerminal");
  await expect(page).toHaveURL(/\/floor$/);
  await enterWorkerPin(page, workerName, seedPin());
  await expect(page.getByTestId("floor-worker-name")).toHaveText(workerName);
}

/** PIN 실패 횟수·잠금을 지운다(스펙끼리 DB 를 공유하므로 finally 에서 부른다). */
export async function resetWorkerPinState(): Promise<void> {
  await e2eQuery("update employee set pin_failed_count = 0, pin_locked_until = null where is_field_worker");
}

/**
 * 화면에 보이는 누를 수 있는 요소(a, button)가 모두 최소 크기(기본 64px) 이상인지 확인한다.
 * 문서 본문의 요소만 잰다(개발 서버가 그림자 DOM 에 끼워 넣는 Next 개발 도구 버튼은 제외).
 */
export async function expectFloorTargets(page: Page, minPx = 64): Promise<void> {
  const targets = await page.locator("a, button").evaluateAll((elements) =>
    elements
      .filter((el) => el.getRootNode() === document)
      .map((el) => {
        const rect = el.getBoundingClientRect();
        const label = (el.textContent ?? "").trim() || el.getAttribute("aria-label") || el.outerHTML.slice(0, 60);
        return { label, width: rect.width, height: rect.height };
      })
      .filter((target) => target.width > 0 && target.height > 0),
  );
  expect(targets.length).toBeGreaterThan(0);
  for (const target of targets) {
    expect(target.height, `"${target.label}" 높이`).toBeGreaterThanOrEqual(minPx);
    expect(target.width, `"${target.label}" 너비`).toBeGreaterThanOrEqual(minPx);
  }
}

/** PDF 응답의 글자를 공백 없이 이어 붙인다(줄·쪽에서 잘리므로 비교할 문구도 공백을 지워서 본다). */
export async function pdfTextOf(response: APIResponse): Promise<string> {
  const loading = getDocument({ data: new Uint8Array(await response.body()) });
  try {
    const doc = await loading.promise;
    let text = "";
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
      const content = await (await doc.getPage(pageNo)).getTextContent();
      text += content.items.map((item) => ("str" in item ? item.str : "")).join("");
    }
    return text.normalize("NFC").replace(/\s+/g, "");
  } finally {
    await loading.destroy();
  }
}

/** 스캐너 흉내: 입력란 밖을 한 번 누른 뒤 글자를 치고 Enter (use-scanner 가 문서 keydown 을 모은다). */
export async function scan(page: Page, code: string): Promise<void> {
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.type(code);
  await page.keyboard.press("Enter");
}
