"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import type { IssuedPassword } from "../actions";
import { resetTerminalPasswordAction, revokeTerminalSessionsAction, setTerminalActiveAction } from "../terminal-actions";

export type TerminalView = { id: number; loginId: string; displayName: string | null; isActive: boolean; mustChangePassword: boolean; sessions: number };

/**
 * 현장 단말 계정 관리(대표·시스템 관리자). 태블릿을 잃어버렸을 때: 사용 중지(로그인 차단) 또는 로그인 끊기, 비밀번호 재설정.
 * 재설정한 임시 비밀번호는 이 화면에 한 번만 보인다.
 */
export function TerminalManager({ terminals }: { terminals: TerminalView[] }) {
  const router = useRouter();
  const [issued, setIssued] = React.useState<IssuedPassword | null>(null);
  if (terminals.length === 0) return <p className="text-sm text-muted">현장 단말 계정이 없습니다.</p>;
  return (
    <div className="flex flex-col gap-3" data-testid="terminal-manager">
      {issued ? (
        <p className="rounded-md bg-primary-soft px-3 py-2 text-sm text-ink" role="status" data-testid="terminal-issued">
          {issued.loginId} 의 임시 비밀번호: <strong className="font-mono">{issued.initialPassword}</strong> — 지금만 보입니다. 단말에서 로그인하면 새 비밀번호로 바꾸게 됩니다.
        </p>
      ) : null}
      <ul className="flex flex-col divide-y divide-line">
        {terminals.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0" data-testid={`terminal-${t.loginId}`}>
            <div className="min-w-0">
              <p className="text-sm font-medium text-ink">
                {t.displayName ?? t.loginId} <span className="text-faint">{t.loginId}</span> {t.isActive ? <Badge tone="success">사용 중</Badge> : <Badge tone="danger">사용 중지</Badge>}
              </p>
              <p className="text-xs text-muted">
                로그인된 단말 {t.sessions}대{t.mustChangePassword ? " · 다음 로그인 때 비밀번호 변경" : ""}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <ActionForm action={revokeTerminalSessionsAction} onSuccess={() => router.refresh()} className="contents">
                {() => (
                  <>
                    <input type="hidden" name="userId" value={t.id} />
                    <ActionSubmit size="sm" variant="secondary" pendingText="끊는 중…" disabled={t.sessions === 0}>로그인 모두 끊기</ActionSubmit>
                  </>
                )}
              </ActionForm>
              <ActionForm<IssuedPassword>
                action={resetTerminalPasswordAction}
                onSuccess={(result) => {
                  setIssued(result.data ?? null);
                  router.refresh();
                }}
                className="contents"
              >
                {() => (
                  <>
                    <input type="hidden" name="userId" value={t.id} />
                    <ActionSubmit size="sm" variant="secondary" pendingText="재설정 중…">비밀번호 재설정</ActionSubmit>
                  </>
                )}
              </ActionForm>
              <ActionForm action={setTerminalActiveAction} onSuccess={() => router.refresh()} className="contents">
                {() => (
                  <>
                    <input type="hidden" name="userId" value={t.id} />
                    {t.isActive ? null : <input type="hidden" name="isActive" value="on" />}
                    <ActionSubmit size="sm" variant={t.isActive ? "danger" : "secondary"} pendingText="처리 중…">{t.isActive ? "사용 중지" : "다시 사용"}</ActionSubmit>
                  </>
                )}
              </ActionForm>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
