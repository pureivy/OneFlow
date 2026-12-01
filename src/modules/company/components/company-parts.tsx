"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FormMessage } from "@/components/ui/form-message";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import type { ActionResult } from "@/lib/action";
import { FILE_TYPES, fileUrl, IMAGE_SHRINK_BYTES, MAX_UPLOAD_BYTES, MAX_UPLOAD_LABEL, UPLOAD_TOO_LARGE_MESSAGE, type FileMime } from "@/lib/file-types";
import { ActionForm, ActionSubmit, type FieldErrors } from "@/modules/master/components/action-form";
import { CheckField, PanelSection } from "@/modules/master/components/master-parts";

type FormAction = (prev: ActionResult | null, formData: FormData) => Promise<ActionResult>;

export function BrochureBadge({ shown }: { shown: boolean }) {
  return shown ? <Badge tone="primary">노출</Badge> : null;
}

/** 등록·수정 폼 끝에 공통으로 두는 "소개서 노출" + "표시 순서" */
export function BrochureFields({
  idPrefix,
  showInBrochure,
  sortOrder,
  errors,
  withSortOrder = true,
}: {
  idPrefix: string;
  showInBrochure: boolean;
  sortOrder?: number;
  errors: FieldErrors;
  withSortOrder?: boolean;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <CheckField name="showInBrochure" label="회사소개서에 노출" defaultChecked={showInBrochure} hint="체크한 항목만 회사소개서에 나옵니다." />
      {withSortOrder ? (
        <Field label="표시 순서" htmlFor={`${idPrefix}-sort`} hint="작은 수가 먼저 나옵니다." error={errors?.sortOrder}>
          <Input id={`${idPrefix}-sort`} name="sortOrder" inputMode="numeric" defaultValue={sortOrder ?? 0} maxLength={4} />
        </Field>
      ) : null}
    </div>
  );
}

/** 패널 아래의 삭제 구역. 누르면 확인 대화상자를 거친다. */
export function DeleteRecord({ id, action, what, onDone }: { id: number; action: FormAction; what: string; onDone: () => void }) {
  const [open, setOpen] = React.useState(false);
  return (
    <PanelSection title="삭제" description="지우면 목록과 회사소개서에서 사라집니다. 지운 내용은 변경 기록에 남습니다.">
      <Button variant="danger" onClick={() => setOpen(true)}>
        삭제
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`${what}을(를) 삭제할까요?`} description="삭제한 뒤에는 되돌릴 수 없습니다.">
        <ActionForm
          action={action}
          onSuccess={() => {
            setOpen(false);
            onDone();
          }}
          className="flex flex-col gap-3"
        >
          {() => (
            <>
              <input type="hidden" name="id" value={id} />
              <div className="flex flex-wrap justify-end gap-2">
                <Button variant="secondary" onClick={() => setOpen(false)}>
                  취소
                </Button>
                <ActionSubmit variant="danger" pendingText="삭제 중…">
                  삭제
                </ActionSubmit>
              </div>
            </>
          )}
        </ActionForm>
      </Dialog>
    </PanelSection>
  );
}

/**
 * 큰 사진(IMAGE_SHRINK_BYTES 초과)을 올리기 전에 브라우저에서 줄인다(긴 변 1600px → 그래도 크면 더 줄인다). JPEG 로 바꾼다.
 * 작은 사진과 그림이 아닌 파일(PDF)은 그대로 돌려준다. 줄이지 못한 사진도 올리기 한도 안이면 그대로 돌려준다.
 * 올리기 한도(MAX_UPLOAD_BYTES)를 넘는데 줄일 수 없으면 null.
 */
async function shrinkImage(file: File): Promise<File | null> {
  const asIs = file.size <= MAX_UPLOAD_BYTES ? file : null;
  if (file.type !== "image/png" && file.type !== "image/jpeg") return asIs;
  if (file.size <= IMAGE_SHRINK_BYTES) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return asIs;
  }
  try {
    for (const edge of [1600, 1200, 800]) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) return asIs;
      // 투명한 PNG 가 JPEG 에서 검게 나오지 않게 흰 바탕을 깐다.
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
      if (blob && blob.size <= IMAGE_SHRINK_BYTES) {
        return new File([blob], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" });
      }
    }
    return asIs;
  } finally {
    bitmap.close();
  }
}

export type CurrentFile = { storageKey: string; fileName: string; mimeType: string } | null;

