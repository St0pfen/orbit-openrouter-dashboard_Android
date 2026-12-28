use serde_json::{json, Value};

#[derive(Debug, PartialEq)]
pub enum SseEvent {
    Delta { content: String, reasoning: String },
    Finish { finish_reason: String, usage: Value },
    Done,
    Error(String),
    Ignore,
}

fn price(model: &Value, key: &str) -> f64 {
    model["pricing"][key]
        .as_str()
        .and_then(|s| s.parse().ok())
        .or_else(|| model["pricing"][key].as_f64())
        .unwrap_or(0.0)
}

/// One upstream model reduced to the fields the phone UI shows.
pub fn trim_models(v: &Value) -> Vec<Value> {
    v["data"]
        .as_array()
        .map(|models| {
            models
                .iter()
                .map(|m| {
                    json!({
                        "id": m["id"],
                        "name": m["name"],
                        "context_length": m["context_length"],
                        "prompt": price(m, "prompt"),
                        "completion": price(m, "completion"),
                        "input_modalities": m["architecture"]["input_modalities"].as_array().cloned().unwrap_or_default(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Credit info reduced to what the header chip needs.
pub fn trim_key(v: &Value) -> Value {
    let d = &v["data"];
    json!({
        "usage": d["usage"],
        "usage_daily": d["usage_daily"],
        "usage_monthly": d["usage_monthly"],
        "limit": d["limit"],
        "limit_remaining": d["limit_remaining"],
    })
}

/// Parses one SSE line from an OpenRouter chat completion stream.
pub fn parse_event(line: &str) -> SseEvent {
    let Some(rest) = line.strip_prefix("data:") else {
        return SseEvent::Ignore;
    };
    let payload = rest.trim();
    if payload == "[DONE]" {
        return SseEvent::Done;
    }
    let Ok(v) = serde_json::from_str::<Value>(payload) else {
        return SseEvent::Ignore;
    };
    if let Some(err) = v.get("error") {
        let msg = err["message"]
            .as_str()
            .map(String::from)
            .unwrap_or_else(|| err.to_string());
        return SseEvent::Error(msg);
    }
    let Some(choice) = v["choices"].get(0) else {
        return SseEvent::Ignore;
    };
    if let Some(reason) = choice["finish_reason"].as_str() {
        return SseEvent::Finish {
            finish_reason: reason.to_string(),
            usage: v["usage"].clone(),
        };
    }
    let delta = &choice["delta"];
    let content = delta["content"].as_str().unwrap_or("").to_string();
    let reasoning = delta["reasoning"].as_str().unwrap_or("").to_string();
    if content.is_empty() && reasoning.is_empty() {
        return SseEvent::Ignore;
    }
    SseEvent::Delta { content, reasoning }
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
                "pricing": {"prompt": "0.000001", "completion": "0.000002", "image": "0"},
                "architecture": {"input_modalities": ["text", "image"]},
                "top_provider": {"context_length": 128000}
            },
            {
                "id": "m/two", "name": "Model Two", "description": "desc2",
                "context_length": 32000,
                "pricing": {"prompt": "0", "completion": "0"},
                "architecture": {"input_modalities": ["text"]}
            }
        ]});
        assert_eq!(
            trim_models(&upstream),
            vec![
                json!({
                    "id": "m/one", "name": "Model One", "context_length": 128000,
                    "prompt": 0.000001, "completion": 0.000002, "input_modalities": ["text", "image"]
                }),
                json!({
                    "id": "m/two", "name": "Model Two", "context_length": 32000,
                    "prompt": 0.0, "completion": 0.0, "input_modalities": ["text"]
                })
            ]
        );
    }

    #[test]
    fn trims_key_to_credit_fields() {
        let upstream = json!({"data": {
            "label": "secret-label", "usage": 1.5, "usage_daily": 0.25, "usage_monthly": 1.5,
            "limit": 10.0, "limit_remaining": 8.5, "is_free_tier": false
        }});
        assert_eq!(
            trim_key(&upstream),
            json!({"usage": 1.5, "usage_daily": 0.25, "usage_monthly": 1.5, "limit": 10.0, "limit_remaining": 8.5})
        );
    }

    #[test]
    fn parses_sse_events() {
        assert_eq!(
            parse_event("data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}"),
            SseEvent::Delta { content: "Hi".into(), reasoning: String::new() }
        );
        assert_eq!(
            parse_event("data: {\"choices\":[{\"delta\":{\"content\":\"\",\"reasoning\":\"think\"}}]}"),
            SseEvent::Delta { content: String::new(), reasoning: "think".into() }
        );
        assert_eq!(
            parse_event(
                "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":2,\"total_tokens\":7,\"cost\":0.0001}}"
            ),
            SseEvent::Finish {
                finish_reason: "stop".into(),
                usage: json!({"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7, "cost": 0.0001})
            }
        );
        assert_eq!(parse_event("data: [DONE]"), SseEvent::Done);
        assert_eq!(
            parse_event("data: {\"error\":{\"message\":\"boom\",\"code\":500}}"),
            SseEvent::Error("boom".into())
        );
        assert_eq!(parse_event(""), SseEvent::Ignore);
        assert_eq!(parse_event(": keep-alive"), SseEvent::Ignore);
    }
}
