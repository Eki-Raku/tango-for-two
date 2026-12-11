use std::{
    io::{Read, Write},
    net::{SocketAddr, TcpListener},
    sync::{mpsc, Arc},
    thread,
};

use rustls::{
    pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer},
    ServerConfig, ServerConnection, StreamOwned,
};

use super::*;

const CA: &[u8] = include_bytes!("fixtures/tls-test-ca.der");
const LEAF: &[u8] = include_bytes!("fixtures/tls-test-server.der");
// Public, synthetic loopback fixture key. Never included in a production binary.
const KEY: &[u8] = include_bytes!("fixtures/tls-test-server-key.der");
const HOST: &str = "provider.example.invalid";

fn server(respond: &'static str) -> (SocketAddr, thread::JoinHandle<Option<String>>) {
    server_holding_body(respond, None)
}

fn server_holding_body(
    respond: &'static str,
    release: Option<mpsc::Receiver<()>>,
) -> (SocketAddr, thread::JoinHandle<Option<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let handle = thread::spawn(move || {
        let (connection, _) = listener.accept().unwrap();
        connection
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let config =
            ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_no_client_auth()
                .with_single_cert(
                    vec![CertificateDer::from(LEAF)],
                    PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(KEY)),
                )
                .unwrap();
        let mut tls =
            StreamOwned::new(ServerConnection::new(Arc::new(config)).unwrap(), connection);
        let mut bytes = Vec::new();
        while !bytes.ends_with(b"\r\n\r\n") {
            let mut byte = [0];
            tls.read_exact(&mut byte).ok()?;
            bytes.push(byte[0]);
            if bytes.len() >= 8192 {
                return None;
            }
        }
        let length = std::str::from_utf8(&bytes)
            .ok()?
            .lines()
            .filter_map(|header| header.split_once(':'))
            .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
            .map_or(Some(0), |(_, value)| value.trim().parse::<usize>().ok())?;
        if length > BODY_LIMIT {
            return None;
        }
        let headers_end = bytes.len();
        bytes.resize(headers_end + length, 0);
        tls.read_exact(&mut bytes[headers_end..]).ok()?;
        let request = String::from_utf8(bytes).unwrap();
        tls.write_all(respond.as_bytes()).ok()?;
        tls.flush().ok()?;
        if let Some(release) = release {
            let _ = release.recv_timeout(Duration::from_secs(5));
        }
        Some(request)
    });
    (address, handle)
}

async fn send_fixture(host: &str, address: SocketAddr) -> Result<Response, ProviderError> {
    let url = Url::parse(&format!("https://{host}:{}/api/gateway", address.port())).unwrap();
    let client = network::tls_fixture_client(host, address, CA, Duration::from_secs(5));
    transmit(
        client,
        &url,
        Method::POST,
        bearer("synthetic").unwrap(),
        true,
        None,
        Some("request-1"),
    )
    .await
}

#[tokio::test]
async fn deadline_covers_receiving_body_and_retains_unknown_delivery() {
    let (release, wait) = mpsc::channel();
    let (address, provider) =
        server_holding_body("HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\n{", Some(wait));
    let url = Url::parse(&format!("https://{HOST}:{}/api/gateway", address.port())).unwrap();
    let client = network::tls_fixture_client(HOST, address, CA, Duration::from_secs(1));
    let failure = transmit(
        client,
        &url,
        Method::POST,
        bearer("synthetic").unwrap(),
        true,
        None,
        Some("request-2"),
    )
    .await
    .err()
    .unwrap();
    let _ = release.send(());
    let request = provider.join().unwrap().unwrap().to_ascii_lowercase();
    assert!(request.contains("idempotency-key: request-2\r\n"));
    assert!(matches!(failure, ProviderError::DeliveryUnknown));
    assert!(!failure.definitely_not_sent());
}

