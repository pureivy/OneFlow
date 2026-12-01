import { z } from "zod";

/** 현장 작업자 PIN 자릿수 */
export const FLOOR_PIN_LENGTH = 4;
/** 연속 실패가 이 횟수에 이르면 그 작업자를 잠근다 */
export const FLOOR_PIN_MAX_FAILURES = 5;
export const FLOOR_PIN_LOCK_MINUTES = 5;
/** 조작이 없으면 작업자만 잠기는 시간(단말 세션은 유지) */
export const FLOOR_IDLE_MINUTES = 10;

export const FLOOR_WORKER_REQUIRED_MESSAGE = "작업자 확인이 필요합니다. 작업자를 고르고 PIN 을 입력해 주세요.";

export const floorWorkerPinSchema = z.object({
  employeeId: z.coerce.number().int().positive(),
  pin: z.string().regex(new RegExp(`^\\d{${FLOOR_PIN_LENGTH}}$`), `PIN ${FLOOR_PIN_LENGTH}자리를 입력해 주세요.`),
});

export type FloorWorkerPinInput = z.infer<typeof floorWorkerPinSchema>;
