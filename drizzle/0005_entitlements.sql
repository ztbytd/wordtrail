-- Local mirror of postgres/0006_entitlements.sql for drizzle tooling.
-- T23: redeem codes and per-account book entitlements. Additive only.
CREATE TABLE redeem_codes (
 code_hash TEXT PRIMARY KEY,
 book_id TEXT NOT NULL,
 days INTEGER CHECK (days IS NULL OR days>0),
 max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses>0),
 used_count INTEGER NOT NULL DEFAULT 0,
 created_at BIGINT NOT NULL,
 expires_at BIGINT,
 note TEXT NOT NULL DEFAULT '',
 CHECK (used_count<=max_uses)
);

CREATE TABLE entitlements (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES wordtrail_users(id) ON DELETE CASCADE,
 book_id TEXT NOT NULL,
 source TEXT NOT NULL,
 code_hash TEXT REFERENCES redeem_codes(code_hash),
 granted_at BIGINT NOT NULL,
 expires_at BIGINT
);
CREATE INDEX entitlements_user ON entitlements(user_id,book_id);
CREATE UNIQUE INDEX entitlements_user_code ON entitlements(user_id,code_hash) WHERE code_hash IS NOT NULL;
