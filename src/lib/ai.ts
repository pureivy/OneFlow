import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * AI 어댑터(M12). 이 Mac 에 로그인된 Anthropic 구독의 Claude Code CLI 를 헤드리스로 자식 프로세스 실행한다.
 * SDK·API 키를 쓰지 않는다. 서버 전용이지만 `server-only`·`next/*`·DB 를 import 하지 않는다(테스트가 직접 부른다).
 *
 * - `runAi`는 던지지 않는다. 실패는 모두 `{ ok: false, reason }`이다.
 * - 환경변수는 모듈을 읽을 때가 아니라 호출할 때마다 읽는다.
 * - 실제 호출(cli)은 프로세스 전체에서 한 번에 하나만 돈다. 타임아웃은 대기 시간이 아니라 실행 시작부터 센다.
 *   줄(실행 중 1 + 대기 `AI_MAX_WAITING`)이 차 있으면 기다리지 않고 바로 `code: "busy"`로 끝난다.
 * - vitest 와 E2E 서버(E2E=1)에서는 기본이 fake 이고, cli 를 강제해도 `AI_CLI_PATH`를 기본 경로가 아닌 값으로
 *   직접 주지 않으면 실행하지 않는다(테스트가 구독 CLI 를 부르는 일이 없게 하는 구조적 장치).
 */

export const AI_MODES = ["cli", "fake", "off"] as const;
export type AiMode = (typeof AI_MODES)[number];

/** 이 Mac 의 Claude Code CLI(2.1.334 에서 확인). `AI_CLI_PATH`로 바꾼다. */
export const DEFAULT_AI_CLI_PATH = "/Users/gepa_office/.local/bin/claude";
export const DEFAULT_AI_MODEL = "sonnet";
export const DEFAULT_AI_TIMEOUT_MS = 120_000;
/** 실행 중인 호출 뒤에서 기다릴 수 있는 호출 수. 넘으면 바로 실패(busy). 가장 늦은 호출의 최악 대기 = 이 값 × 타임아웃. `AI_MAX_WAITING`으로 바꾼다. */
export const DEFAULT_AI_MAX_WAITING = 2;
/** 줄이 찼을 때의 사유. 보고 생성은 이 사유로 거부하고(기본 양식으로 덮어쓰지 않는다) 질의응답은 그대로 보여 준다. */
export const AI_BUSY_MESSAGE = "다른 AI 요청을 처리하는 중이라 지금은 받을 수 없습니다. 잠시 뒤 다시 시도해 주세요.";

/** fake 모드에서 실패를 흉내 내게 하는 `app_setting` 키. 이 파일은 DB 를 읽지 않는다 — 부르는 쪽이 읽어 `fakeFail`로 넘긴다. */
export const AI_FAKE_FAIL_SETTING = "ai_fake_fail";
/** fake 모드에서 프롬프트에 이 글자가 있으면 실패를 흉내 낸다(질의응답 E2E 가 질문에 넣는다). */
export const AI_FAKE_FAIL_MARKER = "[[AI_FAKE_FAIL]]";
/** fake 모드 응답의 머리말. 화면·테스트가 모의 응답임을 알아볼 수 있다. */
export const AI_FAKE_PREFIX = "[모의 AI 응답]";

/**
 * 자식 프로세스의 env 에서 지우는 것. 서버 env 에 남아 있으면 CLI 가 이 Mac 의 구독 로그인 대신 그 값으로 호출한다
 * (과금 경로·보내는 곳이 바뀐다). 이름을 하나씩 적지 않고 접두로 지운다 — CLI 가 읽는 이름이 계속 늘기 때문이다.
 * - `ANTHROPIC_*`: API 키·인증 토큰(`ANTHROPIC_AUTH_TOKEN`)·엔드포인트(`ANTHROPIC_BASE_URL`, `…_BEDROCK_BASE_URL` 등)·
 *   추가 머리글·모델 별칭. 모델은 `--model` 인자로만 정한다.
 * - `CLAUDE_CODE_USE_*`: Bedrock·Vertex·Foundry 등 다른 공급자로 돌리는 스위치.
 * 남기는 것: `HOME`·`PATH`·`CLAUDE_CONFIG_DIR`(구독 로그인을 읽는 길), 프록시 변수, 그리고 `CLAUDE_CODE_OAUTH_TOKEN`
 * (구독 토큰이라 과금 경로가 구독 밖으로 나가지 않는다. 서비스 계정처럼 키체인을 못 쓰는 환경의 로그인 수단이다).
 */
export const AI_ENV_REMOVED_PREFIXES = ["ANTHROPIC_", "CLAUDE_CODE_USE_"] as const;
/** 접두로 잡히지 않는 것: 중첩 실행 표식, Bedrock 인증 토큰. */
export const AI_ENV_REMOVED = ["CLAUDECODE", "AWS_BEARER_TOKEN_BEDROCK"] as const;

const MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const REASON_DETAIL_MAX = 200;

export type AiFailureCode =
  | "off" // AI_MODE=off
  | "config" // AI_MODE 값 오류, 테스트 환경에서 실제 CLI 경로
  | "fake_fail" // fake 모드의 실패 흉내
  | "spawn" // 실행 파일을 띄우지 못함(없음·권한)
  | "timeout"
  | "busy" // 줄이 차서 받지 않음(실행하지 않았다)
  | "exit" // exit code ≠ 0 (로그인 없음·한도 등)
  | "parse" // stdout 이 JSON 이 아님
  | "is_error" // JSON 의 is_error 가 false 가 아님
  | "empty"; // result 가 비어 있지 않은 문자열이 아님

export type AiRequest = {
  /** 시스템 프롬프트. argv 로 가므로 짧게 쓴다(스냅샷 등 데이터는 넣지 않는다). */
  system: string;
  /** 사용자 프롬프트(스냅샷 JSON 포함). stdin 으로 보낸다. */
  prompt: string;
  /** fake 모드 전용: 비어 있지 않으면 이 사유로 실패를 흉내 낸다(`app_setting.ai_fake_fail` 값을 넘긴다). cli 모드는 무시한다. */
  fakeFail?: string | null;
};

export type AiSuccess = { ok: true; text: string; mode: AiMode; model: string; durationMs: number };
export type AiFailure = { ok: false; reason: string; code: AiFailureCode; mode: AiMode | null; model: string };
export type AiResult = AiSuccess | AiFailure;

type Env = Record<string, string | undefined>;

function isTestEnv(env: Env): boolean {
  return Boolean(env.VITEST) || env.E2E === "1";
}

/**
 * 모드 결정. `AI_MODE`가 있으면 그 값(cli·fake·off 가 아니면 null — 부르는 쪽이 실패로 처리하고 cli 로 떨어지지 않는다),
 * 없으면 vitest(`VITEST`)·E2E 서버(`E2E=1`)는 fake, 그 밖에는 cli.
 */
export function resolveAiMode(env: Env = process.env): AiMode | null {
  const raw = env.AI_MODE;
  if (raw !== undefined && raw !== "") {
    return (AI_MODES as readonly string[]).includes(raw) ? (raw as AiMode) : null;
  }
  return isTestEnv(env) ? "fake" : "cli";
}

export type AiConfig = { mode: AiMode | null; cliPath: string; model: string; timeoutMs: number; maxWaiting: number };

export function resolveAiConfig(env: Env = process.env): AiConfig {
  const timeout = Number(env.AI_TIMEOUT_MS);
  const waitingRaw = env.AI_MAX_WAITING ?? "";
  const waiting = /^\d+$/.test(waitingRaw) ? Number(waitingRaw) : DEFAULT_AI_MAX_WAITING;
  return {
    mode: resolveAiMode(env),
    cliPath: env.AI_CLI_PATH || DEFAULT_AI_CLI_PATH,
    model: env.AI_MODEL || DEFAULT_AI_MODEL,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? Math.floor(timeout) : DEFAULT_AI_TIMEOUT_MS,
    maxWaiting: waiting,
  };
}

/** CLI 인자 배열(shell 을 거치지 않는다). 프롬프트는 여기 없고 stdin 으로 간다. `--bare`는 구독 로그인을 읽지 않아 쓰지 않는다. */
export function buildCliArgs(system: string, model: string): string[] {
  return [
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
    system,
    "--model",
    model,
  ];
}

