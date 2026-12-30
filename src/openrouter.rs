use serde_json::{json, Value};

#[derive(Debug, PartialEq)]
pub enum SseEvent {
    Delta { content: String, reasoning: String, id: String },
    Finish { finish_reason: String, usage: Value, id: String },
    Annotations(Value),
    Done,
    Error(String),
    Ignore,
}

fn price(model: &Value, key: &str) -> Value {
    let raw = model["pricing"][key]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .or_else(|| model["pricing"][key].as_f64());
    match raw {
        Some(n) if n.is_finite() && n == -1.0 => json!(-1.0),
        Some(n) if n.is_finite() && n >= 0.0 => json!(n),
        _ => Value::Null,
    }
}

/// One upstream model reduced to the fields the phone UI shows.
pub fn trim_models(v: &Value) -> Vec<Value> {
    v["data"]
        .as_array()
        .map(|models| {
            models
                .iter()
                .map(|m| {
                    let mut out = json!({
                        "id": m["id"],
                        "name": m["name"],
                        "context_length": m["context_length"],
                        "prompt": price(m, "prompt"),
                        "completion": price(m, "completion"),
                        "request": price(m, "request"),
                        "input_modalities": m["architecture"]["input_modalities"].as_array().cloned().unwrap_or_default(),
                    });
                    if let Some(params) = m.get("supported_parameters").filter(|v| v.is_array()) {
                        out["supported_parameters"] = params.clone();
                    }
                    out
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Credit info reduced to what the header chip and account card show.
pub fn trim_key(v: &Value) -> Value {
    let d = &v["data"];
    json!({
        "usage": d["usage"],
        "usage_daily": d["usage_daily"],
        "usage_weekly": d["usage_weekly"],
        "usage_monthly": d["usage_monthly"],
        "limit": d["limit"],
        "limit_remaining": d["limit_remaining"],
        "label": d["label"],
        "is_management_key": d["is_management_key"],
        "is_provisioning_key": d["is_provisioning_key"],
        "limit_reset": d["limit_reset"],
        "expires_at": d["expires_at"],
        "is_free_tier": d["is_free_tier"],
        "include_byok_in_limit": d["include_byok_in_limit"],
        "byok_usage": d["byok_usage"],
        "byok_usage_daily": d["byok_usage_daily"],
        "byok_usage_weekly": d["byok_usage_weekly"],
        "byok_usage_monthly": d["byok_usage_monthly"],
    })
}

/// Account credits from GET /credits. Grant fields are only present when upstream sends them.
pub fn trim_credits(v: &Value) -> Value {
    let d = &v["data"];
    let mut out = json!({
        "total_credits": d["total_credits"],
        "total_usage": d["total_usage"],
    });
    if let Some(g) = d.get("grant_credits") {
        out["grant_credits"] = g.clone();
    }
    if let Some(g) = d.get("grant_usage") {
        out["grant_usage"] = g.clone();
    }
    out
}

/// One activity row (per date + model) from GET /activity.
pub fn trim_activity(v: &Value) -> Vec<Value> {
    v["data"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .map(|r| {
                    json!({
                        "date": r["date"],
                        "model": r["model"],
                        "provider_name": r["provider_name"],
                        "requests": r["requests"],
                        "prompt_tokens": r["prompt_tokens"],
                        "completion_tokens": r["completion_tokens"],
                        "reasoning_tokens": r["reasoning_tokens"],
                        "cached_tokens": r["cached_tokens"],
                        "byok_usage_inference": r["byok_usage_inference"],
                        "usage": r["usage"],
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Generation detail from GET /generation?id=.
pub fn trim_generation(v: &Value) -> Value {
    let d = &v["data"];
    let reasoning = if !d["tokens_reasoning"].is_null() {
        d["tokens_reasoning"].clone()
    } else {
        d["native_tokens_reasoning"].clone()
    };
    json!({
        "id": d["id"],
        "model": d["model"],
        "provider_name": d["provider_name"],
        "created_at": d["created_at"],
        "latency": d["latency"],
        "generation_time": d["generation_time"],
        "finish_reason": d["finish_reason"],
        "tokens_prompt": d["tokens_prompt"],
        "tokens_completion": d["tokens_completion"],
        "tokens_reasoning": reasoning,
        "usage": d["usage"],
        "streamed": d["streamed"],
        "cancelled": d["cancelled"],
        "is_byok": d["is_byok"],
    })
}

/// Parses one SSE line from an OpenRouter chat completion stream. Returns zero
/// or more events: a chunk may carry delta content together with finish_reason.
pub fn parse_event(line: &str) -> Vec<SseEvent> {
    let Some(rest) = line.strip_prefix("data:") else {
        return vec![SseEvent::Ignore];
    };
    let payload = rest.trim();
    if payload == "[DONE]" {
        return vec![SseEvent::Done];
    }
    let Ok(v) = serde_json::from_str::<Value>(payload) else {
        return vec![SseEvent::Ignore];
    };
    if let Some(err) = v.get("error").filter(|e| !e.is_null()) {
        let has_detail = err["message"].as_str().is_some() || !err["code"].is_null();
        if has_detail {
            let msg = err["message"]
                .as_str()
                .map(String::from)
                .unwrap_or_else(|| err.to_string());
            return vec![SseEvent::Error(msg)];
        }
    }
    let annotations = annotations_of(&v);
    let Some(choice) = v["choices"].get(0) else {
        return match annotations {
            Some(a) => vec![SseEvent::Annotations(a)],
            None => vec![SseEvent::Ignore],
        };
    };
    let delta = &choice["delta"];
    let content = delta["content"].as_str().unwrap_or("").to_string();
    let reasoning = delta["reasoning"].as_str().unwrap_or("").to_string();
    let id = v["id"].as_str().unwrap_or("").to_string();
    let mut events = Vec::new();
    if let Some(reason) = choice["finish_reason"].as_str() {
        if !content.is_empty() || !reasoning.is_empty() {
            events.push(SseEvent::Delta { content, reasoning, id: id.clone() });
        }
        events.push(SseEvent::Finish {
            finish_reason: reason.to_string(),
            usage: v["usage"].clone(),
            id: id.clone(),
        });
    } else if !content.is_empty() || !reasoning.is_empty() {
        events.push(SseEvent::Delta { content, reasoning, id });
    }
    if let Some(a) = annotations {
        events.push(SseEvent::Annotations(a));
    }
    if events.is_empty() {
        return vec![SseEvent::Ignore];
    }
    events
}

/// Collect url_citation / citations arrays from a stream chunk.
fn annotations_of(v: &Value) -> Option<Value> {
    let choice = v["choices"].get(0);
    let mut found: Vec<Value> = Vec::new();
    let delta = choice.map(|c| &c["delta"]);
    let message = choice.map(|c| &c["message"]);
    for holder in [delta, message, Some(v)].into_iter().flatten() {
        for key in ["annotations", "citations"] {
            if let Some(arr) = holder[key].as_array() {
                found.extend(arr.iter().cloned());
            }
        }
    }
    if found.is_empty() {
        None
    } else {
        Some(Value::Array(found))
    }
}

/// Server tools entry enabling OpenRouter web search.
pub fn web_search_tools() -> Value {
    json!([{"type": "openrouter:web_search"}])
}

/// Build the upstream /chat/completions request body for a streaming chat.
/// Always asks for usage in the final SSE chunk.
pub fn chat_request_body(
    model: &str,
    messages: &[Value],
    temperature: Option<f64>,
    max_completion_tokens: Option<u32>,
    tools: Option<Value>,
) -> Value {
    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "stream_options": {"include_usage": true},
    });
    if let Some(t) = temperature {
        body["temperature"] = json!(t);
    }
    if let Some(m) = max_completion_tokens {
        body["max_completion_tokens"] = json!(m);
    }
    if let Some(t) = tools.filter(|t| !t.is_null()) {
        body["tools"] = t;
    }
    body
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn trims_models_to_the_six_fields() {
        let upstream = json!({"data": [
            {
                "id": "m/one", "name": "Model One", "description": "desc",
                "context_length": 128000,
                "pricing": {"prompt": "0.000001", "completion": "0.000002", "request": "0", "image": "0"},
                "architecture": {"input_modalities": ["text", "image"]},
                "top_provider": {"context_length": 128000}
            },
            {
                "id": "m/two", "name": "Model Two", "description": "desc2",
                "context_length": 32000,
                "pricing": {"prompt": "0", "completion": "0", "request": "0"},
                "architecture": {"input_modalities": ["text"]}
            }
        ]});
        assert_eq!(
            trim_models(&upstream),
            vec![
                json!({
                    "id": "m/one", "name": "Model One", "context_length": 128000,
                    "prompt": 0.000001, "completion": 0.000002, "request": 0.0, "input_modalities": ["text", "image"]
                }),
                json!({
                    "id": "m/two", "name": "Model Two", "context_length": 32000,
                    "prompt": 0.0, "completion": 0.0, "request": 0.0, "input_modalities": ["text"]
                })
            ]
        );
    }

    #[test]
    fn trims_key_to_credit_fields() {
        let upstream = json!({"data": {
            "label": "secret-label", "usage": 1.5, "usage_daily": 0.25, "usage_weekly": 0.75,
            "usage_monthly": 1.5, "limit": 10.0, "limit_remaining": 8.5,
            "is_management_key": false, "is_provisioning_key": false, "limit_reset": "monthly",
            "expires_at": "2027-01-01T00:00:00Z", "is_free_tier": false,
            "include_byok_in_limit": true, "byok_usage": 0.42,
            "byok_usage_daily": 0.02, "byok_usage_weekly": 0.1, "byok_usage_monthly": 0.3,
            "extra": "ignored"
        }});
        assert_eq!(
            trim_key(&upstream),
            json!({
                "usage": 1.5, "usage_daily": 0.25, "usage_weekly": 0.75, "usage_monthly": 1.5,
                "limit": 10.0, "limit_remaining": 8.5,
                "label": "secret-label", "is_management_key": false, "is_provisioning_key": false,
                "limit_reset": "monthly", "expires_at": "2027-01-01T00:00:00Z",
                "is_free_tier": false, "include_byok_in_limit": true, "byok_usage": 0.42,
                "byok_usage_daily": 0.02, "byok_usage_weekly": 0.1, "byok_usage_monthly": 0.3
            })
        );
    }

    #[test]
    fn trims_credits_to_total_and_usage() {
        let upstream = json!({"data": {"total_credits": 70.0, "total_usage": 48.42}});
        assert_eq!(
            trim_credits(&upstream),
            json!({"total_credits": 70.0, "total_usage": 48.42})
        );
        let with_grant = json!({"data": {
            "total_credits": 70.0, "total_usage": 48.42,
            "grant_credits": 5.0, "grant_usage": 1.25, "extra": "ignored"
        }});
        assert_eq!(
            trim_credits(&with_grant),
            json!({
                "total_credits": 70.0, "total_usage": 48.42,
                "grant_credits": 5.0, "grant_usage": 1.25
            })
        );
    }

    #[test]
    fn trims_activity_rows_to_nine_fields() {
        let upstream = json!({"data": [
            {
                "date": "2026-12-28", "model": "m/one", "provider_name": "Provider One",
                "requests": 2, "prompt_tokens": 10, "completion_tokens": 5,
                "reasoning_tokens": 1, "cached_tokens": 3, "usage": 0.01,
                "endpoint_id": "ep", "byok_usage_inference": 0, "model_permaslug": "m/one"
            },
            {
                "date": "2026-12-27", "model": "m/two", "provider_name": "Provider Two",
                "requests": 1, "prompt_tokens": 7, "completion_tokens": 2,
                "reasoning_tokens": 0, "cached_tokens": 0, "usage": 0.002
            }
        ]});
        assert_eq!(
            trim_activity(&upstream),
            vec![
                json!({
                    "date": "2026-12-28", "model": "m/one", "provider_name": "Provider One",
                    "requests": 2, "prompt_tokens": 10, "completion_tokens": 5,
                    "reasoning_tokens": 1, "cached_tokens": 3, "usage": 0.01,
                    "byok_usage_inference": 0
                }),
                json!({
                    "date": "2026-12-27", "model": "m/two", "provider_name": "Provider Two",
                    "requests": 1, "prompt_tokens": 7, "completion_tokens": 2,
                    "reasoning_tokens": 0, "cached_tokens": 0, "usage": 0.002,
                    "byok_usage_inference": null
                })
            ]
        );
        assert_eq!(trim_activity(&json!({})), Vec::<Value>::new());
    }

    #[test]
    fn trims_generation_detail_to_fourteen_fields() {
        let upstream = json!({"data": {
            "id": "gen-abc", "model": "m/one", "provider_name": "Provider One",
            "created_at": "2026-12-29T10:00:00Z", "latency": 1.2, "generation_time": 0.8,
            "finish_reason": "stop", "tokens_prompt": 10, "tokens_completion": 5,
            "tokens_reasoning": 2, "usage": 0.01, "streamed": true, "cancelled": false,
            "is_byok": false, "request_id": "req-1", "extra": "ignored"
        }});
        assert_eq!(
            trim_generation(&upstream),
            json!({
                "id": "gen-abc", "model": "m/one", "provider_name": "Provider One",
                "created_at": "2026-12-29T10:00:00Z", "latency": 1.2, "generation_time": 0.8,
                "finish_reason": "stop", "tokens_prompt": 10, "tokens_completion": 5,
                "tokens_reasoning": 2, "usage": 0.01, "streamed": true, "cancelled": false,
                "is_byok": false
            })
        );
    }

    #[test]
    fn parses_sse_events() {
        assert_eq!(
            parse_event("data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}"),
            vec![SseEvent::Delta { content: "Hi".into(), reasoning: String::new(), id: String::new() }]
        );
        assert_eq!(
            parse_event("data: {\"id\":\"gen-abc\",\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}"),
            vec![SseEvent::Delta { content: "Hi".into(), reasoning: String::new(), id: "gen-abc".into() }]
        );
        assert_eq!(
            parse_event("data: {\"choices\":[{\"delta\":{\"content\":\"\",\"reasoning\":\"think\"}}]}"),
            vec![SseEvent::Delta { content: String::new(), reasoning: "think".into(), id: String::new() }]
        );
        assert_eq!(
            parse_event(
                "data: {\"id\":\"gen-9\",\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":2,\"total_tokens\":7,\"cost\":0.0001}}"
            ),
            vec![SseEvent::Finish {
                finish_reason: "stop".into(),
                usage: json!({"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7, "cost": 0.0001}),
                id: "gen-9".into()
            }]
        );
        assert_eq!(parse_event("data: [DONE]"), vec![SseEvent::Done]);
        assert_eq!(
            parse_event("data: {\"error\":{\"message\":\"boom\",\"code\":500}}"),
            vec![SseEvent::Error("boom".into())]
        );
        assert_eq!(parse_event(""), vec![SseEvent::Ignore]);
        assert_eq!(parse_event(": keep-alive"), vec![SseEvent::Ignore]);
    }

    #[test]
    fn finish_chunk_with_content_emits_delta_and_finish() {
        assert_eq!(
            parse_event(
                "data: {\"id\":\"gen-1\",\"choices\":[{\"delta\":{\"content\":\"Hi\",\"reasoning\":\"why\"},\"finish_reason\":\"stop\"}],\"usage\":{\"total_tokens\":7}}"
            ),
            vec![
                SseEvent::Delta {
                    content: "Hi".into(),
                    reasoning: "why".into(),
                    id: "gen-1".into()
                },
                SseEvent::Finish {
                    finish_reason: "stop".into(),
                    usage: json!({"total_tokens": 7}),
                    id: "gen-1".into()
                }
            ]
        );
    }

    #[test]
    fn chat_body_requests_stream_usage() {
        let msgs = vec![json!({"role": "user", "content": "hi"})];
        let body = chat_request_body("m/one", &msgs, None, None, None);
        assert_eq!(
            body,
            json!({
                "model": "m/one",
                "messages": msgs,
                "stream": true,
                "stream_options": {"include_usage": true}
            })
        );
        let opts = chat_request_body("m/one", &msgs, Some(0.5), Some(64), None);
        assert_eq!(opts["temperature"], json!(0.5));
        assert_eq!(opts["max_completion_tokens"], json!(64));
        assert_eq!(opts["stream_options"]["include_usage"], json!(true));
    }

    #[test]
    fn generation_falls_back_to_native_reasoning_tokens() {
        let upstream = json!({"data": {
            "id": "gen-nat", "tokens_prompt": 10, "tokens_completion": 5,
            "native_tokens_reasoning": 7
        }});
        assert_eq!(trim_generation(&upstream)["tokens_reasoning"], json!(7));
        let both = json!({"data": {
            "id": "gen-both", "tokens_reasoning": 2, "native_tokens_reasoning": 7
        }});
        assert_eq!(trim_generation(&both)["tokens_reasoning"], json!(2));
    }

    #[test]
    fn price_distinguishes_missing_and_variable_pricing() {
        let upstream = json!({"data": [
            {"id": "missing", "name": "Missing"},
            {"id": "bad", "name": "Bad", "pricing": {"prompt": "abc", "completion": null}},
            {"id": "var", "name": "Var", "pricing": {"prompt": "-1", "completion": "-1", "request": "-1"}},
            {"id": "free", "name": "Free", "pricing": {"prompt": "0", "completion": "0", "request": "0"}}
        ]});
        let out = trim_models(&upstream);
        assert_eq!(out[0]["prompt"], Value::Null);
        assert_eq!(out[0]["completion"], Value::Null);
        assert_eq!(out[0]["request"], Value::Null);
        assert_eq!(out[1]["prompt"], Value::Null);
        assert_eq!(out[1]["completion"], Value::Null);
        assert_eq!(out[2]["prompt"], json!(-1.0));
        assert_eq!(out[2]["request"], json!(-1.0));
        assert_eq!(out[3]["prompt"], json!(0.0));
        assert_eq!(out[3]["request"], json!(0.0));
    }

    #[test]
    fn null_error_is_not_an_error() {
        assert_eq!(
            parse_event("data: {\"error\":null,\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}"),
            vec![SseEvent::Delta { content: "Hi".into(), reasoning: String::new(), id: String::new() }]
        );
        assert_eq!(
            parse_event("data: {\"error\":{\"message\":\"boom\",\"code\":500}}"),
            vec![SseEvent::Error("boom".into())]
        );
    }

    #[test]
    fn chat_body_adds_web_search_tools_when_requested() {
        let msgs = vec![json!({"role": "user", "content": "hi"})];
        let body = chat_request_body("m/one", &msgs, None, None, Some(web_search_tools()));
        assert_eq!(
            body["tools"],
            json!([{"type": "openrouter:web_search"}])
        );
        let plain = chat_request_body("m/one", &msgs, None, None, None);
        assert!(plain.get("tools").is_none());
        let null_tools = chat_request_body("m/one", &msgs, None, None, Some(Value::Null));
        assert!(null_tools.get("tools").is_none());
    }

    #[test]
    fn trim_models_keeps_supported_parameters_when_upstream_has_them() {
        let upstream = json!({"data": [
            {"id": "m/tools", "name": "Tools", "supported_parameters": ["tools", "temperature"]},
            {"id": "m/plain", "name": "Plain"}
        ]});
        let out = trim_models(&upstream);
        assert_eq!(out[0]["supported_parameters"], json!(["tools", "temperature"]));
        assert!(out[1].get("supported_parameters").is_none());
    }

    #[test]
    fn parses_annotations_from_stream_delta() {
        let line = "data: {\"choices\":[{\"delta\":{\"content\":\"Hi\",\"annotations\":[{\"type\":\"url_citation\",\"url_citation\":{\"url\":\"https://example.com\",\"title\":\"Example\"}}]}}]}";
        assert_eq!(
            parse_event(line),
            vec![
                SseEvent::Delta { content: "Hi".into(), reasoning: String::new(), id: String::new() },
                SseEvent::Annotations(json!([{
                    "type": "url_citation",
                    "url_citation": {"url": "https://example.com", "title": "Example"}
                }]))
            ]
        );
        assert_eq!(
            parse_event("data: {\"choices\":[],\"annotations\":[{\"url\":\"https://a.test\"}]}"),
            vec![SseEvent::Annotations(json!([{"url": "https://a.test"}]))]
        );
    }
}
