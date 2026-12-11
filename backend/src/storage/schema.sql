-- Current schema for a new local account database.

CREATE TABLE "user" (
    "user_id" TEXT NOT NULL,
    "access_role_id" INTEGER NOT NULL DEFAULT 3,
    "email" TEXT,
    "phone" TEXT,
    "password_hash" TEXT,
    "user_name" TEXT,
    "gender" TEXT,
    "role" TEXT NOT NULL,
    "account_status" TEXT NOT NULL,
    "theme" TEXT NOT NULL,
    "theme_accent" TEXT NOT NULL,
    "role_id" INTEGER,
    "backend_path" TEXT,
    "avatar_url" TEXT,
    "chat_background_url" TEXT,
    "timezone_name" TEXT,
    "display_timezone_name" TEXT,
    "is_verified" INTEGER NOT NULL,
    "is_active" INTEGER NOT NULL,
    "last_login_at" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id"),
    UNIQUE ("phone"),
    UNIQUE ("email")
);

CREATE TABLE "role_character" (
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "card_id" TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    "role_name" TEXT NOT NULL,
    "profile_revision" INTEGER NOT NULL DEFAULT 1 CHECK (profile_revision > 0),
    "archived_at" TEXT,
    "origin_type" TEXT NOT NULL DEFAULT 'manual',
    "template_key" TEXT,
    "template_version" INTEGER,
    "base_valence" REAL NOT NULL,
    "base_arousal" REAL NOT NULL,
    "base_control" REAL NOT NULL,
    "base_trust" REAL NOT NULL,
    "base_distance" REAL NOT NULL,
    "base_boundary" REAL NOT NULL,
    "valence" REAL NOT NULL,
    "arousal" REAL NOT NULL,
    "control" REAL NOT NULL,
    "trust" REAL NOT NULL,
    "distance" REAL NOT NULL,
    "boundary" REAL NOT NULL,
    "last_update_timestamp" REAL,
    "tags" TEXT,
    "age_classification" TEXT NOT NULL DEFAULT 'unknown',
    "age_value" INTEGER,
    "age_text" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("owner_user_id", "card_id"),
    UNIQUE ("owner_user_id", "role_id")
);

CREATE INDEX "ix_role_character_owner_origin_template" ON "role_character" ("owner_user_id", "origin_type", "template_key", "template_version");

CREATE TABLE "role_config" (
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "companion_name" TEXT,
    "role_name_en" TEXT,
    "portrait_url" TEXT,
    "avatar_url" TEXT,
    "media_revision" INTEGER NOT NULL DEFAULT 0,
    "narrative_stage" TEXT,
    "source_work" TEXT,
    "visual_reference_urls" TEXT,
    "visual_reference_evidence" TEXT,
    "role_background" TEXT,
    "role_appearance" TEXT,
    "speech_pattern" TEXT,
    "world_setting" TEXT,
    "extra_rules" TEXT,
    "interaction_mode" TEXT,
    "background_summary" TEXT,
    "appearance_summary" TEXT,
    "speech_pattern_summary" TEXT,
    "world_setting_summary" TEXT,
    "extra_rules_summary" TEXT,
    "role_timezone_name" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("owner_user_id", "role_id"),
    FOREIGN KEY ("owner_user_id", "role_id") REFERENCES "role_character" ("owner_user_id", "role_id") ON DELETE CASCADE
);

CREATE TABLE "role_sticker" (
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "asset_url" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_url" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "content_sha256" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "display_order" INTEGER NOT NULL,
    "emotion_key" TEXT,
    "intent_key" TEXT,
    "intensity" REAL,
    "usage_notes" TEXT,
    "origin_evidence_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("owner_user_id", "role_id", "content_sha256"),
    CONSTRAINT "ck_role_sticker_intensity" CHECK (intensity IS NULL OR (intensity >= 0.0 AND intensity <= 1.0)),
    FOREIGN KEY ("owner_user_id", "role_id") REFERENCES "role_character" ("owner_user_id", "role_id") ON DELETE CASCADE
);

CREATE INDEX "ix_role_sticker_owner_role_order" ON "role_sticker" ("owner_user_id", "role_id", "display_order", "id");

CREATE TABLE "user_sticker" (
    "owner_user_id" TEXT NOT NULL,
    "asset_url" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "content_sha256" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("owner_user_id", "content_sha256"),
    FOREIGN KEY ("owner_user_id") REFERENCES "user" ("user_id") ON DELETE CASCADE
);

CREATE INDEX "ix_user_sticker_owner_id" ON "user_sticker" ("owner_user_id", "id");

CREATE TABLE "character_delta" (
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "event_type" TEXT NOT NULL,
    "delta_valence" REAL NOT NULL,
    "delta_arousal" REAL NOT NULL,
    "delta_control" REAL NOT NULL,
    "delta_trust" REAL NOT NULL,
    "delta_distance" REAL NOT NULL,
    "delta_boundary" REAL NOT NULL,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    FOREIGN KEY ("owner_user_id", "role_id") REFERENCES "role_character" ("owner_user_id", "role_id") ON DELETE CASCADE
);

CREATE INDEX "ix_character_delta_owner_role" ON "character_delta" ("owner_user_id", "role_id");

CREATE TABLE "upload_asset" (
    "asset_id" TEXT NOT NULL,
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER,
    "visibility" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "media_type" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "content_sha256" TEXT,
    "size_bytes" INTEGER,
    "content_mark" TEXT NOT NULL DEFAULT 'user_uploaded',
    "generation_provenance_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("asset_id"),
    UNIQUE ("storage_key")
);

CREATE INDEX "ix_upload_asset_visibility_asset" ON "upload_asset" ("visibility", "asset_id");

CREATE INDEX "ix_upload_asset_owner_role_purpose" ON "upload_asset" ("owner_user_id", "role_id", "purpose");

CREATE TABLE "workshop_task" (
    "task_id" TEXT NOT NULL,
    "owner_user_id" TEXT NOT NULL,
    "queue_scope" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "payload_version" INTEGER NOT NULL,
    "request_json" TEXT NOT NULL,
    "shards_json" TEXT NOT NULL,
    "shared_json" TEXT NOT NULL,
    "result_json" TEXT,
    "error_json" TEXT,
    "warnings_json" TEXT NOT NULL,
    "trace_id" TEXT,
    "started_at_ms" INTEGER NOT NULL,
    "finished_at_ms" INTEGER,
    "cancel_requested_at_ms" INTEGER,
    "skip_search_requested_at_ms" INTEGER,
    "attempt_count" INTEGER NOT NULL,
    "claim_token" TEXT,
    "claimed_at_ms" INTEGER,
    "lease_expires_at_ms" INTEGER,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("task_id")
);

