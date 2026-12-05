ALTER TABLE "processes" ADD COLUMN IF NOT EXISTS "parent_id" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "processes_parent_id_idx" ON "processes" USING btree ("parent_id");
