CREATE TABLE "attendance_record" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "attendance_record_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"employee_id" integer NOT NULL,
	"work_date" date NOT NULL,
	"clock_in_at" timestamp with time zone NOT NULL,
	"clock_out_at" timestamp with time zone,
	"break_minutes" integer,
	"in_source" text NOT NULL,
	"out_source" text,
	"note" text,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "attendance_record_work_date_check" CHECK ("attendance_record"."work_date" = ("attendance_record"."clock_in_at" at time zone 'Asia/Seoul')::date),
	CONSTRAINT "attendance_record_clock_out_check" CHECK ("attendance_record"."clock_out_at" is null or "attendance_record"."clock_out_at" > "attendance_record"."clock_in_at"),
	CONSTRAINT "attendance_record_break_minutes_check" CHECK ("attendance_record"."break_minutes" is null or "attendance_record"."break_minutes" >= 0),
	CONSTRAINT "attendance_record_in_source_check" CHECK ("attendance_record"."in_source" in ('pad','web','manual')),
	CONSTRAINT "attendance_record_out_source_check" CHECK (("attendance_record"."clock_out_at" is null and "attendance_record"."out_source" is null) or ("attendance_record"."clock_out_at" is not null and "attendance_record"."out_source" is not null and "attendance_record"."out_source" in ('pad','web','manual')))
);
--> statement-breakpoint
CREATE TABLE "company_holiday" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "company_holiday_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"holiday_on" date NOT NULL,
	"name" text NOT NULL,
	"is_paid" boolean NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_holiday_holiday_on_unique" UNIQUE("holiday_on"),
	CONSTRAINT "company_holiday_name_check" CHECK (btrim("company_holiday"."name") <> '')
);
--> statement-breakpoint
CREATE TABLE "leave_grant" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "leave_grant_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"employee_id" integer NOT NULL,
	"kind" text NOT NULL,
	"days" numeric(4, 1) NOT NULL,
	"granted_on" date NOT NULL,
	"expires_on" date,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_grant_kind_check" CHECK ("leave_grant"."kind" in ('opening','grant','adjust')),
	CONSTRAINT "leave_grant_days_check" CHECK ("leave_grant"."days" <> 0 and ("leave_grant"."days" > 0 or "leave_grant"."kind" = 'adjust')),
	CONSTRAINT "leave_grant_expires_on_check" CHECK ("leave_grant"."expires_on" is null or "leave_grant"."expires_on" > "leave_grant"."granted_on"),
	CONSTRAINT "leave_grant_note_check" CHECK ("leave_grant"."kind" <> 'adjust' or btrim(coalesce("leave_grant"."note", '')) <> '')
);
--> statement-breakpoint
CREATE TABLE "leave_request" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "leave_request_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"employee_id" integer NOT NULL,
	"leave_type" text NOT NULL,
	"start_on" date NOT NULL,
	"end_on" date NOT NULL,
	"unit" text DEFAULT 'full' NOT NULL,
	"days" numeric(4, 1) NOT NULL,
	"reason" text,
	"status" text DEFAULT 'requested' NOT NULL,
	"requested_by" integer NOT NULL,
	"decided_by" integer,
	"decided_at" timestamp with time zone,
	"decide_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_request_type_check" CHECK ("leave_request"."leave_type" in ('annual','paid','unpaid')),
	CONSTRAINT "leave_request_period_check" CHECK ("leave_request"."end_on" >= "leave_request"."start_on"),
	CONSTRAINT "leave_request_unit_check" CHECK ("leave_request"."unit" in ('full','am','pm') and ("leave_request"."unit" = 'full' or "leave_request"."end_on" = "leave_request"."start_on")),
	CONSTRAINT "leave_request_days_check" CHECK ("leave_request"."days" > 0 and (("leave_request"."unit" = 'full' and "leave_request"."days" = trunc("leave_request"."days")) or ("leave_request"."unit" <> 'full' and "leave_request"."days" = 0.5))),
	CONSTRAINT "leave_request_status_check" CHECK ("leave_request"."status" in ('requested','approved','rejected','cancelled')),
	CONSTRAINT "leave_request_decided_check" CHECK (("leave_request"."decided_by" is null) = ("leave_request"."decided_at" is null) and ("leave_request"."status" <> 'requested' or "leave_request"."decided_by" is null) and ("leave_request"."status" not in ('approved','rejected') or "leave_request"."decided_by" is not null)),
	CONSTRAINT "leave_request_decide_note_check" CHECK ("leave_request"."status" <> 'rejected' or btrim(coalesce("leave_request"."decide_note", '')) <> '')
);
--> statement-breakpoint
CREATE TABLE "work_term" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "work_term_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"employee_id" integer NOT NULL,
	"effective_from" date NOT NULL,
	"work_sun" boolean DEFAULT false NOT NULL,
	"work_mon" boolean DEFAULT false NOT NULL,
	"work_tue" boolean DEFAULT false NOT NULL,
	"work_wed" boolean DEFAULT false NOT NULL,
	"work_thu" boolean DEFAULT false NOT NULL,
	"work_fri" boolean DEFAULT false NOT NULL,
	"work_sat" boolean DEFAULT false NOT NULL,
	"weekly_rest_weekday" integer NOT NULL,
	"start_min" integer NOT NULL,
	"end_min" integer NOT NULL,
	"break_start_min" integer,
	"break_end_min" integer,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_term_workdays_check" CHECK ("work_term"."work_sun" or "work_term"."work_mon" or "work_term"."work_tue" or "work_term"."work_wed" or "work_term"."work_thu" or "work_term"."work_fri" or "work_term"."work_sat"),
	CONSTRAINT "work_term_weekly_rest_weekday_check" CHECK ("work_term"."weekly_rest_weekday" between 0 and 6),
	CONSTRAINT "work_term_rest_not_workday_check" CHECK (not (case "work_term"."weekly_rest_weekday" when 0 then "work_term"."work_sun" when 1 then "work_term"."work_mon" when 2 then "work_term"."work_tue" when 3 then "work_term"."work_wed" when 4 then "work_term"."work_thu" when 5 then "work_term"."work_fri" when 6 then "work_term"."work_sat" else false end)),
	CONSTRAINT "work_term_hours_check" CHECK ("work_term"."start_min" between 0 and 1439 and "work_term"."end_min" between 0 and 1439 and "work_term"."end_min" > "work_term"."start_min"),
	CONSTRAINT "work_term_break_check" CHECK (("work_term"."break_start_min" is null and "work_term"."break_end_min" is null) or ("work_term"."break_start_min" is not null and "work_term"."break_end_min" is not null and "work_term"."break_start_min" >= "work_term"."start_min" and "work_term"."break_start_min" < "work_term"."break_end_min" and "work_term"."break_end_min" <= "work_term"."end_min"))
);
--> statement-breakpoint
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_employee_id_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attendance_record" ADD CONSTRAINT "attendance_record_updated_by_app_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "company_holiday" ADD CONSTRAINT "company_holiday_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_grant" ADD CONSTRAINT "leave_grant_employee_id_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_grant" ADD CONSTRAINT "leave_grant_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_employee_id_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_requested_by_app_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_decided_by_app_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_term" ADD CONSTRAINT "work_term_employee_id_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_term" ADD CONSTRAINT "work_term_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attendance_record_employee_date_uq" ON "attendance_record" USING btree ("employee_id","work_date");--> statement-breakpoint
CREATE INDEX "attendance_record_date_idx" ON "attendance_record" USING btree ("work_date");--> statement-breakpoint
CREATE INDEX "leave_grant_employee_idx" ON "leave_grant" USING btree ("employee_id","granted_on");--> statement-breakpoint
CREATE INDEX "leave_request_employee_idx" ON "leave_request" USING btree ("employee_id","start_on");--> statement-breakpoint
CREATE INDEX "leave_request_status_idx" ON "leave_request" USING btree ("status","start_on");--> statement-breakpoint
CREATE UNIQUE INDEX "work_term_employee_from_uq" ON "work_term" USING btree ("employee_id","effective_from");