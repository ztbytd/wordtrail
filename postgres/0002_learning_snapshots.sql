-- T13: per-account snapshot of learning events up to a cursor. A cache only:
-- the application rebuilds it from learning_events whenever it does not match.
CREATE TABLE learning_snapshots (
 user_id TEXT PRIMARY KEY REFERENCES wordtrail_users(id) ON DELETE CASCADE,
 snapshot_format INTEGER NOT NULL,
 event_count INTEGER NOT NULL,
 cursor_at BIGINT NOT NULL,
 cursor_id TEXT NOT NULL,
 checksum TEXT NOT NULL,
 events_json TEXT NOT NULL,
 updated_at BIGINT NOT NULL
);
