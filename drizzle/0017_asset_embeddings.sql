-- Semantic search over the asset library (lib/assets/embed.ts, lib/assets/semantic.ts).
-- Hand-written to match `assets.embedding` and `assets.embedded_text_hash` in lib/db/schema.ts. Additive: two nullable columns and an index.
-- Already applied to production by hand (the extension lives in the `extensions` schema, which is on the search_path).
-- embedding: Voyage voyage-3-lite, 512 numbers; embedded_text_hash: hash of the text that was embedded (a different hash = stale).

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS embedding extensions.vector(512);
ALTER TABLE assets ADD COLUMN IF NOT EXISTS embedded_text_hash text;
CREATE INDEX IF NOT EXISTS assets_embedding_idx ON assets USING hnsw (embedding extensions.vector_cosine_ops);
