use rusqlite::{Connection, TransactionBehavior};

use crate::{DomainResult, T2Error};

const SCHEMA: &str = include_str!("schema.sql");
const SCHEMA_VERSION: i32 = 11;
const SCHEMA_ERROR: T2Error = T2Error::LocalStorage("could not initialize local database schema");

pub(crate) fn initialize_schema(connection: &mut Connection) -> DomainResult<()> {
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| SCHEMA_ERROR)?;

    let version: i32 = tx
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|_| SCHEMA_ERROR)?;
    if version != SCHEMA_VERSION {
        let populated: bool = tx
            .query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema)", [], |row| {
                row.get(0)
            })
            .map_err(|_| SCHEMA_ERROR)?;
        if version != 0 || populated {
            return Err(T2Error::LocalStorage("unsupported local database schema"));
        }
        tx.execute_batch(SCHEMA).map_err(|_| SCHEMA_ERROR)?;
        tx.pragma_update(None, "user_version", SCHEMA_VERSION)
            .map_err(|_| SCHEMA_ERROR)?;
    }
    tx.execute_batch(include_str!("shared_game_schema.sql"))
        .map_err(|_| SCHEMA_ERROR)?;

    let outbox_columns = tx
        .prepare("PRAGMA table_info(shared_chat_outbox)")
        .and_then(|mut stmt| {
            stmt.query_map([], |row| row.get::<_, String>(1))?
                .collect::<rusqlite::Result<Vec<_>>>()
        })
        .map_err(|_| SCHEMA_ERROR)?;
    for (column, statement) in [
        ("payload_json", "ALTER TABLE shared_chat_outbox ADD COLUMN payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json))"),
        ("status", "ALTER TABLE shared_chat_outbox ADD COLUMN status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected','reconcile'))"),
        ("error_code", "ALTER TABLE shared_chat_outbox ADD COLUMN error_code TEXT"),
    ] {
        if !outbox_columns.iter().any(|existing| existing == column) {
            tx.execute(statement,[]).map_err(|_|SCHEMA_ERROR)?;
        }
    }

    if !outbox_columns.iter().any(|column| column == "status") {
        tx.execute("UPDATE shared_chat_outbox SET status='accepted' WHERE job_id IS NOT NULL",[])
            .map_err(|_|SCHEMA_ERROR)?;
    }

    tx.execute_batch("DROP TABLE IF EXISTS local_device_embedding;")
        .map_err(|_| SCHEMA_ERROR)?;
    let retrieval_sql: String = tx
        .query_row(
            "SELECT sql FROM sqlite_schema WHERE type='table' AND name='local_memory_retrieval'",
            [],
            |row| row.get(0),
        )
        .map_err(|_| SCHEMA_ERROR)?;
    if !retrieval_sql.contains("'hybrid'") {
        tx.execute_batch(
            "CREATE TABLE local_memory_retrieval_upgrade (
                id INTEGER PRIMARY KEY CHECK (id=1),
                mode TEXT NOT NULL CHECK (mode IN ('hybrid','full_text','semantic'))
             );
             INSERT INTO local_memory_retrieval_upgrade(id,mode)
                 SELECT id, CASE mode WHEN 'full_text' THEN 'full_text' ELSE 'hybrid' END
                 FROM local_memory_retrieval;
             DROP TABLE local_memory_retrieval;
             ALTER TABLE local_memory_retrieval_upgrade RENAME TO local_memory_retrieval;",
        )
        .map_err(|_| SCHEMA_ERROR)?;
    }
    tx.execute_batch(
        r#"UPDATE embedding_task
           SET status='cancelled', claim_token=NULL, claimed_at=NULL, lease_expires_at=NULL,
               end_time=unixepoch(), updated_at=CURRENT_TIMESTAMP
           WHERE status IN ('pending','running') AND (
               instr(work_items_json, '"device:')>0 OR EXISTS (
                   SELECT 1 FROM local_runtime_job job
                   WHERE job.owner_user_id=embedding_task.user_id AND job.lane='memory-index'
                     AND instr(job.payload, '"device:')>0
                     AND CASE WHEN json_valid(job.payload) THEN
                         json_extract(job.payload,'$.role')=embedding_task.role_id
                         AND json_extract(job.payload,'$.lineage') IS embedding_task.lineage_id
                         AND json_extract(job.payload,'$.chapter') IS embedding_task.expected_timeline_id
                     ELSE 0 END
               )
           );
           UPDATE local_runtime_job SET completed=1, lease_token=NULL, lease_until=NULL, payload='{}'
           WHERE completed=0 AND instr(payload, '"device:')>0;"#,
    ).map_err(|_| SCHEMA_ERROR)?;

    let has_fk_errors = tx
        .prepare("PRAGMA foreign_key_check")
        .and_then(|mut check| Ok(check.exists([])?))
        .map_err(|_| SCHEMA_ERROR)?;
    if has_fk_errors {
        return Err(T2Error::LocalStorage("database foreign key check failed"));
    }

    let result: String = tx
        .pragma_query_value(None, "quick_check", |row| row.get(0))
        .map_err(|_| SCHEMA_ERROR)?;
    if result != "ok" {
        return Err(T2Error::LocalStorage("database integrity check failed"));
    }
    tx.commit().map_err(|_| SCHEMA_ERROR)
}

