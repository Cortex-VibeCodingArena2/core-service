ALTER TABLE "documents" ADD COLUMN "embedding_model" text DEFAULT 'Xenova/multilingual-e5-small' NOT NULL;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "read_roles" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
CREATE INDEX "documents_read_roles_idx" ON "documents" USING gin ("read_roles");