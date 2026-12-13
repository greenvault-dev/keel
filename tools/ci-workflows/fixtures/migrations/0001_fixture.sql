-- The squawk fixture: a migration that follows the rules squawk enforces by default. db-fixture applies it with
-- psql outside a transaction, while the repository's .squawk.toml assumes one (pg-kit's runner), so the one rule
-- that bans CONCURRENTLY inside a transaction is waived for its index.
SET lock_timeout = '2s';
SET statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS fixture_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL,
  payload text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- squawk-ignore ban-concurrent-index-creation-in-transaction
CREATE INDEX CONCURRENTLY IF NOT EXISTS fixture_events_kind_idx ON fixture_events (kind);
