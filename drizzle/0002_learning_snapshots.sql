CREATE TABLE learning_snapshots (
  user_id TEXT PRIMARY KEY NOT NULL,
  snapshot_format INTEGER NOT NULL,
  event_count INTEGER NOT NULL,
  cursor_at INTEGER NOT NULL,
  cursor_id TEXT NOT NULL,
  checksum TEXT NOT NULL,
  events_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
