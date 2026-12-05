WITH input AS (
    SELECT websearch_to_tsquery('french', $1::text) AS query, $5::vector AS embedding
),
eligible AS MATERIALIZED (
    SELECT c.*
    FROM chunks c
    JOIN documents d USING (document_key)
    WHERE (
        d.visibility = 'public'
        OR (d.visibility = 'domain' AND split_part(d.author_email, '@', 2) = NULLIF($4, ''))
        OR NULLIF($3, '') = ANY (d.read_emails)
        OR NULLIF($2, '') = ANY (d.read_users)
    )
    AND ($6::text IS NULL OR d.connector = $6)
    AND ($7::text[] IS NULL OR d.content_type = ANY ($7))
    AND ($8::text IS NULL OR d.metadata->>'law' = $8)
),
vector_scores AS (
    SELECT document_key, position, eligible.embedding <=> input.embedding AS distance
    FROM eligible CROSS JOIN input
    WHERE input.embedding IS NOT NULL
),
vector_ranks AS (
    SELECT document_key, position,
           row_number() OVER (ORDER BY distance, document_key, position) AS rank
    FROM vector_scores
    WHERE distance < 0.85
),
text_ranks AS (
    SELECT document_key, position,
           row_number() OVER (ORDER BY ts_rank_cd(tsv, input.query) DESC, document_key, position) AS rank
    FROM eligible CROSS JOIN input
    WHERE tsv @@ input.query
),
fused AS (
    SELECT document_key, position,
           coalesce(1.0 / (60 + v.rank), 0) + coalesce(1.0 / (60 + t.rank), 0) AS score
    FROM vector_ranks v
    FULL JOIN text_ranks t USING (document_key, position)
)
SELECT d.document_key AS "documentKey", d.title, d.url, e.excerpt,
       f.score::float8 AS score, d.content_type AS "contentType", d.author_email AS author,
       d.published_at AS timestamp, d.metadata
FROM fused f
JOIN eligible e USING (document_key, position)
JOIN documents d USING (document_key)
ORDER BY f.score DESC, document_key, position
LIMIT $9;