CREATE INDEX "ix_workshop_task_scope_state_id" ON "workshop_task" ("queue_scope", "state", "id");

CREATE INDEX "ix_workshop_task_state_finished" ON "workshop_task" ("state", "finished_at_ms");

CREATE TABLE "avatar_generation_task" (
    "owner_user_id" TEXT NOT NULL,
    "task_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "queue_scope" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "error_code" TEXT,
    "error_message" TEXT,
    "avatar_url" TEXT,
    "generation_snapshot" TEXT,
    "result_json" TEXT,
    "attempt_count" INTEGER NOT NULL,
    "last_attempt_at" TEXT,
    "finished_at" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    FOREIGN KEY ("owner_user_id", "role_id") REFERENCES "role_character" ("owner_user_id", "role_id") ON DELETE CASCADE
);

CREATE INDEX "ix_avatar_generation_task_role_id" ON "avatar_generation_task" ("role_id");

CREATE UNIQUE INDEX "ix_avatar_generation_task_task_id" ON "avatar_generation_task" ("task_id");

CREATE INDEX "ix_avatar_generation_task_owner_role" ON "avatar_generation_task" ("owner_user_id", "role_id");

CREATE INDEX "ix_avatar_generation_task_scope_state_id" ON "avatar_generation_task" ("queue_scope", "state", "id");

CREATE TABLE "chat_history" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "chapter_id" INTEGER,
    "message" TEXT NOT NULL,
    "message_type" TEXT NOT NULL DEFAULT 'text',
    "interaction_mode" TEXT,
    "role" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "timestamp" REAL,
    "role_read_at" REAL,
    "vector_status" INTEGER NOT NULL,
    "memory_eligible" INTEGER NOT NULL,
    "sticker_type" TEXT,
    "sticker_metadata" TEXT,
    "device_memory_recall" TEXT,
    "reply_to" TEXT,
    "assistant_turn_id" TEXT,
    "proactive_event_id" INTEGER,
    "source_type" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
);

CREATE INDEX "ix_chat_history_user_role_chapter" ON "chat_history" ("user_id", "role_id", "chapter_id");

CREATE INDEX "ix_chat_history_role" ON "chat_history" ("role_id");

CREATE INDEX "ix_chat_history_user_role" ON "chat_history" ("user_id", "role_id");

CREATE INDEX "ix_chat_history_turn_scope" ON "chat_history" ("user_id", "role_id", "chapter_id", "assistant_turn_id");

CREATE INDEX "ix_chat_history_time_scope" ON "chat_history" ("user_id", "role_id", "timestamp", "id");

CREATE TABLE "chat_chapter" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "active_marker" TEXT,
    "parent_chapter_id" INTEGER,
    "forked_from_history_id" INTEGER,
    "archived_at" REAL,
    "latest_checkpoint_id" INTEGER,
    "last_activated_at" REAL,
    "frozen_at" REAL,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "role_id", "active_marker")
);

CREATE INDEX "ix_chat_chapter_user_role" ON "chat_chapter" ("user_id", "role_id");

CREATE INDEX "ix_chat_chapter_lineage" ON "chat_chapter" ("user_id", "role_id", "lineage_id");

CREATE TABLE "message" (
    "user_id" TEXT NOT NULL,
    "character_id" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "timestamp" REAL,
    "is_ooc_filtered" INTEGER NOT NULL,
    "emotion_snapshot" TEXT,
    "vector_status" INTEGER NOT NULL,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
);

CREATE INDEX "ix_message_user_character" ON "message" ("user_id", "character_id");

CREATE TABLE "conversation_read_cursor" (
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT NOT NULL,
    "chapter_id" INTEGER NOT NULL,
    "last_read_history_id" INTEGER NOT NULL,
    "last_read_at" REAL,
    "created_at" REAL NOT NULL,
    "updated_at" REAL NOT NULL,
    UNIQUE ("owner_user_id", "role_id", "lineage_id", "chapter_id")
);

CREATE INDEX "ix_conversation_read_cursor_owner_role" ON "conversation_read_cursor" ("owner_user_id", "role_id");

CREATE TABLE "role_daily_schedule" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "timeline_id" INTEGER,
    "source_checkpoint_id" INTEGER,
    "invalidated_at" REAL,
    "invalidated_reason" TEXT,
    "schedule_date" TEXT NOT NULL,
    "generation_version" INTEGER NOT NULL,
    "timezone_name" TEXT NOT NULL,
    "blocks_json" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempt_count" INTEGER NOT NULL,
    "next_retry_at" REAL,
    "failure_class" TEXT,
    "failure_reason" TEXT,
    "error_code" TEXT,
    "provider" TEXT,
    "model" TEXT,
    "prompt_version" TEXT NOT NULL,
    "claim_token" TEXT,
    "claimed_at_ms" INTEGER,
    "lease_expires_at_ms" INTEGER,
    "config_fingerprint" TEXT,
    "input_fingerprint" TEXT,
    "generated_at" REAL,
    "diagnostic_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "role_id", "lineage_id", "timeline_id", "schedule_date", "generation_version")
);

CREATE INDEX "ix_role_daily_schedule_retry_claim" ON "role_daily_schedule" ("status", "next_retry_at", "lease_expires_at_ms", "id");

CREATE INDEX "ix_role_daily_schedule_active_generation" ON "role_daily_schedule" ("user_id", "role_id", "schedule_date", "timezone_name", "status", "generation_version");

CREATE INDEX "ix_role_daily_schedule_lineage_status" ON "role_daily_schedule" ("user_id", "role_id", "lineage_id", "timeline_id", "schedule_date", "status", "invalidated_at");

CREATE INDEX "ix_role_daily_schedule_user_role_date" ON "role_daily_schedule" ("user_id", "role_id", "schedule_date");

