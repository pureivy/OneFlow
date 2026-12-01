import "server-only";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { ForbiddenError } from "./authz";
import { UserError } from "./errors";

/**
 * Server Action 의 공통 반환 형식. 폼은 useActionState 로 이 값을 받아 메시지를 보여 준다.
 * 반환값은 클라이언트로 직렬화되므로 DB 행을 그대로 담지 않는다.
 */
export type ActionResult<T = undefined> =
  | { ok: true; message?: string; data?: T }
  | { ok: false; error: string; fieldErrors?: Record<string, string[]> };

/**
 * Server Action 본문을 감싼다.
 * - redirect()/notFound() 는 그대로 통과시킨다.
 * - ForbiddenError, UserError, zod 검증 오류는 사용자 메시지로 바꾼다.
 * - 그 밖의 오류는 서버 로그에 남기고 일반 메시지를 돌려준다.
 */
export async function runAction<T = undefined>(fn: () => Promise<ActionResult<T>>): Promise<ActionResult<T>> {
  try {
    return await fn();
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError || error instanceof UserError) {
      return { ok: false, error: error.message };
    }
    if (error instanceof z.ZodError) {
      return { ok: false, error: "입력값을 확인해 주세요.", fieldErrors: z.flattenError(error).fieldErrors as Record<string, string[]> };
    }
    console.error("[action]", error);
    return { ok: false, error: "처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요." };
  }
}

/** FormData → 일반 객체(같은 이름이 여러 개면 마지막 값). 파일은 제외한다. */
export function formToObject(formData: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}
