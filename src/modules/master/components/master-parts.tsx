"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/lib/action";
import { ActionForm, ActionSubmit } from "./action-form";

export function ActiveBadge({ active }: { active: boolean }) {
  return active ? <Badge tone="success">사용</Badge> : <Badge>사용 안 함</Badge>;
}

/**
 * 목록 + 옆 패널의 열림 상태. id 가 null 이면 새로 등록, 숫자면 그 행 수정.
 * nonce 는 열 때마다 바뀌어 폼 상태(입력값·오류)를 새로 시작하게 한다.
 */
export type PanelState = { id: number | null; nonce: number } | null;

export function usePanel() {
  const [panel, setPanel] = React.useState<PanelState>(null);
  const openNew = React.useCallback(() => setPanel((p) => ({ id: null, nonce: (p?.nonce ?? 0) + 1 })), []);
  const openRow = React.useCallback((id: number) => setPanel((p) => ({ id, nonce: (p?.nonce ?? 0) + 1 })), []);
  const close = React.useCallback(() => setPanel(null), []);
  return { panel, openNew, openRow, close };
}

/** 목록 위 한 줄: 왼쪽에 검색·필터, 오른쪽에 "새로 등록" */
export function MasterToolbar({
  filter,
  count,
  createLabel,
  onCreate,
}: {
  filter: React.ReactNode;
  count: number;
  createLabel: string;
  /** 없으면 등록 버튼을 보이지 않는다(수정 권한 없음). */
  onCreate?: () => void;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
      {filter}
      <div className="flex items-center gap-3">
        <span className="text-sm text-muted" data-testid="master-count">{count}건</span>
        {onCreate ? <Button onClick={onCreate}>{createLabel}</Button> : null}
      </div>
    </div>
  );
}

/** 행을 여는 버튼(이름 칸에 둔다). 키보드로도 열 수 있다. */
export function RowOpenButton({ onOpen, children }: { onOpen: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
      className="rounded-sm text-left font-medium text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      {children}
    </button>
  );
}

export function PanelSection({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="mt-6 border-t border-line pt-5">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      {description ? <p className="mt-1 text-sm text-muted">{description}</p> : null}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** 삭제 대신 쓰는 "사용 중지 / 다시 사용" 전환 */
export function ActiveToggle({
  id,
  isActive,
  action,
  onDone,
}: {
  id: number;
  isActive: boolean;
  action: (prev: ActionResult | null, formData: FormData) => Promise<ActionResult>;
  onDone: () => void;
}) {
  return (
    <PanelSection
      title={isActive ? "사용 중지" : "다시 사용"}
      description={
        isActive
          ? "삭제하지 않고 사용 안 함으로 바꿉니다. 지난 기록은 그대로 남고, 새로 고르는 목록에서만 빠집니다."
          : "다시 사용하도록 되돌립니다."
      }
    >
      <ActionForm action={action} onSuccess={onDone} className="flex flex-col items-start gap-3">
        {() => (
          <>
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="isActive" value={isActive ? "false" : "true"} />
            <ActionSubmit variant={isActive ? "danger" : "secondary"} pendingText="처리 중…">
              {isActive ? "사용 중지" : "다시 사용"}
            </ActionSubmit>
          </>
        )}
      </ActionForm>
    </PanelSection>
  );
}

/** 폼 안의 체크박스 한 줄 */
export function CheckField({
  name,
  label,
  defaultChecked,
  hint,
}: {
  name: string;
  label: string;
  defaultChecked?: boolean;
  hint?: string;
}) {
  const id = React.useId();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <input id={id} type="checkbox" name={name} defaultChecked={defaultChecked} className="size-4 accent-primary" />
        <label htmlFor={id} className="text-sm font-medium text-ink">{label}</label>
      </div>
      {hint ? <p className="text-sm text-muted">{hint}</p> : null}
    </div>
  );
}
