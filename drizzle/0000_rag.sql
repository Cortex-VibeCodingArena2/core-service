CREATE EXTENSION IF NOT EXISTS vector;
--> statement-breakpoint
CREATE TABLE "chunks" (
	"document_key" text NOT NULL,
	"position" integer NOT NULL,
	"excerpt" text NOT NULL,
	"embedding" vector(384) NOT NULL,
	"tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('french', "excerpt")) STORED,
	CONSTRAINT "chunks_document_key_position_pk" PRIMARY KEY("document_key","position")
);
--> statement-breakpoint
CREATE TABLE "document_permissions" (
	"document_key" text NOT NULL,
	"owner_user_id" text NOT NULL,
	"visibility" text NOT NULL,
	"domain" text,
	"observed_at" timestamp with time zone NOT NULL,
	"read_emails" text[] NOT NULL,
	"read_users" text[] NOT NULL,
	CONSTRAINT "document_permissions_document_key_owner_user_id_pk" PRIMARY KEY("document_key","owner_user_id")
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
	"author_email" text,
	"author_name" text,
	"timestamp" timestamp with time zone NOT NULL,
	"content_hash" text NOT NULL,
	"embedding_model" text NOT NULL,
	"metadata" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chunks" ADD CONSTRAINT "chunks_document_key_documents_document_key_fk" FOREIGN KEY ("document_key") REFERENCES "public"."documents"("document_key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_permissions" ADD CONSTRAINT "document_permissions_document_key_documents_document_key_fk" FOREIGN KEY ("document_key") REFERENCES "public"."documents"("document_key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chunks_embedding_hnsw" ON "chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "chunks_tsv_gin" ON "chunks" USING gin ("tsv");