#[cfg(test)]
pub(crate) fn test_db() -> Connection {
    let mut db = Connection::open_in_memory().unwrap();
    super::register_cjk_unigram_function(&db).unwrap();
    initialize_schema(&mut db).unwrap();
    db
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extends_a_populated_v11_database_in_place() {
        let mut db = Connection::open_in_memory().unwrap();
        super::super::register_cjk_unigram_function(&db).unwrap();
        db.pragma_update(None, "foreign_keys", true).unwrap();
        db.execute_batch(SCHEMA).unwrap();
        db.execute_batch(
            "PRAGMA user_version = 11;
             INSERT INTO local_diary_attempt(user_id,role_id,lineage_id,local_date,input_hash,
                 request_id,attempt,status,retry_at,enhanced,started_at)
             VALUES ('owner',1,'lineage','2026-11-24',printf('%064d',0),'diary',1,'running',0,0,10);
             INSERT INTO event_pool_event(id,user_id,role_id,event_type,topic_category,priority,
                 status,source,claim_attempts,created_at,updated_at)
             VALUES (1,'owner',1,'scheduled','daily',1,'claimed','schedule',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
             INSERT INTO local_gateway_request(request_id,purpose,billing_source,route_snapshot,state,updated_at)
             VALUES ('legacy-request','chat','platform','{}','ready',CURRENT_TIMESTAMP);",
        )
        .unwrap();

        const EXTENSION_TABLES: &str = "SELECT count(*) FROM sqlite_schema WHERE type='table'
            AND name IN ('local_diary_attempt_lease','event_pool_claim_token','local_gateway_request_meta')";
        const HISTORY_INDEXES: &str = "SELECT count(*) FROM sqlite_schema WHERE type='index'
            AND name IN ('ix_proactive_history_source','ix_event_pool_proactive_source')";
        assert_eq!(
            db.query_row(EXTENSION_TABLES, [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            db.query_row(HISTORY_INDEXES, [], |r| r.get::<_, i64>(0)).unwrap(),
            0
        );
        initialize_schema(&mut db).unwrap();
        initialize_schema(&mut db).unwrap();
        assert_eq!(
            db.query_row(EXTENSION_TABLES, [], |r| r.get::<_, i64>(0))
                .unwrap(),
            3
        );
        assert_eq!(
            db.query_row(HISTORY_INDEXES, [], |r| r.get::<_, i64>(0)).unwrap(),
            2
        );
        assert_eq!(
            db.pragma_query_value(None, "user_version", |r| r.get::<_, i32>(0))
                .unwrap(),
            11
        );

        db.execute_batch(
            "INSERT INTO local_gateway_request(request_id,purpose,billing_source,route_snapshot,state,updated_at)
             VALUES ('new-request','chat','platform','{}','uncertain',CURRENT_TIMESTAMP);
             INSERT INTO local_diary_attempt_lease(user_id,role_id,lineage_id,local_date,active_at)
             VALUES ('owner',1,'lineage','2026-11-24',20);
             INSERT INTO event_pool_claim_token(event_id,claim_token) VALUES (1,'token');
             INSERT INTO local_gateway_request_meta(request_id,dispatch_started_at,budget_paused)
             VALUES ('legacy-request',20,1);
             UPDATE event_pool_event SET status='pending' WHERE id=1;",
        )
        .unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM event_pool_claim_token", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn migrates_legacy_recall_modes_and_preserves_saved_semantic_on_reopen() {
        use crate::personal_settings::{memory_retrieval, write_memory_retrieval};
        use rusqlite::OptionalExtension;

        struct DatabaseDirectory(std::path::PathBuf);
        impl Drop for DatabaseDirectory {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }

        for (old, expected) in [
            (Some("device"), Some("hybrid")),
            (Some("semantic"), Some("hybrid")),
            (Some("full_text"), Some("full_text")),
            (None, None),
        ] {
            let directory = DatabaseDirectory(
                std::env::temp_dir().join(format!("t2-recall-migration-{}", uuid::Uuid::new_v4())),
            );
            std::fs::create_dir(&directory.0).unwrap();
            let path = directory.0.join("legacy.sqlite");
            let open = || {
                let db = Connection::open(&path).unwrap();
                super::super::register_cjk_unigram_function(&db).unwrap();
                db.pragma_update(None, "foreign_keys", true).unwrap();
                db.pragma_update(None, "journal_mode", "wal").unwrap();
                db
            };
            let mut db = open();
            db.execute_batch(SCHEMA).unwrap();
            db.execute_batch(
                r#"PRAGMA user_version=11;
                   DROP TABLE local_memory_retrieval;
                   CREATE TABLE local_memory_retrieval (
                     id INTEGER PRIMARY KEY CHECK(id=1),
                     mode TEXT NOT NULL CHECK(mode IN ('semantic','full_text','device'))
                   );
                   CREATE TABLE local_device_embedding (id INTEGER PRIMARY KEY, model TEXT NOT NULL);
                   INSERT INTO local_device_embedding VALUES (1,'legacy');
                   INSERT INTO local_runtime_job(owner_user_id,job_key,lane,payload,next_run_at,lease_token,lease_until)
                   VALUES ('owner','old','memory-index','{"role":1,"chapter":3,"lineage":"line","profile":"device:legacy"}',0,'lease',50),
                          ('owner','other','memory-index','{"role":2,"profile":"platform:model"}',0,NULL,NULL);
                   INSERT INTO embedding_task(user_id,task_id,role_id,lineage_id,expected_timeline_id,work_items_json,
                     claim_attempts,total_items,completed_items,status,created_at,updated_at)
                   VALUES ('owner','a',1,'line',3,'[]',0,1,0,'running',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                          ('owner','b',2,'line',3,'[{"profile":"device:legacy"}]',0,1,0,'pending',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                          ('owner','c',3,'line',3,'[]',0,1,0,'pending',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);"#,
            ).unwrap();
            if let Some(mode) = old {
                db.execute("INSERT INTO local_memory_retrieval VALUES(1,?1)", [mode])
                    .unwrap();
            }
            initialize_schema(&mut db).unwrap();
            let saved: Option<String> = db
                .query_row("SELECT mode FROM local_memory_retrieval", [], |row| {
                    row.get(0)
                })
                .optional()
                .unwrap();
            assert_eq!(saved.as_deref(), expected, "{old:?}");
            assert_eq!(memory_retrieval(&db).unwrap(), expected.unwrap_or("hybrid"));
            assert!(db.prepare("SELECT * FROM local_device_embedding").is_err());
            let jobs: i64 = db
                .query_row(
                    "SELECT count(*) FROM local_runtime_job WHERE
                   (job_key='old' AND completed=1 AND lease_token IS NULL AND payload='{}')
                   OR (job_key='other' AND completed=0)",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(jobs, 2);
            let tasks: i64 = db.query_row(
                "SELECT count(*) FROM embedding_task WHERE
                   (task_id IN ('a','b') AND status='cancelled') OR (task_id='c' AND status='pending')",
                [], |row| row.get(0)
            ).unwrap();
            assert_eq!(tasks, 3);
            write_memory_retrieval(&db, "semantic").unwrap();
            drop(db);
            let mut db = open();
            initialize_schema(&mut db).unwrap();
            assert_eq!(memory_retrieval(&db).unwrap(), "semantic");
        }
    }

    #[test]
    fn initializes_once_and_rejects_an_unrecognized_schema() {
        let mut db = super::test_db();
        db.execute("UPDATE local_model_route_epoch SET epoch = 2", [])
            .unwrap();
        initialize_schema(&mut db).unwrap();
        let epoch: i32 = db
            .query_row("SELECT epoch FROM local_model_route_epoch", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(epoch, 2);

        let mut incompatible = Connection::open_in_memory().unwrap();
        incompatible
            .execute_batch("CREATE TABLE existing(id);")
            .unwrap();
        assert!(matches!(
            initialize_schema(&mut incompatible),
            Err(T2Error::LocalStorage("unsupported local database schema"))
        ));
        assert!(incompatible.prepare("SELECT id FROM existing").is_ok());
    }
}

#[cfg(test)]
#[test]
fn v11_outbox_upgrade_keeps_old_text_for_replay() {
    let mut db = test_db();
    db.execute_batch("DROP TABLE shared_chat_outbox;
        CREATE TABLE shared_chat_outbox(id INTEGER PRIMARY KEY,owner_user_id TEXT NOT NULL,
          request_id TEXT NOT NULL,client_operation_id TEXT NOT NULL,role_id INTEGER NOT NULL,
          history_id INTEGER,job_id TEXT,body TEXT NOT NULL);
        INSERT INTO shared_chat_outbox VALUES (31,'owner','operation','local',5,NULL,NULL,'排队中的旧文本');").unwrap();
    initialize_schema(&mut db).unwrap();
    initialize_schema(&mut db).unwrap();
    let old: (String, Option<String>, String, Option<String>) = db
        .query_row(
            "SELECT body,payload_json,status,error_code FROM shared_chat_outbox WHERE id=31",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .unwrap();
    assert_eq!(old, ("排队中的旧文本".into(), None, "pending".into(), None));
}
