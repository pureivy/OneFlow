"use client";

import { useRouter } from "next/navigation";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/label";
import { ActionForm, ActionSubmit } from "@/modules/master/components/action-form";
import { saveInventorySettingsAction } from "../actions";

/** 재고 기준 일수(소비기한 임박·장기재고). "주의 재고"와 현황판이 이 값을 쓴다. */
export function InventorySettingsForm({ expiryWarningDays, longTermDays }: { expiryWarningDays: number; longTermDays: number }) {
  const router = useRouter();
  return (
    <ActionForm action={saveInventorySettingsAction} onSuccess={() => router.refresh()}>
      {(errors) => (
        <>
          <Field label="소비기한 임박 기준(일)" htmlFor="expiryWarningDays" required hint="소비기한이 이 일수 안에 끝나는 LOT 을 임박으로 봅니다." error={errors?.expiryWarningDays}>
            <Input id="expiryWarningDays" name="expiryWarningDays" inputMode="numeric" autoComplete="off" defaultValue={expiryWarningDays} />
          </Field>
          <Field label="장기재고 기준(일)" htmlFor="longTermDays" required hint="입고된 지 이 일수가 넘고 그동안 출고·투입이 없는 LOT 을 장기재고로 봅니다." error={errors?.longTermDays}>
            <Input id="longTermDays" name="longTermDays" inputMode="numeric" autoComplete="off" defaultValue={longTermDays} />
          </Field>
          <div>
            <ActionSubmit>저장</ActionSubmit>
          </div>
        </>
      )}
    </ActionForm>
  );
}
