"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { CHAT_UNAVAILABLE_MESSAGE, MAX_CHAT_HISTORY, MAX_HISTORY_ANSWER_LENGTH, MAX_QUESTION_LENGTH } from "../labels";

type Turn = { id: number; question: string; answer: string | null; ok: boolean; reason?: string };
type ChatResponse = { ok?: boolean; answer?: string; reason?: string; error?: string };

/**
 * 경영 질의응답(M12). 질문 1건 = `/api/ai/chat` POST 1번(스트리밍 없음). 대화는 저장하지 않고 이 화면의 상태로만 갖는다
 * (화면을 떠나면 사라진다). 성공한 이전 문답 몇 개만 다음 질문에 함께 보낸다.
 * 답은 순수 텍스트로만 그린다. 실패하면 "지금은 답할 수 없습니다"와 사유를 보여 준다(아래 숫자 표는 그대로 있다).
 */
export function ChatPanel() {
  const [turns, setTurns] = React.useState<Turn[]>([]);
  const [question, setQuestion] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const nextId = React.useRef(1);

  async function ask(event: React.FormEvent) {
    event.preventDefault();
    const text = question.trim();
    if (text === "" || pending) return;
    const id = nextId.current++;
    const history = turns
      .filter((t) => t.ok && t.answer !== null)
      .slice(-MAX_CHAT_HISTORY)
      .map((t) => ({ question: t.question, answer: (t.answer ?? "").slice(0, MAX_HISTORY_ANSWER_LENGTH) }));
    setPending(true);
    setQuestion("");
    setTurns((prev) => [...prev, { id, question: text, answer: null, ok: true }]);
    let outcome: Pick<Turn, "answer" | "ok" | "reason">;
    try {
      const response = await fetch("/api/ai/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: text, history }) });
      const body = (await response.json().catch(() => ({}))) as ChatResponse;
      if (response.ok && body.ok && typeof body.answer === "string") outcome = { answer: body.answer, ok: true };
      else outcome = { answer: CHAT_UNAVAILABLE_MESSAGE, ok: false, reason: body.reason ?? body.error ?? `요청이 거부되었습니다(${response.status}).` };
    } catch {
      outcome = { answer: CHAT_UNAVAILABLE_MESSAGE, ok: false, reason: "서버에 연결하지 못했습니다." };
    }
    setTurns((prev) => prev.map((t) => (t.id === id ? { ...t, ...outcome } : t)));
    setPending(false);
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="chat-panel">
      {turns.length > 0 ? (
        <ol className="flex flex-col gap-3" aria-live="polite">
          {turns.map((t) => (
            <li key={t.id} className="min-w-0 rounded-lg border border-line bg-surface px-3 py-3" data-testid="chat-turn">
              <p className="whitespace-pre-wrap break-words text-sm font-medium text-ink" data-testid="chat-question">{t.question}</p>
              {t.answer === null ? (
                <p className="mt-2 text-sm text-muted" data-testid="chat-pending">답을 만드는 중…</p>
              ) : t.ok ? (
                <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-ink" data-testid="chat-answer">{t.answer}</p>
              ) : (
                <div className="mt-2 rounded-md bg-warning-soft px-3 py-2 text-sm text-warning" data-testid="chat-error">
                  <p className="font-medium">{t.answer}</p>
                  <p className="mt-0.5 break-words">사유: {t.reason}</p>
                </div>
              )}
            </li>
          ))}
        </ol>
      ) : null}
      <form onSubmit={ask} className="flex flex-col gap-2">
        <label htmlFor="chat-input" className="text-xs font-medium text-muted">질문</label>
        <Textarea id="chat-input" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={MAX_QUESTION_LENGTH} rows={3} placeholder="예: 이번 달 영업이익과 미수금은 어떤가요?" data-testid="chat-input" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted tabular-nums">{question.length} / {MAX_QUESTION_LENGTH}자</span>
          <Button type="submit" disabled={pending || question.trim() === ""} aria-busy={pending} data-testid="chat-send">{pending ? "답을 만드는 중…" : "질문하기"}</Button>
        </div>
      </form>
    </div>
  );
}
