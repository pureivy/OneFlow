/**
 * Next 요청 컨텍스트 흉내(통합 테스트 전용). Server Action·lib/auth 를 Next 서버 없이 직접 부를 때 쓴다.
 *
 * 테스트 파일 맨 위에 아래 네 줄을 둔다(vi.mock 은 파일마다 선언해야 한다).
 *   vi.mock("server-only", () => ({}));
 *   vi.mock("next/headers", async () => (await import("../helpers/next-context")).headersMock);
 *   vi.mock("next/navigation", async () => (await import("../helpers/next-context")).navigationMock);
 *   vi.mock("next/cache", async () => (await import("../helpers/next-context")).cacheMock);
 * 그 뒤 setRequestToken(세션 토큰 | null) 으로 "누가 요청했는지"를 정한다.
 */
const SESSION_COOKIE = "oneflow_session";

const state: { token: string | null } = { token: null };

/** 이 요청의 세션 쿠키 값. null 이면 비로그인. */
export function setRequestToken(token: string | null): void {
  state.token = token;
}

export function currentRequestToken(): string | null {
  return state.token;
}

/** redirect() 가 던지는 신호 */
export class RedirectSignal extends Error {
  constructor(public readonly path: string) {
    super(`redirect:${path}`);
    this.name = "RedirectSignal";
  }
}

export const headersMock = {
  cookies: async () => ({
    get: (name: string) => (name === SESSION_COOKIE && state.token ? { name, value: state.token } : undefined),
    has: (name: string) => name === SESSION_COOKIE && state.token !== null,
    set: (name: string, value: string) => {
      if (name === SESSION_COOKIE) state.token = value;
    },
    delete: (name: string) => {
      if (name === SESSION_COOKIE) state.token = null;
    },
  }),
};

export const navigationMock = {
  redirect: (path: string): never => {
    throw new RedirectSignal(path);
  },
  unstable_rethrow: (error: unknown): void => {
    if (error instanceof RedirectSignal) throw error;
  },
};

export const cacheMock = {
  revalidatePath: (): void => {},
  revalidateTag: (): void => {},
  updateTag: (): void => {},
  refresh: (): void => {},
};
