CREATE TABLE "payment" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payment_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"partner_id" integer NOT NULL,
	"direction" text NOT NULL,
	"amount" numeric(16, 2) NOT NULL,
	"paid_on" date NOT NULL,
	"method" text,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_direction_check" CHECK ("payment"."direction" in ('in','out')),
	CONSTRAINT "payment_amount_check" CHECK ("payment"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "period_cost_input" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "period_cost_input_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"period_month" date NOT NULL,
	"label" text NOT NULL,
	"amount" numeric(16, 2) NOT NULL,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_cost_input_month_check" CHECK (extract(day from "period_cost_input"."period_month") = 1),
	CONSTRAINT "period_cost_input_label_check" CHECK (btrim("period_cost_input"."label") <> ''),
	CONSTRAINT "period_cost_input_amount_check" CHECK ("period_cost_input"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "purchase_invoice" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "purchase_invoice_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"purchase_receipt_id" integer NOT NULL,
	"partner_id" integer NOT NULL,
	"invoiced_on" date NOT NULL,
	"supply_amount" numeric(16, 2) NOT NULL,
	"vat_amount" numeric(16, 2) DEFAULT '0' NOT NULL,
	"total_amount" numeric(16, 2) NOT NULL,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_invoice_purchase_receipt_id_unique" UNIQUE("purchase_receipt_id"),
	CONSTRAINT "purchase_invoice_amount_check" CHECK ("purchase_invoice"."supply_amount" >= 0 and "purchase_invoice"."vat_amount" >= 0),
	CONSTRAINT "purchase_invoice_total_check" CHECK ("purchase_invoice"."total_amount" = "purchase_invoice"."supply_amount" + "purchase_invoice"."vat_amount")
);
--> statement-breakpoint
CREATE TABLE "purchase_order" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "purchase_order_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"po_no" text NOT NULL,
	"partner_id" integer NOT NULL,
	"ordered_on" date NOT NULL,
	"expected_on" date,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_order_po_no_unique" UNIQUE("po_no"),
	CONSTRAINT "purchase_order_status_check" CHECK ("purchase_order"."status" in ('open','closed','cancelled')),
	CONSTRAINT "purchase_order_expected_on_check" CHECK ("purchase_order"."expected_on" is null or "purchase_order"."expected_on" >= "purchase_order"."ordered_on"),
	CONSTRAINT "purchase_order_closed_check" CHECK (("purchase_order"."status" = 'closed') = ("purchase_order"."closed_at" is not null)),
	CONSTRAINT "purchase_order_cancelled_check" CHECK (("purchase_order"."status" = 'cancelled') = ("purchase_order"."cancelled_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "purchase_order_line" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "purchase_order_line_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"purchase_order_id" integer NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" integer NOT NULL,
	"qty" numeric(14, 3) NOT NULL,
	"unit_price" numeric(16, 2),
	"is_cancelled" boolean DEFAULT false NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_order_line_id_item_uq" UNIQUE("id","item_id"),
	CONSTRAINT "purchase_order_line_no_check" CHECK ("purchase_order_line"."line_no" >= 1),
	CONSTRAINT "purchase_order_line_qty_check" CHECK ("purchase_order_line"."qty" > 0),
	CONSTRAINT "purchase_order_line_unit_price_check" CHECK ("purchase_order_line"."unit_price" is null or "purchase_order_line"."unit_price" >= 0)
);
--> statement-breakpoint
CREATE TABLE "sales_invoice" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sales_invoice_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"invoice_no" text NOT NULL,
	"kind" text DEFAULT 'sale' NOT NULL,
	"shipment_id" integer,
	"sales_return_id" integer,
	"partner_id" integer NOT NULL,
	"recognized_on" date NOT NULL,
	"currency" text DEFAULT 'KRW' NOT NULL,
	"exchange_rate" numeric(18, 6) DEFAULT '1' NOT NULL,
	"supply_amount" numeric(16, 2) NOT NULL,
	"vat_amount" numeric(16, 2) DEFAULT '0' NOT NULL,
	"total_amount" numeric(16, 2) NOT NULL,
	"supply_amount_krw" numeric(16, 2) NOT NULL,
	"vat_amount_krw" numeric(16, 2) DEFAULT '0' NOT NULL,
	"total_amount_krw" numeric(16, 2) NOT NULL,
	"cost_amount" numeric(16, 2) DEFAULT '0' NOT NULL,
	"has_uncosted" boolean DEFAULT false NOT NULL,
	"lines" jsonb NOT NULL,
	"note" text,
	"created_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_invoice_invoice_no_unique" UNIQUE("invoice_no"),
	CONSTRAINT "sales_invoice_kind_check" CHECK ("sales_invoice"."kind" in ('sale','return')),
	CONSTRAINT "sales_invoice_source_check" CHECK (("sales_invoice"."kind" = 'sale' and "sales_invoice"."shipment_id" is not null and "sales_invoice"."sales_return_id" is null) or ("sales_invoice"."kind" = 'return' and "sales_invoice"."sales_return_id" is not null and "sales_invoice"."shipment_id" is null)),
	CONSTRAINT "sales_invoice_currency_check" CHECK ("sales_invoice"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "sales_invoice_exchange_rate_check" CHECK ("sales_invoice"."exchange_rate" > 0 and ("sales_invoice"."currency" <> 'KRW' or "sales_invoice"."exchange_rate" = 1)),
	CONSTRAINT "sales_invoice_total_check" CHECK ("sales_invoice"."total_amount" = "sales_invoice"."supply_amount" + "sales_invoice"."vat_amount" and "sales_invoice"."total_amount_krw" = "sales_invoice"."supply_amount_krw" + "sales_invoice"."vat_amount_krw"),
	CONSTRAINT "sales_invoice_sign_check" CHECK (("sales_invoice"."kind" = 'sale' and "sales_invoice"."supply_amount" >= 0 and "sales_invoice"."vat_amount" >= 0 and "sales_invoice"."supply_amount_krw" >= 0 and "sales_invoice"."vat_amount_krw" >= 0 and "sales_invoice"."cost_amount" >= 0) or ("sales_invoice"."kind" = 'return' and "sales_invoice"."supply_amount" <= 0 and "sales_invoice"."vat_amount" <= 0 and "sales_invoice"."supply_amount_krw" <= 0 and "sales_invoice"."vat_amount_krw" <= 0 and "sales_invoice"."cost_amount" <= 0)),
	CONSTRAINT "sales_invoice_lines_check" CHECK (jsonb_typeof("sales_invoice"."lines") = 'array')
);
--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD COLUMN "purchase_order_line_id" integer;--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment" ADD CONSTRAINT "payment_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_cost_input" ADD CONSTRAINT "period_cost_input_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoice" ADD CONSTRAINT "purchase_invoice_purchase_receipt_id_purchase_receipt_id_fk" FOREIGN KEY ("purchase_receipt_id") REFERENCES "public"."purchase_receipt"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoice" ADD CONSTRAINT "purchase_invoice_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_invoice" ADD CONSTRAINT "purchase_invoice_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order" ADD CONSTRAINT "purchase_order_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order" ADD CONSTRAINT "purchase_order_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_line" ADD CONSTRAINT "purchase_order_line_purchase_order_id_purchase_order_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_order"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_line" ADD CONSTRAINT "purchase_order_line_item_id_item_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."item"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoice" ADD CONSTRAINT "sales_invoice_shipment_id_shipment_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoice" ADD CONSTRAINT "sales_invoice_sales_return_id_sales_return_id_fk" FOREIGN KEY ("sales_return_id") REFERENCES "public"."sales_return"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoice" ADD CONSTRAINT "sales_invoice_partner_id_partner_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partner"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_invoice" ADD CONSTRAINT "sales_invoice_created_by_app_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_partner_idx" ON "payment" USING btree ("partner_id","direction","paid_on");--> statement-breakpoint
CREATE INDEX "payment_paid_on_idx" ON "payment" USING btree ("paid_on");--> statement-breakpoint
CREATE UNIQUE INDEX "period_cost_input_month_label_uq" ON "period_cost_input" USING btree ("period_month","label");--> statement-breakpoint
CREATE INDEX "purchase_invoice_partner_idx" ON "purchase_invoice" USING btree ("partner_id","invoiced_on");--> statement-breakpoint
CREATE INDEX "purchase_invoice_invoiced_idx" ON "purchase_invoice" USING btree ("invoiced_on");--> statement-breakpoint
CREATE INDEX "purchase_order_partner_idx" ON "purchase_order" USING btree ("partner_id","ordered_on");--> statement-breakpoint
CREATE INDEX "purchase_order_status_idx" ON "purchase_order" USING btree ("status","expected_on");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_order_line_no_uq" ON "purchase_order_line" USING btree ("purchase_order_id","line_no");--> statement-breakpoint
CREATE INDEX "purchase_order_line_item_idx" ON "purchase_order_line" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_invoice_shipment_uq" ON "sales_invoice" USING btree ("shipment_id") WHERE "sales_invoice"."shipment_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "sales_invoice_return_uq" ON "sales_invoice" USING btree ("sales_return_id") WHERE "sales_invoice"."sales_return_id" is not null;--> statement-breakpoint
CREATE INDEX "sales_invoice_partner_idx" ON "sales_invoice" USING btree ("partner_id","recognized_on");--> statement-breakpoint
CREATE INDEX "sales_invoice_recognized_idx" ON "sales_invoice" USING btree ("recognized_on");--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD CONSTRAINT "purchase_receipt_po_line_item_fk" FOREIGN KEY ("purchase_order_line_id","item_id") REFERENCES "public"."purchase_order_line"("id","item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "purchase_receipt_po_line_idx" ON "purchase_receipt" USING btree ("purchase_order_line_id");