/**
 * 첨부 1건 올리기·바꾸기·지우기. 올리면 이전 파일을 대신한다.
 * ownerId 가 있으면 폼에 id 로 함께 보낸다(인증서 사본·제품 사진). 로고는 없다.
 */
export function FileUpload({
  label,
  accept,
  current,
  ownerId,
  uploadAction,
  removeAction,
  canEdit,
}: {
  label: string;
  accept: readonly FileMime[];
  current: CurrentFile;
  ownerId?: number;
  uploadAction: FormAction;
  removeAction: FormAction;
  canEdit: boolean;
}) {
  const toast = useToast();
  const inputId = React.useId();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, startTransition] = React.useTransition();
  const typeLabels = accept.map((mime) => FILE_TYPES[mime].label).join("·");
  const onlyImages = accept.every((mime) => mime !== "application/pdf");

  function run(action: FormAction, build: () => Promise<FormData | string>) {
    setError(null);
    startTransition(async () => {
      try {
        const formData = await build();
        if (typeof formData === "string") {
          setError(formData);
          return;
        }
        const result = await action(null, formData);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        if (result.message) toast.success(result.message);
        if (inputRef.current) inputRef.current.value = "";
      } catch {
        // 요청 본문이 서버 한도를 넘으면 응답 없이 끊긴다.
        setError(`올리지 못했습니다. 파일 크기(${MAX_UPLOAD_LABEL} 이하)와 연결 상태를 확인해 주세요.`);
      }
    });
  }

  function withOwner(formData: FormData): FormData {
    if (ownerId !== undefined) formData.set("id", String(ownerId));
    return formData;
  }

  const upload = () =>
    run(uploadAction, async () => {
      const picked = inputRef.current?.files?.[0];
      if (!picked) return "파일을 선택해 주세요.";
      const file = await shrinkImage(picked);
      if (!file) return UPLOAD_TOO_LARGE_MESSAGE;
      const formData = withOwner(new FormData());
      formData.set("file", file);
      return formData;
    });

  const remove = () => run(removeAction, async () => withOwner(new FormData()));

  return (
    <div className="flex flex-col gap-3" data-testid="file-upload">
      {current ? (
        <div className="flex flex-wrap items-center gap-3">
          {current.mimeType.startsWith("image/") ? (
            // eslint-disable-next-line @next/next/no-img-element -- 로그인 쿠키로 보호된 첨부라 next/image 최적화 경로를 쓰지 않는다
            <img src={fileUrl(current.storageKey)} alt={label} className="h-24 max-w-full rounded-md border border-line bg-subtle object-contain" />
          ) : null}
          <a href={fileUrl(current.storageKey)} target="_blank" rel="noreferrer" className="min-w-0 break-all text-sm font-medium text-primary hover:underline">
            {current.fileName}
          </a>
        </div>
      ) : (
        <p className="text-sm text-muted">올린 파일이 없습니다.</p>
      )}
      {canEdit ? (
        <>
          <Field
            label={current ? `바꿀 ${label} 파일` : `${label} 파일`}
            htmlFor={inputId}
            hint={`${typeLabels} 파일, ${MAX_UPLOAD_LABEL} 이하. 큰 사진은 자동으로 줄여서 올립니다${onlyImages ? "." : "(PDF 는 줄이지 않습니다)."}`}
          >
            <input
              id={inputId}
              ref={inputRef}
              type="file"
              accept={accept.join(",")}
              disabled={pending}
              className="block w-full min-w-0 text-sm text-ink file:mr-3 file:h-9 file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:text-sm file:font-medium"
            />
          </Field>
          {error ? <FormMessage state={{ ok: false, error }} /> : null}
          <div className="flex flex-wrap gap-2">
            <Button onClick={upload} disabled={pending} aria-busy={pending}>
              {pending ? "처리 중…" : "올리기"}
            </Button>
            {current ? (
              <Button variant="secondary" onClick={remove} disabled={pending}>
                파일 지우기
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

/** 목록 위의 안내 한 줄 + (권한이 있으면) 등록 버튼 */
export function ListToolbar({ count, createLabel, onCreate, children }: { count: number; createLabel?: string; onCreate?: () => void; children?: React.ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 text-sm text-muted">{children}</div>
      <div className="flex items-center gap-3">
        <span className="text-sm text-muted" data-testid="company-count">{count}건</span>
        {onCreate && createLabel ? <Button onClick={onCreate}>{createLabel}</Button> : null}
      </div>
    </div>
  );
}
