use std::{
    future::Future,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use serde_json::json;
use tokio::{sync::watch, task::JoinSet, time};
use uuid::Uuid;

use crate::{
    api::App,
    postgres::PgPool,
    store::{self, Job, StoreError},
};

const LEASE_SECONDS: i32 = 210;
const JOB_TIMEOUT: Duration = Duration::from_secs(195);
const DRAIN_TIME: Duration = Duration::from_secs(8);

#[derive(Default)]
struct Progress {
    last_success: Option<Instant>,
    lease: Option<Uuid>,
    restarts: u64,
}

#[derive(Clone)]
pub struct Lane {
    name: &'static str,
    progress: Arc<Mutex<Progress>>,
}

impl Lane {
    pub fn tick(&self) {
        self.progress.lock().unwrap().last_success = Some(Instant::now());
    }

    fn track(&self, lease: Option<Uuid>) {
        self.progress.lock().unwrap().lease = lease;
    }

    async fn release(&self, pool: &PgPool) -> Result<(), StoreError> {
        let lease = self.progress.lock().unwrap().lease;
        if let Some(lease) = lease {
            store::release_lease(pool, lease).await?;
            self.track(None);
        }
        Ok(())
    }
}

#[derive(Clone)]
pub struct Runtime {
    stop: watch::Sender<bool>,
    lanes: Arc<[Lane]>,
}

impl Runtime {
    pub fn new(names: &[&'static str]) -> Self {
        Self {
            stop: watch::channel(false).0,
            lanes: names
                .iter()
                .map(|&name| Lane {
                    name,
                    progress: Arc::default(),
                })
                .collect(),
        }
    }

    pub fn lane(&self, name: &str) -> Lane {
        self.lanes
            .iter()
            .find(|lane| lane.name == name)
            .unwrap()
            .clone()
    }

    pub fn stop(&self) {
        self.stop.send_replace(true);
    }

    pub fn is_stopping(&self) -> bool {
        *self.stop.borrow()
    }

    pub async fn stopping(&self) {
        let _ = self.stop.subscribe().wait_for(|&stopping| stopping).await;
    }

    pub async fn pause(&self, duration: Duration) {
        tokio::select! {
            _ = self.stopping() => {},
            _ = time::sleep(duration) => {},
        }
    }

    pub fn ready(&self) -> bool {
        !self.is_stopping()
            && self.lanes.iter().all(|lane| {
                lane.progress
                    .lock()
                    .unwrap()
                    .last_success
                    .is_some_and(|last| last.elapsed() < Duration::from_secs(LEASE_SECONDS as u64))
            })
    }

    pub async fn drain(&self, pool: &PgPool, mut workers: JoinSet<()>) {
        if time::timeout(DRAIN_TIME + Duration::from_secs(4), async {
            while workers.join_next().await.is_some() {}
        })
        .await
        .is_err()
        {
            workers.shutdown().await;
        }
        for lane in self.lanes.iter() {
            let error = match time::timeout(Duration::from_secs(2), lane.release(pool)).await {
                Ok(Ok(())) => continue,
                Ok(Err(error)) => error.code().into_owned(),
                Err(_) => "release_timed_out".into(),
            };
            eprintln!(
                "{}",
                json!({"event":"lease_release_failed","lane":lane.name,"error":error})
            );
        }
    }
}

pub fn supervise<F>(
    workers: &mut JoinSet<()>,
    app: App,
    name: &str,
    run: impl Fn(App, Lane) -> F + Send + Sync + 'static,
) where
    F: Future<Output = ()> + Send + 'static,
{
    let lane = app.runtime.lane(name);
    let run = Arc::new(run);
    workers.spawn(async move {
        while !app.runtime.is_stopping() {
            if let Err(error) = lane.release(&app.pool).await {
                eprintln!("{}", json!({"event":"lease_release_failed", "lane":lane.name,"error":error.code()}));
                app.runtime.pause(Duration::from_secs(2)).await;
                continue;
            }
            let (app_state, lane_state, runner) = (app.clone(), lane.clone(), run.clone());
            let mut child = JoinSet::new();
            child.spawn(async move { runner(app_state, lane_state).await });
            let result = child.join_next().await;
            lane.progress.lock().unwrap().last_success = None;
            if !app.runtime.is_stopping() {
                let restarts = {
                    let mut state = lane.progress.lock().unwrap();
                    state.restarts += 1;
                    state.restarts
                };
                eprintln!("{}", json!({"event":"lane_restarted","lane":lane.name,"restarts":restarts,
                    "panic":result.is_some_and(|result| result.is_err_and(|error| error.is_panic()))}));
                app.runtime.pause(Duration::from_secs(1)).await;
            }
        }
    });
}

pub async fn run_jobs(
    app: App,
    lane: Lane,
    kinds: &[&str],
    work: impl AsyncFn(&App, &Job) -> Result<(), StoreError>,
) {
    while !app.runtime.is_stopping() {
        let lease = Uuid::new_v4();
        lane.track(Some(lease));
        let job = match store::claim(&app.pool, kinds, LEASE_SECONDS, lease).await {
            Ok(job) => {
                lane.tick();
                job
            }
            Err(error) => {
                eprintln!(
                    "{}",
                    json!({"event":"job_claim_failed","lane":lane.name,"error":error.code()})
                );
                return;
            }
        };
        let Some(job) = job else {
            lane.track(None);
            app.runtime.pause(Duration::from_secs(1)).await;
            continue;
        };
        let start = Instant::now();
        app.platform
            .metrics
            .queued(Duration::from_millis(job.queued_ms as u64));
        let work = time::timeout(JOB_TIMEOUT, work(&app, &job));
        tokio::pin!(work);
        let result = tokio::select! {
            result = &mut work => result.ok(),
            _ = app.runtime.stopping() => time::timeout(DRAIN_TIME, &mut work).await.ok().and_then(Result::ok),
        };
        let elapsed = start.elapsed();
        app.platform.metrics.executed(elapsed);
        eprintln!(
            "{}",
            json!({"event":"job_execution","lane":lane.name,"kind":job.kind,"job_id":job.job_id,
            "request_id":job.request_id,"attempt":job.lease_count,"queue_ms":job.queued_ms,
            "execution_ms":elapsed.as_millis(),"handler_ok":matches!(result,Some(Ok(())))})
        );
        match result {
            Some(Ok(())) => {
                lane.tick();
                lane.track(None);
            }
            Some(Err(error)) => {
                eprintln!(
                    "{}",
                    json!({"event":"job_write_failed","lane":lane.name,"kind":job.kind,
                    "job_id":job.job_id,"attempt":job.lease_count,"error":error.code()})
                );
                return;
            }
            None => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{platform::Platform, postgres::PgPoolOptions};

    #[test]
    fn text_post_and_recall_fit_the_job_deadline_and_readiness_window() {
        assert!(JOB_TIMEOUT >= crate::platform::MODEL_TIMEOUT + Duration::from_secs(8 + 5 + 10));
        assert!(Duration::from_secs(LEASE_SECONDS as u64) >= JOB_TIMEOUT + DRAIN_TIME);
        let runtime = Runtime::new(&["test"]);
        let lane = runtime.lane("test");
        lane.progress.lock().unwrap().last_success = Some(Instant::now() - JOB_TIMEOUT);
        assert!(runtime.ready());
        lane.progress.lock().unwrap().last_success =
            Some(Instant::now() - Duration::from_secs(LEASE_SECONDS as u64));
        assert!(!runtime.ready());
    }

    #[tokio::test]
    async fn supervisor_restarts_a_panicking_lane_and_recovers_readiness() {
        let runtime = Runtime::new(&["test"]);
        let pool = PgPoolOptions::new()
            .connect_lazy("postgresql://localhost/test")
            .unwrap();
        let app = App {
            pool: pool.clone(),
            platform: Platform::new(
                "http://127.0.0.1:1",
                "test-authority".repeat(4),
                "test-notice".repeat(4),
                None,
            )
            .unwrap(),
            runtime: runtime.clone(),
            changes: tokio::sync::broadcast::channel(1).0,
        };
        let mut workers = JoinSet::new();
        let lane = runtime.lane("test");
        supervise(&mut workers, app, "test", |app, lane| async move {
            lane.tick();
            let restarted = lane.progress.lock().unwrap().restarts != 0;
            assert!(restarted, "合成通道首次退出");
            app.runtime.stopping().await;
        });
        time::timeout(Duration::from_secs(4), async {
            loop {
                if lane.progress.lock().unwrap().restarts == 1 {
                    assert!(!runtime.ready());
                    break;
                }
                time::sleep(Duration::from_millis(5)).await;
            }
            while !runtime.ready() {
                time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        runtime.stop();
        runtime.drain(&pool, workers).await;
        assert!(!runtime.ready());
    }
}
