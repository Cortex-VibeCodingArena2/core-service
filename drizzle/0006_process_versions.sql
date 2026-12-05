ALTER TABLE "processes" ADD COLUMN IF NOT EXISTS "version" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "processes" ADD COLUMN IF NOT EXISTS "applies_to" jsonb DEFAULT '{"description":"","keywords":[],"sources":[]}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "processes" ADD COLUMN IF NOT EXISTS "calls" text[] DEFAULT '{}'::text[] NOT NULL;
--> statement-breakpoint
ALTER TABLE "processes" ADD COLUMN IF NOT EXISTS "source_document_key" text;
--> statement-breakpoint
ALTER TABLE "processes" ADD COLUMN IF NOT EXISTS "rejected_at" text;
--> statement-breakpoint
ALTER TABLE "processes" ADD COLUMN IF NOT EXISTS "rejected_by" text;
--> statement-breakpoint
ALTER TABLE "processes" ADD COLUMN IF NOT EXISTS "rejection_reason" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "process_versions" (
  "process_id" text NOT NULL,
  "version" integer NOT NULL,
  "snapshot" jsonb NOT NULL,
  "validated_at" timestamp with time zone NOT NULL,
  "validated_by" text NOT NULL,
  CONSTRAINT "process_versions_process_id_version_pk" PRIMARY KEY ("process_id", "version")
);
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "process_versions" ADD CONSTRAINT "process_versions_process_id_processes_id_fk"
    FOREIGN KEY ("process_id") REFERENCES "processes" ("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