/** 자식 프로세스에 넘길 env: 부모 env 에서 `AI_ENV_REMOVED_PREFIXES`로 시작하는 것과 `AI_ENV_REMOVED`를 뺀 것. */
export function buildChildEnv(env: Env = process.env): NodeJS.ProcessEnv {
  const child: Env = {};
  for (const [key, value] of Object.entries(env)) {
    if (AI_ENV_REMOVED_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    if ((AI_ENV_REMOVED as readonly string[]).includes(key)) continue;
    child[key] = value;
  }
  return child as NodeJS.ProcessEnv;
}

function clip(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > REASON_DETAIL_MAX ? `${flat.slice(0, REASON_DETAIL_MAX)}…` : flat;
}

type Judged = { ok: true; text: string } | { ok: false; code: AiFailureCode; reason: string };

/**
 * CLI 결과 판정. 성공 = exit 0 + stdout JSON 파싱 + `is_error === false` + `result`가 비어 있지 않은 문자열.
 * 넷 중 하나라도 어긋나면 실패다. exit ≠ 0 이어도 stdout 의 `result`(예: 로그인 안내)가 읽히면 사유에 붙인다.
 */
export function judgeCliOutput(exitCode: number | null, stdout: string, stderr = ""): Judged {
  let parsed: unknown = undefined;
  let parseFailed = false;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    parseFailed = true;
  }
  const body = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  const resultText = body && typeof body.result === "string" ? body.result : "";

  if (exitCode !== 0) {
    const detail = clip(resultText || stderr);
    return { ok: false, code: "exit", reason: `AI 실행이 오류로 끝났습니다(종료 코드 ${exitCode ?? "없음"})${detail ? `: ${detail}` : "."}` };
  }
  if (parseFailed || !body) {
    return { ok: false, code: "parse", reason: "AI 응답을 읽을 수 없습니다(JSON 형식이 아님)." };
  }
  if (body.is_error !== false) {
    const detail = clip(resultText);
    return { ok: false, code: "is_error", reason: `AI 가 오류를 돌려주었습니다${detail ? `: ${detail}` : "."}` };
  }
  if (resultText.trim() === "") {
    return { ok: false, code: "empty", reason: "AI 응답이 비어 있습니다." };
  }
  return { ok: true, text: resultText };
}

// ── 동시 실행 1개 ────────────────────────────────────────────────────────────
// 대기열은 globalThis 에 둔다: Next 빌드에서 Route Handler(/api/ai/chat)와 Server Action(보고 생성)이 이 모듈의
// 사본을 따로 가질 수 있는데, 그래도 "프로세스 전체에서 한 번에 1개"가 지켜져야 한다(lib/db.ts 의 풀과 같은 방식).
// `pending` = 줄에 들어와 아직 끝나지 않은 호출(실행 중 1 + 대기). 1 + `maxWaiting`에 이르면 더 받지 않는다:
// 받는 대로 세우면 각자 최대 타임아웃씩 직렬로 쌓여 응답이 몇 분씩 늦어지고 구독 한도를 함께 쓴다.
type QueueState = { tail: Promise<void>; active: number; peak: number; pending: number };
const globalForAi = globalThis as unknown as { __oneflowAiQueue?: Partial<QueueState> };
function queueState(): QueueState {
  const state = (globalForAi.__oneflowAiQueue ??= {});
  // 칸마다 채운다: dev 의 모듈 다시 읽기로 옛 모양의 객체가 남아 있어도 숫자가 NaN 이 되지 않게 한다.
  state.tail ??= Promise.resolve();
  state.active ??= 0;
  state.peak ??= 0;
  state.pending ??= 0;
  return state as QueueState;
}

/** 줄에 세운다. 자리가 없으면(실행 중 1 + 대기 `maxWaiting`) 세우지 않고 null 을 준다. */
function enqueue<T>(job: () => Promise<T>, maxWaiting: number): Promise<T> | null {
  const state = queueState();
  if (state.pending >= 1 + maxWaiting) return null;
  state.pending += 1;
  const run = state.tail.then(job).finally(() => {
    state.pending -= 1;
  });
  state.tail = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** 테스트용: 지금 돌고 있는 실제 호출 수, 지금까지의 최대 동시 실행 수, 줄에 있는 호출 수(실행 중 + 대기). */
export function aiQueueStats(): { active: number; peak: number; pending: number } {
  const state = queueState();
  return { active: state.active, peak: state.peak, pending: state.pending };
}

type RawRun =
  | { kind: "done"; exitCode: number | null; stdout: string; stderr: string }
  | { kind: "timeout" }
  | { kind: "spawn_error"; message: string };

function runProcess(cliPath: string, args: string[], prompt: string, cwd: string, timeoutMs: number): Promise<RawRun> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const settle = (value: RawRun) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };

    let child;
    try {
      child = spawn(cliPath, args, { cwd, env: buildChildEnv(), stdio: ["pipe", "pipe", "pipe"], shell: false });
    } catch (error) {
      settle({ kind: "spawn_error", message: error instanceof Error ? error.message : String(error) });
      return;
    }

    let stdout = "";
    let stdoutBytes = 0;
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk);
      if (stdoutBytes <= MAX_STDOUT_BYTES) stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 8192) stderr += chunk;
    });
    // 스트림 오류(일찍 끝난 자식에 쓰기 등)가 처리되지 않은 오류로 번지지 않게 한다. 결과는 close·error 가 정한다.
    child.stdout.on("error", () => undefined);
    child.stderr.on("error", () => undefined);
    child.stdin.on("error", () => undefined);

    child.on("error", (error) => settle({ kind: "spawn_error", message: error.message }));
    child.on("close", (code) => settle({ kind: "done", exitCode: code, stdout, stderr }));

    // 타임아웃이면 죽이고 바로 끝낸다(손자 프로세스가 파이프를 쥐고 있으면 close 가 오지 않을 수 있다).
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
      settle({ kind: "timeout" });
    }, timeoutMs);

    child.stdin.end(prompt, "utf8");
  });
}

