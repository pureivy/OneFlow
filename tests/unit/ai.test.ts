import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnSpy = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();
  return { ...original, spawn: spawnSpy };
});

import {
  AI_ENV_REMOVED,
  AI_ENV_REMOVED_PREFIXES,
  DEFAULT_AI_MAX_WAITING,
  AI_FAKE_FAIL_MARKER,
  AI_FAKE_PREFIX,
  buildChildEnv,
  buildCliArgs,
  DEFAULT_AI_CLI_PATH,
  DEFAULT_AI_MODEL,
  DEFAULT_AI_TIMEOUT_MS,
  fakeAiText,
  judgeCliOutput,
  resolveAiConfig,
  resolveAiMode,
  runAi,
} from "@/lib/ai";

const KEYS = ["AI_MODE", "AI_MODEL", "AI_CLI_PATH", "AI_TIMEOUT_MS", "AI_MAX_WAITING", "AI_FAKE_FAIL", "E2E", "VITEST"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of KEYS) saved[key] = process.env[key];
  for (const key of KEYS) if (key !== "VITEST") delete process.env[key];
  spawnSpy.mockReset();
  spawnSpy.mockImplementation(() => {
    throw new Error("단위 테스트에서 자식 프로세스를 띄우면 안 된다");
  });
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

const REQUEST = { system: "시스템", prompt: "질문" };

describe("모드 결정(resolveAiMode)", () => {
  it("AI_MODE 가 없으면 vitest 와 E2E 서버는 fake, 그 밖에는 cli", () => {
    expect(resolveAiMode({})).toBe("cli");
    expect(resolveAiMode({ VITEST: "true" })).toBe("fake");
    expect(resolveAiMode({ E2E: "1" })).toBe("fake");
    expect(resolveAiMode({ E2E: "0" })).toBe("cli");
    expect(resolveAiMode({ AI_MODE: "" })).toBe("cli");
    expect(resolveAiMode({ AI_MODE: "", E2E: "1" })).toBe("fake");
  });

  it("AI_MODE 를 주면 그 값이 이긴다", () => {
    expect(resolveAiMode({ AI_MODE: "cli", VITEST: "true" })).toBe("cli");
    expect(resolveAiMode({ AI_MODE: "off", E2E: "1" })).toBe("off");
    expect(resolveAiMode({ AI_MODE: "fake" })).toBe("fake");
  });

  it("모르는 값은 cli 로 떨어지지 않는다(null)", () => {
    for (const bad of ["CLI", "real", "on", " cli", "1"]) expect(resolveAiMode({ AI_MODE: bad }), bad).toBeNull();
  });

  it("이 테스트 프로세스의 기본 모드는 fake 다", () => {
    expect(process.env.VITEST).toBeTruthy();
    expect(resolveAiMode()).toBe("fake");
  });
});

describe("설정(resolveAiConfig)", () => {
  it("기본값: 구독 CLI 경로 · sonnet · 120초", () => {
    expect(resolveAiConfig({})).toEqual({ mode: "cli", cliPath: DEFAULT_AI_CLI_PATH, model: DEFAULT_AI_MODEL, timeoutMs: DEFAULT_AI_TIMEOUT_MS, maxWaiting: DEFAULT_AI_MAX_WAITING });
    expect(DEFAULT_AI_MAX_WAITING).toBe(2);
    expect(DEFAULT_AI_MODEL).toBe("sonnet");
    expect(DEFAULT_AI_TIMEOUT_MS).toBe(120_000);
  });

  it("환경변수로 바꾸고, 잘못된 타임아웃은 기본값을 쓴다", () => {
    expect(resolveAiConfig({ AI_CLI_PATH: "/x/claude", AI_MODEL: "opus", AI_TIMEOUT_MS: "5000" })).toMatchObject({
      cliPath: "/x/claude",
      model: "opus",
      timeoutMs: 5000,
    });
    for (const bad of ["", "abc", "0", "-5"]) expect(resolveAiConfig({ AI_TIMEOUT_MS: bad }).timeoutMs, bad).toBe(DEFAULT_AI_TIMEOUT_MS);
  });

  it("대기 상한(AI_MAX_WAITING): 0 이상의 정수만 받고 그 밖에는 기본값", () => {
    expect(resolveAiConfig({ AI_MAX_WAITING: "0" }).maxWaiting).toBe(0);
    expect(resolveAiConfig({ AI_MAX_WAITING: "5" }).maxWaiting).toBe(5);
    for (const bad of ["", "abc", "-1", "1.5"]) expect(resolveAiConfig({ AI_MAX_WAITING: bad }).maxWaiting, bad).toBe(DEFAULT_AI_MAX_WAITING);
  });
});

