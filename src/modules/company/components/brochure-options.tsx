"use client";

import { useRouter } from "next/navigation";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { saveBrochureOptionsAction } from "../actions";

/**
 * 회사소개서 구성: 조직(부서별 담당자) 구역을 넣을지 정한다. 내용은 조직도(/duties)의 현재 배정에서 그대로 온다.
 * 저장하면 미리보기를 새로 만든다(frameKey 가 바뀌어 iframe 이 다시 뜬다).
 */
export function BrochureOptions({ includeOrg }: { includeOrg: boolean }) {
  const router = useRouter();
  return (
    <ActionForm action={saveBrochureOptionsAction} onSuccess={() => router.refresh()} className="flex flex-wrap items-center gap-3">
      {() => (
        <>
          <label className="flex min-h-11 items-center gap-2 text-sm text-ink">
            <input type="checkbox" name="includeOrg" defaultChecked={includeOrg} className="size-4" data-testid="brochure-include-org" />
            조직 및 부서별 담당자 넣기
          </label>
          <ActionSubmit variant="secondary">구성 저장</ActionSubmit>
        </>
      )}
    </ActionForm>
  );
}
