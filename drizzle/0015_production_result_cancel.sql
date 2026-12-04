ALTER TABLE "production_result" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "production_result" ADD COLUMN "cancelled_by" integer;--> statement-breakpoint
ALTER TABLE "production_result" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "production_result" ADD CONSTRAINT "production_result_cancelled_by_app_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_result" ADD CONSTRAINT "production_result_cancel_check" CHECK (("production_result"."cancelled_at" is null) = ("production_result"."cancel_reason" is null));