import { z } from "zod";
import { checkbox, codeText, optionalId, optionalText, requiredDate, requiredId, requiredText } from "@/modules/master/validators";
import { ACCOUNT_ROLES } from "./validators";

/**
 * 직무·담당자 배정·인수인계 폼 검증(M2). 클라이언트 컴포넌트도 가져다 쓴다(서버 전용 import 금지).
 */
const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

const sortOrder = z.preprocess(
  (v) => (v === undefined || (typeof v === "string" && v.trim() === "") ? 0 : v),
  z.coerce
    .number({ error: "정렬 순서는 숫자로 입력해 주세요." })
    .int("정렬 순서는 정수로 입력해 주세요.")
    .min(0, "정렬 순서는 0 이상이어야 합니다.")
    .max(9999, "정렬 순서는 9999 이하여야 합니다."),
);

/** 비우면 undefined. 부서장 직무에서만 쓰고, 계정이 있는 사람에게는 service 가 필수로 요구한다. */
const optionalRole = z.preprocess(blankToUndefined, z.enum(ACCOUNT_ROLES, { error: "역할을 선택해 주세요." }).optional());

export const positionSchema = z.object({
  id: optionalId,
  departmentId: requiredId("부서를 선택해 주세요."),
  code: codeText("직무 코드를 입력해 주세요."),
  name: requiredText(50, "직무명을 입력해 주세요."),
  summary: optionalText(500),
  isHead: checkbox,
  sortOrder,
});
export type PositionInput = z.infer<typeof positionSchema>;

/** 공석 직무에 담당자를 바로 지정한다. */
export const assignPositionSchema = z.object({
  positionId: requiredId("직무를 찾을 수 없습니다."),
  employeeId: requiredId("담당자를 선택해 주세요."),
  startedOn: requiredDate("시작일을 입력해 주세요."),
  incomingRole: optionalRole,
});

/** 인계 작성(현재 담당자 본인). 후임을 비우면 "후임 미정", 메모도 비워 둘 수 있다("작성 중" 여부는 handover_drafted_at 이 정한다). */
export const handoverDraftSchema = z.object({
  positionId: requiredId("직무를 찾을 수 없습니다."),
  toEmployeeId: optionalId.transform((v) => v ?? null),
  note: optionalText(2000).transform((v) => v ?? null),
});

export const positionIdSchema = z.object({
  positionId: requiredId("직무를 찾을 수 없습니다."),
});

export const HANDOVER_MODES = ["successor", "vacant"] as const;

/** 인계 확정. 후임을 고르거나(successor) 공석으로 둔다(vacant). 둘 중 하나를 명시해야 한다. */
export const confirmHandoverSchema = z
  .object({
    positionId: requiredId("직무를 찾을 수 없습니다."),
    /** 화면을 열었을 때의 현재 담당자 배정 행. 그 사이 담당자가 바뀌었으면 거부한다. */
    assignmentId: requiredId("현재 담당자를 찾을 수 없습니다."),
    /** 화면을 열었을 때 그 배정 행의 버전(updated_at epoch ms). 그 사이 인계 초안이 바뀌었으면 거부한다. */
    assignmentVersion: z.coerce
      .number({ error: "화면을 새로 고친 뒤 다시 해 주세요." })
      .int("화면을 새로 고친 뒤 다시 해 주세요.")
      .positive("화면을 새로 고친 뒤 다시 해 주세요."),
    mode: z.enum(HANDOVER_MODES, { error: "후임을 지정할지 공석으로 둘지 선택해 주세요." }),
    toEmployeeId: optionalId,
    note: optionalText(2000),
    outgoingRole: optionalRole,
    incomingRole: optionalRole,
  })
  .superRefine((value, ctx) => {
    if (value.mode === "successor" && value.toEmployeeId === undefined) {
      ctx.addIssue({ code: "custom", path: ["toEmployeeId"], message: "후임을 선택해 주세요." });
    }
  })
  .transform((value) => ({ ...value, toEmployeeId: value.mode === "successor" ? (value.toEmployeeId ?? null) : null }));

export const acknowledgeHandoverSchema = z.object({
  assignmentId: requiredId("배정을 찾을 수 없습니다."),
});

export const reinstateSchema = z.object({
  employeeId: requiredId("직원을 찾을 수 없습니다."),
});
