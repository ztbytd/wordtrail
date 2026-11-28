-- T20: email verification, password resets and signed-in devices. Additive only;
-- existing accounts start unverified and existing sessions keep working.
ALTER TABLE wordtrail_users ADD COLUMN email_verified_at BIGINT;
ALTER TABLE wordtrail_sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';
ALTER TABLE wordtrail_sessions ADD COLUMN last_seen_at BIGINT;

-- Only the SHA-256 digest of each emailed token is stored.
CREATE TABLE password_resets (
 token_hash TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES wordtrail_users(id) ON DELETE CASCADE,
 created_at BIGINT NOT NULL,
 expires_at BIGINT NOT NULL,
 used_at BIGINT
);
CREATE INDEX password_resets_user ON password_resets(user_id);

CREATE TABLE email_verifications (
 token_hash TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES wordtrail_users(id) ON DELETE CASCADE,
 email TEXT NOT NULL,
 created_at BIGINT NOT NULL,
 expires_at BIGINT NOT NULL,
 used_at BIGINT
);
CREATE INDEX email_verifications_user ON email_verifications(user_id);
