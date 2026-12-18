ALTER TABLE "publications" ADD COLUMN "progress" jsonb;--> statement-breakpoint
ALTER TABLE "publications" ADD COLUMN "cleared_at" timestamp with time zone;