CREATE TABLE "role_calendar_entry" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "timeline_id" INTEGER,
    "source_checkpoint_id" INTEGER,
    "invalidated_at" REAL,
    "invalidated_reason" TEXT,
    "plan_run_id" INTEGER,
    "entry_key" TEXT NOT NULL,
    "entry_kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "start_date" TEXT NOT NULL,
    "end_date" TEXT NOT NULL,
    "start_time" TEXT,
    "end_time" TEXT,
    "weekdays_json" TEXT NOT NULL,
    "timezone_name" TEXT NOT NULL,
    "activity_type" TEXT NOT NULL,
    "constraint_level" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "visibility" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_ref" TEXT,
    "details_json" TEXT NOT NULL,
    "generated_at" REAL,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "role_id", "lineage_id", "timeline_id", "entry_key")
);

CREATE INDEX "ix_role_calendar_entry_plan_run" ON "role_calendar_entry" ("plan_run_id", "status");

CREATE INDEX "ix_role_calendar_entry_range" ON "role_calendar_entry" ("user_id", "role_id", "start_date", "end_date");

CREATE INDEX "ix_role_calendar_entry_lineage" ON "role_calendar_entry" ("user_id", "role_id", "lineage_id", "timeline_id", "invalidated_at");

CREATE TABLE "role_calendar_plan_run" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "timeline_id" INTEGER,
    "source_checkpoint_id" INTEGER,
    "invalidated_at" REAL,
    "invalidated_reason" TEXT,
    "window_start" TEXT NOT NULL,
    "window_end" TEXT NOT NULL,
    "generation_version" INTEGER NOT NULL,
    "timezone_name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempt_count" INTEGER NOT NULL,
    "next_retry_at" REAL,
    "failure_class" TEXT,
    "failure_reason" TEXT,
    "error_code" TEXT,
    "provider" TEXT,
    "model" TEXT,
    "prompt_version" TEXT NOT NULL,
    "claim_token" TEXT,
    "claimed_at_ms" INTEGER,
    "lease_expires_at_ms" INTEGER,
    "config_fingerprint" TEXT,
    "input_fingerprint" TEXT,
    "generated_at" REAL,
    "diagnostic_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "role_id", "lineage_id", "timeline_id", "window_start", "generation_version")
);

CREATE INDEX "ix_role_calendar_plan_retry_claim" ON "role_calendar_plan_run" ("status", "next_retry_at", "lease_expires_at_ms", "id");

CREATE TABLE "role_life_activity" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "timeline_id" INTEGER,
    "activity_key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL,
    "completed_at" REAL,
    "invalidated_at" REAL,
    "invalidated_reason" TEXT,
    "diagnostic_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "role_id", "lineage_id", "activity_key")
);

CREATE INDEX "ix_role_life_activity_user_role_status" ON "role_life_activity" ("user_id", "role_id", "status", "invalidated_at");

CREATE TABLE local_diary_attempt (
    user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    lineage_id TEXT NOT NULL,
    local_date TEXT NOT NULL,
    input_hash TEXT NOT NULL CHECK (length(input_hash)=64),
    request_id TEXT NOT NULL,
    attempt INTEGER NOT NULL CHECK (attempt>=1),
    status TEXT NOT NULL CHECK (status IN ('running','completed','failed','uncertain')),
    retry_at INTEGER NOT NULL,
    enhanced INTEGER NOT NULL CHECK (enhanced IN (0,1)),
    started_at INTEGER NOT NULL,
    PRIMARY KEY(user_id,role_id,lineage_id,local_date)
);

CREATE TABLE "role_life_generation" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "kind" TEXT NOT NULL,
    "activity_key" TEXT NOT NULL,
    "generated_at" REAL NOT NULL,
    "local_date" TEXT NOT NULL,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "role_id", "kind", "activity_key")
);

CREATE INDEX "ix_role_life_generation_user_role_date" ON "role_life_generation" ("user_id", "role_id", "local_date");

CREATE TABLE "role_life_node" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "timeline_id" INTEGER,
    "activity_id" INTEGER NOT NULL,
    "activity_key" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT,
    "plan_date" TEXT NOT NULL,
    "plan_window_start" TEXT,
    "plan_window_end" TEXT,
    "plan_not_before_ts" REAL,
    "plan_expires_ts" REAL,
    "status" TEXT NOT NULL,
    "outcome" TEXT,
    "result_summary" TEXT,
    "result_detail" TEXT,
    "next_node_title" TEXT,
    "next_node_detail" TEXT,
    "next_plan_date" TEXT,
    "next_plan_window_start" TEXT,
    "next_plan_window_end" TEXT,
    "generation_kind" TEXT,
    "process_kind" TEXT,
    "request_id" TEXT,
    "attempts" INTEGER NOT NULL,
    "definite_failures" INTEGER NOT NULL DEFAULT 0,
    "claimed_at" REAL,
    "processed_at" REAL,
    "processed_local_date" TEXT,
    "processed_local_time" TEXT,
    "failure_kind" TEXT,
    "error_message" TEXT,
    "memory_id" INTEGER,
    "invalidated_at" REAL,
    "invalidated_reason" TEXT,
    "diagnostic_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "role_id", "lineage_id", "activity_key", "seq")
);

CREATE INDEX "ix_role_life_node_user_role_plan_date" ON "role_life_node" ("user_id", "role_id", "plan_date");

CREATE INDEX "ix_role_life_node_user_role_processed_local_date" ON "role_life_node" ("user_id", "role_id", "processed_local_date");

CREATE INDEX "ix_role_life_node_user_role_status" ON "role_life_node" ("user_id", "role_id", "lineage_id", "status");

