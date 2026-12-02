CREATE TABLE "ai_report" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ai_report_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"period_start" date NOT NULL,
	"snapshot" jsonb NOT NULL,
	"narrative" text NOT NULL,
	"source" text NOT NULL,
	"failure_reason" text,
	"model" text,
	"generated_by" integer NOT NULL,
	"generated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ai_report_kind_check" CHECK ("ai_report"."kind" in ('daily','weekly','monthly','dashboard')),
	CONSTRAINT "ai_report_source_check" CHECK ("ai_report"."source" in ('ai','template')),
	CONSTRAINT "ai_report_period_start_check" CHECK (("ai_report"."kind" <> 'weekly' or extract(isodow from "ai_report"."period_start") = 1) and ("ai_report"."kind" <> 'monthly' or extract(day from "ai_report"."period_start") = 1)),
	CONSTRAINT "ai_report_snapshot_check" CHECK (jsonb_typeof("ai_report"."snapshot") = 'object'),
	CONSTRAINT "ai_report_narrative_check" CHECK (btrim("ai_report"."narrative") <> ''),
	CONSTRAINT "ai_report_failure_check" CHECK (("ai_report"."source" = 'ai' and "ai_report"."failure_reason" is null and "ai_report"."model" is not null) or ("ai_report"."source" = 'template' and "ai_report"."failure_reason" is not null and btrim("ai_report"."failure_reason") <> ''))
);
--> statement-breakpoint
ALTER TABLE "ai_report" ADD CONSTRAINT "ai_report_generated_by_app_user_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_report_kind_period_uq" ON "ai_report" USING btree ("kind","period_start");