use super::*;

#[test]
#[ignore = "requires actual Flask/PostgreSQL wire fixtures"]
fn official_gateway_flask_wire_fixtures() {
    let directory = std::path::PathBuf::from(std::env::var_os("T2_OFFICIAL_WIRE_DIR").unwrap());
    for (name, id, expected, status) in [
        ("submit_succeeded", "a", "succeeded", 200),
        ("lookup_succeeded", "a", "succeeded", 200),
        ("submit_uncertain", "b", "uncertain", 200),
        ("lookup_uncertain", "b", "uncertain", 200),
        ("lookup_missing", "c", "not_found", 404),
    ] {
        let body = std::fs::read(directory.join(format!("{name}.json"))).unwrap();
        let result = official_outcome(
            Response { status, body },
            &id.repeat(32),
            name.starts_with("lookup"),
        )
        .unwrap();
        let actual = match result {
            OfficialOutcome::Succeeded(result) => {
                assert!(result["choices"][0]["message"]["content"].is_string());
                "succeeded"
            }
            OfficialOutcome::Uncertain => "uncertain",
            OfficialOutcome::NotFound => "not_found",
            _ => "unexpected",
        };
        assert_eq!(actual, expected, "{name}");
    }
}

#[test]
fn official_envelope_binds_result_to_the_original_request() {
    let response = |id| Response {
        status: 200,
        body: serde_json::to_vec(&json!({
            "code": 200,
            "data": {"request_id": id, "status": "succeeded", "result": {"content": "synthetic"}}
        }))
        .unwrap(),
    };
    assert!(matches!(
        official_outcome(response("original"), "original", true),
        Ok(OfficialOutcome::Succeeded(_))
    ));
    assert!(matches!(
        official_outcome(response("different"), "original", true),
        Err(ProviderError::DeliveryUnknown)
    ));
}

#[test]
fn failed_receipts_project_only_allowlisted_fields() {
    let response = |failure: Value, reason: Option<&str>| Response {
        status: 200,
        body: serde_json::to_vec(&json!({
            "code": 200, "data": {"request_id": "original", "status": "failed",
                "failure": failure, "failure_reason": reason, "message": "must not escape"}
        }))
        .unwrap(),
    };
    let safe = json!({"stage":"provider_model_not_found","http_status":503,
        "provider_error_code":"model_not_found","model_name":"openrouter/vendor/model-1.0:free"});
    let mut failure = safe.clone();
    failure["provider_error"] = json!({"message":"must not escape"});
    failure["raw_body"] = json!("must not escape");
    for querying in [false, true] {
        let outcome = official_outcome(response(failure.clone(), None), "original", querying);
        assert!(
            matches!(outcome, Ok(OfficialOutcome::Failed(Some(detail))) if json!(detail) == safe)
        );
    }
    for invalid in [
        Value::Null,
        json!("provider_model_not_found"),
        json!({"stage":"unknown_stage","http_status":999,"provider_error_code":"secret_ascii_token",
               "model_name":"https://host.invalid/secret"}),
        json!({"stage":"request_failed\nraw","http_status":"503","provider_error_code":"模型不可用",
               "model_name":"raw message with spaces"}),
        json!({"model_name":"a".repeat(161)}),
    ] {
        let outcome = official_outcome(response(invalid, None), "original", false);
        assert!(matches!(outcome, Ok(OfficialOutcome::Failed(None))));
    }
    let boundary = json!({"model_name":"a".repeat(160)});
    assert_eq!(
        json!(OfficialFailureDetail::from_receipt(&boundary)),
        boundary
    );
    assert!(matches!(
        official_outcome(response(failure, Some("budget_paused")), "original", false),
        Ok(OfficialOutcome::BudgetPaused)
    ));
}

#[test]
fn workshop_receipt_projects_safe_diagnostic_and_billing_fields() {
    let response = |data: Value| Response {
        status: 200,
        body: serde_json::to_vec(&json!({"code":200,"data":data})).unwrap(),
    };
    let safe = json!({"stage":"provider_model_not_found","http_status":503,
        "provider_error_code":"model_not_found","model_name":"vendor/model-1.0",
        "settled_credits":"0.00000000","result_available":false});
    let mut data = safe.clone();
    data["request_id"] = json!("original");
    data["error"] = json!("raw response body");
    assert_eq!(
        parse_workshop_failure(response(data.clone()), "original").unwrap(),
        safe
    );
    assert!(parse_workshop_failure(response(data), "different").is_err());

    let unsafe_data = json!({"request_id":"original","stage":"raw response body","http_status":600,
        "provider_error_code":"raw_response_body","model_name":"raw response body",
        "settled_credits":"raw response body","result_available":"raw response body"});
    assert_eq!(
        parse_workshop_failure(response(unsafe_data), "original").unwrap(),
        json!({
            "stage":null,"http_status":null,"settled_credits":null,"result_available":null
        })
    );
}

#[test]
fn operations_do_not_change_origin_or_embed_credentials() {
    let base = ByokClient::new("https://provider.example.com/")
        .unwrap()
        .base;
    assert_eq!(
        model_endpoint(&base, "chat/completions").unwrap().as_str(),
        "https://provider.example.com/v1/chat/completions"
    );
    let gateway = OfficialGateway::new(
        "https://provider.example.com",
        "/api/requests",
        "/api/requests/",
    )
    .unwrap();
    assert_eq!(gateway.submit.path(), "/api/requests");
    for invalid in [
        "//another.invalid/request",
        "/../escape",
        "/a%2fb",
        "/a?query",
    ] {
        assert!(fixed_route(&base, invalid).is_err());
    }
    assert!(secret_header("invalid\nvalue").is_err());
    assert!(bearer("synthetic-secret").unwrap().is_sensitive());
}