CREATE TABLE "event_pool_event" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "timeline_id" INTEGER,
    "source_checkpoint_id" INTEGER,
    "invalidated_at" REAL,
    "invalidated_reason" TEXT,
    "event_type" TEXT NOT NULL,
    "topic_category" TEXT NOT NULL,
    "title" TEXT,
    "content" TEXT,
    "event_context" TEXT,
    "summary" TEXT,
    "event_payload" TEXT,
    "context_json" TEXT,
    "activity_hint" TEXT,
    "plan_date" TEXT,
    "schedule_block_start" TEXT,
    "schedule_block_end" TEXT,
    "schedule_activity" TEXT,
    "plan_run_id" TEXT,
    "event_key" TEXT,
    "schedule_fingerprint" TEXT,
    "priority" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "scheduled_window_start" REAL,
    "scheduled_window_end" REAL,
    "not_before_ts" REAL,
    "policy_not_before" REAL,
    "player_cursor" INTEGER,
    "gateway_request_id" TEXT,
    "receipt_pending" INTEGER NOT NULL DEFAULT 0,
    "receipt_deadline" REAL,
    "expires_at" REAL,
    "claimed_at" REAL,
    "completed_at" REAL,
    "consumed_at" REAL,
    "failed_at" REAL,
    "source" TEXT NOT NULL,
    "claim_attempts" INTEGER NOT NULL,
    "proactive_event_id" INTEGER,
    "history_id" INTEGER,
    "error_message" TEXT,
    "diagnostic_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    CONSTRAINT "ck_event_pool_event_invalidation_pair" CHECK ((invalidated_at IS NULL AND invalidated_reason IS NULL) OR (invalidated_at IS NOT NULL AND invalidated_reason IS NOT NULL))
);

CREATE INDEX "ix_event_pool_event_user_status" ON "event_pool_event" ("user_id", "status");

CREATE INDEX "ix_event_pool_event_user_role_status" ON "event_pool_event" ("user_id", "role_id", "status");

CREATE INDEX "ix_event_pool_event_user_role_plan" ON "event_pool_event" ("user_id", "role_id", "plan_date");

CREATE INDEX "ix_event_pool_event_lineage_status" ON "event_pool_event" ("user_id", "role_id", "lineage_id", "timeline_id", "status", "invalidated_at");

CREATE INDEX "ix_event_pool_event_user_role_plan_status" ON "event_pool_event" ("user_id", "role_id", "plan_date", "status");

CREATE TABLE "world_lineage" (
    "lineage_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "parent_lineage_id" TEXT,
    "origin_timeline_id" INTEGER,
    "forked_from_checkpoint_id" INTEGER,
    "forked_from_history_id" INTEGER,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("lineage_id"),
    UNIQUE ("user_id", "role_id", "origin_timeline_id")
);

CREATE INDEX "ix_world_lineage_owner_role" ON "world_lineage" ("user_id", "role_id", "kind");

CREATE INDEX "ix_world_lineage_parent" ON "world_lineage" ("parent_lineage_id");

CREATE TABLE "memory_record" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "memory_type" TEXT NOT NULL,
    "memory_key" TEXT NOT NULL,
    "memory_kind" TEXT NOT NULL,
    "perspective" TEXT NOT NULL,
    "validity_status" TEXT NOT NULL,
    "current_revision_no" INTEGER NOT NULL,
    "current_revision_id" TEXT,
    "valid_from" REAL,
    "title" TEXT,
    "summary" TEXT,
    "content" TEXT NOT NULL,
    "topics" TEXT,
    "tags" TEXT,
    "source_history_ids" TEXT,
    "source_memory_ids" TEXT,
    "importance" REAL NOT NULL,
    "confidence" REAL NOT NULL,
    "emotional_intensity" REAL NOT NULL,
    "recurrence_count" INTEGER NOT NULL,
    "access_count" INTEGER NOT NULL,
    "promoted_at" REAL,
    "occurred_at" REAL,
    "expires_at" REAL,
    "last_accessed_at" REAL,
    "is_archived" INTEGER NOT NULL,
    "is_seed" INTEGER NOT NULL,
    "metadata_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "role_id", "lineage_id", "memory_type", "memory_key")
);

CREATE INDEX "ix_memory_record_user_role_lineage_type" ON "memory_record" ("user_id", "role_id", "lineage_id", "memory_type");

CREATE INDEX "ix_memory_record_role_type" ON "memory_record" ("role_id", "memory_type");

CREATE TABLE "memory_revision" (
    "revision_id" TEXT NOT NULL,
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "memory_record_id" INTEGER NOT NULL,
    "revision_no" INTEGER NOT NULL,
    "operation" TEXT NOT NULL,
    "validity_status" TEXT NOT NULL,
    "memory_kind" TEXT NOT NULL,
    "perspective" TEXT NOT NULL,
    "title" TEXT,
    "summary" TEXT,
    "content" TEXT NOT NULL,
    "topics" TEXT,
    "tags" TEXT,
    "importance" REAL NOT NULL,
    "confidence" REAL NOT NULL,
    "emotional_intensity" REAL NOT NULL,
    "occurred_at" REAL,
    "recorded_at" REAL,
    "valid_from" REAL,
    "valid_to" REAL,
    "supersedes_revision_id" TEXT,
    "source_history_ids" TEXT,
    "source_memory_revision_ids" TEXT,
    "source_relationship_event_ids" TEXT,
    "relationship_impact_json" TEXT,
    "generation_provenance_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("revision_id"),
    UNIQUE ("memory_record_id", "revision_no"),
    FOREIGN KEY ("memory_record_id") REFERENCES "memory_record" ("id") ON DELETE CASCADE
);

CREATE INDEX "ix_memory_revision_owner_role_lineage_record" ON "memory_revision" ("owner_user_id", "role_id", "lineage_id", "memory_record_id");

CREATE INDEX "ix_memory_revision_owner_role_lineage_validity" ON "memory_revision" ("owner_user_id", "role_id", "lineage_id", "validity_status");

CREATE TABLE "memory_tombstone" (
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "timeline_scope" TEXT NOT NULL,
    "lineage_scope" TEXT,
    "source_history_ids" TEXT,
    "source_memory_ids" TEXT,
    "semantic_fingerprint" TEXT NOT NULL,
    "suppression_identities" TEXT,
    "suppression_generation" INTEGER NOT NULL,
    "reason_code" TEXT NOT NULL,
    "user_confirmed" INTEGER NOT NULL,
    "source_audit_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("owner_user_id", "role_id", "lineage_id", "semantic_fingerprint")
);

CREATE INDEX "ix_memory_tombstone_owner_role_lineage" ON "memory_tombstone" ("owner_user_id", "role_id", "lineage_id");

CREATE TABLE "memory_provenance_audit" (
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "memory_id" INTEGER,
    "action" TEXT NOT NULL,
    "reason_code" TEXT NOT NULL,
    "user_confirmed" INTEGER NOT NULL,
    "source_history_ids" TEXT,
    "audit_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
);

CREATE INDEX "ix_memory_provenance_owner_lineage_memory" ON "memory_provenance_audit" ("owner_user_id", "role_id", "lineage_id", "memory_id");

