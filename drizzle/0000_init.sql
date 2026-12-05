CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE TABLE "chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_key" text NOT NULL,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	"embedding" vector(384) NOT NULL,
	"tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('french', "text")) STORED NOT NULL
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"document_key" text PRIMARY KEY NOT NULL,
	"connector" text NOT NULL,
	"source_tool" text NOT NULL,
	"source_id" text NOT NULL,
	"title" text,
	"url" text,
	"content_type" text NOT NULL,
	"author_name" text,
	"author_email" text,
	"timestamp" timestamp with time zone NOT NULL,
	"content_hash" text NOT NULL,
	"visibility" text NOT NULL,
	"read_emails" text[] DEFAULT '{}'::text[] NOT NULL,
	"read_users" text[] DEFAULT '{}'::text[] NOT NULL,
	"grants" jsonb NOT NULL,
	"metadata" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_document_key_documents_document_key_fk" FOREIGN KEY ("document_key") REFERENCES "public"."documents"("document_key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chunks_document_idx" ON "chunks" USING btree ("document_key");--> statement-breakpoint
CREATE INDEX "chunks_embedding_idx" ON "chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "chunks_tsv_idx" ON "chunks" USING gin ("tsv");--> statement-breakpoint
CREATE INDEX "documents_connector_idx" ON "documents" USING btree ("connector");--> statement-breakpoint
CREATE INDEX "documents_read_emails_idx" ON "documents" USING gin ("read_emails");--> statement-breakpoint
CREATE INDEX "documents_read_users_idx" ON "documents" USING gin ("read_users");