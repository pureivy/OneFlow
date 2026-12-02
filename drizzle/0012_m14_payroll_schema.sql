CREATE TABLE "payroll_run" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payroll_run_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"pay_month" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" integer,
	"pay_on" date,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_run_pay_month_unique" UNIQUE("pay_month"),
	CONSTRAINT "payroll_run_pay_month_check" CHECK (extract(day from "payroll_run"."pay_month") = 1),
	CONSTRAINT "payroll_run_status_check" CHECK ("payroll_run"."status" in ('draft','confirmed')),
	CONSTRAINT "payroll_run_revision_check" CHECK ("payroll_run"."revision" >= 1),
	CONSTRAINT "payroll_run_confirmed_check" CHECK (("payroll_run"."status" = 'confirmed') = ("payroll_run"."confirmed_at" is not null) and ("payroll_run"."confirmed_at" is null) = ("payroll_run"."confirmed_by" is null)),
	CONSTRAINT "payroll_run_pay_on_check" CHECK ("payroll_run"."pay_on" is null or "payroll_run"."pay_on" >= "payroll_run"."pay_month")
);
--> statement-breakpoint
CREATE TABLE "payroll_slip" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payroll_slip_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"run_id" integer NOT NULL,
	"employee_id" integer NOT NULL,
	"revision" integer NOT NULL,
	"gross_amount" numeric(16, 2) NOT NULL,
	"deduction_amount" numeric(16, 2) NOT NULL,
	"net_amount" numeric(16, 2) NOT NULL,
	"items" jsonb NOT NULL,
	"attendance" jsonb,
	"note" text,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_slip_revision_check" CHECK ("payroll_slip"."revision" >= 1),
	CONSTRAINT "payroll_slip_amounts_check" CHECK ("payroll_slip"."gross_amount" >= 0 and "payroll_slip"."deduction_amount" >= 0 and "payroll_slip"."net_amount" >= 0 and "payroll_slip"."net_amount" = "payroll_slip"."gross_amount" - "payroll_slip"."deduction_amount"),
	CONSTRAINT "payroll_slip_items_check" CHECK (jsonb_typeof("payroll_slip"."items") = 'array'),
	CONSTRAINT "payroll_slip_attendance_check" CHECK ("payroll_slip"."attendance" is null or jsonb_typeof("payroll_slip"."attendance") = 'object')
);
--> statement-breakpoint
ALTER TABLE "payroll_run" ADD CONSTRAINT "payroll_run_confirmed_by_app_user_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_run" ADD CONSTRAINT "payroll_run_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_slip" ADD CONSTRAINT "payroll_slip_run_id_payroll_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_run"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_slip" ADD CONSTRAINT "payroll_slip_employee_id_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_slip" ADD CONSTRAINT "payroll_slip_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_slip" ADD CONSTRAINT "payroll_slip_updated_by_app_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_slip_run_employee_revision_uq" ON "payroll_slip" USING btree ("run_id","employee_id","revision");--> statement-breakpoint
CREATE INDEX "payroll_slip_employee_idx" ON "payroll_slip" USING btree ("employee_id");