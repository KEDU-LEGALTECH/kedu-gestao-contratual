-- A model can be reviewed before any real demand uses its subtype/modality.
-- One bounded preview per immutable version, never a contract for signature.
CREATE TABLE IF NOT EXISTS template_review_previews (
 version_id TEXT PRIMARY KEY REFERENCES template_versions(id),
 template_hash TEXT NOT NULL,
 preview_hash TEXT NOT NULL,
 bytes BLOB NOT NULL,
 author TEXT NOT NULL REFERENCES users(id),
 created TEXT NOT NULL
);
