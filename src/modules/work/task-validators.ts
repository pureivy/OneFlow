import { z } from "zod";
import { PERIOD_PLAN_SCOPES, PERIOD_TYPES, RECURRING_FREQUENCIES } from "@/db/schema";
import { checkbox, optionalDate, optionalId, optionalText, requiredDate, requiredId, requiredText } from "@/modules/master/validators";

/**
 * 업무·업무지시·업무일지·주간/월간 메모·정기업무 템플릿 폼 검증(M3). 클라이언트 컴포넌트도 가져다 쓴다(서버 전용 import 금지).
 * 날짜의 앞뒤 관계(오늘 이전 금지 등)는 오늘 날짜를 아는 service 가 검사한다.
 */
export const TASK_TITLE_MAX = 100;
export const TASK_TEXT_MAX = 2000;

/** /today 의 한 줄 추가. 기한을 비우면 오늘이다. */
export const taskSchema = z.object({
  positionId: requiredId("직무를 골라 주세요."),
  title: requiredText(TASK_TITLE_MAX, "할 일을 입력해 주세요."),
  description: optionalText(TASK_TEXT_MAX),
  dueOn: optionalDate,
});
export type TaskInput = z.infer<typeof taskSchema>;

export const taskDoneSchema = z.object({
  id: requiredId("업무를 찾을 수 없습니다."),
  done: z.enum(["true", "false"], { error: "상태 값이 올바르지 않습니다." }).transform((v) => v === "true"),
});

export const taskIdSchema = z.object({ id: requiredId("업무를 찾을 수 없습니다.") });

/** 업무지시. positionIds 는 폼의 같은 이름 여러 값(formData.getAll)이다. 기한을 비우면 오늘이다. */
export const directiveSchema = z.object({
  title: requiredText(TASK_TITLE_MAX, "지시할 업무를 입력해 주세요."),
  description: optionalText(TASK_TEXT_MAX),
  dueOn: optionalDate,
  positionIds: z
    .array(z.coerce.number().int().positive(), { error: "지시할 직무를 하나 이상 골라 주세요." })
    .min(1, "지시할 직무를 하나 이상 골라 주세요.")
    .max(100, "한 번에 100개 직무까지 지시할 수 있습니다."),
});
export type DirectiveInput = z.infer<typeof directiveSchema>;

export const dailyReportSchema = z.object({
  content: optionalText(TASK_TEXT_MAX),
  issuesText: optionalText(TASK_TEXT_MAX),
  tomorrowText: optionalText(TASK_TEXT_MAX),
  isHighlight: checkbox,
});
export type DailyReportInput = z.infer<typeof dailyReportSchema>;

export const periodPlanSchema = z.object({
  scope: z.enum(PERIOD_PLAN_SCOPES, { error: "메모 대상이 올바르지 않습니다." }),
  /** 부서 메모일 때만 */
  departmentId: optionalId,
  periodType: z.enum(PERIOD_TYPES, { error: "기간 종류가 올바르지 않습니다." }),
  periodStart: requiredDate("기간이 올바르지 않습니다."),
  goalsText: optionalText(TASK_TEXT_MAX),
  resultText: optionalText(TASK_TEXT_MAX),
});
export type PeriodPlanInput = z.infer<typeof periodPlanSchema>;

const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

/** 정기업무 템플릿. 주기에 맞는 값만 남긴다(매주 = 요일, 매월 = 일자, 매일 = 주말 제외 여부). */
export const recurringTemplateSchema = z
  .object({
    id: optionalId,
    positionId: requiredId("직무를 찾을 수 없습니다."),
    title: requiredText(TASK_TITLE_MAX, "정기업무 이름을 입력해 주세요."),
    description: optionalText(TASK_TEXT_MAX),
    manualId: optionalId,
    frequency: z.enum(RECURRING_FREQUENCIES, { error: "주기를 골라 주세요." }),
    weekday: z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(6).optional()),
    monthDay: z.preprocess(
      blankToUndefined,
      z.coerce.number({ error: "일자는 1~31 사이 숫자로 입력해 주세요." }).int("일자는 1~31 사이 숫자로 입력해 주세요.").min(1, "일자는 1~31 사이로 입력해 주세요.").max(31, "일자는 1~31 사이로 입력해 주세요.").optional(),
    ),
    skipWeekends: checkbox,
    /** 새로 만들 때만 쓴다(비우면 오늘). 수정할 때는 무시한다. */
    startOn: optionalDate,
    endOn: optionalDate,
  })
  .superRefine((value, ctx) => {
    if (value.frequency === "weekly" && value.weekday === undefined) {
      ctx.addIssue({ code: "custom", path: ["weekday"], message: "요일을 골라 주세요." });
    }
    if (value.frequency === "monthly" && value.monthDay === undefined) {
      ctx.addIssue({ code: "custom", path: ["monthDay"], message: "일자를 입력해 주세요." });
    }
  })
  .transform((value) => ({
    ...value,
    weekday: value.frequency === "weekly" ? (value.weekday ?? null) : null,
    monthDay: value.frequency === "monthly" ? (value.monthDay ?? null) : null,
    skipWeekends: value.frequency === "daily" ? value.skipWeekends : false,
  }));
export type RecurringTemplateInput = z.infer<typeof recurringTemplateSchema>;