#[tokio::test]
async fn tls_hostname_and_pinned_redirect_policy() {
    let (address, provider) = server("HTTP/1.1 302 Found\r\nLocation: https://redirect.invalid/collect\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    assert!(matches!(
        send_fixture(HOST, address).await,
        Err(ProviderError::Redirect)
    ));
    let request = provider.join().unwrap().unwrap().to_ascii_lowercase();
    assert!(request.starts_with("post /api/gateway http/1.1\r\n"));
    assert!(request.contains("host: provider.example.invalid:"));
    assert!(request.contains("authorization: bearer synthetic\r\n"));
    assert!(request.contains("idempotency-key: request-1\r\n"));

    let (address, provider) = server("");
    assert!(matches!(
        send_fixture("another.example.invalid", address).await,
        Err(ProviderError::Connect)
    ));
    assert!(
        provider.join().unwrap().is_none(),
        "TLS hostname mismatch sent an HTTP request"
    );
}

#[tokio::test]
async fn refuses_oversized_tls_response_before_consuming_payload() {
    let (address, provider) =
        server("HTTP/1.1 200 OK\r\nContent-Length: 16777217\r\nConnection: close\r\n\r\n");
    assert!(matches!(
        send_fixture(HOST, address).await,
        Err(ProviderError::ResponseTooLarge)
    ));
    assert!(provider.join().unwrap().is_some());
}

#[tokio::test]
async fn account_usage_forbidden_and_access_catalog_use_the_expected_authenticated_routes() {
    let (address, received) =
        server("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    let gateway =
        OfficialGateway::for_backend(&format!("https://{HOST}:{}", address.port())).unwrap();
    let fixture = network::TlsFixture {
        host: HOST,
        address,
        ca: CA,
    };
    assert!(matches!(
        network::TLS_FIXTURE
            .scope(fixture, gateway.account_usage("synthetic"))
            .await,
        Err(ProviderError::Http(403))
    ));
    let usage_request = received.join().unwrap().unwrap();
    assert!(usage_request.starts_with("GET /api/personal-usage "));
    assert!(usage_request.contains("authorization: Bearer synthetic\r\n"));

    let (address, received) = server(concat!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n",
        "Content-Length: 72\r\nConnection: close\r\n\r\n",
        r#"{"code":200,"data":{"group":{"id":42},"platform_package":{"routes":[]}}}"#,
    ));
    let gateway =
        OfficialGateway::for_backend(&format!("https://{HOST}:{}", address.port())).unwrap();
    let fixture = network::TlsFixture {
        host: HOST,
        address,
        ca: CA,
    };
    let catalog = network::TLS_FIXTURE
        .scope(fixture, gateway.access_me("synthetic"))
        .await
        .unwrap();
    assert_eq!(
        catalog,
        json!({"group":{"id":42},"platform_package":{"routes":[]}})
    );
    let access_request = received.join().unwrap().unwrap();
    assert!(access_request.starts_with("GET /api/access/me "));
    assert!(access_request.contains("authorization: Bearer synthetic\r\n"));
}

