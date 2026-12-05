CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS documents (
    document_key text PRIMARY KEY,
    connector text NOT NULL,
    title text NOT NULL,
    url text NOT NULL,
    content_type text NOT NULL,
    author_email text NOT NULL,
    published_at timestamptz NOT NULL,
    visibility text NOT NULL CHECK (visibility IN ('public', 'domain', 'restricted', 'private')),
    read_emails text[] NOT NULL,
    read_users text[] NOT NULL,
    metadata jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS chunks (
    document_key text REFERENCES documents (document_key) ON DELETE CASCADE,
    position integer NOT NULL,
    excerpt text NOT NULL,
    embedding vector(512) NOT NULL,
    tsv tsvector GENERATED ALWAYS AS (to_tsvector('french', excerpt)) STORED,
    PRIMARY KEY (document_key, position)
);
