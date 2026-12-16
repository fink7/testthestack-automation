-- Applied on every start; every statement must be safe to repeat.
CREATE TABLE IF NOT EXISTS runs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tool        text NOT NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  outcome     text CHECK (outcome IN ('ok', 'needs_review', 'failed')),
  detail      text
);

-- One row per distinct pricing text. The same text seen again only moves last_seen_at.
CREATE TABLE IF NOT EXISTS snapshots (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tool          text NOT NULL,
  content_hash  text NOT NULL,
  content       text NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tool, content_hash)
);

-- Verified readings. The same text read with the same prompt, model and watch list is never sent to Claude twice.
CREATE TABLE IF NOT EXISTS extractions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  snapshot_id bigint NOT NULL REFERENCES snapshots (id),
  config_hash text NOT NULL,
  readings    jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (snapshot_id, config_hash)
);

-- The prices a person compared with the live page and accepted.
CREATE TABLE IF NOT EXISTS approved_prices (
  tool        text NOT NULL,
  key         text NOT NULL,
  reading     jsonb NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tool, key)
);

CREATE TABLE IF NOT EXISTS changes (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tool          text NOT NULL,
  key           text NOT NULL,
  old_value     text NOT NULL,
  new_value     text NOT NULL,
  state         text NOT NULL CHECK (state IN ('seen_once', 'confirmed', 'needs_review', 'dismissed', 'approved')),
  reason        text,
  first_seen_on date NOT NULL,
  last_seen_on  date NOT NULL
);
-- At most one open change per price, so repeated runs cannot pile up duplicates.
CREATE UNIQUE INDEX IF NOT EXISTS one_open_change ON changes (tool, key)
  WHERE state IN ('seen_once', 'confirmed', 'needs_review');

CREATE TABLE IF NOT EXISTS llm_calls (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id        bigint REFERENCES runs (id),
  purpose       text NOT NULL,
  model         text NOT NULL,
  input_tokens  integer NOT NULL,
  output_tokens integer NOT NULL,
  cost_usd      numeric(10, 6) NOT NULL,
  duration_ms   integer NOT NULL,
  stop_reason   text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Phase 4: a confirmed change gets a pull request; a person approves or rejects it.
ALTER TABLE changes DROP CONSTRAINT IF EXISTS changes_state_check;
ALTER TABLE changes ADD CONSTRAINT changes_state_check
  CHECK (state IN ('seen_once', 'confirmed', 'needs_review', 'dismissed', 'pr_open', 'approved', 'rejected'));
ALTER TABLE changes ADD COLUMN IF NOT EXISTS proposal_id bigint;
DROP INDEX IF EXISTS one_open_change;
CREATE UNIQUE INDEX IF NOT EXISTS one_open_change ON changes (tool, key)
  WHERE state IN ('seen_once', 'confirmed', 'needs_review', 'pr_open');

-- One pull request per tool at a time. head_sha is the exact version the person is shown and may approve.
CREATE TABLE IF NOT EXISTS proposals (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tool          text NOT NULL,
  branch        text NOT NULL UNIQUE,
  pr_number     integer,
  pr_url        text,
  head_sha      text,
  state         text NOT NULL CHECK (state IN ('creating', 'open', 'merged', 'rejected', 'failed')),
  edits         jsonb NOT NULL DEFAULT '[]',
  manual        jsonb NOT NULL DEFAULT '[]',
  reject_reason text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_proposal ON proposals (tool) WHERE state IN ('creating', 'open');

-- Phase 7: one weekly report per day. A second run the same day returns the stored one instead of paying again.
CREATE TABLE IF NOT EXISTS reports (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_date date NOT NULL UNIQUE,
  markdown    text NOT NULL,
  verified    boolean NOT NULL,
  unsupported jsonb NOT NULL DEFAULT '[]',
  tool_calls  jsonb NOT NULL DEFAULT '[]',
  steps       integer NOT NULL,
  cost_usd    numeric(10, 6) NOT NULL,
  saved_url   text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
