CREATE TABLE IF NOT EXISTS "org_members" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"department" text NOT NULL,
	"manager_id" text
);
--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN IF NOT EXISTS "recipients" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN IF NOT EXISTS "read_by" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "alerts_recipients_idx" ON "alerts" USING gin ("recipients");
