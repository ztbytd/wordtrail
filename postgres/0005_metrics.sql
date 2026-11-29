-- T22: account roles and the daily metrics tables. Additive only: existing
-- accounts become ordinary users and nothing already stored is rewritten.
ALTER TABLE wordtrail_users ADD COLUMN role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin'));

-- One row per China-calendar day, written by the daily job (server/metrics.mjs).
-- Counts are stored instead of rates so they stay exact when days are summed.
CREATE TABLE daily_metrics (
 day TEXT PRIMARY KEY,
 dau INTEGER NOT NULL,
 new_users INTEGER NOT NULL,
 activated_users INTEGER NOT NULL,
 lessons INTEGER NOT NULL,
 study_minutes DOUBLE PRECISION NOT NULL,
 attempts INTEGER NOT NULL,
 listening_attempts INTEGER NOT NULL,
 listening_skipped INTEGER NOT NULL,
 review_started INTEGER NOT NULL,
 review_completed INTEGER NOT NULL,
 d1_cohort INTEGER NOT NULL,
 d1_retained INTEGER NOT NULL,
 d7_cohort INTEGER NOT NULL,
 d7_retained INTEGER NOT NULL,
 d30_cohort INTEGER NOT NULL,
 d30_retained INTEGER NOT NULL,
 computed_at BIGINT NOT NULL
);

-- Question quality per day and question. picks_json counts the wrong options
-- that were chosen, keyed by option text.
CREATE TABLE question_daily (
 day TEXT NOT NULL,
 qid TEXT NOT NULL,
 attempts INTEGER NOT NULL,
 first_attempts INTEGER NOT NULL,
 first_correct INTEGER NOT NULL,
 total_ms BIGINT NOT NULL,
 picks_json TEXT NOT NULL DEFAULT '{}',
 PRIMARY KEY (day,qid)
);
CREATE INDEX question_daily_qid ON question_daily(qid);