CREATE TABLE "memory_pipeline_state" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "last_processed_history_id" INTEGER NOT NULL,
    "last_diary_date" TEXT,
    "last_diary_history_id" INTEGER NOT NULL,
    "last_reflection_at" REAL,
    "last_topic_boundary_history_id" INTEGER NOT NULL,
    "last_topic_boundary_checked_at" REAL,
    "last_topic_boundary_should_flush" INTEGER,
    "last_memory_failure_history_id" INTEGER NOT NULL,
    "last_memory_failure_at" REAL,
    "retry_state_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "role_id", "lineage_id")
);

CREATE TABLE "embedding_task" (
    "user_id" TEXT NOT NULL,
    "task_id" TEXT NOT NULL,
    "role_id" INTEGER,
    "lineage_id" TEXT,
    "expected_timeline_id" INTEGER,
    "work_items_json" TEXT,
    "claim_attempts" INTEGER NOT NULL,
    "claim_token" TEXT,
    "claimed_at" REAL,
    "lease_expires_at" REAL,
    "total_items" INTEGER NOT NULL,
    "completed_items" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "start_time" REAL,
    "end_time" REAL,
    "error_message" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "task_id")
);

CREATE TABLE "relationship_state" (
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "valence" REAL NOT NULL,
    "arousal" REAL NOT NULL,
    "control" REAL NOT NULL,
    "trust" REAL NOT NULL,
    "distance" REAL NOT NULL,
    "boundary" REAL NOT NULL,
    "last_update_timestamp" REAL,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("owner_user_id", "role_id", "lineage_id"),
    FOREIGN KEY ("owner_user_id", "role_id") REFERENCES "role_character" ("owner_user_id", "role_id") ON DELETE CASCADE
);

CREATE TABLE "relationship_event" (
    "user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "event_type" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "evidence_json" TEXT,
    "dedupe_key" TEXT,
    "related_history_id" INTEGER,
    "related_proactive_event_id" INTEGER,
    "occurred_at" REAL NOT NULL,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "role_id", "lineage_id", "dedupe_key")
);

CREATE INDEX "ix_relationship_event_user_lineage_occurred" ON "relationship_event" ("user_id", "role_id", "lineage_id", "occurred_at");

CREATE INDEX "ix_relationship_event_user_lineage_type" ON "relationship_event" ("user_id", "role_id", "lineage_id", "event_type");

CREATE TABLE "relationship_open_loop" (
    "loop_id" TEXT NOT NULL,
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT NOT NULL,
    "timeline_id" INTEGER NOT NULL,
    "loop_type" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "source_fingerprint" TEXT NOT NULL,
    "source_refs_json" TEXT NOT NULL,
    "reason_code" TEXT NOT NULL,
    "opened_at" REAL NOT NULL,
    "eligible_at" REAL,
    "expires_at" REAL,
    "acted_at" REAL,
    "resolved_at" REAL,
    "invalidated_at" REAL,
    "invalidated_reason" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("owner_user_id", "role_id", "lineage_id", "timeline_id", "source_fingerprint"),
    UNIQUE ("loop_id"),
    FOREIGN KEY ("owner_user_id", "role_id") REFERENCES "role_character" ("owner_user_id", "role_id") ON DELETE CASCADE
);

CREATE INDEX "ix_relationship_open_loop_type_status" ON "relationship_open_loop" ("owner_user_id", "role_id", "lineage_id", "loop_type", "status");

CREATE INDEX "ix_relationship_open_loop_due" ON "relationship_open_loop" ("owner_user_id", "role_id", "lineage_id", "timeline_id", "status", "eligible_at", "expires_at", "id");

CREATE TABLE "relationship_belief_revision" (
    "revision_id" TEXT NOT NULL,
    "belief_id" TEXT NOT NULL,
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "authority_scope" TEXT NOT NULL,
    "scope_key" TEXT NOT NULL,
    "stable_key" TEXT NOT NULL,
    "revision_no" INTEGER NOT NULL,
    "perspective" TEXT NOT NULL,
    "belief_type" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "confidence" REAL NOT NULL,
    "visibility" TEXT NOT NULL,
    "authority" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "active_marker" TEXT,
    "operation" TEXT NOT NULL,
    "valid_from" REAL NOT NULL,
    "valid_to" REAL,
    "supersedes_revision_id" TEXT,
    "source_memory_revision_ids_json" TEXT,
    "source_relationship_event_ids_json" TEXT,
    "source_cognition_action_ids_json" TEXT,
    "source_history_ids_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("owner_user_id", "role_id", "scope_key", "stable_key", "active_marker"),
    UNIQUE ("owner_user_id", "role_id", "scope_key", "belief_id", "revision_no"),
    UNIQUE ("revision_id"),
    FOREIGN KEY ("owner_user_id", "role_id") REFERENCES "role_character" ("owner_user_id", "role_id") ON DELETE CASCADE
);

CREATE INDEX "ix_relationship_belief_revision_history" ON "relationship_belief_revision" ("owner_user_id", "role_id", "belief_id", "revision_no");

CREATE INDEX "ix_relationship_belief_revision_current" ON "relationship_belief_revision" ("owner_user_id", "role_id", "authority_scope", "lineage_id", "stable_key", "status");

CREATE INDEX "ix_relationship_belief_revision_supersedes" ON "relationship_belief_revision" ("supersedes_revision_id");

CREATE TABLE "relationship_cognition_action" (
    "action_id" TEXT NOT NULL,
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "action_type" TEXT NOT NULL,
    "section" TEXT,
    "item_key" TEXT,
    "summary" TEXT,
    "reverts_action_id" TEXT,
    "observed_at" REAL NOT NULL,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("action_id"),
    FOREIGN KEY ("owner_user_id", "role_id") REFERENCES "role_character" ("owner_user_id", "role_id") ON DELETE CASCADE
);

CREATE INDEX "ix_relationship_cognition_action_reverts" ON "relationship_cognition_action" ("owner_user_id", "role_id", "reverts_action_id");

CREATE INDEX "ix_relationship_cognition_action_owner_role_id" ON "relationship_cognition_action" ("owner_user_id", "role_id", "id");

CREATE TABLE "relationship_lifecycle_audit" (
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER,
    "op" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "reason_code" TEXT NOT NULL,
    "impact_json" TEXT,
    "created_at" TEXT NOT NULL
);

