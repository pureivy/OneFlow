CREATE TABLE "certification" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "certification_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"category" text,
	"cert_no" text,
	"issuer" text,
	"issued_on" date,
	"expires_on" date,
	"scope" text,
	"show_in_brochure" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certification_period_check" CHECK ("certification"."issued_on" is null or "certification"."expires_on" is null or "certification"."expires_on" >= "certification"."issued_on")
);
--> statement-breakpoint
CREATE TABLE "company_history" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "company_history_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"event_date" date,
	"date_precision" text DEFAULT 'month' NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"show_in_brochure" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_history_date_precision_check" CHECK ("company_history"."date_precision" in ('year','month','day'))
);
--> statement-breakpoint
CREATE TABLE "company_profile" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"name_en" text,
	"biz_reg_no" text,
	"ceo_name" text,
	"founded_on" date,
	"address" text,
	"phone" text,
	"fax" text,
	"email" text,
	"website" text,
	"business_type" text,
	"business_summary" text,
	"vision" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "company_profile_singleton_check" CHECK ("company_profile"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "exhibition" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "exhibition_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"region" text DEFAULT 'domestic' NOT NULL,
	"country" text,
	"city" text,
	"start_on" date,
	"end_on" date,
	"result_summary" text,
	"show_in_brochure" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "exhibition_region_check" CHECK ("exhibition"."region" in ('domestic','overseas')),
	CONSTRAINT "exhibition_period_check" CHECK ("exhibition"."start_on" is null or "exhibition"."end_on" is null or "exhibition"."end_on" >= "exhibition"."start_on")
);
--> statement-breakpoint
CREATE TABLE "export_record" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "export_record_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"year" integer NOT NULL,
	"month" integer,
	"country" text,
	"partner_id" integer,
	"item_id" integer,
	"product_desc" text,
	"amount" numeric(16, 2),
	"currency" text DEFAULT 'USD' NOT NULL,
	"amount_krw" numeric(16, 2),
	"show_in_brochure" boolean DEFAULT true NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "export_record_year_check" CHECK ("export_record"."year" between 1900 and 2999),
	CONSTRAINT "export_record_month_check" CHECK ("export_record"."month" is null or "export_record"."month" between 1 and 12),
	CONSTRAINT "export_record_currency_check" CHECK ("export_record"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "export_record_amount_check" CHECK ("export_record"."amount" is null or "export_record"."amount" >= 0),
	CONSTRAINT "export_record_amount_krw_check" CHECK ("export_record"."amount_krw" is null or "export_record"."amount_krw" >= 0)
);
--> statement-breakpoint
CREATE TABLE "intellectual_property" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "intellectual_property_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"ip_type" text NOT NULL,
	"title" text NOT NULL,
	"application_no" text,
	"registration_no" text,
	"country" text,
	"applied_on" date,
	"registered_on" date,
	"expires_on" date,
	"status" text DEFAULT 'applied' NOT NULL,
	"show_in_brochure" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "intellectual_property_type_check" CHECK ("intellectual_property"."ip_type" in ('patent','trademark','design','utility_model')),
	CONSTRAINT "intellectual_property_status_check" CHECK ("intellectual_property"."status" in ('applied','registered','expired','abandoned'))
);
--> statement-breakpoint
CREATE TABLE "daily_report" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "daily_report_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"employee_id" integer NOT NULL,
	"work_date" date NOT NULL,
	"content" text,
	"issues_text" text,
	"tomorrow_text" text,
	"is_highlight" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manual" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "manual_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"position_id" integer,
	"department_id" integer,
	"title" text NOT NULL,
	"category" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "manual_owner_check" CHECK (num_nonnulls("manual"."position_id", "manual"."department_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "manual_version" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "manual_version_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"manual_id" integer NOT NULL,
	"version_no" integer NOT NULL,
	"content" text NOT NULL,
	"change_note" text,
	"authored_by_employee_id" integer,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "manual_version_no_check" CHECK ("manual_version"."version_no" >= 1)
);
--> statement-breakpoint
CREATE TABLE "period_plan" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "period_plan_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"scope" text NOT NULL,
	"employee_id" integer,
	"department_id" integer,
	"period_type" text NOT NULL,
	"period_start" date NOT NULL,
	"goals_text" text,
	"result_text" text,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_plan_scope_check" CHECK ("period_plan"."scope" in ('employee','department')),
	CONSTRAINT "period_plan_period_type_check" CHECK ("period_plan"."period_type" in ('week','month')),
	CONSTRAINT "period_plan_owner_check" CHECK (("period_plan"."scope" = 'employee' and "period_plan"."employee_id" is not null and "period_plan"."department_id" is null) or ("period_plan"."scope" = 'department' and "period_plan"."department_id" is not null and "period_plan"."employee_id" is null)),
	CONSTRAINT "period_plan_period_start_check" CHECK (("period_plan"."period_type" = 'week' and extract(isodow from "period_plan"."period_start") = 1) or ("period_plan"."period_type" = 'month' and extract(day from "period_plan"."period_start") = 1))
);
--> statement-breakpoint
CREATE TABLE "position_duty" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "position_duty_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"position_id" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "recurring_task_template" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "recurring_task_template_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"position_id" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"manual_id" integer,
	"frequency" text NOT NULL,
	"weekday" smallint,
	"month_day" smallint,
	"skip_weekends" boolean DEFAULT false NOT NULL,
	"start_on" date NOT NULL,
	"end_on" date,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_task_template_frequency_check" CHECK ("recurring_task_template"."frequency" in ('daily','weekly','monthly')),
	CONSTRAINT "recurring_task_template_weekday_check" CHECK (("recurring_task_template"."frequency" = 'weekly') = ("recurring_task_template"."weekday" is not null) and ("recurring_task_template"."weekday" is null or "recurring_task_template"."weekday" between 0 and 6)),
	CONSTRAINT "recurring_task_template_month_day_check" CHECK (("recurring_task_template"."frequency" = 'monthly') = ("recurring_task_template"."month_day" is not null) and ("recurring_task_template"."month_day" is null or "recurring_task_template"."month_day" between 1 and 31)),
	CONSTRAINT "recurring_task_template_period_check" CHECK ("recurring_task_template"."end_on" is null or "recurring_task_template"."end_on" >= "recurring_task_template"."start_on")
);
--> statement-breakpoint
CREATE TABLE "task" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "task_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"position_id" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"source" text DEFAULT 'manual' NOT NULL,
	"directive_group" uuid,
	"directed_by_employee_id" integer,
	"recurring_template_id" integer,
	"period_date" date,
	"due_on" date,
	"status" text DEFAULT 'todo' NOT NULL,
	"done_at" timestamp with time zone,
	"done_by_employee_id" integer,
	"result_note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_source_check" CHECK ("task"."source" in ('manual','directive','recurring')),
	CONSTRAINT "task_status_check" CHECK ("task"."status" in ('todo','done')),
	CONSTRAINT "task_done_check" CHECK (("task"."status" = 'done') = ("task"."done_at" is not null)),
	CONSTRAINT "task_done_by_check" CHECK ("task"."done_by_employee_id" is null or "task"."status" = 'done'),
	CONSTRAINT "task_recurring_check" CHECK (("task"."source" = 'recurring') = ("task"."recurring_template_id" is not null) and ("task"."recurring_template_id" is null or "task"."period_date" is not null)),
	CONSTRAINT "task_directive_check" CHECK (("task"."source" = 'directive') = ("task"."directive_group" is not null))
);
--> statement-breakpoint
CREATE TABLE "bom" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bom_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"item_id" integer NOT NULL,
	"version_no" integer DEFAULT 1 NOT NULL,
	"base_qty" numeric(14, 3) DEFAULT '1' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bom_version_no_check" CHECK ("bom"."version_no" >= 1),
	CONSTRAINT "bom_base_qty_check" CHECK ("bom"."base_qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "bom_line" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "bom_line_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"bom_id" integer NOT NULL,
	"component_item_id" integer NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"note" text,
	CONSTRAINT "bom_line_qty_check" CHECK ("bom_line"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "lot" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "lot_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"item_id" integer NOT NULL,
	"lot_no" text NOT NULL,
	"label_barcode" text,
	"manufactured_on" date,
	"expires_on" date,
	"status" text NOT NULL,
	"unit_cost" numeric(16, 2),
	"origin" text NOT NULL,
	"supplier_lot_no" text,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lot_label_barcode_unique" UNIQUE("label_barcode"),
	CONSTRAINT "lot_id_item_uq" UNIQUE("id","item_id"),
	CONSTRAINT "lot_label_barcode_digits_check" CHECK ("lot"."label_barcode" ~ '^[0-9]+$'),
	CONSTRAINT "lot_status_check" CHECK ("lot"."status" in ('quarantine','released','hold','rejected')),
	CONSTRAINT "lot_origin_check" CHECK ("lot"."origin" in ('opening','purchase','production','return')),
	CONSTRAINT "lot_expiry_check" CHECK ("lot"."manufactured_on" is null or "lot"."expires_on" is null or "lot"."expires_on" >= "lot"."manufactured_on"),
	CONSTRAINT "lot_unit_cost_check" CHECK ("lot"."unit_cost" is null or "lot"."unit_cost" >= 0)
);
--> statement-breakpoint
CREATE TABLE "pad_request" (
	"request_id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"result" jsonb,
	"user_id" integer,
	"acting_employee_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_ledger" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_ledger_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"item_id" integer NOT NULL,
	"lot_id" integer NOT NULL,
	"warehouse_id" integer NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"move_type" text NOT NULL,
	"ref_table" text,
	"ref_id" integer,
	"reason" text,
	"actor_user_id" integer,
	"acting_employee_id" integer,
	"moved_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_ledger_qty_check" CHECK ("stock_ledger"."qty" <> 0),
	CONSTRAINT "stock_ledger_move_type_check" CHECK ("stock_ledger"."move_type" in ('opening','purchase_receipt','production_receipt','sales_return','transfer_in','production_issue','shipment_issue','transfer_out','scrap','adjust')),
	CONSTRAINT "stock_ledger_ref_check" CHECK (("stock_ledger"."ref_table" is null) = ("stock_ledger"."ref_id" is null))
);
--> statement-breakpoint
DROP INDEX "position_assignment_current_uq";--> statement-breakpoint
ALTER TABLE "position_assignment" ADD COLUMN "assignment_role" text DEFAULT 'primary' NOT NULL;--> statement-breakpoint
ALTER TABLE "position_assignment" ADD COLUMN "handover_to_employee_id" integer;--> statement-breakpoint
ALTER TABLE "export_record" ADD CONSTRAINT "export_record_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "export_record" ADD CONSTRAINT "export_record_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_report" ADD CONSTRAINT "daily_report_employee_id_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual" ADD CONSTRAINT "manual_position_id_position_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."position"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual" ADD CONSTRAINT "manual_department_id_department_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."department"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_version" ADD CONSTRAINT "manual_version_manual_id_manual_id_fk" FOREIGN KEY ("manual_id") REFERENCES "public"."manual"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_version" ADD CONSTRAINT "manual_version_authored_by_employee_id_employee_id_fk" FOREIGN KEY ("authored_by_employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_version" ADD CONSTRAINT "manual_version_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_plan" ADD CONSTRAINT "period_plan_employee_id_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_plan" ADD CONSTRAINT "period_plan_department_id_department_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."department"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_plan" ADD CONSTRAINT "period_plan_updated_by_app_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_duty" ADD CONSTRAINT "position_duty_position_id_position_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."position"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_task_template" ADD CONSTRAINT "recurring_task_template_position_id_position_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."position"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_task_template" ADD CONSTRAINT "recurring_task_template_manual_id_manual_id_fk" FOREIGN KEY ("manual_id") REFERENCES "public"."manual"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_task_template" ADD CONSTRAINT "recurring_task_template_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_position_id_position_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."position"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_directed_by_employee_id_employee_id_fk" FOREIGN KEY ("directed_by_employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_recurring_template_id_recurring_task_template_id_fk" FOREIGN KEY ("recurring_template_id") REFERENCES "public"."recurring_task_template"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_done_by_employee_id_employee_id_fk" FOREIGN KEY ("done_by_employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom" ADD CONSTRAINT "bom_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_line" ADD CONSTRAINT "bom_line_bom_id_bom_id_fk" FOREIGN KEY ("bom_id") REFERENCES "public"."bom"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_line" ADD CONSTRAINT "bom_line_component_item_id_item_id_fk" FOREIGN KEY ("component_item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot" ADD CONSTRAINT "lot_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot" ADD CONSTRAINT "lot_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pad_request" ADD CONSTRAINT "pad_request_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pad_request" ADD CONSTRAINT "pad_request_acting_employee_id_employee_id_fk" FOREIGN KEY ("acting_employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_actor_user_id_app_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_acting_employee_id_employee_id_fk" FOREIGN KEY ("acting_employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_lot_item_fk" FOREIGN KEY ("lot_id","item_id") REFERENCES "public"."lot"("id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "certification_expires_on_idx" ON "certification" USING btree ("expires_on");--> statement-breakpoint
CREATE INDEX "company_history_event_date_idx" ON "company_history" USING btree ("event_date");--> statement-breakpoint
CREATE INDEX "export_record_year_idx" ON "export_record" USING btree ("year","month");--> statement-breakpoint
CREATE UNIQUE INDEX "daily_report_employee_date_uq" ON "daily_report" USING btree ("employee_id","work_date");--> statement-breakpoint
CREATE INDEX "daily_report_work_date_idx" ON "daily_report" USING btree ("work_date");--> statement-breakpoint
CREATE INDEX "manual_position_idx" ON "manual" USING btree ("position_id");--> statement-breakpoint
CREATE INDEX "manual_department_idx" ON "manual" USING btree ("department_id");--> statement-breakpoint
CREATE UNIQUE INDEX "manual_version_no_uq" ON "manual_version" USING btree ("manual_id","version_no");--> statement-breakpoint
CREATE UNIQUE INDEX "period_plan_employee_uq" ON "period_plan" USING btree ("employee_id","period_type","period_start") WHERE "period_plan"."employee_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "period_plan_department_uq" ON "period_plan" USING btree ("department_id","period_type","period_start") WHERE "period_plan"."department_id" is not null;--> statement-breakpoint
CREATE INDEX "position_duty_position_idx" ON "position_duty" USING btree ("position_id");--> statement-breakpoint
CREATE INDEX "recurring_task_template_position_idx" ON "recurring_task_template" USING btree ("position_id");--> statement-breakpoint
CREATE UNIQUE INDEX "task_recurring_period_uq" ON "task" USING btree ("recurring_template_id","period_date") WHERE "task"."recurring_template_id" is not null;--> statement-breakpoint
CREATE INDEX "task_position_status_idx" ON "task" USING btree ("position_id","status");--> statement-breakpoint
CREATE INDEX "task_due_on_idx" ON "task" USING btree ("due_on");--> statement-breakpoint
CREATE INDEX "task_directive_group_idx" ON "task" USING btree ("directive_group");--> statement-breakpoint
CREATE INDEX "task_done_by_idx" ON "task" USING btree ("done_by_employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bom_item_version_uq" ON "bom" USING btree ("item_id","version_no");--> statement-breakpoint
CREATE UNIQUE INDEX "bom_active_per_item_uq" ON "bom" USING btree ("item_id") WHERE "bom"."is_active";--> statement-breakpoint
CREATE UNIQUE INDEX "bom_line_component_uq" ON "bom_line" USING btree ("bom_id","component_item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lot_item_lot_no_uq" ON "lot" USING btree ("item_id","lot_no");--> statement-breakpoint
CREATE INDEX "lot_item_status_idx" ON "lot" USING btree ("item_id","status");--> statement-breakpoint
CREATE INDEX "lot_expires_on_idx" ON "lot" USING btree ("expires_on");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_ledger_ref_uq" ON "stock_ledger" USING btree ("move_type","ref_table","ref_id") WHERE "stock_ledger"."ref_id" is not null;--> statement-breakpoint
CREATE INDEX "stock_ledger_item_idx" ON "stock_ledger" USING btree ("item_id","lot_id","warehouse_id");--> statement-breakpoint
CREATE INDEX "stock_ledger_lot_idx" ON "stock_ledger" USING btree ("lot_id");--> statement-breakpoint
CREATE INDEX "stock_ledger_moved_at_idx" ON "stock_ledger" USING btree ("moved_at");--> statement-breakpoint
ALTER TABLE "position_assignment" ADD CONSTRAINT "position_assignment_handover_to_employee_id_employee_id_fk" FOREIGN KEY ("handover_to_employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "position_assignment_current_uq" ON "position_assignment" USING btree ("position_id") WHERE "position_assignment"."ended_on" is null and "position_assignment"."assignment_role" = 'primary';--> statement-breakpoint
ALTER TABLE "position_assignment" ADD CONSTRAINT "position_assignment_role_check" CHECK ("position_assignment"."assignment_role" in ('primary','backup'));