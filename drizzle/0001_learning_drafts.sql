CREATE TABLE learning_drafts (
  user_id TEXT NOT NULL,
  book_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  changed_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  sort_key TEXT NOT NULL,
  draft_json TEXT NOT NULL,
  PRIMARY KEY (user_id, book_id)
);