CREATE INDEX "ix_lifecycle_audit_owner_op" ON "relationship_lifecycle_audit" ("owner_user_id", "op", "created_at");

CREATE TABLE "relationship_lifecycle_task" (
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER,
    "op" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "dry_run_json" TEXT,
    "result_json" TEXT,
    "confirm_token_hash" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
);

CREATE INDEX "ix_lifecycle_task_owner_status" ON "relationship_lifecycle_task" ("owner_user_id", "status");

CREATE TABLE "continuity_derivation_edge" (
    "edge_id" TEXT NOT NULL,
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT NOT NULL,
    "timeline_id" INTEGER NOT NULL,
    "source_entity_type" TEXT NOT NULL,
    "source_entity_id" TEXT NOT NULL,
    "relation_type" TEXT NOT NULL,
    "target_entity_type" TEXT NOT NULL,
    "target_entity_id" TEXT NOT NULL,
    "edge_fingerprint" TEXT NOT NULL,
    "reason_code" TEXT NOT NULL,
    "observed_at" REAL NOT NULL,
    "invalidated_at" REAL,
    "invalidated_reason" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("edge_id"),
    UNIQUE ("owner_user_id", "role_id", "lineage_id", "timeline_id", "edge_fingerprint"),
    FOREIGN KEY ("owner_user_id", "role_id") REFERENCES "role_character" ("owner_user_id", "role_id") ON DELETE CASCADE
);

CREATE INDEX "ix_continuity_derivation_edge_source" ON "continuity_derivation_edge" ("owner_user_id", "role_id", "lineage_id", "timeline_id", "source_entity_type", "source_entity_id", "observed_at");

CREATE INDEX "ix_continuity_derivation_edge_target" ON "continuity_derivation_edge" ("owner_user_id", "role_id", "lineage_id", "timeline_id", "target_entity_type", "target_entity_id", "observed_at");

CREATE TABLE "adaptive_persona_profile" (
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "relationship_summary" TEXT,
    "metadata_json" TEXT,
    "cognition_json" TEXT,
    "cognition_revision" INTEGER NOT NULL,
    "adaptive_prompt" TEXT,
    "topic_imprints" TEXT,
    "drift_score" REAL NOT NULL,
    "last_diary_excerpt" TEXT,
    "last_evolved_at" REAL,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("owner_user_id", "role_id", "lineage_id"),
    FOREIGN KEY ("owner_user_id", "role_id") REFERENCES "role_character" ("owner_user_id", "role_id") ON DELETE CASCADE
);

CREATE TABLE "bond" (
    "user_id" TEXT NOT NULL,
    "character_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "valence" REAL NOT NULL,
    "arousal" REAL NOT NULL,
    "control" REAL NOT NULL,
    "trust" REAL NOT NULL,
    "distance" REAL NOT NULL,
    "boundary" REAL NOT NULL,
    "last_updated_at" REAL,
    "stage" TEXT NOT NULL,
    "relationship_track" TEXT NOT NULL DEFAULT 'companion',
    "allow_intimate_relationship" INTEGER NOT NULL DEFAULT 0,
    "relationship_boundary_version" INTEGER NOT NULL DEFAULT 0,
    "relationship_stage_policy_version" INTEGER NOT NULL DEFAULT 2,
    "total_messages" INTEGER NOT NULL,
    "last_counted_history_id" INTEGER NOT NULL DEFAULT 0,
    "first_met_at" REAL,
    "last_active_at" REAL,
    "last_stage_transition_at" REAL,
    "last_stage_transition_reason" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("user_id", "character_id", "lineage_id")
);

CREATE TABLE "proactive_event" (
    "user_id" TEXT NOT NULL,
    "character_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "trigger_type" TEXT NOT NULL,
    "scheduled_at" REAL,
    "claimed_at" REAL,
    "fired_at" REAL,
    "completed_at" REAL,
    "history_id" INTEGER,
    "chapter_id" INTEGER,
    "source_checkpoint_id" INTEGER,
    "generation_anchor_history_id" INTEGER,
    "source_memory_ids" TEXT,
    "usage_ledger_id" INTEGER,
    "invalidated_at" REAL,
    "invalidated_reason" TEXT,
    "content" TEXT,
    "held_silence" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "error_message" TEXT,
    "diagnostic_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL
);

CREATE INDEX "ix_proactive_event_user_status" ON "proactive_event" ("user_id", "status");
CREATE INDEX "ix_proactive_event_fired_sequence" ON "proactive_event" ("user_id", "id") WHERE "status" = 'fired' AND "invalidated_at" IS NULL;

CREATE INDEX "ix_proactive_event_lineage_status" ON "proactive_event" ("user_id", "character_id", "lineage_id", "chapter_id", "status", "invalidated_at");

CREATE INDEX "ix_proactive_event_user_character" ON "proactive_event" ("user_id", "character_id");

CREATE INDEX "ix_proactive_event_user_anchor" ON "proactive_event" ("user_id", "character_id", "lineage_id", "chapter_id", "generation_anchor_history_id");

CREATE TABLE "proactive_feedback_audit" (
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT,
    "timeline_id" INTEGER NOT NULL,
    "proactive_event_id" INTEGER NOT NULL,
    "history_id" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "event_type" TEXT,
    "source_memory_ids" TEXT,
    "status" TEXT NOT NULL,
    "claim_token" TEXT,
    "claim_expires_at" REAL,
    "attempt_count" INTEGER NOT NULL,
    "expires_at" REAL,
    "applied_at" REAL,
    "audit_json" TEXT,
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("owner_user_id", "lineage_id", "proactive_event_id", "action")
);

CREATE INDEX "ix_proactive_feedback_owner_role_expiry" ON "proactive_feedback_audit" ("owner_user_id", "role_id", "lineage_id", "expires_at");

CREATE TABLE "search_api_provider" (
    "id" INTEGER PRIMARY KEY AUTOINCREMENT,
    "owner_user_id" TEXT NOT NULL,
    "api_key_name" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "api_format" TEXT NOT NULL,
    "base_url" TEXT NOT NULL,
    "api_key" TEXT NOT NULL,
    "endpoints" TEXT,
    "use_proxy" INTEGER NOT NULL,
    "proxy_url" TEXT NOT NULL,
    "is_enabled" INTEGER NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "extra_json" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    UNIQUE ("owner_user_id", "api_key_name")
);