describe("CLI 인자·환경", () => {
  it("인자 배열: 확인한 옵션 그대로, 도구·설정 원천은 빈 문자열, 프롬프트는 없다, --bare 를 쓰지 않는다", () => {
    const args = buildCliArgs("시스템 프롬프트", "sonnet");
    expect(args).toEqual([
      "-p",
      "--output-format",
      "json",
      "--tools",
      "",
      "--setting-sources",
      "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-session-persistence",
      "--system-prompt",
      "시스템 프롬프트",
      "--model",
      "sonnet",
    ]);
    expect(args).not.toContain("--bare");
  });

  it("자식 env 에서 구독이 아닌 인증·엔드포인트 변수(ANTHROPIC_* · CLAUDE_CODE_USE_* 등)와 CLAUDECODE 를 지우고 나머지는 둔다", () => {
    expect([...AI_ENV_REMOVED_PREFIXES]).toEqual(["ANTHROPIC_", "CLAUDE_CODE_USE_"]);
    expect([...AI_ENV_REMOVED]).toEqual(["CLAUDECODE", "AWS_BEARER_TOKEN_BEDROCK"]);
    const env = buildChildEnv({
      ANTHROPIC_API_KEY: "sk-x",
      ANTHROPIC_AUTH_TOKEN: "token",
      ANTHROPIC_BASE_URL: "https://proxy.example",
      ANTHROPIC_CUSTOM_HEADERS: "x: y",
      ANTHROPIC_BEDROCK_BASE_URL: "https://bedrock.example",
      ANTHROPIC_VERTEX_PROJECT_ID: "p",
      ANTHROPIC_FOUNDRY_API_KEY: "k",
      ANTHROPIC_MODEL: "other",
      CLAUDE_CODE_USE_BEDROCK: "1",
      CLAUDE_CODE_USE_VERTEX: "1",
      CLAUDE_CODE_USE_FOUNDRY: "1",
      AWS_BEARER_TOKEN_BEDROCK: "b",
      CLAUDECODE: "1",
      // 남기는 것: 구독 로그인을 읽는 길과 무관한 값
      HOME: "/h",
      PATH: "/bin",
      CLAUDE_CONFIG_DIR: "/h/.claude",
      HTTPS_PROXY: "http://proxy:8080",
      DATABASE_URL: "postgres://localhost/oneflow_dev",
    });
    expect(env).toEqual({ HOME: "/h", PATH: "/bin", CLAUDE_CONFIG_DIR: "/h/.claude", HTTPS_PROXY: "http://proxy:8080", DATABASE_URL: "postgres://localhost/oneflow_dev" });
  });
});

describe("성공 판정(judgeCliOutput)", () => {
  const good = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "보고" });

  it("exit 0 + JSON + is_error false + 비어 있지 않은 result 일 때만 성공", () => {
    expect(judgeCliOutput(0, good)).toEqual({ ok: true, text: "보고" });
  });

  it("넷 중 하나라도 어긋나면 실패", () => {
    expect(judgeCliOutput(1, good)).toMatchObject({ ok: false, code: "exit" });
    expect(judgeCliOutput(null, good)).toMatchObject({ ok: false, code: "exit" });
    expect(judgeCliOutput(0, "not json")).toMatchObject({ ok: false, code: "parse" });
    expect(judgeCliOutput(0, "")).toMatchObject({ ok: false, code: "parse" });
    expect(judgeCliOutput(0, "[1]")).toMatchObject({ ok: false, code: "parse" });
    expect(judgeCliOutput(0, "null")).toMatchObject({ ok: false, code: "parse" });
    expect(judgeCliOutput(0, JSON.stringify({ is_error: true, result: "한도 초과" }))).toMatchObject({ ok: false, code: "is_error" });
    expect(judgeCliOutput(0, JSON.stringify({ result: "is_error 없음" }))).toMatchObject({ ok: false, code: "is_error" });
    expect(judgeCliOutput(0, JSON.stringify({ is_error: false, result: "" }))).toMatchObject({ ok: false, code: "empty" });
    expect(judgeCliOutput(0, JSON.stringify({ is_error: false, result: "  \n" }))).toMatchObject({ ok: false, code: "empty" });
    expect(judgeCliOutput(0, JSON.stringify({ is_error: false, result: 3 }))).toMatchObject({ ok: false, code: "empty" });
    expect(judgeCliOutput(0, JSON.stringify({ is_error: false }))).toMatchObject({ ok: false, code: "empty" });
  });

  it("실패 사유에 CLI 가 알려 준 내용을 붙인다(길면 자른다)", () => {
    const login = judgeCliOutput(1, JSON.stringify({ is_error: true, result: "Please run /login" }));
    expect(login.ok === false && login.reason).toContain("Please run /login");
    const stderr = judgeCliOutput(2, "", "command failed");
    expect(stderr.ok === false && stderr.reason).toContain("command failed");
    const long = judgeCliOutput(0, JSON.stringify({ is_error: true, result: "가".repeat(1000) }));
    expect(long.ok === false && long.reason.length).toBeLessThan(260);
  });
});

