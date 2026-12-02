"use server";

import { revalidatePath } from "next/cache";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { ForbiddenError } from "@/lib/authz";
import { now, today } from "@/lib/clock";
import { canUseAi } from "./access";
import { REPORT_KIND_LABELS, TEMPLATE_FALLBACK_MESSAGE } from "./labels";
import { generateReport } from "./service";
import { generateReportSchema } from "./validators";

/**
 * AI 보고 생성·다시 생성(M12). 일·주·월 보고와 현황판 요약이 이 액션 하나를 쓴다(`kind`).
 * 순서: 권한(report.view + view_amount) → zod → service(스냅샷 → 모델 호출 → 저장) → revalidatePath.
 * 모델 호출은 여기(버튼)에서만 일어난다. 화면은 저장된 보고만 읽는다.
 * 호출이 실패해도 템플릿 보고가 저장되므로 결과는 ok 이고, 문구로 기본 양식임을 알린다.
 */
export async function generateAiReportAction(_prev: ActionResult | null, formData: FormData): Promise<ActionResult> {
  return runAction(async () => {
    const user = await requireActionUser("report.view");
    if (!canUseAi(user)) throw new ForbiddenError();
    const input = generateReportSchema.parse(formToObject(formData));
    const result = await generateReport({ actor: { id: user.id }, kind: input.kind, date: input.date, today: await today(), now: await now() });
    revalidatePath("/reports");
    revalidatePath("/dashboard");
    if (result.source === "template") return { ok: true, message: `${TEMPLATE_FALLBACK_MESSAGE} (${result.failureReason})` };
    return { ok: true, message: `${REPORT_KIND_LABELS[result.kind]} 생성을 마쳤습니다.` };
  });
}
