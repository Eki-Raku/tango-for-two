use std::{
    env,
    error::Error,
    net::{IpAddr, SocketAddr},
    time::Duration,
};
use t2_server::postgres::PgPoolOptions;
use t2_server::{
    api::{self, App},
    background, changes,
    platform::Platform,
    runtime::{self, Runtime},
    store, worker,
};
use tokio::{net::TcpListener, signal, task::JoinSet};

fn required(name: &str) -> Result<String, Box<dyn Error>> {
    env::var(name).map_err(|_| format!("需要配置 {name}").into())
}

fn internal_address() -> Result<SocketAddr, Box<dyn Error>> {
    let value = env::var("T2_GAME_INTERNAL_LISTEN").unwrap_or_else(|_| "127.0.0.1:9882".into());
    let address: SocketAddr = value
        .parse()
        .map_err(|_| "内部监听地址须为私网 IP 和端口")?;
    let private = match address.ip() {
        IpAddr::V4(ip) => ip.is_private() || ip.is_loopback(),
        IpAddr::V6(ip) => ip.is_unique_local() || ip.is_loopback(),
    };
    if !private {
        return Err("内部监听地址须为私网 IP 和端口".into());
    }
    Ok(address)
}

async fn shutdown() {
    #[cfg(unix)]
    {
        if let Ok(mut terminate) = signal::unix::signal(signal::unix::SignalKind::terminate()) {
            tokio::select! {
                _ = terminate.recv() => {},
                _ = signal::ctrl_c() => {},
            }
            return;
        }
    }
    let _ = signal::ctrl_c().await;
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let Some(mode) = env::args().nth(1) else {
        return Err("需要指定 initialize、immediate 或 background".into());
    };
    if !matches!(mode.as_str(), "initialize" | "immediate" | "background") {
        return Err("不支持的玩法进程类型".into());
    }
    let pool = PgPoolOptions::new()
        .max_connections(12)
        .acquire_timeout(Duration::from_secs(5))
        .connect(&required("T2_GAME_DATABASE_URL")?)
        .await
        .map_err(|_| "无法连接玩法数据库")?;
    if mode == "initialize" {
        store::initialize(&pool).await?;
        return Ok(());
    }
    store::ready(&pool).await?;
    let platform = Platform::new(
        &required("T2_GAME_PLATFORM_ORIGIN")?,
        required("T2_GAME_AUTHORITY_KEY")?,
        required("T2_GAME_NOTICE_KEY")?,
        env::var("T2_GAME_NOTICE_PREVIOUS_KEY").ok(),
    )?;
    let immediate = mode == "immediate";
    let runtime = Runtime::new(if immediate {
        &["changes", "chat_first", "chat_second", "role_cleanup"]
    } else {
        &["scheduler", "background", "push", "player_timezones"]
    });
    let (changes, _) = tokio::sync::broadcast::channel(256);
    let state = App {
        pool: pool.clone(),
        platform,
        runtime: runtime.clone(),
        changes,
    };
    let address = env::var("T2_GAME_LISTEN").unwrap_or_else(|_| {
        if immediate {
            "0.0.0.0:9880".into()
        } else {
            "0.0.0.0:9881".into()
        }
    });
    let listener = TcpListener::bind(address).await?;
    let internal = if immediate {
        Some((
            TcpListener::bind(internal_address()?).await?,
            api::internal_router(state.clone()),
        ))
    } else {
        None
    };
    let mut workers = JoinSet::new();
    let router = if immediate {
        runtime::supervise(&mut workers, state.clone(), "changes", changes::listen);
        runtime::supervise(&mut workers, state.clone(), "role_cleanup", t2_server::role_deletion::run);
        runtime::supervise(
            &mut workers,
            state.clone(),
            "chat_first",
            worker::run_chat_lane,
        );
        runtime::supervise(
            &mut workers,
            state.clone(),
            "chat_second",
            worker::run_chat_lane,
        );
        api::router(state)
    } else {
        let draft_at = t2_server::planning::draft_time()?;
        runtime::supervise(
            &mut workers,
            state.clone(),
            "scheduler",
            move |app, lane| async move {
                background::run_scheduler(app, lane, draft_at).await;
            },
        );
        runtime::supervise(&mut workers, state.clone(), "background", background::run);
        runtime::supervise(&mut workers, state.clone(), "push", background::run_push);
        runtime::supervise(&mut workers, state.clone(), "player_timezones", t2_server::timezone::run);
        api::readiness_router(state)
    };
    let stopping = runtime.clone();
    let serving = async move {
        let public_stop = stopping.clone();
        tokio::try_join!(
            async move {
                axum::serve(listener, router)
                    .with_graceful_shutdown(async move { public_stop.stopping().await })
                    .await
            },
            async move {
                if let Some((listener, router)) = internal {
                    axum::serve(listener, router)
                        .with_graceful_shutdown(async move { stopping.stopping().await })
                        .await?;
                }
                Ok(())
            },
        )
        .map(|_| ())
    };
    tokio::pin!(serving);
    let ended = tokio::select! {
        result = &mut serving => Some(result),
        _ = shutdown() => None,
    };
    runtime.stop();
    let (served, ()) = tokio::join!(
        async {
            match ended {
                Some(result) => result,
                None => tokio::time::timeout(Duration::from_secs(10), &mut serving)
                    .await
                    .unwrap_or(Ok(())),
            }
        },
        runtime.drain(&pool, workers),
    );
    served?;
    Ok(())
}
