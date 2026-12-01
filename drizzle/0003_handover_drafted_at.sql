ALTER TABLE "position_assignment" ADD COLUMN "handover_drafted_at" timestamp with time zone;--> statement-breakpoint
-- 이미 있던 "작성 중" 인계(현재 담당자 행에 메모나 후임이 적힌 것)를 초안 상태로 옮긴다.
UPDATE "position_assignment" SET "handover_drafted_at" = "updated_at" WHERE "ended_on" IS NULL AND ("handover_note" IS NOT NULL OR "handover_to_employee_id" IS NOT NULL);
