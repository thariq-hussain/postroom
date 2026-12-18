ALTER TABLE "newsletters" ADD COLUMN "list_ids" integer[];--> statement-breakpoint
ALTER TABLE "newsletters" ADD COLUMN "send_at" timestamp with time zone;
