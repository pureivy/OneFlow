import { z } from "zod";

/**
 * 공용 마스터 폼 검증에 함께 쓰는 zod 조각.
 * 폼 값은 전부 문자열로 온다. 빈 문자열은 "입력 안 함"으로 본다.
 */
const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

/** 수정이면 id 가 오고, 새로 등록이면 비어 있다. */
export const optionalId = z.preprocess(blankToUndefined, z.coerce.number().int().positive().optional());

export const requiredId = (message: string) =>
  z.preprocess(blankToUndefined, z.coerce.number({ error: message }).int(message).positive(message));

/** 체크박스: 체크하지 않으면 값이 아예 오지 않는다. */
export const checkbox = z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean());

export const requiredText = (max: number, requiredMessage: string) =>
  z
    .string({ error: requiredMessage })
    .trim()
    .min(1, requiredMessage)
    .max(max, `${max}자 이하로 입력해 주세요.`);

/** 비우면 null 로 저장한다. */
export const optionalText = (max: number) =>
  z
    .preprocess(blankToUndefined, z.string().trim().max(max, `${max}자 이하로 입력해 주세요.`).optional())
    .transform((v) => v ?? null);

/** 코드·사번: 영문 대문자·숫자·하이픈·밑줄. 소문자로 넣어도 대문자로 저장한다. */
export const codeText = (requiredMessage: string) =>
  z
    .string({ error: requiredMessage })
    .trim()
    .toUpperCase()
    .min(1, requiredMessage)
    .max(30, "30자 이하로 입력해 주세요.")
    .regex(/^[A-Z0-9][A-Z0-9_-]*$/, "영문·숫자·하이픈(-)·밑줄(_)만 쓸 수 있습니다.");

export const optionalEmail = z
  .preprocess(blankToUndefined, z.email("이메일 형식이 맞지 않습니다.").max(100, "100자 이하로 입력해 주세요.").optional())
  .transform((v) => v ?? null);

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export const requiredDate = (requiredMessage: string) =>
  z.string({ error: requiredMessage }).trim().min(1, requiredMessage).refine(isRealDate, "날짜 형식이 맞지 않습니다.");

export const optionalDate = z
  .preprocess(blankToUndefined, z.string().trim().refine(isRealDate, "날짜 형식이 맞지 않습니다.").optional())
  .transform((v) => v ?? null);

/** 사용 / 사용 안 함 전환 폼 */
export const setActiveSchema = z.object({
  id: requiredId("대상을 찾을 수 없습니다."),
  isActive: z.enum(["true", "false"], { error: "상태 값이 올바르지 않습니다." }).transform((v) => v === "true"),
});
export type SetActiveInput = z.infer<typeof setActiveSchema>;
