-- Local mirror of postgres/0004_client_errors.sql for drizzle tooling.
-- T21: sampled client-side error reports. No foreign key to a user: an error
-- can happen before sign-in, and no identity should be inferred from it.
CREATE TABLE client_errors (
 id BIGSERIAL PRIMARY KEY,
 created_at BIGINT NOT NULL,
 message TEXT NOT NULL,
 stack TEXT,
 path TEXT,
 user_agent TEXT
);
CREATE INDEX client_errors_created ON client_errors(created_at);