#[tokio::test]
async fn saved_model_routes_reach_the_tls_server_with_protocol_specific_reasoning() {
    use crate::{
        domain::billing::RequestId,
        storage::model_gateway::{
            dispatch_custom_chat, register_gateway_request, resolve_model_route,
        },
        AccountDb, AccountGate, AccountScope, AccountStatus, SessionStamp,
    };
    use serde_json::json;

    struct TestDirectory(std::path::PathBuf);
    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let directory =
        TestDirectory(std::env::temp_dir().join(format!("t2-model-tls-{}", uuid::Uuid::new_v4())));
    let scope = AccountScope::new("https://example.invalid", "fixture").unwrap();
    let stamp = SessionStamp::new(scope.clone(), 1);
    let gate = AccountGate::default();
    gate.activate(stamp.clone(), AccountStatus::Active).unwrap();
    let db = AccountDb::open(&directory.0, scope).unwrap();

    for (protocol, intended, expected_model) in [
        ("openai", "chat", "parent-model"),
        ("anthropic", "diary", "diary-override"),
    ] {
        let (address, received) = server("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
        let id = RequestId::new();
        let base_url = format!("https://{HOST}:{}", address.port());
        db.write(&gate, &stamp, |tx| {
            tx.execute(
                "INSERT INTO local_model_connection(id,name,base_url,enabled,key_ref,protocol)
                 VALUES (1,'fixture',?1,1,'fixture-reference',?2)
                 ON CONFLICT(id) DO UPDATE SET base_url=excluded.base_url, protocol=excluded.protocol",
                (&base_url, protocol),
            )?;
            tx.execute(
                "INSERT INTO local_model_route VALUES (?1,'custom',1,?2,1,0)
                 ON CONFLICT(purpose) DO UPDATE SET model_name=excluded.model_name",
                (intended, expected_model),
            )?;
            register_gateway_request(tx, &id, &resolve_model_route(tx, "diary")?)
        }).unwrap();
        let payload = json!({
            "model": "ignored-caller-value", "max_tokens": 1024,
            "messages": [{"role": "user", "content": "测试日记"}],
        });
        network::TLS_FIXTURE
            .scope(
                network::TlsFixture {
                    host: HOST,
                    address,
                    ca: CA,
                },
                dispatch_custom_chat(&db, &gate, &stamp, &id, &payload, |_, _| {
                    Ok(Some("synthetic-key".into()))
                }),
            )
            .await
            .unwrap();

        let received = received.join().unwrap().unwrap();
        let (header, body) = received.split_once("\r\n\r\n").unwrap();
        let body: Value = serde_json::from_str(body).unwrap();
        assert_eq!(body["model"], expected_model);
        assert_eq!(body["messages"][0]["content"], "测试日记");
        if protocol == "openai" {
            assert!(header.starts_with("POST /v1/chat/completions "));
            assert!(header.contains("authorization: Bearer synthetic-key\r\n"));
            assert_eq!(body["reasoning_effort"], "medium");
            assert_eq!(body["max_completion_tokens"], 1024);
        } else {
            assert!(header.starts_with("POST /v1/messages "));
            assert!(header.contains("x-api-key: synthetic-key\r\n"));
            assert_eq!(body["thinking"]["type"], "adaptive");
            assert_eq!(body["output_config"]["effort"], "medium");
        }
    }
}

#[tokio::test]
async fn receipt_views_use_the_same_authenticated_request_identity() {
    for workshop_view in [false, true] {
        let (address, received) = server(concat!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n",
            "Content-Length: 173\r\nConnection: close\r\n\r\n",
            r#"{"code":200,"data":{"request_id":"original","status":"started","stage":"provider_model_not_found","http_status":503,"settled_credits":"0.00000000","result_available":false}}"#,
        ));
        let gateway =
            OfficialGateway::for_backend(&format!("https://{HOST}:{}", address.port())).unwrap();
        let fixture = network::TlsFixture { host: HOST, address, ca: CA };
        let path = if workshop_view {
            let detail = network::TLS_FIXTURE
                .scope(fixture, gateway.workshop_failure("synthetic", "original"))
                .await.unwrap();
            assert_eq!(detail["stage"], "provider_model_not_found");
            assert_eq!(detail["settled_credits"], "0.00000000");
            assert_eq!(detail["result_available"], false);
            "/api/model-gateway/requests/original?view=workshop_failure"
        } else {
            let status = network::TLS_FIXTURE
                .scope(fixture, gateway.lookup("synthetic", "original"))
                .await.unwrap();
            assert!(matches!(status, OfficialOutcome::Pending));
            "/api/model-gateway/requests/original"
        };
        let readback = received.join().unwrap().unwrap();
        assert!(readback.starts_with(&format!("GET {path} ")));
        assert!(readback.contains("authorization: Bearer synthetic\r\n"));
        assert!(!readback.contains("idempotency-key:"));
    }
}
