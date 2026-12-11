CREATE TABLE game_schema (
    version integer PRIMARY KEY CHECK (version = 4)
);
INSERT INTO game_schema VALUES (4);

CREATE TABLE game_role (
    account_id text NOT NULL CHECK (length(account_id) BETWEEN 1 AND 64),
    role_id uuid NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    timezone text NOT NULL,
    player_timezone text NOT NULL DEFAULT 'UTC',
    profile jsonb NOT NULL,
    archived_at timestamptz,
    grant_revision integer NOT NULL DEFAULT 1,
    background_enabled boolean NOT NULL DEFAULT false,
    facts_epoch bigint NOT NULL DEFAULT 0,
    next_life_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, role_id)
);
CREATE INDEX game_role_background_due ON game_role (next_life_at,role_id,account_id)
    WHERE background_enabled AND archived_at IS NULL;

CREATE TABLE game_job (
    job_id uuid PRIMARY KEY,
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('chat', 'schedule', 'life', 'memory', 'diary', 'contact', 'push')),
    request_id uuid NOT NULL,
    turn_request_id uuid,
    payload jsonb NOT NULL,
    payload_hash bytea NOT NULL CHECK (octet_length(payload_hash) = 32),
    grant_revision integer NOT NULL,
    model_payload jsonb,
    model_dispatched_at timestamptz,
    reconcile_until timestamptz,
    state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'leased', 'succeeded', 'failed', 'uncertain')),
    run_after timestamptz NOT NULL DEFAULT now(),
    lease_id uuid,
    lease_until timestamptz,
    last_claimed_at timestamptz,
    lease_count integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz,
    result jsonb,
    FOREIGN KEY (account_id, role_id) REFERENCES game_role ON DELETE CASCADE,
    UNIQUE (account_id, role_id, kind, request_id),
    CHECK ((state = 'leased') = (lease_id IS NOT NULL AND lease_until IS NOT NULL)),
    CHECK ((kind = 'chat') = (turn_request_id IS NOT NULL))
);

CREATE INDEX game_job_due ON game_job (kind, run_after, job_id) WHERE state = 'queued';
CREATE INDEX game_job_lease_owner ON game_job (lease_id) WHERE state = 'leased';
CREATE INDEX game_job_expired ON game_job (kind, lease_until, job_id) WHERE state = 'leased';
CREATE INDEX game_job_reconcile ON game_job (kind, run_after, job_id)
    WHERE state = 'uncertain' AND reconcile_until IS NOT NULL;
CREATE INDEX game_job_chat_turn ON game_job (account_id, role_id, turn_request_id, created_at DESC, job_id DESC)
    WHERE kind = 'chat';
CREATE INDEX game_job_pending_turn ON game_job (account_id,role_id,created_at,job_id)
    WHERE kind='chat' AND state IN ('queued','leased') AND reconcile_until IS NULL;
CREATE INDEX game_job_terminal_push ON game_job (finished_at,job_id)
    WHERE kind='push' AND state IN ('succeeded','failed') AND reconcile_until IS NULL;

CREATE FUNCTION compact_game_job_input(payload jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
    SELECT jsonb_strip_nulls(jsonb_build_object(
        'local_day',payload->'local_day','month',payload->'month','review',payload->'review',
        'fact_id',payload->'fact_id','revision',payload->'revision','cursor',payload->'cursor',
        'attachment_id',payload->'attachment_id','review_attachment_id',payload->'review_attachment_id'
    ))
$$;

CREATE VIEW game_chat_attempt AS
SELECT job_id, account_id, role_id, request_id, turn_request_id, created_at,
       CASE WHEN state IN ('uncertain','leased') AND reconcile_until > now()
                 THEN 'checking_receipt' ELSE state END AS state,
       result,
       state IN ('failed','uncertain') AND coalesce(reconcile_until <= now(),true) AS can_regenerate
FROM game_job WHERE kind='chat';

CREATE TABLE game_message (
    cursor bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    request_id uuid NOT NULL,
    speaker text NOT NULL CHECK (speaker IN ('player', 'role')),
    origin text NOT NULL DEFAULT 'chat' CHECK (origin IN ('chat', 'contact')),
    segments jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (account_id, role_id) REFERENCES game_role ON DELETE CASCADE,
    UNIQUE (account_id, role_id, request_id, speaker)
);
CREATE INDEX game_message_timeline ON game_message (account_id, role_id, cursor);
CREATE INDEX game_message_contact_day ON game_message (account_id,role_id,created_at)
    WHERE origin='contact';

CREATE TABLE game_plan (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    local_day date NOT NULL,
    blocks jsonb NOT NULL,
    PRIMARY KEY (account_id, role_id, local_day),
    FOREIGN KEY (account_id, role_id) REFERENCES game_role ON DELETE CASCADE
);

CREATE TABLE game_fact (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    fact_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('chat', 'life', 'seed')),
    local_day date NOT NULL,
    life_slot_start time,
    body jsonb NOT NULL,
    revision integer NOT NULL DEFAULT 1,
    forgotten boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, role_id, fact_id),
    FOREIGN KEY (account_id, role_id) REFERENCES game_role ON DELETE CASCADE
);
CREATE UNIQUE INDEX game_fact_life_slot ON game_fact (account_id,role_id,local_day,life_slot_start)
    WHERE life_slot_start IS NOT NULL;
CREATE INDEX game_fact_timeline ON game_fact (account_id,role_id,local_day DESC,created_at DESC,fact_id DESC)
    WHERE NOT forgotten;
CREATE INDEX game_fact_day ON game_fact (account_id, role_id, local_day);

CREATE TABLE game_memory (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    fact_id uuid NOT NULL,
    source_revision integer NOT NULL,
    summary text NOT NULL,
    relationship text,
    PRIMARY KEY (account_id, role_id, fact_id),
    FOREIGN KEY (account_id, role_id, fact_id) REFERENCES game_fact ON DELETE CASCADE
);

CREATE TABLE game_diary (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    local_day date NOT NULL,
    body text NOT NULL,
    source_versions jsonb NOT NULL,
    PRIMARY KEY (account_id, role_id, local_day),
    FOREIGN KEY (account_id, role_id) REFERENCES game_role ON DELETE CASCADE
);
