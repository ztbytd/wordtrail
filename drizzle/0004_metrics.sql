-- Local mirror of postgres/0005_metrics.sql for drizzle tooling.
-- T22: the daily metrics tables. Additive only. The `role` column on
-- wordtrail_users exists only in PostgreSQL (postgres/0005_metrics.sql): this
-- directory has no users table, so there is nothing to alter here.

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
