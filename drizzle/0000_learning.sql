CREATE TABLE learning_events (
  user_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_json TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, event_id)
);
--> statement-breakpoint
CREATE INDEX learning_events_user_time ON learning_events(user_id, occurred_at);
--> statement-breakpoint
CREATE TABLE content_feedback (
  user_id TEXT NOT NULL,
  feedback_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, feedback_id)
);