CREATE TABLE "system_settings" (
    "owner_user_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT,
    "is_encrypted" INTEGER NOT NULL,
    "updated_at" TEXT NOT NULL,
    PRIMARY KEY ("owner_user_id", "key")
);

CREATE TABLE "t2_memory_vector" (
    "id" TEXT PRIMARY KEY,
    "namespace" TEXT NOT NULL,
    "owner_user_id" TEXT NOT NULL,
    "role_id" INTEGER NOT NULL,
    "lineage_id" TEXT NOT NULL,
    "memory_record_id" INTEGER,
    "memory_revision_id" TEXT,
    "memory_revision_no" INTEGER NOT NULL DEFAULT 0,
    "memory_type" TEXT,
    "embedding_model" TEXT NOT NULL,
    "embedding_dimension" INTEGER NOT NULL,
    "distance_metric" TEXT NOT NULL DEFAULT 'cosine',
    "embedding" BLOB NOT NULL,
    "text_content" TEXT NOT NULL,
    "payload" TEXT NOT NULL DEFAULT '{}',
    "created_at" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("namespace", "owner_user_id", "role_id", "lineage_id", "memory_record_id", "embedding_model")
);

CREATE INDEX "ix_t2_memory_vector_scope"
    ON "t2_memory_vector" ("namespace", "owner_user_id", "role_id", "lineage_id");

CREATE INDEX "ix_t2_memory_vector_model_scope"
    ON "t2_memory_vector" ("namespace", "owner_user_id", "role_id", "lineage_id", "embedding_model", "embedding_dimension");

CREATE VIRTUAL TABLE "memory_record_fts" USING fts5(
    title,
    summary,
    content,
    content='memory_record',
    content_rowid='id',
    tokenize='unicode61'
);
INSERT INTO memory_record_fts(memory_record_fts,rank) VALUES ('secure-delete',1);

CREATE TABLE local_model_connection (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    key_ref TEXT
, protocol TEXT NOT NULL DEFAULT 'openai' CHECK (protocol IN ('openai', 'anthropic')), catalog_json TEXT CHECK (catalog_json IS NULL OR json_valid(catalog_json)));

CREATE TABLE local_model_route (
    purpose TEXT PRIMARY KEY,
    source TEXT NOT NULL CHECK (source IN ('platform','custom')),
    connection_id INTEGER REFERENCES local_model_connection(id) ON DELETE RESTRICT,
    model_name TEXT NOT NULL,
    thinking INTEGER NOT NULL CHECK (thinking IN (0,1)),
    fallback_to_platform INTEGER NOT NULL CHECK (fallback_to_platform IN (0,1))
);

CREATE TABLE local_search_settings (
    id INTEGER PRIMARY KEY CHECK (id=1),
    provider TEXT NOT NULL CHECK (provider IN ('baidu','brave')),
    key_ref TEXT
);

CREATE TABLE local_memory_retrieval (
    id INTEGER PRIMARY KEY CHECK (id=1),
    mode TEXT NOT NULL CHECK (mode IN ('hybrid','full_text','semantic'))
);

CREATE TABLE local_personal_secret_cleanup (
    key_ref TEXT PRIMARY KEY
);

CREATE TABLE role_media_original (
    owner_user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    storage_key TEXT NOT NULL,
    PRIMARY KEY (owner_user_id, role_id),
    FOREIGN KEY (owner_user_id, role_id)
        REFERENCES role_character (owner_user_id, role_id) ON DELETE CASCADE,
    FOREIGN KEY (storage_key)
        REFERENCES upload_asset (storage_key) ON DELETE RESTRICT
);

CREATE TRIGGER "trg_memory_record_fts_ai" AFTER INSERT ON "memory_record"
BEGIN
    INSERT INTO "memory_record_fts"(rowid, title, summary, content)
    VALUES (new.id, t2_cjk_unigram(coalesce(new.title, '')), t2_cjk_unigram(coalesce(new.summary, '')), t2_cjk_unigram(coalesce(new.content, '')));
END;

CREATE TRIGGER "trg_memory_record_fts_ad" AFTER DELETE ON "memory_record"
BEGIN
    INSERT INTO "memory_record_fts"("memory_record_fts", rowid, title, summary, content)
    VALUES ('delete', old.id, t2_cjk_unigram(coalesce(old.title, '')), t2_cjk_unigram(coalesce(old.summary, '')), t2_cjk_unigram(coalesce(old.content, '')));
END;

CREATE TRIGGER "trg_memory_record_fts_au" AFTER UPDATE OF title, summary, content ON "memory_record"
BEGIN
    INSERT INTO "memory_record_fts"("memory_record_fts", rowid, title, summary, content)
    VALUES ('delete', old.id, t2_cjk_unigram(coalesce(old.title, '')), t2_cjk_unigram(coalesce(old.summary, '')), t2_cjk_unigram(coalesce(old.content, '')));
    INSERT INTO "memory_record_fts"(rowid, title, summary, content)
    VALUES (new.id, t2_cjk_unigram(coalesce(new.title, '')), t2_cjk_unigram(coalesce(new.summary, '')), t2_cjk_unigram(coalesce(new.content, '')));
END;

CREATE TABLE local_model_route_epoch (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    epoch INTEGER NOT NULL CHECK (epoch >= 0)
);

CREATE TABLE local_model_route_revision (
    purpose TEXT PRIMARY KEY,
    revision INTEGER NOT NULL CHECK (revision >= 1)
);

CREATE TRIGGER local_model_route_epoch_insert AFTER INSERT ON local_model_route
BEGIN
    UPDATE local_model_route_epoch SET epoch = epoch + 1 WHERE id = 1;
    INSERT INTO local_model_route_revision(purpose,revision)
      SELECT new.purpose,epoch FROM local_model_route_epoch WHERE id=1
    ON CONFLICT(purpose) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER local_model_route_epoch_update AFTER UPDATE ON local_model_route
BEGIN
    UPDATE local_model_route_epoch SET epoch = epoch + 1 WHERE id = 1;
    INSERT INTO local_model_route_revision(purpose,revision)
      SELECT new.purpose,epoch FROM local_model_route_epoch WHERE id=1
    ON CONFLICT(purpose) DO UPDATE SET revision=excluded.revision;
