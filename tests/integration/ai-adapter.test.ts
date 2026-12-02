import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asc } from "drizzle-orm";
import { aiReport } from "@/db/schema";
import { AI_BUSY_MESSAGE, AI_FAKE_FAIL_MARKER, aiQueueStats, buildCliArgs, runAi } from "@/lib/ai";
import { answerQuestion, generateReport } from "@/modules/ai/service";
import { resetAndSeed, testDb } from "../helpers/db";

/**
 * 어댑터의 cli 경로를 가짜 실행 파일로 확인한다(실제 Claude Code CLI 는 부르지 않는다).
 * 가짜 실행 파일은 받은 argv·env·stdin·cwd 를 기록 폴더에 적고, FAKE_BEHAVIOR 에 따라 응답한다.
 */
const SCRIPT = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const dir = process.env.FAKE_RECORD_DIR;
const behavior = process.env.FAKE_BEHAVIOR || "ok";
let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (stdin += c));
process.stdin.on("end", () => {
  const id = Date.now() + "-" + process.pid;
  const started = Date.now();
  const record = {
    argv: process.argv.slice(2),
    stdin,
    cwd: process.cwd(),
    cwdEntries: fs.readdirSync(process.cwd()),
    hasApiKey: "ANTHROPIC_API_KEY" in process.env,
    hasClaudeCode: "CLAUDECODE" in process.env,
    leaked: Object.keys(process.env).filter((k) => /^(ANTHROPIC_|CLAUDE_CODE_USE_)/.test(k) || k === "AWS_BEARER_TOKEN_BEDROCK").sort(),
    home: process.env.HOME,
    started,
  };
  const finish = (out, code) => {
    record.ended = Date.now();
    fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify(record));
    if (out !== null) process.stdout.write(out);
    process.exit(code);
  };
  const ok = (result, isError) => JSON.stringify({ type: "result", subtype: "success", is_error: isError, result, duration_ms: 1, num_turns: 1, total_cost_usd: 0, usage: {} });
  if (behavior === "ok") finish(ok("가짜 보고: " + stdin.length + "자", false), 0);
  else if (behavior === "slow") setTimeout(() => finish(ok("느린 응답", false), 0), 250);
  else if (behavior === "gate") { const t = setInterval(() => { if (fs.existsSync(process.env.FAKE_GATE_FILE)) { clearInterval(t); finish(ok("문 열림", false), 0); } }, 20); }
  else if (behavior === "is_error") finish(ok("Usage limit reached", true), 0);
  else if (behavior === "empty") finish(ok("", false), 0);
  else if (behavior === "broken") finish("{\\"type\\":\\"result\\", 깨짐", 0);
  else if (behavior === "exit1") { process.stderr.write("Invalid API key · Please run /login"); finish(null, 1); }
  else if (behavior === "exit1_json") finish(ok("Not logged in", true), 1);
  else if (behavior === "hang") { fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify(record)); setInterval(() => {}, 1000); }
});
`;

const KEYS = ["AI_MODE", "AI_CLI_PATH", "AI_MODEL", "AI_TIMEOUT_MS", "FAKE_RECORD_DIR", "FAKE_BEHAVIOR", "FAKE_GATE_FILE", "AI_MAX_WAITING", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "AWS_BEARER_TOKEN_BEDROCK", "CLAUDECODE"] as const;
const saved: Record<string, string | undefined> = {};
let workDir = "";
let recordDir = "";
let scriptPath = "";

type Record_ = {
  argv: string[];
  stdin: string;
  cwd: string;
  cwdEntries: string[];
  hasApiKey: boolean;
  hasClaudeCode: boolean;
  leaked: string[];
  home: string;
  started: number;
  ended?: number;
};

function records(): Record_[] {
  return readdirSync(recordDir)
    .map((name) => JSON.parse(readFileSync(path.join(recordDir, name), "utf8")) as Record_)
    .sort((a, b) => a.started - b.started);
}

beforeAll(() => {
  workDir = mkdtempSync(path.join(tmpdir(), "oneflow-ai-test-"));
  scriptPath = path.join(workDir, "fake-claude");
  writeFileSync(scriptPath, SCRIPT);
  chmodSync(scriptPath, 0o755);
});

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

beforeEach(() => {
  for (const key of KEYS) saved[key] = process.env[key];
  recordDir = mkdtempSync(path.join(workDir, "rec-"));
  process.env.AI_MODE = "cli";
  process.env.AI_CLI_PATH = scriptPath;
  process.env.FAKE_RECORD_DIR = recordDir;
  delete process.env.FAKE_BEHAVIOR;
  delete process.env.AI_MODEL;
  delete process.env.AI_TIMEOUT_MS;
  delete process.env.AI_MAX_WAITING;
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

const REQUEST = { system: "너는 보고서를 쓴다. \"따옴표\"와 $HOME; `백틱` 도 그대로 간다.", prompt: '스냅샷 {"매출":"9480000.00"}\n둘째 줄 $(echo x)' };

describe("AI 어댑터 — cli 모드(가짜 실행 파일)", () => {
  it("정상 JSON: result 를 돌려주고, 인자 배열·stdin·빈 임시 cwd·정리된 env 로 실행한다", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-should-not-leak";
    process.env.CLAUDECODE = "1";
    process.env.ANTHROPIC_AUTH_TOKEN = "token-should-not-leak";
    process.env.ANTHROPIC_BASE_URL = "https://should-not-leak.example";
    process.env.CLAUDE_CODE_USE_BEDROCK = "1";
    process.env.CLAUDE_CODE_USE_VERTEX = "1";
    process.env.AWS_BEARER_TOKEN_BEDROCK = "bedrock-should-not-leak";
    process.env.AI_MODEL = "haiku";

    const result = await runAi(REQUEST);
    expect(result).toMatchObject({ ok: true, mode: "cli", model: "haiku", text: `가짜 보고: ${REQUEST.prompt.length}자` });
    expect(result.ok && result.durationMs).toBeGreaterThanOrEqual(0);

    const [record] = records();
    // 인자는 shell 을 거치지 않고 그대로 간다(빈 문자열 인자 포함). 프롬프트는 argv 에 없다.
    expect(record.argv).toEqual(buildCliArgs(REQUEST.system, "haiku"));
    expect(record.argv[record.argv.indexOf("--tools") + 1]).toBe("");
    expect(record.argv[record.argv.indexOf("--setting-sources") + 1]).toBe("");
    expect(record.argv.join("\n")).not.toContain("스냅샷");
    expect(record.stdin).toBe(REQUEST.prompt);
    // 빈 임시 폴더에서 돌고(저장소 폴더가 아니다), 끝나면 지운다.
    expect(realpathSync(path.dirname(record.cwd))).toBe(realpathSync(tmpdir()));
    expect(path.basename(record.cwd)).toMatch(/^oneflow-ai-/);
    expect(record.cwd).not.toContain(process.cwd());
    expect(record.cwdEntries).toEqual([]);
    expect(existsSync(record.cwd)).toBe(false);
    // API 키·중첩 실행 표식은 지우고 나머지(HOME — 구독 로그인 위치)는 그대로 준다.
    expect(record.hasApiKey).toBe(false);
    expect(record.hasClaudeCode).toBe(false);
    // 구독 대신 다른 인증·엔드포인트로 호출하게 만드는 값도 자식에게 가지 않는다.
    expect(record.leaked).toEqual([]);
    expect(record.home).toBe(process.env.HOME);
  });

  it("cli 모드는 fake 의 실패 흉내(fakeFail · AI_FAKE_FAIL · 프롬프트 표식)를 무시한다", async () => {
    process.env.AI_FAKE_FAIL = "모의 실패";
    try {
      const result = await runAi({ ...REQUEST, prompt: `${REQUEST.prompt} ${AI_FAKE_FAIL_MARKER}`, fakeFail: "한도 초과" });
      expect(result).toMatchObject({ ok: true, mode: "cli" });
    } finally {
      delete process.env.AI_FAKE_FAIL;
    }
  });

  it("is_error true → 실패(사유에 CLI 의 설명)", async () => {
    process.env.FAKE_BEHAVIOR = "is_error";
    const result = await runAi(REQUEST);
    expect(result).toMatchObject({ ok: false, code: "is_error", mode: "cli" });
    expect(result.ok === false && result.reason).toContain("Usage limit reached");
  });

  it("빈 result → 실패", async () => {
    process.env.FAKE_BEHAVIOR = "empty";
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "empty" });
  });

  it("깨진 JSON → 실패", async () => {
    process.env.FAKE_BEHAVIOR = "broken";
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "parse" });
  });

  it("exit 1 → 실패(stderr 또는 stdout 의 설명을 사유에 붙인다)", async () => {
    process.env.FAKE_BEHAVIOR = "exit1";
    const plain = await runAi(REQUEST);
    expect(plain).toMatchObject({ ok: false, code: "exit" });
    expect(plain.ok === false && plain.reason).toContain("Please run /login");

    process.env.FAKE_BEHAVIOR = "exit1_json";
    const json = await runAi(REQUEST);
    expect(json).toMatchObject({ ok: false, code: "exit" });
    expect(json.ok === false && json.reason).toContain("Not logged in");
  });

  it("실행 파일이 없으면 던지지 않고 실패를 돌려준다", async () => {
    process.env.AI_CLI_PATH = path.join(workDir, "no-such-file");
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "spawn", mode: "cli" });
  });

  it("타임아웃: 기다리지 않고 실패를 돌려주며 자식 프로세스를 죽인다. 그 뒤의 호출은 정상으로 돈다", async () => {
    process.env.FAKE_BEHAVIOR = "hang";
    process.env.AI_TIMEOUT_MS = "1500";
    const before = Date.now();
    const result = await runAi(REQUEST);
    const elapsed = Date.now() - before;
    expect(result).toMatchObject({ ok: false, code: "timeout", mode: "cli" });
    expect(elapsed).toBeGreaterThanOrEqual(1400);
    expect(elapsed).toBeLessThan(8000);

    // hang 기록 파일의 이름에 pid 가 있다. 죽었는지 확인한다(신호 0 은 존재 확인).
    const pid = Number(readdirSync(recordDir)[0].replace(/\.json$/, "").split("-")[1]);
    await expect
      .poll(() => {
        try {
          process.kill(pid, 0);
          return "alive";
        } catch {
          return "dead";
        }
      })
      .toBe("dead");
    expect(aiQueueStats().active).toBe(0);

    process.env.FAKE_BEHAVIOR = "ok";
    delete process.env.AI_TIMEOUT_MS;
    expect(await runAi(REQUEST)).toMatchObject({ ok: true });
  });

  it("동시에 여러 번 불러도 실제 실행은 한 번에 하나다", async () => {
    process.env.FAKE_BEHAVIOR = "slow";
    const results = await Promise.all([runAi(REQUEST), runAi(REQUEST), runAi(REQUEST)]);
    expect(results.every((r) => r.ok)).toBe(true);
    const runs = records();
    expect(runs).toHaveLength(3);
    for (let i = 1; i < runs.length; i += 1) {
      expect(runs[i].started, `${i}번째 실행은 앞 실행이 끝난 뒤 시작한다`).toBeGreaterThanOrEqual(runs[i - 1].ended ?? Infinity);
    }
    expect(aiQueueStats()).toMatchObject({ active: 0, peak: 1 });
  });

  it("대기 상한: 실행 중 1개 + 대기 AI_MAX_WAITING 개를 넘는 호출은 띄우지 않고 바로 busy 로 끝난다. 줄이 빠지면 다시 받는다", async () => {
    process.env.FAKE_BEHAVIOR = "slow";
    process.env.AI_MAX_WAITING = "2";
    const before = Date.now();
    const calls = [runAi(REQUEST), runAi(REQUEST), runAi(REQUEST), runAi(REQUEST), runAi(REQUEST)];
    // 넘친 두 호출은 앞의 실행을 기다리지 않고 바로 돌아온다
    const overflow = await Promise.all(calls.slice(3));
    expect(Date.now() - before).toBeLessThan(200);
    for (const result of overflow) expect(result).toEqual({ ok: false, mode: "cli", model: "sonnet", code: "busy", reason: AI_BUSY_MESSAGE });
    expect(aiQueueStats().pending).toBe(3);

    const accepted = await Promise.all(calls.slice(0, 3));
    expect(accepted.every((r) => r.ok)).toBe(true);
    expect(records()).toHaveLength(3);
    expect(aiQueueStats()).toEqual({ active: 0, peak: 1, pending: 0 });

    // 줄이 빠진 뒤에는 다시 받는다. 실패·타임아웃으로 끝난 호출도 자리를 돌려준다
    process.env.FAKE_BEHAVIOR = "exit1";
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "exit" });
    process.env.AI_CLI_PATH = path.join(workDir, "no-such-file");
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "spawn" });
    expect(aiQueueStats().pending).toBe(0);
    process.env.AI_CLI_PATH = scriptPath;
    process.env.FAKE_BEHAVIOR = "ok";
    expect(await runAi(REQUEST)).toMatchObject({ ok: true });
  });

  it("AI_MAX_WAITING=0 이면 실행 중일 때 들어온 호출을 모두 돌려보낸다", async () => {
    process.env.FAKE_BEHAVIOR = "slow";
    process.env.AI_MAX_WAITING = "0";
    const first = runAi(REQUEST);
    expect(await runAi(REQUEST)).toMatchObject({ ok: false, code: "busy" });
    expect(await first).toMatchObject({ ok: true });
    expect(records()).toHaveLength(1);
  });
});

describe("대기열이 찼을 때의 보고 생성·질의응답(가짜 실행 파일)", () => {
  const ACTOR = { id: 1 };
  const DAY = "2026-12-01";
  const NOW = new Date("2026-12-01T09:00:00+09:00");

  beforeAll(async () => {
    await resetAndSeed();
  });

  it("보고 생성은 기본 양식으로 덮어쓰지 않고 '잠시 뒤 다시'로 거부한다(저장된 보고는 그대로). 질의응답은 사유를 돌려준다", async () => {
    // 먼저 정상 보고 1건을 만든다(가짜 실행 파일이 쓴 서술)
    const made = await generateReport({ actor: ACTOR, kind: "daily", date: DAY, today: DAY, now: NOW }, testDb());
    expect(made).toMatchObject({ created: true, source: "ai" });
    const [stored] = await testDb().select().from(aiReport).orderBy(asc(aiReport.id));
    expect(stored.source).toBe("ai");

    // 줄을 채운다: 실행 중 1 + 대기 1. 문 파일이 생길 때까지 끝나지 않는다
    const gate = path.join(recordDir, "..", `gate-${Date.now()}`);
    process.env.FAKE_BEHAVIOR = "gate";
    process.env.FAKE_GATE_FILE = gate;
    process.env.AI_MAX_WAITING = "1";
    const holders = [runAi(REQUEST), runAi(REQUEST)];
    await expect(generateReport({ actor: ACTOR, kind: "daily", date: DAY, today: DAY, now: new Date(NOW.getTime() + 60_000) }, testDb())).rejects.toThrow(AI_BUSY_MESSAGE);
    const chat = await answerQuestion({ userId: 1, question: "이번 달 매출은?", today: DAY }, testDb());
    expect(chat).toMatchObject({ ok: false, reason: AI_BUSY_MESSAGE });
    expect(chat.snapshot).not.toBeNull();
    writeFileSync(gate, "");
    expect((await Promise.all(holders)).every((r) => r.ok)).toBe(true);

    // 저장된 행은 한 글자도 바뀌지 않았다(기본 양식이 되지 않았다)
    expect(await testDb().select().from(aiReport).orderBy(asc(aiReport.id))).toEqual([stored]);

    // 줄이 빠진 뒤에는 다시 만들 수 있다(진행 중 표시도 남지 않았다)
    process.env.FAKE_BEHAVIOR = "ok";
    const again = await generateReport({ actor: ACTOR, kind: "daily", date: DAY, today: DAY, now: new Date(NOW.getTime() + 120_000) }, testDb());
    expect(again).toMatchObject({ id: made.id, created: false, source: "ai" });
  });
});
