"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { formToObject, runAction, type ActionResult } from "@/lib/action";
import { requireActionUser } from "@/lib/auth";
import { can, ForbiddenError } from "@/lib/authz";
import { now, today } from "@/lib/clock";
import { getDb } from "@/lib/db";
import { IMPORT_KINDS, IMPORT_LABELS, MAX_IMPORT_CHARS, type ImportResult } from "./import-format";
import { importCsv } from "./import-service";

const importSchema = z.object({
  kind: z.enum(IMPORT_KINDS, { error: "가져올 자료의 종류를 선택해 주세요." }),
  mode: z.enum(["preview", "commit"], { error: "요청을 처리할 수 없습니다." }),
  csv: z.string({ error: "파일을 선택해 주세요." }).min(1, "파일을 선택해 주세요.").max(MAX_IMPORT_CHARS, "파일이 너무 큽니다. 나눠서 올려 주세요."),
});

/**
 * 가져오기(M11): 고정 양식 CSV 로 품목·거래처·기초재고를 새로 등록한다. `import.run`(대표, 관리 부서장, 시스템 관리자).
 * 기초재고는 원장을 쓰므로 `inventory.opening` 도 있어야 하고, 단가는 금액 권한자(view_amount)의 것만 적는다.
 * - mode "preview": 검증 결과(줄별 오류)만 돌려주고 아무것도 남기지 않는다.
 * - mode "commit": 같은 검증을 다시 한 뒤, 오류가 하나도 없을 때만 한 트랜잭션으로 등록한다(전부 성공 또는 전부 실패).
 * 파일은 브라우저가 글로 읽어(`csv`) 보낸다. 결과는 `data` 로 돌려준다(줄 번호·표시 이름·오류 문구뿐이다).
 */
export async function importCsvAction(_prev: ActionResult<ImportResult> | null, formData: FormData): Promise<ActionResult<ImportResult>> {
  return runAction<ImportResult>(async () => {
    const user = await requireActionUser("import.run");
    const input = importSchema.parse(formToObject(formData));
    if (input.kind === "opening" && !can(user, "inventory.opening")) throw new ForbiddenError();
    const [at, todayStr] = [await now(), await today()];
    const result = await importCsv(getDb(), { kind: input.kind, text: input.csv, actor: user, canCost: can(user, "view_amount"), commit: input.mode === "commit", today: todayStr, now: at });
    if (result.committed) {
      revalidatePath("/master");
      revalidatePath("/inventory");
      revalidatePath("/dashboard");
      return { ok: true, message: `${IMPORT_LABELS[input.kind]} ${result.okCount}건을 등록했습니다.`, data: result };
    }
    return { ok: true, data: result };
  });
}
