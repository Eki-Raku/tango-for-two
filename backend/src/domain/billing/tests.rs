use serde_json::json;

use super::*;

// `04_account_credits_decimal.json`: use checked-in test values so the core
// suite also runs in build archives without the local acceptance documents.
#[test]
fn credits_precision_golden_cases() {
    for (input, formatted) in [
        (json!("0"), "0.00000000"),
        (json!("0.00000001"), "0.00000001"),
        (json!("1.5"), "1.50000000"),
        (json!("3000.00000000"), "3000.00000000"),
        (json!("1.000000000"), "1.00000000"),
        (json!("1e-8"), "0.00000001"),
        (json!("1e20"), "100000000000000000000.00000000"),
        (json!(-0.0), "0.00000000"),
    ] {
        let credits = Credits::from_json(&input).unwrap();
        assert_eq!(credits.to_string(), formatted);
        assert_eq!(serde_json::to_value(credits).unwrap(), formatted);
    }
    for invalid in [
        json!(true),
        json!(false),
        json!(-1),
        json!("0.000000001"),
        json!("NaN"),
        json!("Infinity"),
        json!("100000000000000000000.00000001"),
    ] {
        assert_eq!(
            Credits::from_json(&invalid),
            Err(CreditError::InvalidAmount)
        );
    }
}

#[test]
fn usage_unknown_does_not_invent_zero_and_byok_never_deducts() {
    let usage = UsageObservation::from_openai(
        &json!({"usage": {"prompt_tokens": 200, "completion_tokens": 100, "total_tokens": 300}}),
    );
    let fact = LocalUsageFact {
        request_id: RequestId::new(),
        outcome: AttemptOutcome::Succeeded,
        usage,
    };
    assert_eq!(fact.billing_source(), BillingSource::Custom);
    assert_eq!(fact.usage.total_tokens(), Some(300));
    assert_eq!(fact.platform_credits(), Credits::ZERO);
    let encoded = serde_json::to_string(&fact).unwrap();
    assert_eq!(
        serde_json::from_str::<LocalUsageFact>(&encoded).unwrap(),
        fact
    );

    for unsupported in [
        json!({}),
        json!({"choices":[]}),
        json!({"usage": {"prompt_tokens": true, "completion_tokens": 0}}),
        json!({"usage": {"prompt_tokens": 3, "completion_tokens": 1, "total_tokens": 1}}),
        json!({"usage": {"prompt_tokens": 1.0, "completion_tokens": 0}}),
        json!({"usage": {"prompt_tokens": 9223372036854775807_u64, "completion_tokens": 1}}),
    ] {
        assert_eq!(
            UsageObservation::from_openai(&unsupported),
            UsageObservation::Unknown
        );
    }
    assert_eq!(
        UsageObservation::from_anthropic(
            &json!({"usage": {"input_tokens": 40, "output_tokens": 20}})
        )
        .total_tokens(),
        Some(60)
    );
    assert_eq!(
        UsageObservation::from_openai(&json!({"usage": {"total_tokens": 0}})).total_tokens(),
        Some(0)
    );
}

#[test]
fn lost_official_response_requires_status_lookup_after_restarts() {
    let id = RequestId::new();
    let fallback = id.platform_fallback();
    assert_eq!(id.clone().platform_fallback(), fallback);
    assert_ne!(id, fallback);
    assert!("../../gateway/../../".parse::<RequestId>().is_err());
    assert_eq!(
        serde_json::from_value::<RequestId>(json!(id.as_str())).unwrap(),
        id
    );

    let ready = OfficialRequestState::Ready;
    assert_eq!(ready.next_action(), OfficialAction::Submit);
    let started = ready.begin_submit().unwrap();
    let restored = serde_json::from_value::<OfficialRequestState>(json!(started)).unwrap();
    assert_eq!(restored.next_action(), OfficialAction::Lookup);
    let missing = restored.observe(OfficialStatus::NotFound);
    assert_eq!(missing.next_action(), OfficialAction::Lookup);
    assert!(missing.begin_submit().is_none());
    let pending = missing.observe(OfficialStatus::Pending);
    let done = pending.observe(OfficialStatus::Succeeded);
    assert_eq!(done.next_action(), OfficialAction::None);
    assert_eq!(done.observe(OfficialStatus::Pending), done);
}

#[test]
fn authorized_fallback_is_one_way_and_rechecks_current_route() {
    let frozen = FallbackAuthorization {
        epoch: 5,
        connection_id: 9,
        connection_revision: 3,
    };
    for failure in [
        FallbackFailure::AuthFailed,
        FallbackFailure::AccessDenied,
        FallbackFailure::QuotaExhausted,
        FallbackFailure::RateLimited,
        FallbackFailure::Network,
        FallbackFailure::UpstreamTimeout,
        FallbackFailure::ImageResultUnknown,
        FallbackFailure::ImageProviderCooldown { eligible: true },
    ] {
        assert!(frozen.permits(Some(frozen), failure, false));
        assert!(!frozen.permits(Some(frozen), failure, true));
        assert!(!frozen.permits(None, failure, false));
        assert!(!frozen.permits(
            Some(FallbackAuthorization { epoch: 6, ..frozen }),
            failure,
            false
        ));
        assert!(!frozen.permits(
            Some(FallbackAuthorization {
                connection_revision: 4,
                ..frozen
            }),
            failure,
            false
        ));
    }
    assert!(!frozen.permits(Some(frozen), FallbackFailure::Ineligible, false));
    assert!(!frozen.permits(
        Some(frozen),
        FallbackFailure::ImageProviderCooldown { eligible: false },
        false
    ));
}
