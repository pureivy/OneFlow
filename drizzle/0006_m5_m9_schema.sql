CREATE TABLE "purchase_receipt" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "purchase_receipt_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"receipt_no" text NOT NULL,
	"partner_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"lot_id" integer,
	"warehouse_id" integer NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"unit_price" numeric(16, 2),
	"supplier_lot_no" text,
	"received_on" date NOT NULL,
	"note" text,
	"created_by" integer,
	"acting_employee_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_receipt_qty_check" CHECK ("purchase_receipt"."qty" > 0),
	CONSTRAINT "purchase_receipt_unit_price_check" CHECK ("purchase_receipt"."unit_price" is null or "purchase_receipt"."unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "partner_item_price" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "partner_item_price_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"partner_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"unit_price" numeric(16, 2) NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partner_item_price_unit_price_check" CHECK ("partner_item_price"."unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sales_lead" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_lead_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"partner_id" integer,
	"prospect_name" text,
	"region" text DEFAULT 'domestic' NOT NULL,
	"stage" text DEFAULT 'lead' NOT NULL,
	"expected_amount" numeric(16, 2),
	"currency" text DEFAULT 'KRW' NOT NULL,
	"note" text,
	"owner_position_id" integer,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_lead_target_check" CHECK (num_nonnulls("sales_lead"."partner_id", "sales_lead"."prospect_name") = 1),
	CONSTRAINT "sales_lead_prospect_name_check" CHECK ("sales_lead"."prospect_name" is null or btrim("sales_lead"."prospect_name") <> ''),
	CONSTRAINT "sales_lead_region_check" CHECK ("sales_lead"."region" in ('domestic','overseas')),
	CONSTRAINT "sales_lead_stage_check" CHECK ("sales_lead"."stage" in ('lead','contact','quote','negotiation','won','lost')),
	CONSTRAINT "sales_lead_expected_amount_check" CHECK ("sales_lead"."expected_amount" is null or "sales_lead"."expected_amount" >= 0),
	CONSTRAINT "sales_lead_currency_check" CHECK ("sales_lead"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "sales_order" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_order_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"order_no" text NOT NULL,
	"partner_id" integer NOT NULL,
	"currency" text DEFAULT 'KRW' NOT NULL,
	"exchange_rate" numeric(18, 6) DEFAULT '1' NOT NULL,
	"ordered_on" date NOT NULL,
	"due_on" date NOT NULL,
	"status" text DEFAULT 'confirmed' NOT NULL,
	"ship_to" text,
	"partner_order_ref" text,
	"note" text,
	"revision" integer DEFAULT 0 NOT NULL,
	"cancelled_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_order_order_no_unique" UNIQUE("order_no"),
	CONSTRAINT "sales_order_status_check" CHECK ("sales_order"."status" in ('confirmed','cancelled','closed')),
	CONSTRAINT "sales_order_currency_check" CHECK ("sales_order"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "sales_order_exchange_rate_check" CHECK ("sales_order"."exchange_rate" > 0 and ("sales_order"."currency" <> 'KRW' or "sales_order"."exchange_rate" = 1)),
	CONSTRAINT "sales_order_due_on_check" CHECK ("sales_order"."due_on" >= "sales_order"."ordered_on"),
	CONSTRAINT "sales_order_revision_check" CHECK ("sales_order"."revision" >= 0),
	CONSTRAINT "sales_order_cancelled_check" CHECK (("sales_order"."status" = 'cancelled') = ("sales_order"."cancelled_at" is not null)),
	CONSTRAINT "sales_order_closed_check" CHECK (("sales_order"."status" = 'closed') = ("sales_order"."closed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "sales_order_change" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_order_change_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"sales_order_id" integer NOT NULL,
	"sales_order_line_id" integer,
	"revision" integer NOT NULL,
	"change_type" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"reason" text NOT NULL,
	"changed_by" integer,
	"changed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "sales_order_change_type_check" CHECK ("sales_order_change"."change_type" in ('update','line_add','line_cancel','order_cancel','close','reopen')),
	CONSTRAINT "sales_order_change_reason_check" CHECK (btrim("sales_order_change"."reason") <> ''),
	CONSTRAINT "sales_order_change_revision_check" CHECK ("sales_order_change"."revision" >= 1),
	CONSTRAINT "sales_order_change_values_check" CHECK ("sales_order_change"."before" is not null or "sales_order_change"."after" is not null)
);
--> statement-breakpoint
CREATE TABLE "sales_order_line" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_order_line_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"sales_order_id" integer NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" integer NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"unit_price" numeric(16, 2) NOT NULL,
	"due_on" date,
	"is_cancelled" boolean DEFAULT false NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_order_line_id_item_uq" UNIQUE("id","item_id"),
	CONSTRAINT "sales_order_line_no_check" CHECK ("sales_order_line"."line_no" >= 1),
	CONSTRAINT "sales_order_line_qty_check" CHECK ("sales_order_line"."qty" > 0),
	CONSTRAINT "sales_order_line_unit_price_check" CHECK ("sales_order_line"."unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "material_consumption" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "material_consumption_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"production_result_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"lot_id" integer NOT NULL,
	"warehouse_id" integer NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_consumption_qty_check" CHECK ("material_consumption"."qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "production_result" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "production_result_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"work_order_id" integer NOT NULL,
	"lot_id" integer,
	"warehouse_id" integer,
	"good_qty" numeric(14, 3) DEFAULT '0' NOT NULL,
	"defect_qty" numeric(14, 3) DEFAULT '0' NOT NULL,
	"loss_qty" numeric(14, 3) DEFAULT '0' NOT NULL,
	"defect_reason" text,
	"loss_reason" text,
	"manufactured_on" date NOT NULL,
	"recorded_by_employee_id" integer,
	"note" text,
	"created_by" integer,
	"recorded_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "production_result_qty_check" CHECK ("production_result"."good_qty" >= 0 and "production_result"."defect_qty" >= 0 and "production_result"."loss_qty" >= 0 and "production_result"."good_qty" + "production_result"."defect_qty" + "production_result"."loss_qty" > 0),
	CONSTRAINT "production_result_lot_check" CHECK ("production_result"."good_qty" = 0 or "production_result"."lot_id" is not null),
	CONSTRAINT "production_result_warehouse_check" CHECK (("production_result"."lot_id" is null) = ("production_result"."warehouse_id" is null))
);
--> statement-breakpoint
CREATE TABLE "production_worker" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "production_worker_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"work_order_id" integer NOT NULL,
	"employee_id" integer NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"work_minutes" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "production_worker_time_check" CHECK ("production_worker"."started_at" is not null or "production_worker"."work_minutes" is not null),
	CONSTRAINT "production_worker_period_check" CHECK ("production_worker"."ended_at" is null or ("production_worker"."started_at" is not null and "production_worker"."ended_at" > "production_worker"."started_at")),
	CONSTRAINT "production_worker_minutes_check" CHECK ("production_worker"."work_minutes" is null or "production_worker"."work_minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "qc_check" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "qc_check_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"item_id" integer,
	"label" text NOT NULL,
	"check_type" text NOT NULL,
	"min_value" numeric(14, 3),
	"max_value" numeric(14, 3),
	"unit" text,
	"is_required" boolean DEFAULT true NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qc_check_type_check" CHECK ("qc_check"."check_type" in ('range','yes_no','text')),
	CONSTRAINT "qc_check_range_check" CHECK (case when "qc_check"."check_type" = 'range'
            then num_nonnulls("qc_check"."min_value", "qc_check"."max_value") >= 1 and ("qc_check"."min_value" is null or "qc_check"."max_value" is null or "qc_check"."min_value" <= "qc_check"."max_value")
            else num_nonnulls("qc_check"."min_value", "qc_check"."max_value") = 0 end)
);
--> statement-breakpoint
CREATE TABLE "qc_record" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "qc_record_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"qc_check_id" integer NOT NULL,
	"work_order_id" integer,
	"lot_id" integer,
	"value" text NOT NULL,
	"is_pass" boolean NOT NULL,
	"recorded_by_employee_id" integer,
	"created_by" integer,
	"recorded_at" timestamp with time zone NOT NULL,
	"verified_by" integer,
	"verified_at" timestamp with time zone,
	"action_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qc_record_target_check" CHECK (num_nonnulls("qc_record"."work_order_id", "qc_record"."lot_id") >= 1),
	CONSTRAINT "qc_record_verified_check" CHECK (("qc_record"."verified_by" is null) = ("qc_record"."verified_at" is null)),
	CONSTRAINT "qc_record_action_note_check" CHECK ("qc_record"."is_pass" or "qc_record"."verified_at" is null or btrim(coalesce("qc_record"."action_note", '')) <> '')
);
--> statement-breakpoint
CREATE TABLE "work_order" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "work_order_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"wo_no" text NOT NULL,
	"item_id" integer NOT NULL,
	"bom_id" integer NOT NULL,
	"planned_qty" numeric(14, 3) NOT NULL,
	"planned_on" date NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"sales_order_line_id" integer,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"material_cost" numeric(16, 2),
	"labor_minutes" integer,
	"labor_cost" numeric(16, 2),
	"unit_cost" numeric(16, 2),
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_order_wo_no_unique" UNIQUE("wo_no"),
	CONSTRAINT "work_order_status_check" CHECK ("work_order"."status" in ('planned','released','in_progress','completed','cancelled')),
	CONSTRAINT "work_order_planned_qty_check" CHECK ("work_order"."planned_qty" > 0),
	CONSTRAINT "work_order_started_check" CHECK ("work_order"."status" not in ('in_progress','completed') or "work_order"."started_at" is not null),
	CONSTRAINT "work_order_completed_check" CHECK (("work_order"."status" = 'completed') = ("work_order"."completed_at" is not null)),
	CONSTRAINT "work_order_cancelled_check" CHECK (("work_order"."status" = 'cancelled') = ("work_order"."cancelled_at" is not null)),
	CONSTRAINT "work_order_cost_check" CHECK (("work_order"."status" = 'completed' or num_nonnulls("work_order"."material_cost", "work_order"."labor_minutes", "work_order"."labor_cost", "work_order"."unit_cost") = 0)
          and coalesce("work_order"."material_cost", 0) >= 0 and coalesce("work_order"."labor_minutes", 0) >= 0
          and coalesce("work_order"."labor_cost", 0) >= 0 and coalesce("work_order"."unit_cost", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "sales_return" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_return_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"return_no" text NOT NULL,
	"shipment_id" integer NOT NULL,
	"kind" text DEFAULT 'return' NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"received_at" timestamp with time zone,
	"inspected_at" timestamp with time zone,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_return_return_no_unique" UNIQUE("return_no"),
	CONSTRAINT "sales_return_kind_check" CHECK ("sales_return"."kind" in ('return','exchange')),
	CONSTRAINT "sales_return_status_check" CHECK ("sales_return"."status" in ('requested','received','inspected')),
	CONSTRAINT "sales_return_reason_check" CHECK (btrim("sales_return"."reason") <> ''),
	CONSTRAINT "sales_return_received_check" CHECK (("sales_return"."status" = 'requested') = ("sales_return"."received_at" is null)),
	CONSTRAINT "sales_return_inspected_check" CHECK (("sales_return"."status" = 'inspected') = ("sales_return"."inspected_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "sales_return_line" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_return_line_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"sales_return_id" integer NOT NULL,
	"shipment_pick_id" integer NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"disposition" text,
	"warehouse_id" integer,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_return_line_qty_check" CHECK ("sales_return_line"."qty" > 0),
	CONSTRAINT "sales_return_line_disposition_check" CHECK ("sales_return_line"."disposition" is null or "sales_return_line"."disposition" in ('restock','scrap')),
	CONSTRAINT "sales_return_line_warehouse_check" CHECK (("sales_return_line"."disposition" is not distinct from 'restock') = ("sales_return_line"."warehouse_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "shipment" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "shipment_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"shipment_no" text NOT NULL,
	"partner_id" integer NOT NULL,
	"sales_order_id" integer,
	"kind" text DEFAULT 'normal' NOT NULL,
	"sales_return_id" integer,
	"planned_on" date NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"ship_to" text,
	"delivery_method" text,
	"carrier" text,
	"tracking_no" text,
	"delivery_status" text DEFAULT 'preparing' NOT NULL,
	"delivered_on" date,
	"is_partial" boolean DEFAULT false NOT NULL,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" integer,
	"confirmed_by_employee_id" integer,
	"cancelled_at" timestamp with time zone,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipment_shipment_no_unique" UNIQUE("shipment_no"),
	CONSTRAINT "shipment_kind_check" CHECK ("shipment"."kind" in ('normal','exchange','sample')),
	CONSTRAINT "shipment_status_check" CHECK ("shipment"."status" in ('planned','picking','confirmed','cancelled')),
	CONSTRAINT "shipment_sales_order_check" CHECK (("shipment"."kind" = 'normal') = ("shipment"."sales_order_id" is not null)),
	CONSTRAINT "shipment_sales_return_check" CHECK ("shipment"."sales_return_id" is null or "shipment"."kind" = 'exchange'),
	CONSTRAINT "shipment_delivery_method_check" CHECK ("shipment"."delivery_method" is null or "shipment"."delivery_method" in ('direct','courier','freight','pickup')),
	CONSTRAINT "shipment_delivery_status_check" CHECK ("shipment"."delivery_status" in ('preparing','in_transit','delivered') and ("shipment"."delivery_status" = 'preparing' or "shipment"."status" = 'confirmed')),
	CONSTRAINT "shipment_delivered_check" CHECK (("shipment"."delivery_status" = 'delivered') = ("shipment"."delivered_on" is not null)),
	CONSTRAINT "shipment_confirmed_check" CHECK (("shipment"."status" = 'confirmed') = ("shipment"."confirmed_at" is not null)),
	CONSTRAINT "shipment_cancelled_check" CHECK (("shipment"."status" = 'cancelled') = ("shipment"."cancelled_at" is not null)),
	CONSTRAINT "shipment_partial_check" CHECK (not "shipment"."is_partial" or "shipment"."status" = 'confirmed')
);
--> statement-breakpoint
CREATE TABLE "shipment_line" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "shipment_line_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"shipment_id" integer NOT NULL,
	"sales_order_line_id" integer,
	"item_id" integer NOT NULL,
	"planned_qty" numeric(14, 3) NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipment_line_id_item_uq" UNIQUE("id","item_id"),
	CONSTRAINT "shipment_line_planned_qty_check" CHECK ("shipment_line"."planned_qty" > 0)
);
--> statement-breakpoint
CREATE TABLE "shipment_pick" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "shipment_pick_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"shipment_line_id" integer NOT NULL,
	"item_id" integer NOT NULL,
	"lot_id" integer NOT NULL,
	"warehouse_id" integer NOT NULL,
	"allocated_qty" numeric(14, 3) DEFAULT '0' NOT NULL,
	"picked_qty" numeric(14, 3) DEFAULT '0' NOT NULL,
	"scanned_at" timestamp with time zone,
	"scanned_by_employee_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipment_pick_allocated_qty_check" CHECK ("shipment_pick"."allocated_qty" >= 0),
	CONSTRAINT "shipment_pick_picked_qty_check" CHECK ("shipment_pick"."picked_qty" >= 0)
);
--> statement-breakpoint
CREATE TABLE "transaction_statement" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "transaction_statement_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"shipment_id" integer NOT NULL,
	"statement_no" text NOT NULL,
	"snapshot" jsonb NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"issued_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transaction_statement_shipment_id_unique" UNIQUE("shipment_id"),
	CONSTRAINT "transaction_statement_statement_no_unique" UNIQUE("statement_no")
);
--> statement-breakpoint
ALTER TABLE "lot" ADD COLUMN "work_order_id" integer;--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD CONSTRAINT "purchase_receipt_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD CONSTRAINT "purchase_receipt_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD CONSTRAINT "purchase_receipt_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD CONSTRAINT "purchase_receipt_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD CONSTRAINT "purchase_receipt_acting_employee_id_employee_id_fk" FOREIGN KEY ("acting_employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD CONSTRAINT "purchase_receipt_lot_item_fk" FOREIGN KEY ("lot_id","item_id") REFERENCES "public"."lot"("id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_item_price" ADD CONSTRAINT "partner_item_price_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partner_item_price" ADD CONSTRAINT "partner_item_price_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_lead" ADD CONSTRAINT "sales_lead_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_lead" ADD CONSTRAINT "sales_lead_owner_position_id_position_id_fk" FOREIGN KEY ("owner_position_id") REFERENCES "public"."position"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_lead" ADD CONSTRAINT "sales_lead_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order" ADD CONSTRAINT "sales_order_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order_change" ADD CONSTRAINT "sales_order_change_sales_order_id_sales_order_id_fk" FOREIGN KEY ("sales_order_id") REFERENCES "public"."sales_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order_change" ADD CONSTRAINT "sales_order_change_sales_order_line_id_sales_order_line_id_fk" FOREIGN KEY ("sales_order_line_id") REFERENCES "public"."sales_order_line"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order_change" ADD CONSTRAINT "sales_order_change_changed_by_app_user_id_fk" FOREIGN KEY ("changed_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order_line" ADD CONSTRAINT "sales_order_line_sales_order_id_sales_order_id_fk" FOREIGN KEY ("sales_order_id") REFERENCES "public"."sales_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order_line" ADD CONSTRAINT "sales_order_line_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_consumption" ADD CONSTRAINT "material_consumption_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_consumption" ADD CONSTRAINT "material_consumption_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_consumption" ADD CONSTRAINT "material_consumption_result_fk" FOREIGN KEY ("production_result_id") REFERENCES "public"."production_result"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_consumption" ADD CONSTRAINT "material_consumption_lot_item_fk" FOREIGN KEY ("lot_id","item_id") REFERENCES "public"."lot"("id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_result" ADD CONSTRAINT "production_result_work_order_id_work_order_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_result" ADD CONSTRAINT "production_result_lot_id_lot_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."lot"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_result" ADD CONSTRAINT "production_result_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_result" ADD CONSTRAINT "production_result_recorded_by_employee_id_employee_id_fk" FOREIGN KEY ("recorded_by_employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_result" ADD CONSTRAINT "production_result_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_worker" ADD CONSTRAINT "production_worker_work_order_id_work_order_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_worker" ADD CONSTRAINT "production_worker_employee_id_employee_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qc_check" ADD CONSTRAINT "qc_check_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qc_record" ADD CONSTRAINT "qc_record_qc_check_id_qc_check_id_fk" FOREIGN KEY ("qc_check_id") REFERENCES "public"."qc_check"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qc_record" ADD CONSTRAINT "qc_record_work_order_id_work_order_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qc_record" ADD CONSTRAINT "qc_record_lot_id_lot_id_fk" FOREIGN KEY ("lot_id") REFERENCES "public"."lot"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qc_record" ADD CONSTRAINT "qc_record_recorded_by_employee_id_employee_id_fk" FOREIGN KEY ("recorded_by_employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qc_record" ADD CONSTRAINT "qc_record_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qc_record" ADD CONSTRAINT "qc_record_verified_by_app_user_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order" ADD CONSTRAINT "work_order_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order" ADD CONSTRAINT "work_order_sales_order_line_id_sales_order_line_id_fk" FOREIGN KEY ("sales_order_line_id") REFERENCES "public"."sales_order_line"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order" ADD CONSTRAINT "work_order_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "work_order" ADD CONSTRAINT "work_order_bom_item_fk" FOREIGN KEY ("bom_id","item_id") REFERENCES "public"."bom"("id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_return" ADD CONSTRAINT "sales_return_shipment_id_shipment_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_return" ADD CONSTRAINT "sales_return_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_return_line" ADD CONSTRAINT "sales_return_line_sales_return_id_sales_return_id_fk" FOREIGN KEY ("sales_return_id") REFERENCES "public"."sales_return"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_return_line" ADD CONSTRAINT "sales_return_line_shipment_pick_id_shipment_pick_id_fk" FOREIGN KEY ("shipment_pick_id") REFERENCES "public"."shipment_pick"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_return_line" ADD CONSTRAINT "sales_return_line_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_sales_order_id_sales_order_id_fk" FOREIGN KEY ("sales_order_id") REFERENCES "public"."sales_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_sales_return_id_sales_return_id_fk" FOREIGN KEY ("sales_return_id") REFERENCES "public"."sales_return"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_confirmed_by_app_user_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_confirmed_by_employee_id_employee_id_fk" FOREIGN KEY ("confirmed_by_employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment" ADD CONSTRAINT "shipment_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_line" ADD CONSTRAINT "shipment_line_shipment_id_shipment_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_line" ADD CONSTRAINT "shipment_line_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_line" ADD CONSTRAINT "shipment_line_order_line_item_fk" FOREIGN KEY ("sales_order_line_id","item_id") REFERENCES "public"."sales_order_line"("id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_pick" ADD CONSTRAINT "shipment_pick_warehouse_id_warehouse_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouse"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_pick" ADD CONSTRAINT "shipment_pick_scanned_by_employee_id_employee_id_fk" FOREIGN KEY ("scanned_by_employee_id") REFERENCES "public"."employee"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_pick" ADD CONSTRAINT "shipment_pick_line_item_fk" FOREIGN KEY ("shipment_line_id","item_id") REFERENCES "public"."shipment_line"("id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_pick" ADD CONSTRAINT "shipment_pick_lot_item_fk" FOREIGN KEY ("lot_id","item_id") REFERENCES "public"."lot"("id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_statement" ADD CONSTRAINT "transaction_statement_shipment_id_shipment_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_statement" ADD CONSTRAINT "transaction_statement_issued_by_app_user_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_receipt_no_idx" ON "purchase_receipt" USING btree ("receipt_no");--> statement-breakpoint
CREATE INDEX "purchase_receipt_partner_idx" ON "purchase_receipt" USING btree ("partner_id","received_on");--> statement-breakpoint
CREATE INDEX "purchase_receipt_item_idx" ON "purchase_receipt" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "purchase_receipt_lot_idx" ON "purchase_receipt" USING btree ("lot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "partner_item_price_uq" ON "partner_item_price" USING btree ("partner_id","item_id");--> statement-breakpoint
CREATE INDEX "partner_item_price_item_idx" ON "partner_item_price" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "sales_lead_partner_idx" ON "sales_lead" USING btree ("partner_id");--> statement-breakpoint
CREATE INDEX "sales_lead_stage_idx" ON "sales_lead" USING btree ("stage");--> statement-breakpoint
CREATE INDEX "sales_lead_owner_idx" ON "sales_lead" USING btree ("owner_position_id");--> statement-breakpoint
CREATE INDEX "sales_order_partner_idx" ON "sales_order" USING btree ("partner_id");--> statement-breakpoint
CREATE INDEX "sales_order_status_due_idx" ON "sales_order" USING btree ("status","due_on");--> statement-breakpoint
CREATE INDEX "sales_order_change_order_idx" ON "sales_order_change" USING btree ("sales_order_id","changed_at");--> statement-breakpoint
CREATE INDEX "sales_order_change_line_idx" ON "sales_order_change" USING btree ("sales_order_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_order_line_no_uq" ON "sales_order_line" USING btree ("sales_order_id","line_no");--> statement-breakpoint
CREATE INDEX "sales_order_line_item_idx" ON "sales_order_line" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "material_consumption_result_lot_uq" ON "material_consumption" USING btree ("production_result_id","lot_id","warehouse_id");--> statement-breakpoint
CREATE INDEX "material_consumption_item_idx" ON "material_consumption" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "material_consumption_lot_idx" ON "material_consumption" USING btree ("lot_id");--> statement-breakpoint
CREATE INDEX "production_result_work_order_idx" ON "production_result" USING btree ("work_order_id");--> statement-breakpoint
CREATE INDEX "production_result_lot_idx" ON "production_result" USING btree ("lot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "production_worker_open_uq" ON "production_worker" USING btree ("work_order_id","employee_id") WHERE "production_worker"."ended_at" is null and "production_worker"."work_minutes" is null;--> statement-breakpoint
CREATE INDEX "production_worker_work_order_idx" ON "production_worker" USING btree ("work_order_id");--> statement-breakpoint
CREATE INDEX "production_worker_employee_idx" ON "production_worker" USING btree ("employee_id");--> statement-breakpoint
CREATE INDEX "qc_check_item_idx" ON "qc_check" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "qc_record_check_idx" ON "qc_record" USING btree ("qc_check_id");--> statement-breakpoint
CREATE INDEX "qc_record_work_order_idx" ON "qc_record" USING btree ("work_order_id");--> statement-breakpoint
CREATE INDEX "qc_record_lot_idx" ON "qc_record" USING btree ("lot_id");--> statement-breakpoint
CREATE INDEX "qc_record_open_fail_idx" ON "qc_record" USING btree ("work_order_id") WHERE not "qc_record"."is_pass" and "qc_record"."verified_at" is null;--> statement-breakpoint
CREATE INDEX "work_order_item_status_idx" ON "work_order" USING btree ("item_id","status");--> statement-breakpoint
CREATE INDEX "work_order_planned_on_idx" ON "work_order" USING btree ("planned_on");--> statement-breakpoint
CREATE INDEX "work_order_sales_order_line_idx" ON "work_order" USING btree ("sales_order_line_id");--> statement-breakpoint
CREATE INDEX "sales_return_shipment_idx" ON "sales_return" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "sales_return_status_idx" ON "sales_return" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_return_line_pick_uq" ON "sales_return_line" USING btree ("sales_return_id","shipment_pick_id");--> statement-breakpoint
CREATE INDEX "sales_return_line_pick_idx" ON "sales_return_line" USING btree ("shipment_pick_id");--> statement-breakpoint
CREATE INDEX "shipment_partner_idx" ON "shipment" USING btree ("partner_id");--> statement-breakpoint
CREATE INDEX "shipment_sales_order_idx" ON "shipment" USING btree ("sales_order_id");--> statement-breakpoint
CREATE INDEX "shipment_sales_return_idx" ON "shipment" USING btree ("sales_return_id");--> statement-breakpoint
CREATE INDEX "shipment_status_planned_idx" ON "shipment" USING btree ("status","planned_on");--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_line_order_line_uq" ON "shipment_line" USING btree ("shipment_id","sales_order_line_id") WHERE "shipment_line"."sales_order_line_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_line_item_uq" ON "shipment_line" USING btree ("shipment_id","item_id") WHERE "shipment_line"."sales_order_line_id" is null;--> statement-breakpoint
CREATE INDEX "shipment_line_shipment_idx" ON "shipment_line" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "shipment_line_order_line_idx" ON "shipment_line" USING btree ("sales_order_line_id");--> statement-breakpoint
CREATE INDEX "shipment_line_item_idx" ON "shipment_line" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_pick_line_lot_uq" ON "shipment_pick" USING btree ("shipment_line_id","lot_id","warehouse_id");--> statement-breakpoint
CREATE INDEX "shipment_pick_lot_idx" ON "shipment_pick" USING btree ("lot_id","warehouse_id");--> statement-breakpoint
ALTER TABLE "lot" ADD CONSTRAINT "lot_work_order_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "lot_work_order_day_uq" ON "lot" USING btree ("work_order_id","manufactured_on") WHERE "lot"."work_order_id" is not null;--> statement-breakpoint
ALTER TABLE "lot" ADD CONSTRAINT "lot_work_order_check" CHECK ("lot"."work_order_id" is null or ("lot"."origin" = 'production' and "lot"."manufactured_on" is not null));--> statement-breakpoint
ALTER TABLE "stock_ledger" ADD CONSTRAINT "stock_ledger_ref_table_check" CHECK ("stock_ledger"."ref_table" is null or ("stock_ledger"."move_type", "stock_ledger"."ref_table") in (('production_issue','material_consumption'),('production_receipt','production_result'),('shipment_issue','shipment_pick'),('purchase_receipt','purchase_receipt'),('sales_return','sales_return_line')));