describe("runAi — 테스트·E2E 는 실제 CLI 를 부르지 않는다", () => {
  it("vitest 기본 모드(fake): 결정적 문자열을 돌려주고 자식 프로세스를 띄우지 않는다", async () => {
    const first = await runAi(REQUEST);
    const second = await runAi(REQUEST);
    expect(first).toEqual({ ok: true, mode: "fake", model: "sonnet", text: fakeAiText(REQUEST), durationMs: 0 });
    expect(second).toEqual(first);
    expect(first.ok && first.text.startsWith(AI_FAKE_PREFIX)).toBe(true);
    expect(fakeAiText({ system: "시스템", prompt: "다른 질문" })).not.toBe(fakeAiText(REQUEST));
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it("E2E 서버(E2E=1, vitest 아님)의 기본 모드도 fake 다", async () => {
    delete process.env.VITEST;
    process.env.E2E = "1";
    expect(await runAi(REQUEST)).toMatchObject({ ok: true, mode: "fake" });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it("테스트 환경에서 AI_MODE=cli 를 강제해도 실행 파일을 따로 지정하지 않으면(또는 기본 경로면) 띄우지 않는다", async () => {
    process.env.AI_MODE = "cli";
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "config", mode: "cli" });
    process.env.AI_CLI_PATH = DEFAULT_AI_CLI_PATH;
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "config" });
    delete process.env.VITEST;
    process.env.E2E = "1";
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "config" });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it("fake 의 실패 흉내: fakeFail 인자 · AI_FAKE_FAIL 환경변수 · 프롬프트 표식", async () => {
    expect(await runAi({ ...REQUEST, fakeFail: "한도 초과" })).toEqual({
      ok: false,
      mode: "fake",
      model: "sonnet",
      code: "fake_fail",
      reason: "모의 실패: 한도 초과",
    });
    expect(await runAi({ ...REQUEST, fakeFail: "  " })).toMatchObject({ ok: true });
    expect(await runAi({ ...REQUEST, fakeFail: null })).toMatchObject({ ok: true });
    expect(await runAi({ ...REQUEST, prompt: `질문 ${AI_FAKE_FAIL_MARKER}` })).toMatchObject({ ok: false, code: "fake_fail" });
    process.env.AI_FAKE_FAIL = "로그인 없음";
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "fake_fail", reason: "모의 실패: 로그인 없음" });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it("off 와 잘못된 AI_MODE 는 실패를 돌려주고(던지지 않는다) 띄우지 않는다", async () => {
    process.env.AI_MODE = "off";
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "off", mode: "off" });
    process.env.AI_MODE = "real";
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "config", mode: null });
    expect(spawnSpy).not.toHaveBeenCalled();
  });

  it("cli 모드에서 spawn 이 던져도 runAi 는 던지지 않고, 인자 배열·shell 없음·정리된 env 로 부른다", async () => {
    process.env.AI_MODE = "cli";
    process.env.AI_CLI_PATH = "/nonexistent/fake-claude";
    process.env.AI_MODEL = "opus";
    process.env.ANTHROPIC_API_KEY = "sk-should-not-leak";
    process.env.ANTHROPIC_AUTH_TOKEN = "token-should-not-leak";
    process.env.ANTHROPIC_BASE_URL = "https://should-not-leak.example";
    process.env.CLAUDE_CODE_USE_BEDROCK = "1";
    process.env.CLAUDECODE = "1";
    try {
      const result = await runAi(REQUEST);
      expect(result).toMatchObject({ ok: false, code: "spawn", mode: "cli", model: "opus" });
      expect(spawnSpy).toHaveBeenCalledTimes(1);
      const [file, args, options] = spawnSpy.mock.calls[0] as [string, string[], { shell: boolean; env: NodeJS.ProcessEnv; cwd: string }];
      expect(file).toBe("/nonexistent/fake-claude");
      expect(args).toEqual(buildCliArgs("시스템", "opus"));
      expect(args).not.toContain("질문");
      expect(options.shell).toBe(false);
      expect(Object.keys(options.env).filter((key) => /^(ANTHROPIC_|CLAUDE_CODE_USE_)/.test(key) || key === "CLAUDECODE")).toEqual([]);
      expect(options.env.PATH).toBe(process.env.PATH);
      expect(options.cwd).toMatch(/oneflow-ai-/);
    } finally {
      for (const key of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDECODE"]) delete process.env[key];
    }
  });
});