async function runCli(request: AiRequest, config: AiConfig): Promise<AiResult> {
  const base = { mode: "cli" as const, model: config.model };
  const started = Date.now();
  let cwd: string | null = null;
  const state = queueState();
  state.active += 1;
  state.peak = Math.max(state.peak, state.active);
  try {
    // 빈 임시 폴더에서 실행한다(프로젝트의 CLAUDE.md·설정을 읽지 않게).
    cwd = await mkdtemp(path.join(tmpdir(), "oneflow-ai-"));
    const raw = await runProcess(config.cliPath, buildCliArgs(request.system, config.model), request.prompt, cwd, config.timeoutMs);
    if (raw.kind === "spawn_error") {
      return { ok: false, ...base, code: "spawn", reason: `AI 실행 파일을 실행하지 못했습니다: ${clip(raw.message)}` };
    }
    if (raw.kind === "timeout") {
      return { ok: false, ...base, code: "timeout", reason: `AI 응답 시간이 초과되었습니다(${Math.round(config.timeoutMs / 1000)}초).` };
    }
    const judged = judgeCliOutput(raw.exitCode, raw.stdout, raw.stderr);
    if (!judged.ok) return { ok: false, ...base, code: judged.code, reason: judged.reason };
    return { ok: true, ...base, text: judged.text, durationMs: Date.now() - started };
  } catch (error) {
    return { ok: false, ...base, code: "spawn", reason: `AI 실행을 준비하지 못했습니다: ${clip(error instanceof Error ? error.message : String(error))}` };
  } finally {
    state.active -= 1;
    if (cwd) await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** fake 모드의 결정적 응답. 같은 (system, prompt)면 항상 같은 글자다. */
export function fakeAiText(request: Pick<AiRequest, "system" | "prompt">): string {
  const digest = createHash("sha256").update(request.system).update("\n").update(request.prompt).digest("hex").slice(0, 8);
  return `${AI_FAKE_PREFIX} 입력 ${request.prompt.length}자(확인값 ${digest})를 받았습니다. 실제 모델을 부르지 않은 시험용 문장입니다.`;
}

function runFake(request: AiRequest, config: AiConfig, env: Env): AiResult {
  const base = { mode: "fake" as const, model: config.model };
  const forced = request.fakeFail?.trim() || env.AI_FAKE_FAIL?.trim() || (request.prompt.includes(AI_FAKE_FAIL_MARKER) ? "실패 표식" : "");
  if (forced) return { ok: false, ...base, code: "fake_fail", reason: `모의 실패: ${clip(forced)}` };
  return { ok: true, ...base, text: fakeAiText(request), durationMs: 0 };
}

/**
 * 모델을 한 번 부른다. 던지지 않는다.
 * 렌더 경로에서 부르지 않는다(Server Action·Route Handler 에서만). DB 트랜잭션·잠금을 쥔 채로 부르지 않는다.
 */
export async function runAi(request: AiRequest): Promise<AiResult> {
  const env: Env = process.env;
  const config = resolveAiConfig(env);
  try {
    if (config.mode === null) {
      return { ok: false, mode: null, model: config.model, code: "config", reason: "AI_MODE 값이 잘못되었습니다(cli · fake · off 중 하나)." };
    }
    if (config.mode === "off") {
      return { ok: false, mode: "off", model: config.model, code: "off", reason: "AI 기능이 꺼져 있습니다(AI_MODE=off)." };
    }
    if (config.mode === "fake") return runFake(request, config, env);
    if (isTestEnv(env) && (!env.AI_CLI_PATH || path.resolve(env.AI_CLI_PATH) === path.resolve(DEFAULT_AI_CLI_PATH))) {
      return {
        ok: false,
        mode: "cli",
        model: config.model,
        code: "config",
        reason: "테스트 환경에서는 실제 AI 실행 파일을 부르지 않습니다(AI_CLI_PATH 를 시험용 실행 파일로 지정).",
      };
    }
    const queued = enqueue(() => runCli(request, config), config.maxWaiting);
    if (!queued) return { ok: false, mode: "cli", model: config.model, code: "busy", reason: AI_BUSY_MESSAGE };
    return await queued;
  } catch (error) {
    return {
      ok: false,
      mode: config.mode,
      model: config.model,
      code: "spawn",
      reason: `AI 호출 중 오류가 났습니다: ${clip(error instanceof Error ? error.message : String(error))}`,
    };
  }
}
