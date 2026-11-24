CREATE TABLE wordtrail_users (
 id TEXT PRIMARY KEY,
 email TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL,
 created_at BIGINT NOT NULL
);

CREATE TABLE wordtrail_sessions (
 token_hash TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES wordtrail_users(id) ON DELETE CASCADE,
 created_at BIGINT NOT NULL,
 expires_at BIGINT NOT NULL
);
CREATE INDEX wordtrail_sessions_user ON wordtrail_sessions(user_id);
CREATE INDEX wordtrail_sessions_expiry ON wordtrail_sessions(expires_at);

CREATE TABLE learning_events (
 user_id TEXT NOT NULL REFERENCES wordtrail_users(id) ON DELETE CASCADE,
 event_id TEXT NOT NULL,
 event_json TEXT NOT NULL,
 occurred_at BIGINT NOT NULL,
 created_at BIGINT NOT NULL,
 PRIMARY KEY (user_id,event_id)
);
CREATE INDEX learning_events_user_time ON learning_events(user_id,occurred_at,event_id);

CREATE TABLE content_feedback (
 user_id TEXT NOT NULL REFERENCES wordtrail_users(id) ON DELETE CASCADE,
 feedback_id TEXT NOT NULL,
 question_id TEXT NOT NULL,
 message TEXT NOT NULL,
 created_at BIGINT NOT NULL,
 PRIMARY KEY (user_id,feedback_id)
);

CREATE TABLE learning_drafts (
 user_id TEXT NOT NULL REFERENCES wordtrail_users(id) ON DELETE CASCADE,
 book_id TEXT NOT NULL,
 run_id TEXT NOT NULL,
 started_at BIGINT NOT NULL,
 changed_at BIGINT NOT NULL,
 status TEXT NOT NULL CHECK (status IN ('active','stopped','completed')),
 sort_key TEXT COLLATE "C" NOT NULL,
 draft_json TEXT NOT NULL,
 PRIMARY KEY (user_id,book_id)
);
