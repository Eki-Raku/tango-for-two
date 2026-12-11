ALTER TABLE game_job ADD COLUMN IF NOT EXISTS device_chat_session text;

ALTER TABLE game_role
    ADD COLUMN IF NOT EXISTS native_shared boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS creation_fingerprint bytea,
    ADD COLUMN IF NOT EXISTS profile_revision integer NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS media_revision integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS avatar_asset_id uuid,
    ADD COLUMN IF NOT EXISTS follows_player_timezone boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS player_timezone_checked_at timestamptz,
    ADD COLUMN IF NOT EXISTS player_timezone_revision bigint NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS game_role_active_follower_timezone_due
    ON game_role (player_timezone_checked_at NULLS FIRST, account_id, role_id)
    WHERE native_shared AND follows_player_timezone AND background_enabled AND archived_at IS NULL;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid='game_fact'::regclass AND conname='game_fact_kind_check'
          AND position('seed' in pg_get_constraintdef(oid))=0
    ) THEN
        ALTER TABLE game_fact DROP CONSTRAINT game_fact_kind_check;
        ALTER TABLE game_fact ADD CONSTRAINT game_fact_kind_check CHECK (kind IN ('chat','life','seed'));
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS game_account_position (
    account_id text PRIMARY KEY,
    position bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS game_role_reference (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    digest text NOT NULL,
    jpeg bytea NOT NULL CHECK (octet_length(jpeg) BETWEEN 5 AND 589824),
    position bigint GENERATED ALWAYS AS IDENTITY,
    PRIMARY KEY (account_id, role_id, digest),
    FOREIGN KEY (account_id, role_id) REFERENCES game_role ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS game_shared_avatar (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    request_id uuid NOT NULL,
    media_revision integer NOT NULL,
    profile_revision integer NOT NULL,
    grant_revision integer NOT NULL,
    prompt text NOT NULL,
    state text NOT NULL CHECK (state IN ('pending','running','saving','succeeded','failed','uncertain','cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, role_id, request_id),
    FOREIGN KEY (account_id, role_id) REFERENCES game_role ON DELETE CASCADE
);

ALTER TABLE game_shared_avatar DROP CONSTRAINT IF EXISTS game_shared_avatar_account_id_role_id_media_revision_key;
ALTER TABLE game_shared_avatar ADD COLUMN IF NOT EXISTS detail text;
ALTER TABLE game_shared_avatar ADD COLUMN IF NOT EXISTS finished_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS game_shared_avatar_request_per_account
ON game_shared_avatar(account_id,request_id);
CREATE UNIQUE INDEX IF NOT EXISTS game_shared_avatar_one_in_progress
ON game_shared_avatar (account_id, role_id)
WHERE state IN ('pending','running','saving','uncertain');

CREATE TABLE IF NOT EXISTS game_account_change (
    account_id text NOT NULL REFERENCES game_account_position,
    position bigint NOT NULL,
    role_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('role', 'message')),
    message_cursor bigint,
    PRIMARY KEY (account_id, position),
    CHECK ((kind = 'message') = (message_cursor IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS game_timeline_version (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    version bigint NOT NULL DEFAULT 1,
    PRIMARY KEY (account_id, role_id),
    FOREIGN KEY (account_id, role_id) REFERENCES game_role ON DELETE CASCADE
);

ALTER TABLE game_role
    ADD COLUMN IF NOT EXISTS allow_intimate_relationship boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS boundary_version integer NOT NULL DEFAULT 1 CHECK (boundary_version > 0),
    ADD COLUMN IF NOT EXISTS sharing_enabled boolean,
    ADD COLUMN IF NOT EXISTS capability_revision bigint NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS interest_revision bigint NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS sharing_revision bigint NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS context_revision bigint NOT NULL DEFAULT 1;

CREATE OR REPLACE FUNCTION preserve_game_intimacy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.allow_intimate_relationship AND NOT NEW.allow_intimate_relationship THEN
        RAISE EXCEPTION 'intimacy authorization cannot be revoked' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS t2_game_intimacy_irreversible ON game_role;
CREATE TRIGGER t2_game_intimacy_irreversible BEFORE UPDATE OF allow_intimate_relationship
ON game_role FOR EACH ROW EXECUTE FUNCTION preserve_game_intimacy();

ALTER TABLE game_message
    ADD COLUMN IF NOT EXISTS reply_cursor bigint,
    ADD COLUMN IF NOT EXISTS reply_part smallint,
    ADD COLUMN IF NOT EXISTS reply_on_part smallint,
    ADD COLUMN IF NOT EXISTS reply_snapshot jsonb;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                   WHERE conrelid='game_message'::regclass AND conname='game_message_reply_complete') THEN
        ALTER TABLE game_message ADD CONSTRAINT game_message_reply_complete CHECK (
            num_nonnulls(reply_cursor, reply_part, reply_on_part, reply_snapshot) = 0 OR
            (num_nonnulls(reply_cursor, reply_part, reply_on_part, reply_snapshot) = 4
             AND reply_cursor > 0 AND reply_part >= 0 AND reply_on_part >= 0
             AND jsonb_typeof(reply_snapshot) = 'object'));
    END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS game_message_owner_role_cursor ON game_message(account_id,role_id,cursor);
CREATE TABLE IF NOT EXISTS game_message_attachment (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    asset_id uuid NOT NULL,
    message_cursor bigint NOT NULL,
    PRIMARY KEY (account_id, role_id, asset_id),
    FOREIGN KEY (account_id, role_id, message_cursor) REFERENCES game_message(account_id,role_id,cursor) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS game_message_attachment_cursor ON game_message_attachment(message_cursor);

CREATE TABLE IF NOT EXISTS game_sticker (
    account_id text NOT NULL,
    sticker_id uuid NOT NULL,
    role_id uuid,
    asset_id uuid NOT NULL,
    label text NOT NULL,
    mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/gif','image/webp')),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
    display_order integer NOT NULL CHECK (display_order >= 0),
    source_type text,
    emotion_key text,
    intent_key text,
    intensity double precision CHECK (intensity BETWEEN 0 AND 1),
    created_at timestamptz NOT NULL DEFAULT now(),
    usage_notes text,
    PRIMARY KEY (account_id, sticker_id),
    FOREIGN KEY (account_id, role_id) REFERENCES game_role ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS game_sticker_account_digest
    ON game_sticker(account_id, sha256) WHERE role_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS game_sticker_role_digest
    ON game_sticker(account_id, role_id, sha256) WHERE role_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS game_sticker_revision (
    account_id text NOT NULL,
    scope text NOT NULL,
    revision bigint NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, scope)
);

CREATE TABLE IF NOT EXISTS game_sticker_release (
    account_id text NOT NULL,
    scope text NOT NULL,
    asset_id uuid NOT NULL,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id,scope,asset_id)
);
CREATE INDEX IF NOT EXISTS game_sticker_release_due ON game_sticker_release(next_attempt_at);

CREATE TABLE IF NOT EXISTS game_recall_outcome (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    job_id uuid NOT NULL,
    turn_cursor bigint NOT NULL,
    facts_epoch bigint NOT NULL,
    state text NOT NULL CHECK (state IN ('ready','no_material','budget_paused','model_failed')),
    at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, role_id),
    FOREIGN KEY (account_id, role_id) REFERENCES game_role ON DELETE CASCADE
);

CREATE OR REPLACE VIEW game_shared_role AS
SELECT role.account_id, role.role_id, role.created_at,
       jsonb_build_object('role_id',role.role_id,'name',role.name,'timezone',role.timezone,'profile',role.profile,
           'archived_at',role.archived_at,'profile_revision',role.profile_revision,
           'grant_revision',role.grant_revision,'media_revision',role.media_revision,
           'avatar_asset_id',role.avatar_asset_id,'background_enabled',role.background_enabled,
           'role_timezone',CASE WHEN role.follows_player_timezone THEN NULL ELSE role.timezone END,
           'allow_intimate_relationship',role.allow_intimate_relationship,'boundary_version',role.boundary_version,
           'capability_revision',role.capability_revision,'timeline_version',coalesce(marker.version,0)) AS data
FROM game_role role LEFT JOIN game_timeline_version marker USING (account_id,role_id)
WHERE role.native_shared;

CREATE OR REPLACE FUNCTION append_game_account_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    next_position bigint;
    message_position bigint;
    change_kind text;
BEGIN
    IF TG_TABLE_NAME = 'game_role' THEN
        IF NOT NEW.native_shared THEN RETURN NULL; END IF;
        IF TG_OP = 'UPDATE' AND
           (OLD.profile_revision, OLD.grant_revision, OLD.media_revision, OLD.timezone, OLD.capability_revision)
               IS NOT DISTINCT FROM
           (NEW.profile_revision, NEW.grant_revision, NEW.media_revision, NEW.timezone, NEW.capability_revision)
        THEN
            RETURN NULL;
        END IF;
        change_kind := 'role';
    ELSIF TG_TABLE_NAME = 'game_timeline_version' THEN
        IF NOT EXISTS (SELECT 1 FROM game_role WHERE account_id=NEW.account_id AND role_id=NEW.role_id
                       AND native_shared AND background_enabled AND archived_at IS NULL) THEN RETURN NULL; END IF;
        change_kind := 'role';
    ELSIF TG_TABLE_NAME = 'game_fact' THEN
        -- Active roles already publish through the timeline marker. Paused roles still publish player revisions.
        IF NOT EXISTS (SELECT 1 FROM game_role WHERE account_id=NEW.account_id AND role_id=NEW.role_id
                       AND native_shared AND NOT background_enabled AND archived_at IS NULL) THEN RETURN NULL; END IF;
        change_kind := 'role';
    ELSE
        IF NOT EXISTS (SELECT 1 FROM game_role WHERE account_id=NEW.account_id AND role_id=NEW.role_id
                       AND native_shared) THEN RETURN NULL; END IF;
        change_kind := 'message';
        IF TG_TABLE_NAME = 'game_job' THEN
            SELECT cursor INTO message_position FROM game_message
            WHERE account_id=NEW.account_id AND role_id=NEW.role_id
              AND request_id=NEW.turn_request_id AND speaker='player';
            IF message_position IS NULL THEN RETURN NULL; END IF;
        ELSE
            message_position := NEW.cursor;
        END IF;
    END IF;

    -- This row lock assigns positions in commit order, including writes to different roles.
    INSERT INTO game_account_position (account_id, position) VALUES (NEW.account_id, 1)
    ON CONFLICT (account_id) DO UPDATE SET position = game_account_position.position + 1
    RETURNING position INTO next_position;
    INSERT INTO game_account_change (account_id, position, role_id, kind, message_cursor)
    VALUES (NEW.account_id, next_position, NEW.role_id, change_kind, message_position);
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS t2_game_account_role_change ON game_role;
CREATE TRIGGER t2_game_account_role_change
AFTER INSERT OR UPDATE ON game_role
FOR EACH ROW EXECUTE FUNCTION append_game_account_change();

DROP TRIGGER IF EXISTS t2_game_account_message_change ON game_message;
CREATE TRIGGER t2_game_account_message_change AFTER INSERT ON game_message
FOR EACH ROW EXECUTE FUNCTION append_game_account_change();

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='game_job'::regclass AND tgname='t2_game_account_reply_retry') THEN
        CREATE TRIGGER t2_game_account_reply_retry AFTER INSERT ON game_job
        FOR EACH ROW WHEN (NEW.kind='chat' AND NEW.request_id<>NEW.turn_request_id)
        EXECUTE FUNCTION append_game_account_change();
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='game_job'::regclass AND tgname='t2_game_account_reply_state') THEN
        CREATE TRIGGER t2_game_account_reply_state AFTER UPDATE OF state, reconcile_until ON game_job
        FOR EACH ROW WHEN (NEW.kind='chat' AND
            (NEW.state IN ('failed','uncertain') OR NEW.state='succeeded' AND
                (OLD.reconcile_until IS NOT NULL OR NEW.request_id<>NEW.turn_request_id)) AND
            (OLD.state IS DISTINCT FROM NEW.state OR OLD.reconcile_until IS DISTINCT FROM NEW.reconcile_until))
        EXECUTE FUNCTION append_game_account_change();
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='game_timeline_version'::regclass AND tgname='t2_game_account_timeline_change') THEN
        CREATE TRIGGER t2_game_account_timeline_change AFTER INSERT OR UPDATE ON game_timeline_version
        FOR EACH ROW EXECUTE FUNCTION append_game_account_change();
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION signal_game_role_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    owner text := coalesce(NEW.account_id, OLD.account_id);
    role uuid := coalesce(NEW.role_id, OLD.role_id);
BEGIN
    IF TG_TABLE_NAME <> 'game_message' THEN
        INSERT INTO game_timeline_version (account_id, role_id)
        SELECT account_id, role_id FROM game_role WHERE account_id = owner AND role_id = role
        ON CONFLICT (account_id, role_id) DO UPDATE
        SET version = game_timeline_version.version + 1;
    END IF;
    PERFORM pg_notify('t2_game_change', json_build_object('account_id', owner, 'role_id', role)::text);
    RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS t2_game_role_timezone_change ON game_role;
CREATE TRIGGER t2_game_role_timezone_change AFTER UPDATE OF timezone ON game_role
FOR EACH ROW WHEN (OLD.timezone IS DISTINCT FROM NEW.timezone)
EXECUTE FUNCTION signal_game_role_change();

DROP TRIGGER IF EXISTS t2_game_message_change ON game_message;
CREATE TRIGGER t2_game_message_change AFTER INSERT ON game_message
FOR EACH ROW EXECUTE FUNCTION signal_game_role_change();

DROP TRIGGER IF EXISTS t2_game_fact_change ON game_fact;
CREATE TRIGGER t2_game_fact_change AFTER INSERT OR UPDATE OR DELETE ON game_fact
FOR EACH ROW EXECUTE FUNCTION signal_game_role_change();

DROP TRIGGER IF EXISTS t2_game_fact_revision_change ON game_fact;
CREATE TRIGGER t2_game_fact_revision_change AFTER UPDATE OF revision ON game_fact
FOR EACH ROW WHEN (OLD.revision IS DISTINCT FROM NEW.revision)
EXECUTE FUNCTION append_game_account_change();

DROP TRIGGER IF EXISTS t2_game_memory_change ON game_memory;
CREATE TRIGGER t2_game_memory_change AFTER INSERT OR UPDATE OR DELETE ON game_memory
FOR EACH ROW EXECUTE FUNCTION signal_game_role_change();

DROP TRIGGER IF EXISTS t2_game_diary_change ON game_diary;
CREATE TRIGGER t2_game_diary_change AFTER INSERT OR UPDATE OR DELETE ON game_diary
FOR EACH ROW EXECUTE FUNCTION signal_game_role_change();

CREATE TABLE IF NOT EXISTS game_device_task (
    account_id text NOT NULL,
    device_scope uuid NOT NULL,
    source_key text NOT NULL,
    kind text NOT NULL,
    metadata jsonb NOT NULL,
    PRIMARY KEY (account_id, device_scope, source_key)
);

CREATE TABLE IF NOT EXISTS game_role_delete_confirmation (
    account_id text NOT NULL,
    session_id text NOT NULL,
    role_id uuid NOT NULL,
    confirmation uuid NOT NULL,
    opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (account_id, session_id),
    FOREIGN KEY (account_id,role_id) REFERENCES game_role ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS game_deleted_role (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    confirmation uuid NOT NULL,
    deleted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    next_cleanup_at timestamptz DEFAULT clock_timestamp(),
    avatar_requests uuid[] NOT NULL DEFAULT '{}',
    model_requests uuid[] NOT NULL DEFAULT '{}',
    PRIMARY KEY (account_id, role_id)
);
ALTER TABLE game_deleted_role
    ADD COLUMN IF NOT EXISTS retained_sticker_asset_ids uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS released_sticker_asset_ids uuid[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS released_role_sticker_asset_ids uuid[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS game_deleted_role_cleanup_due ON game_deleted_role(next_cleanup_at)
    WHERE next_cleanup_at IS NOT NULL;

CREATE OR REPLACE FUNCTION append_game_role_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE next_position bigint;
BEGIN
    INSERT INTO game_account_position (account_id,position) VALUES (NEW.account_id,1)
    ON CONFLICT (account_id) DO UPDATE SET position=game_account_position.position+1
    RETURNING position INTO next_position;
    INSERT INTO game_account_change(account_id,position,role_id,kind)
    VALUES(NEW.account_id,next_position,NEW.role_id,'role');
    PERFORM pg_notify('t2_game_change', json_build_object('account_id',NEW.account_id,'role_id',NEW.role_id)::text);
    RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS t2_game_role_deletion ON game_deleted_role;
CREATE TRIGGER t2_game_role_deletion AFTER INSERT ON game_deleted_role
FOR EACH ROW EXECUTE FUNCTION append_game_role_deletion();

CREATE OR REPLACE FUNCTION prevent_deleted_game_role_registration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM game_deleted_role WHERE account_id=NEW.account_id AND role_id=NEW.role_id) THEN
        RETURN NULL;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS t2_prevent_deleted_role_registration ON game_role;
CREATE TRIGGER t2_prevent_deleted_role_registration BEFORE INSERT ON game_role
FOR EACH ROW EXECUTE FUNCTION prevent_deleted_game_role_registration();

CREATE TABLE IF NOT EXISTS game_cognition_observation (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    fact_id uuid NOT NULL,
    source_revision integer NOT NULL,
    item_id uuid NOT NULL,
    section text NOT NULL,
    item_key text NOT NULL,
    summary text NOT NULL,
    private boolean NOT NULL,
    PRIMARY KEY (account_id,role_id,item_id),
    FOREIGN KEY (account_id,role_id,fact_id) REFERENCES game_fact ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS game_cognition_scope ON game_cognition_observation(account_id,role_id,item_key);

CREATE TABLE IF NOT EXISTS game_cognition_action (
    revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    action_id uuid NOT NULL UNIQUE,
    kind text NOT NULL CHECK (kind IN ('correct','forget','confirm_hypothesis','undo')),
    section text NOT NULL,
    item_key text NOT NULL,
    summary text,
    reverts uuid UNIQUE,
    observed_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (account_id,role_id) REFERENCES game_role ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS game_cognition_action_scope ON game_cognition_action(account_id,role_id,revision DESC);

CREATE TABLE IF NOT EXISTS game_role_developer (
    account_id text NOT NULL,
    role_id uuid NOT NULL,
    revision bigint NOT NULL DEFAULT 1,
    base_values jsonb,
    event_deltas jsonb,
    relation_override jsonb,
    PRIMARY KEY (account_id,role_id),
    FOREIGN KEY (account_id,role_id) REFERENCES game_role ON DELETE CASCADE
);


CREATE TABLE IF NOT EXISTS game_role_card_import (
    account_id text NOT NULL,
    operation_id uuid NOT NULL,
    input_hash bytea NOT NULL,
    result jsonb NOT NULL,
    PRIMARY KEY (account_id, operation_id)
);

-- Keep these key expressions and collations aligned with account_activity::list.
CREATE INDEX IF NOT EXISTS game_device_task_activity_key
    ON game_device_task (account_id, (('device:'||device_scope::text||':'||source_key) COLLATE "C"));
CREATE INDEX IF NOT EXISTS game_shared_avatar_activity_key
    ON game_shared_avatar (account_id, (('avatar:'||request_id::text) COLLATE "C"));
CREATE INDEX IF NOT EXISTS game_job_activity_key
    ON game_job (account_id, (('game:'||job_id::text) COLLATE "C")) WHERE kind <> 'push';
