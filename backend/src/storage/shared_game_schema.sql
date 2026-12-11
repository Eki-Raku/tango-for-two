CREATE TABLE IF NOT EXISTS shared_game_state (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    position INTEGER NOT NULL CHECK (position >= 0)
);

CREATE TABLE IF NOT EXISTS shared_role_cache (
    owner_user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    snapshot TEXT NOT NULL,
    PRIMARY KEY (owner_user_id, role_id),
    FOREIGN KEY (owner_user_id, role_id) REFERENCES role_character (owner_user_id, role_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS shared_message_cache (
    owner_user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    message_cursor INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    part INTEGER NOT NULL,
    history_id INTEGER NOT NULL REFERENCES chat_history ON DELETE CASCADE,
    PRIMARY KEY (owner_user_id, role_id, message_cursor, part),
    FOREIGN KEY (owner_user_id, role_id) REFERENCES shared_role_cache (owner_user_id, role_id) ON DELETE CASCADE
);
DROP INDEX IF EXISTS shared_message_history;
CREATE INDEX IF NOT EXISTS shared_message_history_lookup ON shared_message_cache(history_id);

CREATE TABLE IF NOT EXISTS shared_chat_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    client_operation_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    history_id INTEGER REFERENCES chat_history ON DELETE CASCADE,
    job_id TEXT,
    body TEXT NOT NULL,
    payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json)),
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected','reconcile')),
    error_code TEXT,
    UNIQUE (owner_user_id, request_id),
    FOREIGN KEY (owner_user_id, role_id) REFERENCES shared_role_cache (owner_user_id, role_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS shared_outbox_history ON shared_chat_outbox(owner_user_id,history_id);

CREATE TABLE IF NOT EXISTS shared_personal_reply (
    owner_user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    operation TEXT NOT NULL,
    auth_session TEXT NOT NULL,
    retry_of TEXT,
    job_id TEXT,
    result TEXT,
    closed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_user_id, operation),
    FOREIGN KEY (owner_user_id, role_id) REFERENCES shared_role_cache (owner_user_id, role_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS shared_chat_retry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    history_id INTEGER NOT NULL UNIQUE REFERENCES chat_history ON DELETE CASCADE,
    job_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shared_content_cache (
    owner_user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    resource TEXT NOT NULL,
    revision INTEGER NOT NULL,
    snapshot TEXT NOT NULL,
    PRIMARY KEY(owner_user_id,role_id,resource),
    FOREIGN KEY (owner_user_id,role_id) REFERENCES shared_role_cache(owner_user_id,role_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS shared_content_reference (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('memory','diary')),
    remote_key TEXT NOT NULL,
    revision INTEGER NOT NULL,
    UNIQUE(owner_user_id,role_id,kind,remote_key),
    FOREIGN KEY (owner_user_id,role_id) REFERENCES shared_role_cache(owner_user_id,role_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS local_diary_attempt_lease (
    user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    lineage_id TEXT NOT NULL,
    local_date TEXT NOT NULL,
    active_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, role_id, lineage_id, local_date),
    FOREIGN KEY (user_id, role_id, lineage_id, local_date) REFERENCES local_diary_attempt (user_id, role_id, lineage_id, local_date) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS event_pool_claim_token (
    event_id INTEGER PRIMARY KEY REFERENCES event_pool_event(id) ON DELETE CASCADE,
    claim_token TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS event_pool_claim_token_cleanup
AFTER UPDATE OF status ON event_pool_event
WHEN OLD.status = 'claimed' AND NEW.status <> 'claimed'
BEGIN
    DELETE FROM event_pool_claim_token WHERE event_id = OLD.id;
END;

CREATE TABLE IF NOT EXISTS local_gateway_request_meta (
    request_id TEXT PRIMARY KEY REFERENCES local_gateway_request(request_id) ON DELETE CASCADE,
    dispatch_started_at REAL,
    budget_paused INTEGER NOT NULL DEFAULT 0 CHECK (budget_paused IN (0, 1))
);

CREATE TABLE IF NOT EXISTS local_gateway_failure_detail (
    request_id TEXT PRIMARY KEY REFERENCES local_gateway_request(request_id) ON DELETE CASCADE,
    detail_json TEXT NOT NULL CHECK (json_valid(detail_json))
);

CREATE TABLE IF NOT EXISTS local_recall_gateway_batch (
    operation_key TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    request_id TEXT NOT NULL UNIQUE REFERENCES local_gateway_request(request_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS shared_task_sync (
    slot INTEGER PRIMARY KEY CHECK(slot=1),
    device_scope TEXT NOT NULL,
    published_hash TEXT
);

CREATE TABLE IF NOT EXISTS shared_task_cache (
    id INTEGER PRIMARY KEY,
    owner_user_id TEXT NOT NULL,
    task_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    state TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    item TEXT NOT NULL CHECK(json_valid(item)),
    UNIQUE(owner_user_id,task_key)
);
CREATE INDEX IF NOT EXISTS shared_task_cache_owner ON shared_task_cache(owner_user_id,kind,created_ms);

CREATE TABLE IF NOT EXISTS shared_local_media_cleanup (
    storage_key TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS shared_deleted_role (
    role_id TEXT PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS shared_sticker_id (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    remote_sticker_id TEXT NOT NULL,
    media_key TEXT,
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
    UNIQUE(owner_user_id,scope,remote_sticker_id)
);

CREATE TABLE IF NOT EXISTS shared_private_media (
    owner_user_id TEXT NOT NULL,
    media_key TEXT NOT NULL,
    role_id INTEGER,
    locator TEXT NOT NULL,
    storage_key TEXT,
    PRIMARY KEY(owner_user_id,media_key),
    FOREIGN KEY (owner_user_id,role_id) REFERENCES shared_role_cache(owner_user_id,role_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS shared_rich_history_backfill (
    owner_user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    cursor INTEGER NOT NULL,
    PRIMARY KEY(owner_user_id,role_id),
    FOREIGN KEY (owner_user_id,role_id) REFERENCES shared_role_cache(owner_user_id,role_id) ON DELETE CASCADE
);


CREATE TABLE IF NOT EXISTS shared_sticker_adoption (
    owner_user_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    local_sticker_id INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    remote_sticker_id TEXT NOT NULL,
    PRIMARY KEY (owner_user_id,scope,local_sticker_id)
);

CREATE TABLE IF NOT EXISTS shared_sticker_inventory (
    owner_user_id TEXT NOT NULL,
    scope TEXT NOT NULL,
    role_id INTEGER,
    revision INTEGER NOT NULL,
    checked_at INTEGER NOT NULL,
    PRIMARY KEY (owner_user_id,scope),
    FOREIGN KEY (owner_user_id,role_id) REFERENCES shared_role_cache(owner_user_id,role_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS ix_proactive_history_source ON proactive_event(history_id,user_id,character_id)
    WHERE history_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_event_pool_proactive_source ON event_pool_event(proactive_event_id,user_id,role_id,timeline_id,lineage_id)
    WHERE proactive_event_id IS NOT NULL AND invalidated_at IS NULL;
