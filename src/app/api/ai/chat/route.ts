import { getCurrentUser } from "@/lib/auth";
import { today } from "@/lib/clock";
import { canUseAi } from "@/modules/ai/access";
import { CHAT_UNAVAILABLE_MESSAGE } from "@/modules/ai/labels";
import { answerQuestion } from "@/modules/ai/service";
import { chatRequestSchema } from "@/modules/ai/validators";

/**
 * 경영 질의응답(M12). POST JSON `{ question, history? }` → JSON `{ ok, answer, source }`(스트리밍 없음).
 * - 순서: 로그인(401. 쿠키가 아예 없으면 proxy 가 먼저 401) → 권한 report.view + view_amount(403, 현장 단말 포함)
 *   → 본문 크기·JSON·zod(400) → 오늘 기준 스냅샷 + 모델 **단일 호출**.
 * - 대화는 저장하지 않는다. 이전 문답은 브라우저가 보내 준 것 몇 개만 프롬프트에 넣는다.
 * - 모델 호출이 실패해도 200 이고 `{ ok: false, answer: "지금은 답할 수 없습니다.", reason, source: "none" }`이다
 *   (숫자 표는 질의응답 화면이 모델과 무관하게 따로 그린다).
 * - 세션 쿠키가 SameSite=Lax 라 다른 사이트에서 보낸 POST 에는 쿠키가 실리지 않는다.
 */
const MAX_BODY_CHARS = 64_000;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return json({ ok: false, error: "로그인이 필요합니다." }, 401);
  if (!canUseAi(user)) return json({ ok: false, error: "권한이 없습니다." }, 403);

  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) return json({ ok: false, error: "요청이 너무 깁니다." }, 400);
    body = JSON.parse(text);
  } catch {
    return json({ ok: false, error: "요청 형식이 올바르지 않습니다." }, 400);
  }
  const parsed = chatRequestSchema.safeParse(body);
  if (!parsed.success) return json({ ok: false, error: parsed.error.issues[0]?.message ?? "입력값을 확인해 주세요." }, 400);

  const result = await answerQuestion({ userId: user.id, question: parsed.data.question, history: parsed.data.history, today: await today() });
  if (!result.ok) return json({ ok: false, answer: CHAT_UNAVAILABLE_MESSAGE, reason: result.reason, source: "none" });
  return json({ ok: true, answer: result.answer, source: "ai" });
}
