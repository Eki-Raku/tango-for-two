use super::*;
use axum::body::{to_bytes, Body};
use axum::ServiceExt;
use futures_util::StreamExt;

const ORIGIN: &str = "http://127.0.0.1:5174";
const AUTHORIZATION: &str = "Bearer isolated-test";

async fn call<S>(mut router: S, request: Request) -> Response
where
    S: ServiceExt<Request, Response = Response, Error = Infallible>,
{
    router.call(request).await.unwrap()
}

async fn send(router: &Router, method: Method, path: &str, body: Option<Value>) -> Value {
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header(header::ORIGIN, ORIGIN)
        .header(header::AUTHORIZATION, AUTHORIZATION)
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.map_or(Body::empty(), |body| Body::from(body.to_string())))
        .unwrap();
    let response = call(router.clone(), request).await;
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    assert_eq!(status, 200, "{path}: {}", String::from_utf8_lossy(&bytes));
    let value: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(value["code"], 200, "{path}");
    value["data"].clone()
}

#[tokio::test]
async fn browser_routes_use_isolated_sqlite_and_preserve_the_workshop_envelope() {
    let data = tempfile::tempdir().unwrap();
    let host = open_account(
        data.path(),
        ORIGIN.parse().unwrap(),
        AUTHORIZATION.parse().unwrap(),
        true,
        true,
    )
    .unwrap();
    let router = http_router(host.clone());

    for (origin, authorization, expected) in [
        (
            "http://localhost:5174",
            AUTHORIZATION,
            StatusCode::FORBIDDEN,
        ),
        (ORIGIN, "Bearer wrong", StatusCode::UNAUTHORIZED),
    ] {
        let response = call(
            router.clone(),
            Request::builder()
                .uri("/api/role/list")
                .header(header::ORIGIN, origin)
                .header(header::AUTHORIZATION, authorization)
                .body(Body::empty())
                .unwrap(),
        )
        .await;
        assert_eq!(response.status(), expected);
    }

    let config = send(&router, Method::POST, "/api/system/config", Some(json!({}))).await;
    assert_eq!(config["role_id"], 0);
    assert_eq!(config["theme"], "light");
    let mut memories = json!([]);
    let mut profile = json!({});
    for (name, work) in [("远坂凛", "FATE"), ("林鹤", "春江旧事")] {
        for kind in ["profile", "memory"] {
            let started = send(
                &router,
                Method::POST,
                &format!("/api/character/workshop/{kind}-candidates/start"),
                Some(json!({"name":name,"source_work":work})),
            )
            .await;
            assert_eq!(started["status"], "ok");
            let task = started["data"]["task_id"].as_str().unwrap();
            let path = format!("/api/character/workshop/tasks/{task}");
            let poll = send(&router, Method::GET, &path, None).await;
            assert_eq!(poll["data"]["state"], "succeeded");
            assert_eq!(poll, started);
            let result = &poll["data"]["result"]["data"];
            let candidate = if kind == "profile" {
                &result["candidates_by_field"]["background"][0]
            } else {
                &result["memory_candidates"][0]["content"]
            }
            .as_str()
            .unwrap();
            assert!(candidate.contains(name) && candidate.contains(work));
            if name == "远坂凛" {
                assert!(candidate.contains("宝石"));
                if kind == "memory" {
                    memories = result["memory_candidates"].clone();
                } else {
                    for field in [
                        "background",
                        "speech_pattern",
                        "world_setting",
                        "extra_rules",
                    ] {
                        profile[field] = result["candidates_by_field"][field][0].clone();
                    }
                }
            }
        }
    }

    let created = send(
        &router,
        Method::POST,
        "/api/character/workshop/create",
        Some(json!({
            "creation_token":"test-create-rin","name":"远坂凛","source_work":"FATE",
            "profile":profile,
            "selected_memories":memories,"immersion":true,
        })),
    )
    .await;
    let role = created["data"]["character_id"].as_i64().unwrap();
    send(
        &router,
        Method::POST,
        "/api/role/save",
        Some(json!({
            "role_name":"第二位角色","source_work":"测试","interaction_mode":"remote",
        })),
    )
    .await;
    send(
        &router,
        Method::PUT,
        "/api/system/config",
        Some(json!({"role_id":role,"theme":"dark"})),
    )
    .await;
    let config = send(&router, Method::POST, "/api/system/config", Some(json!({}))).await;
    assert_eq!(config["role_id"], role);
    assert_eq!(config["role_name"], "远坂凛");
    assert_eq!(config["theme"], "dark");

    for path in [
        "relationship/policy",
        "relationship/aggregate",
        "relationship/cognition",
        "relationship/cognition/history",
        "relationship/debug",
        "chat/chapters",
        "memory/history",
        "memory/diaries",
        "schedule/today",
        "proactive/status",
        "proactive/preferences",
        "proactive/life-intensity",
        "proactive/interest-project",
        "proactive/sharing-capability",
        "proactive/deep-recall",
        "proactive/cost-estimate",
        "proactive/capability-tree",
        "proactive/life-snapshot",
        "tasks",
        "features/availability",
    ] {
        send(
            &router,
            Method::GET,
            &format!("/api/{path}?role_id={role}"),
            None,
        )
        .await;
    }
    let local_reference = format!("t2-local-media:{}", "a".repeat(64));
    let ack = send(
        &router,
        Method::POST,
        "/api/chat/send",
        Some(json!({
            "role_id": role, "user_input": local_reference, "client_operation_id": "browser-dev-message",
        })),
    )
    .await;
    let history = send(
        &router,
        Method::POST,
        "/api/chat/history",
        Some(json!({"role_id": role, "chapter_id": ack["chapter_id"]})),
    )
    .await;
    assert_eq!(
        history.as_array().unwrap().last().unwrap()["message"],
        local_reference
    );
    let scope = json!({"role_id":role,"chapter_id":ack["chapter_id"]});
    send(&router, Method::POST, "/api/chat/stop", Some(scope)).await;

    let response = call(
        router.clone(),
        Request::builder()
            .uri("/api/events/stream")
            .header(header::ORIGIN, ORIGIN)
            .header(header::AUTHORIZATION, AUTHORIZATION)
            .header("x-t2-dev-event-account", "browser-account")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()[header::CONTENT_TYPE],
        "text/event-stream"
    );
    let frame = response
        .into_body()
        .into_data_stream()
        .next()
        .await
        .unwrap()
        .unwrap();
    let frame = std::str::from_utf8(&frame).unwrap();
    assert!(frame.contains("humanized_reply_stopped"));
    assert!(frame.contains("\"account_id\":\"browser-account\""));

    let file = include_bytes!("../../../../frontend/public/brand/app-512.png");
    let metadata =
        json!({"fields":{},"files":[["file",{"name":"reference.png","length":file.len()}]]})
            .to_string();
    let mut encoded = (metadata.len() as u32).to_be_bytes().to_vec();
    encoded.extend(metadata.as_bytes());
    encoded.extend(file);
    let response = call(
        router.clone(),
        Request::builder()
            .method(Method::POST)
            .uri("/api/character/workshop/appearance/reference")
            .header(header::ORIGIN, ORIGIN)
            .header(header::AUTHORIZATION, AUTHORIZATION)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .body(Body::from(encoded))
            .unwrap(),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
    let value: Value = serde_json::from_slice(&bytes).unwrap();
    let url = value["data"]["data"]["reference"]["url"].as_str().unwrap();
    let response = call(
        router.clone(),
        Request::builder()
            .uri(url)
            .header(header::ORIGIN, ORIGIN)
            .header(header::AUTHORIZATION, AUTHORIZATION)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(response.headers()[header::CONTENT_TYPE], "image/png");
    assert_eq!(
        to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap()
            .as_ref(),
        file
    );
}