#[test]
fn official_protocol_errors_leave_delivery_unknown() {
    for (status, body) in [
        (502, ""),
        (503, ""),
        (200, "<html>"),
        (200, r#"{"request_id":"abc","status":"uncertain"}"#),
        (
            200,
            r#"{"code":500,"data":{"request_id":"abc","status":"uncertain"}}"#,
        ),
        (
            200,
            r#"{"code":200,"data":{"request_id":"another","status":"succeeded","result":{}}}"#,
        ),
        (200, r#"{"code":200,"data":{"request_id":"abc","status":"succeeded"}}"#),
        (200, r#"{"code":200,"data":{"request_id":"abc","status":"unexpected"}}"#),
        (
            200,
            r#"{"code":200,"data":{"request_id":"abc","status":"uncertain","status":"started"}}"#,
        ),
    ] {
        for querying in [false, true] {
            let failure = official_outcome(
                Response {
                    status,
                    body: body.as_bytes().to_vec(),
                },
                "abc",
                querying,
            );
            assert!(
                matches!(failure, Err(ProviderError::DeliveryUnknown)),
                "{status} {body}"
            );
        }
    }
    assert!(!ProviderError::DeliveryUnknown.definitely_not_sent());
    assert!(ProviderError::UnsafeAddress.definitely_not_sent());
}

#[test]
fn authoritative_unknown_and_missing_are_distinct_from_proxy_errors() {
    let response = |status, body: &str| Response {
        status,
        body: body.as_bytes().to_vec(),
    };
    for querying in [false, true] {
        assert!(matches!(
            official_outcome(
                response(
                    200,
                    r#"{"code":200,"data":{"request_id":"abc","status":"uncertain"}}"#
                ),
                "abc",
                querying
            ),
            Ok(OfficialOutcome::Uncertain)
        ));
    }
    assert!(matches!(
        official_outcome(
            response(404, r#"{"code":404,"data":{"error_code":"COMMON-9001"}}"#),
            "abc",
            true
        ),
        Ok(OfficialOutcome::NotFound)
    ));
    assert!(matches!(
        official_outcome(
            response(404, "<html>missing proxy route</html>"),
            "abc",
            true
        ),
        Err(ProviderError::DeliveryUnknown)
    ));
}

#[test]
fn failure_receipts_never_infer_amount_or_result_from_http_status() {
    for status in [200, 400, 403, 404, 408, 429, 502, 503, 504] {
        for amount in [Value::Null, json!("0.00000000"), json!("0.00617200")] {
            for availability in [Value::Null, json!(false), json!(true)] {
                let data = json!({"request_id":"original","stage":"request_failed",
                    "http_status":status,"settled_credits":amount,"result_available":availability});
                let envelope = serde_json::to_vec(&json!({"code":200,"data":data})).unwrap();
                let response = || Response {
                    status: 200,
                    body: envelope.clone(),
                };
                assert!(parse_workshop_failure(response(), "unrelated").is_err());
                let actual = parse_workshop_failure(response(), "original").unwrap();
                assert_eq!(actual["http_status"], status);
                assert_eq!(actual["settled_credits"], amount);
                assert_eq!(
                    actual["result_available"],
                    availability.as_bool().map_or(Value::Null, Value::Bool)
                );
            }
        }
    }
}

#[test]
fn shared_rules_receipt_envelope() {
    let id = "00000000000000000000000000000096";
    let mut results = Vec::new();
    for code in [200, 201, 404] {
        for status in [json!("started"), json!("pending"), json!("succeeded"), json!("failed"),
                       json!("uncertain"), json!("not_found"), json!({"pending":null})] {
            for result in [json!(null), json!([1]), json!({"value":1})] {
                for request in [id, "00000000-0000-0000-0000-000000000096", "other"] {
                    let outcome = official_outcome(Response {
                        status: 200,
                        body: serde_json::to_vec(&json!({
                            "code":code, "data":{"request_id":request,"status":status,"result":result}
                        })).unwrap(),
                    }, id, true);
                    let expected = request == id && code == 200 && match status.as_str() {
                        Some("succeeded") => result.is_object(),
                        Some("started" | "pending" | "failed" | "uncertain") => true,
                        _ => false,
                    };
                    assert_eq!(outcome.is_ok(), expected);
                    results.push(outcome.is_ok());
                }
            }
        }
    }
    for status in [404, 405] {
        for code in [json!(404), json!(404.0), json!("404")] {
            for reason in ["COMMON-9001", "NOT-FOUND"] {
                let outcome = official_outcome(Response {
                    status,
                    body: serde_json::to_vec(&json!({"code":code,"data":{"error_code":reason}})).unwrap(),
                }, id, true);
                let missing = matches!(outcome, Ok(OfficialOutcome::NotFound));
                assert_eq!(missing, status == 404 && code == json!(404) && reason == "COMMON-9001");
                results.push(missing);
            }
        }
    }
    println!("SHARED_RULES client-receipt: {}", json!(results));
}
