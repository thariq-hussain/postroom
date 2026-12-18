ALTER TABLE "publications" ADD COLUMN "live_text" text;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "edited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "deleted_at" timestamp with time zone;