END;

CREATE TRIGGER local_model_route_epoch_delete AFTER DELETE ON local_model_route
BEGIN
    UPDATE local_model_route_epoch SET epoch = epoch + 1 WHERE id = 1;
    INSERT INTO local_model_route_revision(purpose,revision)
      SELECT old.purpose,epoch FROM local_model_route_epoch WHERE id=1
    ON CONFLICT(purpose) DO UPDATE SET revision=excluded.revision;
END;

CREATE TABLE local_gateway_request (
    request_id TEXT PRIMARY KEY,
    purpose TEXT NOT NULL,
    billing_source TEXT NOT NULL CHECK (billing_source IN ('platform','custom')),
    route_snapshot TEXT NOT NULL CHECK (json_valid(route_snapshot)),
    fallback_parent TEXT UNIQUE REFERENCES local_gateway_request(request_id) ON DELETE RESTRICT,
    state TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE local_gateway_usage (
    request_id TEXT PRIMARY KEY REFERENCES local_gateway_request(request_id) ON DELETE RESTRICT,
    fact TEXT NOT NULL CHECK (json_valid(fact)),
    created_at TEXT NOT NULL
);

CREATE TABLE local_account_usage_cache (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
    fetched_at INTEGER NOT NULL
);

CREATE TABLE local_chat_job (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    chapter_id INTEGER NOT NULL,
    lineage_id TEXT,
    boundary_version INTEGER NOT NULL,
    chapter_version REAL,
    user_message_id INTEGER NOT NULL,
    operation_id TEXT NOT NULL,
    input_digest TEXT NOT NULL,
    request_id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK(status IN ('queued','generating','persisted','delivering','completed','failed','uncertain','stopped')),
    due_at REAL NOT NULL,
    created_at REAL NOT NULL,
    finished_at REAL,
    started_at REAL, role_task_epoch INTEGER NOT NULL DEFAULT 0,
    UNIQUE(owner_user_id,operation_id),
    FOREIGN KEY(owner_user_id,role_id) REFERENCES role_character(owner_user_id,role_id) ON DELETE CASCADE,
    FOREIGN KEY(chapter_id) REFERENCES chat_chapter(id) ON DELETE CASCADE,
    FOREIGN KEY(user_message_id) REFERENCES chat_history(id) ON DELETE CASCADE
);

CREATE INDEX ix_local_chat_job_due ON local_chat_job(owner_user_id,status,due_at,id);

CREATE INDEX ix_local_chat_job_scope ON local_chat_job(owner_user_id,role_id,chapter_id,id);
CREATE INDEX ix_local_chat_job_finished ON local_chat_job(owner_user_id,finished_at,id) WHERE finished_at IS NOT NULL;

CREATE TABLE local_chat_part (
    job_id INTEGER NOT NULL REFERENCES local_chat_job(id) ON DELETE CASCADE,
    part_index INTEGER NOT NULL,
    message TEXT NOT NULL,
    message_type TEXT NOT NULL,
    due_at REAL NOT NULL,
    history_id INTEGER UNIQUE REFERENCES chat_history(id) ON DELETE CASCADE, device_memory_recall TEXT
    CHECK(device_memory_recall IS NULL OR json_valid(device_memory_recall)),
    PRIMARY KEY(job_id,part_index)
);

CREATE TABLE local_chat_event (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    chapter_id INTEGER NOT NULL,
    job_id INTEGER NOT NULL REFERENCES local_chat_job(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    payload TEXT NOT NULL CHECK(json_valid(payload)),
    FOREIGN KEY(owner_user_id,role_id) REFERENCES role_character(owner_user_id,role_id) ON DELETE CASCADE,
    FOREIGN KEY(chapter_id) REFERENCES chat_chapter(id) ON DELETE CASCADE
);

CREATE INDEX ix_local_chat_event_scope ON local_chat_event(owner_user_id,role_id,chapter_id,id);
CREATE INDEX ix_local_chat_event_owner_sequence ON local_chat_event(owner_user_id,id);
CREATE INDEX ix_local_chat_event_job ON local_chat_event(job_id);

CREATE TABLE local_chat_photo (
    owner_user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    storage_key TEXT NOT NULL REFERENCES upload_asset(storage_key) ON DELETE RESTRICT,
    PRIMARY KEY(owner_user_id,role_id,storage_key),
    FOREIGN KEY(owner_user_id,role_id) REFERENCES role_character(owner_user_id,role_id) ON DELETE CASCADE
);

CREATE TABLE local_chat_input (
    owner_user_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    input_digest TEXT NOT NULL,
    job_id INTEGER NOT NULL REFERENCES local_chat_job(id) ON DELETE CASCADE,
    history_id INTEGER NOT NULL REFERENCES chat_history(id) ON DELETE CASCADE,
    PRIMARY KEY(owner_user_id,operation_id)
);

CREATE INDEX ix_local_chat_input_job ON local_chat_input(job_id,history_id);
CREATE INDEX ix_local_chat_input_history ON local_chat_input(history_id,owner_user_id,job_id);

CREATE TABLE local_chat_recall (
    job_id INTEGER NOT NULL REFERENCES local_chat_job(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    audit TEXT NOT NULL CHECK(json_valid(audit)),
    PRIMARY KEY(job_id,revision,request_id)
);

CREATE TABLE local_runtime_job (
    owner_user_id TEXT NOT NULL,
    job_key TEXT NOT NULL,
    lane TEXT NOT NULL,
    payload TEXT NOT NULL,
    next_run_at INTEGER NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 0,
    lease_token TEXT,
    lease_until INTEGER,
    completed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (owner_user_id, job_key),
    CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);

CREATE INDEX ix_local_runtime_job_due
ON local_runtime_job(owner_user_id, lane, next_run_at, job_key) WHERE completed = 0;

CREATE TABLE "local_role_task_epoch" (
    owner_user_id TEXT NOT NULL,
    role_id INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    PRIMARY KEY (owner_user_id, role_id)
);

CREATE TABLE local_runtime_observation (
    owner_user_id TEXT NOT NULL,
    lane TEXT NOT NULL,
    observed_at INTEGER NOT NULL,
    PRIMARY KEY(owner_user_id, lane)
);

INSERT INTO local_model_route_epoch(id, epoch) VALUES (1, 0);
