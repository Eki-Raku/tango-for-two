//! Direct web search with the player's own key.
use std::{collections::HashSet, time::Duration};

use reqwest::header::{HeaderValue, ACCEPT_ENCODING};
use serde_json::{json, Value};

use super::{gateway::ProviderError, network};

pub async fn web_search(
    provider: &str,
    key: &str,
    query: &str,
) -> Result<Vec<Value>, ProviderError> {
    if !super::api_key_is_valid(key) {
        return Err(ProviderError::InvalidRequest);
    }
    let query: String = query.trim().chars().take(400).collect();
    let endpoint = match provider {
        "baidu" => "https://qianfan.baidubce.com/v2/ai_search/web_search",
        "brave" => "https://api.search.brave.com/res/v1/web/search",
        _ => return Err(ProviderError::InvalidRequest),
    };
    let url = network::endpoint(endpoint)?;
    let client = network::client(&url, Duration::from_secs(20)).await?;
    let (request, header, credential) = if provider == "baidu" {
        (
            client.post(url).json(&json!({
                "messages":[{"role":"user","content":query}],
                "search_source":"baidu_search_v2",
                "resource_type_filter":[{"type":"web","top_k":6}]
            })),
            "X-Appbuilder-Authorization",
            format!("Bearer {key}"),
        )
    } else {
        (
            client
                .get(url)
                .query(&[("q", query.as_str()), ("count", "6")]),
            "X-Subscription-Token",
            key.to_owned(),
        )
    };
    let mut credential =
        HeaderValue::from_str(&credential).map_err(|_| ProviderError::InvalidRequest)?;
    credential.set_sensitive(true);
    let data = tokio::time::timeout(Duration::from_secs(20), async {
        let mut response = request
            .header(header, credential)
            .header(ACCEPT_ENCODING, "identity")
            .send()
            .await
            .map_err(|_| ProviderError::DeliveryUnknown)?;
        if !response.status().is_success() {
            return Err(ProviderError::Http(response.status().as_u16()));
        }
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| ProviderError::DeliveryUnknown)?
        {
            if body.len() + chunk.len() > 2_000_000 {
                return Err(ProviderError::ResponseTooLarge);
            }
            body.extend_from_slice(&chunk);
        }
        serde_json::from_slice::<Value>(&body).map_err(|_| ProviderError::InvalidResponse)
    })
    .await
    .map_err(|_| ProviderError::DeliveryUnknown)??;
    sources(provider, &data)
}

fn sources(provider: &str, data: &Value) -> Result<Vec<Value>, ProviderError> {
    let rows = if provider == "baidu" {
        &data["references"]
    } else {
        &data["web"]["results"]
    };
    let mut seen = HashSet::new();
    let results: Vec<_> = rows
        .as_array()
        .ok_or(ProviderError::InvalidResponse)?
        .iter()
        .filter(|row| provider != "baidu" || row["type"] == "web")
        .filter_map(|row| {
            // Search evidence stays text. No result URL is fetched by the client.
            let url = url::Url::parse(row["url"].as_str()?).ok()?;
            if !matches!(url.scheme(), "http" | "https")
                || url.host_str().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
                || !seen.insert(url.to_string())
            {
                return None;
            }
            let title: String = row["title"]
                .as_str()
                .unwrap_or_default()
                .chars()
                .take(200)
                .collect();
            let field = if provider == "baidu" {
                "content"
            } else {
                "description"
            };
            let description: String = row[field]
                .as_str()
                .unwrap_or_default()
                .chars()
                .take(600)
                .collect();
            Some(json!({"url":url.as_str(),"title":title,"description":description}))
        })
        .take(6)
        .collect();
    if results.is_empty() {
        Err(ProviderError::InvalidResponse)
    } else {
        Ok(results)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_both_providers_and_deduplicates_sources() {
        let result = json!({"url":"https://example.org/a","title":"作品","description":"介绍"});
        assert_eq!(
            sources("brave", &json!({"web":{"results":[result,result]}}))
                .unwrap()
                .len(),
            1
        );
        let rows = json!({"references":[
            {"url":"https://example.org/image","type":"image"},
            {"url":"https://example.org/web","type":"web","content":"原文"},
            {"url":"file:///tmp/private","type":"web"}
        ]});
        assert_eq!(
            sources("baidu", &rows).unwrap(),
            vec![json!({
                "url":"https://example.org/web","title":"","description":"原文"
            })]
        );
    }
}
