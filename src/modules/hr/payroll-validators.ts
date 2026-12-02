import { z } from "zod";
import { jsonLinesField } from "@/modules/inventory/validators";
import { checkbox, optionalDate, optionalText, requiredId, requiredText } from "@/modules/master/validators";
import { isPayMonth, MAX_PAYROLL_IMPORT_CHARS, MAX_PAYROLL_NOTE } from "./payroll-labels";

/**
 * 급여(M14) 폼 검증. 서버 전용 import 가 없다. 금액은 문자열 그대로 service 로 넘기고 service(`normalizeSlipItems`)가 검사한다
 * (CSV 가져오기와 같은 검사를 쓰려고 zod 로 다시 쓰지 않았다).
 */
const runId = requiredId("급여 월을 찾을 수 없습니다. 화면을 새로 고쳐 주세요.");

export const createRunSchema = z.object({
  month: z.string({ error: "급여 월을 선택해 주세요." }).trim().refine(isPayMonth, "급여 월을 선택해 주세요."),
  payOn: optionalDate,
  note: optionalText(MAX_PAYROLL_NOTE),
});

export const runInfoSchema = z.object({ runId, payOn: optionalDate, note: optionalText(MAX_PAYROLL_NOTE) });
export const runIdSchema = z.object({ runId });

export const slipSchema = z.object({
  runId,
  employeeId: requiredId("직원을 찾을 수 없습니다."),
  items: jsonLinesField,
  expectedNet: optionalText(30),
  note: optionalText(MAX_PAYROLL_NOTE),
});

export const slipDeleteSchema = z.object({ runId, employeeId: requiredId("직원을 찾을 수 없습니다.") });

export const confirmSchema = z.object({ runId, ackMissingOut: checkbox });
export const unlockSchema = z.object({ runId, reason: requiredText(200, "마감 해제 사유를 입력해 주세요.") });

export const importSchema = z.object({
  runId,
  mode: z.enum(["preview", "commit"], { error: "요청을 처리할 수 없습니다." }),
  csv: z.string({ error: "파일을 선택해 주세요." }).min(1, "파일을 선택해 주세요.").max(MAX_PAYROLL_IMPORT_CHARS, "파일이 너무 큽니다."),
});

export const officerSchema = z.object({ userId: requiredId("계정을 찾을 수 없습니다."), designate: z.enum(["on", "off"], { error: "요청을 처리할 수 없습니다." }) });
export const slipHoldSchema = z.object({ userId: requiredId("계정을 찾을 수 없습니다.") });
