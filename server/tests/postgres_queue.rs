use serde_json::json;
use t2_server::postgres::PgPoolOptions;
use t2_server::store::{self, JobScope, Outcome, StoreError};
use uuid::Uuid;

#[tokio::test]
#[ignore = "需要独占的本地 PostgreSQL 测试数据库"]
async fn paused_shared_role_publishes_fact_revisions_but_not_new_chat_facts() {
    use t2_server::postgres::{query, query_as, query_scalar, PgConnection};

    async fn latest_change(db: &mut PgConnection, owner: &str, role: Uuid) -> (i64, i64, String) {
        query_as(
            "SELECT change.position,(role.data->>'timeline_version')::bigint,change.kind
             FROM game_account_change change JOIN game_shared_role role USING (account_id,role_id)
             WHERE change.account_id=$1 AND change.role_id=$2 ORDER BY change.position DESC LIMIT 1",
        )
        .bind(owner)
        .bind(role)
        .fetch_one(db)
        .await
        .unwrap()
    }

    let database = std::env::var("T2_GAME_TEST_DATABASE_URL").expect("请提供专用数据库");
    let pool = PgPoolOptions::new().connect(&database).await.unwrap();
    assert_eq!(
        query_scalar::<_, String>("SELECT current_database()")
            .fetch_one(&pool)
            .await
            .unwrap(),
        "t2_online_queue_test"
    );
    store::initialize(&pool).await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    let (owner, role, fact) = ("paused-fact-revision", Uuid::new_v4(), Uuid::new_v4());
    query("INSERT INTO game_role (account_id,role_id,name,timezone,profile,native_shared)
           VALUES ($1,$2,'合成角色','Asia/Taipei','{}',true)")
        .bind(owner)
        .bind(role)
        .execute(&mut *tx)
        .await
        .unwrap();
    query("INSERT INTO game_fact (account_id,role_id,fact_id,kind,local_day,body)
           VALUES ($1,$2,$3,'chat','2026-11-24','{}')")
        .bind(owner)
        .bind(role)
        .bind(fact)
        .execute(&mut *tx)
        .await
        .unwrap();
    let initial = latest_change(&mut tx, owner, role).await;
    assert_eq!(initial, (1, 1, "role".into()));

    for (revision, forgotten, body) in [
        (2, false, json!({"player_confirmed_correction":"修订后的记忆"})),
        (3, true, json!(null)),
    ] {
        query("UPDATE game_fact SET revision=revision+1,forgotten=$4,body=$5
               WHERE account_id=$1 AND role_id=$2 AND fact_id=$3")
            .bind(owner)
            .bind(role)
            .bind(fact)
            .bind(forgotten)
            .bind(body)
            .execute(&mut *tx)
            .await
            .unwrap();
        assert_eq!(
            latest_change(&mut tx, owner, role).await,
            (revision, revision, "role".into())
        );
    }
    tx.rollback().await.unwrap();
}

#[tokio::test]
#[ignore = "需要独占的空 PostgreSQL 测试数据库"]
async fn concurrent_claim_and_restart_preserve_one_result() {
    let database = std::env::var("T2_GAME_TEST_DATABASE_URL").expect("请提供专用数据库");
    let pool = PgPoolOptions::new().connect(&database).await.unwrap();
    assert_eq!(
        t2_server::postgres::query_scalar::<_, String>("SELECT current_database()")
            .fetch_one(&pool)
            .await
            .unwrap(),
        "t2_online_queue_test"
    );
    let (first, second) = tokio::join!(store::initialize(&pool), store::initialize(&pool));
    first.unwrap();
    second.unwrap();

    let scope = JobScope {
        account_id: "synthetic".into(),
        role_id: Uuid::new_v4(),
    };
    t2_server::postgres::query(
        "INSERT INTO game_role (account_id, role_id, name, timezone, profile)
                 VALUES ($1, $2, '合成角色', 'Asia/Taipei', '{}')",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .execute(&pool)
    .await
    .unwrap();
    let mut connection = pool.acquire().await.unwrap();
    let request = Uuid::new_v4();
    let data = json!({"text": "合成消息"});
    let job_id = store::enqueue(&mut connection, &scope, "chat", request, &data)
        .await
        .unwrap();
    assert_eq!(
        job_id,
        store::enqueue(&mut connection, &scope, "chat", request, &data)
            .await
            .unwrap()
    );
    assert!(matches!(
        store::enqueue(
            &mut connection,
            &scope,
            "chat",
            request,
            &json!({"text":"不同内容"})
        )
        .await,
        Err(StoreError::Conflict)
    ));

    let (one, two) = tokio::join!(
        store::claim(&pool, &["chat"], 60, Uuid::new_v4()),
        store::claim(&pool, &["chat"], 60, Uuid::new_v4())
    );
    let first = match (one.unwrap(), two.unwrap()) {
        (Some(job), None) | (None, Some(job)) => job,
        _ => panic!("同一任务只能由一个执行者领取"),
    };
    assert_eq!(first.job_id, job_id);
    t2_server::postgres::query(
        "UPDATE game_job SET lease_until=now() - interval '1 second' WHERE job_id=$1",
    )
    .bind(job_id)
    .execute(&pool)
    .await
    .unwrap();

    let recovered_pool = PgPoolOptions::new().connect(&database).await.unwrap();
    let recovered = store::claim(&recovered_pool, &["chat"], 60, Uuid::new_v4())
        .await
        .unwrap()
        .unwrap();
    assert_ne!(first.lease_id, recovered.lease_id);
    assert_eq!(recovered.lease_count, 2);
    assert!(!store::finish(
        &mut connection,
        &first,
        Outcome::Completed(json!("过期结果"))
    )
    .await
    .unwrap());
    assert!(store::finish(
        &mut connection,
        &recovered,
        Outcome::Completed(json!("有效结果"))
    )
    .await
    .unwrap());
    assert!(!store::finish(
        &mut connection,
        &recovered,
        Outcome::Completed(json!("重复写入"))
    )
    .await
    .unwrap());
    assert!(store::claim(&pool, &["chat"], 60, Uuid::new_v4())
        .await
        .unwrap()
        .is_none());
    assert_eq!(
        t2_server::postgres::query_scalar::<_, serde_json::Value>(
            "SELECT result FROM game_job WHERE job_id=$1"
        )
        .bind(job_id)
        .fetch_one(&pool)
        .await
        .unwrap(),
        json!("有效结果")
    );

    for (state, expected) in [
        ("overdue", "job_expired"),
        ("writeback", "attempt_limit"),
        ("started", "attempt_limit"),
    ] {
        let blocked = store::enqueue(&mut connection, &scope, "chat", Uuid::new_v4(), &data)
            .await
            .unwrap();
        let next = store::enqueue(&mut connection, &scope, "chat", Uuid::new_v4(), &data)
            .await
            .unwrap();
        t2_server::postgres::query(
            "UPDATE game_job SET
                created_at=now()-CASE WHEN $2='overdue' THEN interval '16 minutes' ELSE interval '1 minute' END,
                lease_count=CASE WHEN $2='overdue' THEN 0 ELSE 32 END,
                state=CASE WHEN $2='writeback' THEN 'leased' ELSE 'queued' END,
                lease_id=CASE WHEN $2='writeback' THEN $3 ELSE NULL END,
                lease_until=CASE WHEN $2='writeback' THEN now()-interval '1 second' ELSE NULL END,
                model_payload=CASE WHEN $2='overdue' THEN NULL ELSE '{}'::jsonb END,
                model_dispatched_at=CASE WHEN $2='overdue' THEN NULL ELSE now() END
             WHERE job_id=$1",
        )
        .bind(blocked)
        .bind(state)
        .bind(Uuid::new_v4())
        .execute(&pool)
        .await
        .unwrap();

        let job = store::claim(&pool, &["chat"], 60, Uuid::new_v4())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(job.job_id, next);
        let (terminal, reason): (String, String) = t2_server::postgres::query_as(
            "SELECT state,result->>'reason' FROM game_job WHERE job_id=$1",
        )
        .bind(blocked)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(reason, expected);
        assert_eq!(
            terminal,
            if state == "overdue" {
                "failed"
            } else {
                "uncertain"
            }
        );
        store::finish(&mut connection, &job, Outcome::Completed(json!("后续消息")))
            .await
            .unwrap();
    }

    let uncertain = store::enqueue(&mut connection, &scope, "life", Uuid::new_v4(), &data)
        .await
        .unwrap();
    let active = store::claim(&pool, &["life"], 210, Uuid::new_v4())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(active.job_id, uncertain);
    assert!(store::mark_dispatch(&pool, &active, true).await.unwrap());
    // 195 seconds spent in a valid 210-second lease still leaves writeback authority.
    t2_server::postgres::query(
        "UPDATE game_job SET last_claimed_at=now()-interval '195 seconds',
             lease_until=now()+interval '15 seconds',model_payload='{}'::jsonb WHERE job_id=$1",
    )
    .bind(uncertain)
    .execute(&pool)
    .await
    .unwrap();
    assert!(store::claim(&pool, &["life"], 210, Uuid::new_v4())
        .await
        .unwrap()
        .is_none());
    assert!(
        store::finish(&mut connection, &active, Outcome::AwaitReceipt)
            .await
            .unwrap()
    );
    let db = &pool;
    let is_reconciling = |job| async move {
        t2_server::postgres::query_scalar::<_, bool>(
            "SELECT reconcile_until IS NOT NULL FROM game_job WHERE job_id=$1",
        )
        .bind(job)
        .fetch_one(db)
        .await
        .unwrap()
    };
    assert!(is_reconciling(uncertain).await);
    t2_server::postgres::query("UPDATE game_job SET run_after=now() WHERE job_id=$1")
        .bind(uncertain)
        .execute(&pool)
        .await
        .unwrap();
    let lookup = store::claim(&pool, &["life"], 210, Uuid::new_v4())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(lookup.job_id, uncertain);
    assert!(lookup.model_dispatched && lookup.reconciling);
    assert!(store::finish(
        &mut connection,
        &lookup,
        Outcome::Uncertain("model_result_unknown")
    )
    .await
    .unwrap());
    assert!(!is_reconciling(uncertain).await);
    let terminal: (String, Option<serde_json::Value>) =
        t2_server::postgres::query_as("SELECT state,model_payload FROM game_job WHERE job_id=$1")
            .bind(uncertain)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(terminal, ("uncertain".into(), None));
    assert!(store::claim(&pool, &["life"], 210, Uuid::new_v4())
        .await
        .unwrap()
        .is_none());
}

#[tokio::test]
#[ignore = "requires isolated PostgreSQL"]
async fn next_month_precedes_draft_and_both_are_idempotent() {
    use jiff::civil::Date;
    use jiff::civil::Time;
    use t2_server::planning;

    let Ok(database) = std::env::var("T2_GAME_TEST_DATABASE_URL") else {
        return;
    };
    let pool = PgPoolOptions::new().connect(&database).await.unwrap();
    let database_name: String = t2_server::postgres::query_scalar("SELECT current_database()")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(database_name, "t2_online_queue_test");
    store::initialize(&pool).await.unwrap();
    let scope = JobScope {
        account_id: "calendar-test".into(),
        role_id: Uuid::new_v4(),
    };
    let mut db = pool.acquire().await.unwrap();
    t2_server::postgres::query(
        "INSERT INTO game_role(account_id,role_id,name,timezone,profile)
         VALUES($1,$2,'跨年核验','Asia/Taipei','{}')",
    )
    .bind(&scope.account_id)
    .bind(scope.role_id)
    .execute(&mut *db)
    .await
    .unwrap();
    let december = Date::new(2026, 12, 31).unwrap();
    let january = Date::new(2027, 1, 1).unwrap();
    let local = december.at(21, 1, 0, 0);
    let draft = Time::constant(21, 0, 0, 0);
    for _ in 0..2 {
        planning::register_due(&mut db, &scope, 1, local, draft)
            .await
            .unwrap();
    }
    let initial: Vec<serde_json::Value> = t2_server::postgres::query_scalar(
        "SELECT payload FROM game_job WHERE role_id=$1 ORDER BY payload->>'month'",
    )
    .bind(scope.role_id)
    .fetch_all(&mut *db)
    .await
    .unwrap();
    assert_eq!(
        initial,
        [json!({"month":"2026-12-01"}), json!({"month":"2027-01-01"})]
    );
    t2_server::postgres::query(
        "UPDATE game_job SET state='succeeded', finished_at=now(), result='{\"entries\":[]}' WHERE role_id=$1"
    ).bind(scope.role_id).execute(&mut *db).await.unwrap();
    for _ in 0..2 {
        planning::register_due(&mut db, &scope, 1, local, draft)
            .await
            .unwrap();
    }
    let dates: Vec<String> = t2_server::postgres::query_scalar(
        "SELECT payload->>'local_day' FROM game_job WHERE role_id=$1 AND payload ? 'local_day' ORDER BY 1"
    ).bind(scope.role_id).fetch_all(&mut *db).await.unwrap();
    assert_eq!(dates, [december.to_string(), january.to_string()]);
    assert!(planning::calendar(&mut *db, &scope, january)
        .await
        .unwrap()
        .is_some());
    assert!(!planning::visible_on(december, january, january));
    assert!(planning::visible_on(january, january, january));

    t2_server::postgres::query(
        "UPDATE game_job SET state='failed',finished_at=now(),
           result=jsonb_build_object('reason',CASE WHEN payload->>'local_day'=$2 THEN 'invalid_model_reply' ELSE 'budget_paused' END)
         WHERE role_id=$1 AND payload ? 'local_day'",
    ).bind(scope.role_id).bind(december.to_string()).execute(&mut *db).await.unwrap();
    assert!(planning::register_due(&mut db, &scope, 1, local, draft)
        .await
        .unwrap()
        .is_some());
    assert_eq!(
        t2_server::postgres::query_scalar::<_, i64>(
            "SELECT count(*) FROM game_job WHERE role_id=$1 AND payload ? 'local_day'"
        )
        .bind(scope.role_id)
        .fetch_one(&mut *db)
        .await
        .unwrap(),
        2
    );
    t2_server::postgres::query("UPDATE game_job SET finished_at=now()-interval '2 minutes' WHERE role_id=$1 AND state='failed'")
        .bind(scope.role_id).execute(&mut *db).await.unwrap();
    for _ in 0..2 {
        planning::register_due(&mut db, &scope, 1, local, draft)
            .await
            .unwrap();
    }
    let attempts: Vec<String> = t2_server::postgres::query_scalar("SELECT payload->>'local_day' FROM game_job WHERE role_id=$1 AND payload ? 'local_day' ORDER BY 1")
        .bind(scope.role_id).fetch_all(&mut *db).await.unwrap();
    assert_eq!(
        attempts,
        [
            december.to_string(),
            december.to_string(),
            january.to_string()
        ]
    );
}

#[tokio::test]
#[ignore = "需要独占的空 PostgreSQL 测试数据库"]
async fn terminal_push_retention_spares_pending_jobs_and_chat_receipts() {
    let database = std::env::var("T2_GAME_TEST_DATABASE_URL").expect("请提供专用数据库");
    let pool = PgPoolOptions::new().connect(&database).await.unwrap();
    assert_eq!(
        t2_server::postgres::query_scalar::<_, String>("SELECT current_database()")
            .fetch_one(&pool)
            .await
            .unwrap(),
        "t2_online_queue_test"
    );
    store::initialize(&pool).await.unwrap();
    let role = Uuid::new_v4();
    t2_server::postgres::query(
        "INSERT INTO game_role(account_id,role_id,name,timezone,profile)
         VALUES('retention-fixture',$1,'保留期验收','Asia/Taipei','{}')",
    )
    .bind(role)
    .execute(&pool)
    .await
    .unwrap();

    let expired = Uuid::new_v4();
    let fresh = Uuid::new_v4();
    let pending = Uuid::new_v4();
    let receipt = Uuid::new_v4();
    for (id, kind, state, days) in [
        (expired, "push", "failed", 31),
        (fresh, "push", "succeeded", 2),
        (pending, "push", "queued", 32),
        (receipt, "chat", "succeeded", 32),
    ] {
        t2_server::postgres::query(
            "INSERT INTO game_job(job_id,account_id,role_id,kind,request_id,turn_request_id,payload,payload_hash,
                 grant_revision,state,created_at,finished_at,result)
             VALUES($1,'retention-fixture',$2,$3,$1,CASE WHEN $3='chat' THEN $1 END,'{}',
                 sha256(convert_to('{}','UTF8')),1,$4,now()- make_interval(days=>$5),
                 CASE WHEN $4<>'queued' THEN now()-make_interval(days=>$5) END,'{}')",
        )
        .bind(id)
        .bind(role)
        .bind(kind)
        .bind(state)
        .bind(days)
        .execute(&pool)
        .await
        .unwrap();
    }
    let (one, two) = tokio::join!(
        store::prune_terminal_push_jobs(&pool),
        store::prune_terminal_push_jobs(&pool),
    );
    assert_eq!(one.unwrap() + two.unwrap(), 1);
    let mut remaining = t2_server::postgres::query_scalar::<_, Uuid>(
        "SELECT job_id FROM game_job WHERE account_id='retention-fixture' AND role_id=$1 ORDER BY job_id",
    )
    .bind(role)
    .fetch_all(&pool)
    .await
    .unwrap();
    let mut expected = [fresh, pending, receipt];
    remaining.sort_unstable();
    expected.sort_unstable();
    assert_eq!(remaining, expected);
}
