-- Identify files by their contents (lib/assets/md5.ts): MD5 of the stored file's bytes, lowercase hex.
-- Hand-written to match `assets.content_md5` in lib/db/schema.ts. Additive: one nullable column and a partial index.
-- Already applied to production by hand. Null for finished videos filed from a cut and Instagram posts (no local bytes).
-- Used only as a duplicate hint and for the "deleted, do not bring back" list (brands.settings_json.importSkipHashes); not a security control.

ALTER TABLE assets ADD COLUMN IF NOT EXISTS content_md5 text;
CREATE INDEX IF NOT EXISTS assets_brand_content_md5_idx ON assets (brand_id, content_md5) WHERE content_md5 IS NOT NULL;
