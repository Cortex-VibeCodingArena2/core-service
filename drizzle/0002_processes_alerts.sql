CREATE TABLE IF NOT EXISTS "processes" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"department" text NOT NULL,
	"summary" text NOT NULL,
	"owner" text NOT NULL,
	"status" text NOT NULL,
	"source_kind" text NOT NULL,
	"source_label" text NOT NULL,
	"steps" jsonb NOT NULL,
	"rules" jsonb NOT NULL,
	"target_roles" text[] DEFAULT '{}'::text[] NOT NULL,
	"validated_at" text,
	"validated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "alerts" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"severity" text NOT NULL,
	"status" text NOT NULL,
	"title" text NOT NULL,
	"short_context" text NOT NULL,
	"source_label" text NOT NULL,
	"source_tool" text NOT NULL,
	"related_process_id" text,
	"related_process_title" text,
	"related_person" text,
	"legal_reference" text,
	"raw_excerpt" text NOT NULL,
	"target_roles" text[] DEFAULT '{}'::text[] NOT NULL,
	"ai_summary" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "alerts_kind_idx" ON "alerts" USING btree ("kind");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "alerts_status_idx" ON "alerts" USING btree ("status");
