import { z } from "zod";
import { requiredId } from "@/modules/master/validators";

export const notificationIdSchema = z.object({ id: requiredId("알림을 찾을 수 없습니다.") });

/** 받을 값이 없는 액션(모두 읽음)의 입력. 폼에 무엇이 실려 와도 쓰지 않는다. */
export const noInputSchema = z.object({});
