ALTER TABLE "purchase_invoice" DROP CONSTRAINT "purchase_invoice_purchase_receipt_id_unique";--> statement-breakpoint
ALTER TABLE "purchase_invoice" DROP CONSTRAINT "purchase_invoice_amount_check";--> statement-breakpoint
ALTER TABLE "purchase_invoice" ADD COLUMN "kind" text DEFAULT 'purchase' NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_invoice" ADD COLUMN "reverses_id" integer;--> statement-breakpoint
ALTER TABLE "purchase_invoice" ADD COLUMN "unit_price" numeric(16, 2);--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD COLUMN "cancelled_by" integer;--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "purchase_invoice" ADD CONSTRAINT "purchase_invoice_reverses_id_purchase_invoice_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."purchase_invoice"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD CONSTRAINT "purchase_receipt_cancelled_by_app_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."app_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_invoice_reverses_uq" ON "purchase_invoice" USING btree ("reverses_id");--> statement-breakpoint
CREATE INDEX "purchase_invoice_receipt_idx" ON "purchase_invoice" USING btree ("purchase_receipt_id");--> statement-breakpoint
ALTER TABLE "purchase_invoice" ADD CONSTRAINT "purchase_invoice_kind_check" CHECK ("purchase_invoice"."kind" in ('purchase','reversal'));--> statement-breakpoint
ALTER TABLE "purchase_invoice" ADD CONSTRAINT "purchase_invoice_amount_check" CHECK (("purchase_invoice"."kind" = 'purchase' and "purchase_invoice"."reverses_id" is null and "purchase_invoice"."supply_amount" >= 0 and "purchase_invoice"."vat_amount" >= 0) or ("purchase_invoice"."kind" = 'reversal' and "purchase_invoice"."reverses_id" is not null and "purchase_invoice"."supply_amount" <= 0 and "purchase_invoice"."vat_amount" <= 0));--> statement-breakpoint
ALTER TABLE "purchase_receipt" ADD CONSTRAINT "purchase_receipt_cancel_check" CHECK (("purchase_receipt"."cancelled_at" is null) = ("purchase_receipt"."cancel_reason" is null));--> statement-breakpoint
UPDATE "purchase_invoice" AS pi SET "unit_price" = pr."unit_price" FROM "purchase_receipt" AS pr WHERE pr."id" = pi."purchase_receipt_id" AND pi."unit_price" IS NULL;
