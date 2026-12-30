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
                        "output_modalities": m["architecture"]["output_modalities"].as_array().cloned().unwrap_or_default(),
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

fn trim_media_models(v: &Value) -> Vec<Value> {
    v["data"]
        .as_array()
        .map(|models| {
            models
                .iter()
                .map(|m| {
                    json!({
                        "id": m["id"],
                        "name": m["name"],
                        "description": m["description"],
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Image model list from GET /images/models.
pub fn trim_image_models(v: &Value) -> Vec<Value> {
    trim_media_models(v)
}

/// Video model list from GET /videos/models.
pub fn trim_video_models(v: &Value) -> Vec<Value> {
    trim_media_models(v)
}

fn media_request_body(model: &str, prompt: &str) -> Option<Value> {
    let model = model.trim();
    let prompt = prompt.trim();
    if model.is_empty() || prompt.is_empty() {
        return None;
    }
    Some(json!({"model": model, "prompt": prompt}))
}

/// Build the upstream POST /images body. Attached source images are sent as
/// input_references; blank/duplicate entries are ignored and the field is
/// omitted entirely when none remain.
pub fn image_request_body(model: &str, prompt: &str, references: &[String]) -> Option<Value> {
    let mut body = media_request_body(model, prompt)?;
    let mut urls: Vec<&str> = Vec::new();
    for raw in references {
        let url = raw.trim();
        if url.is_empty() || urls.contains(&url) {
            continue;
        }
        urls.push(url);
    }
    if !urls.is_empty() {
        let refs: Vec<Value> = urls
            .iter()
            .map(|u| json!({"type": "image_url", "image_url": {"url": u}}))
            .collect();
        body["input_references"] = Value::Array(refs);
    }
    Some(body)
}

/// Build the upstream POST /videos body.
pub fn video_request_body(model: &str, prompt: &str) -> Option<Value> {
    media_request_body(model, prompt)
}

/// Image results from POST /images: url or b64_json normalized to image URLs.
pub fn trim_images(v: &Value) -> Vec<String> {
    let Some(items) = v["data"].as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        if let Some(url) = item["url"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            out.push(url.to_string());
        } else if let Some(b64) = item["b64_json"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
            out.push(format!("data:image/png;base64,{b64}"));
        }
    }
    out
}

/// Video submit response trimmed to the fields the UI needs.
pub fn trim_video_submit(v: &Value) -> Value {
    json!({"id": v["id"], "status": v["status"]})
}

/// Video status response trimmed to {status, video_url?, error?}.
pub fn trim_video_status(v: &Value) -> Value {
    let status = v["status"].as_str().unwrap_or("").trim().to_ascii_lowercase();
    let mut out = json!({"status": status});
    if status == "completed" {
        if let Some(url) = v["unsigned_urls"]
            .as_array()
            .and_then(|a| a.first())
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            out["video_url"] = json!(url);
        }
    }
    let err = v["error"]
        .as_str()
        .or_else(|| v["error"]["message"].as_str())
        .or_else(|| v["message"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(e) = err {
        out["error"] = json!(e);
    }
    out
}

/// Accept an upstream polling_url only when it lives under the configured
/// OpenRouter origin + /videos/ prefix; returns the relative upstream path.
pub fn video_polling_path(v: &Value, base_url: &str) -> Option<String> {
    let raw = v["polling_url"].as_str()?.trim();
    let base = base_url.trim_end_matches('/');
    let prefix = format!("{base}/videos/");
    let rest = raw.strip_prefix(&prefix)?;
    if rest.is_empty()
        || rest.starts_with('/')
        || rest.contains("..")
        || rest.contains("//")
        || rest.chars().any(|c| c.is_whitespace() || c == '\\')
    {
        return None;
    }
    Some(format!("/videos/{rest}"))
}

/// Upstream path for GET /videos/{id}; rejects empty or unsafe ids.
pub fn video_status_path(id: &str) -> Option<String> {
    let id = id.trim();
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return None;
    }
    Some(format!("/videos/{id}"))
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

/// Preset list from GET /presets. Only fields the UI needs are kept.
pub fn trim_presets(v: &Value) -> Vec<Value> {
    v["data"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .map(|p| {
                    json!({
                        "id": p["id"],
                        "name": p["name"],
                        "slug": p["slug"],
                        "status": p["status"],
                        "model": p["designated_version"]["config"]["model"],
                        "created_at": p["created_at"],
                        "updated_at": p["updated_at"],
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Read-only key list from GET /keys (management key). Never exposes secrets.
pub fn trim_keys(v: &Value) -> Vec<Value> {
    v["data"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .map(|k| {
                    json!({
                        "hash": k["hash"],
                        "label": k["label"],
                        "usage": k["usage"],
                        "limit": k["limit"],
                        "limit_remaining": k["limit_remaining"],
                        "disabled": k["disabled"],
                        "expires_at": k["expires_at"],
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn encode_segment(v: &str) -> String {
    v.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Upstream path for GET /models/{author}/{slug}/endpoints. Strips a trailing
/// `:variant` suffix; returns None unless the id is a valid `author/slug`.
pub fn endpoint_path(model: &str) -> Option<String> {
    let base = model.trim().split(':').next().unwrap_or("");
    let mut parts = base.split('/');
    let author = parts.next().unwrap_or("");
    let slug = parts.next().unwrap_or("");
    if author.is_empty() || slug.is_empty() || parts.next().is_some() {
        return None;
    }
    let valid = |s: &str| {
        s.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '~'))
    };
    if !valid(author) || !valid(slug) {
        return None;
    }
    Some(format!(
        "/models/{}/{}/endpoints",
        encode_segment(author),
        encode_segment(slug)
    ))
}

/// Provider endpoint list for one model from GET /models/{author}/{slug}/endpoints,
/// reduced to the fields the model detail view shows.
pub fn trim_endpoints(v: &Value) -> Value {
    let d = &v["data"];
    let endpoints: Vec<Value> = d["endpoints"]
        .as_array()
        .map(|eps| {
            eps.iter()
                .map(|e| {
                    json!({
                        "name": e["name"],
                        "uptime_last_5m": e["uptime_last_5m"],
                        "uptime_last_30m": e["uptime_last_30m"],
                        "uptime_last_1d": e["uptime_last_1d"],
                        "latency_last_30m_p50": e["latency_last_30m"]["p50"],
                        "throughput_last_30m_p50": e["throughput_last_30m"]["p50"],
                        "quantization": e["quantization"],
                        "context_length": e["context_length"],
                        "max_completion_tokens": e["max_completion_tokens"],
                        "supported_parameters": e["supported_parameters"].as_array().cloned().unwrap_or_default(),
                        "pricing": {
                            "prompt": price(e, "prompt"),
                            "completion": price(e, "completion"),
                            "request": price(e, "request"),
                        },
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "id": d["id"],
        "name": d["name"],
        "endpoints": endpoints,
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

/// Stable opaque session id derived from a conversation id (FNV-1a 32-bit).
/// Matches UsageLib.sessionIdFor in web/lib.js; carries no user data.
pub fn session_id_for(conv_id: &str) -> String {
    let s = conv_id.trim();
    if s.is_empty() {
        return String::new();
    }
    let mut h: u32 = 2166136261;
    for b in s.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(16777619);
    }
    format!("orbit-{h:08x}")
}

/// Optional per-chat parameters; `None` fields are left out of the body.
#[derive(Debug, Clone, Default)]
pub struct ChatOptions {
    pub temperature: Option<f64>,
    pub max_completion_tokens: Option<u32>,
    pub top_p: Option<f64>,
    pub seed: Option<i64>,
    pub reasoning_effort: Option<String>,
    pub session_id: Option<String>,
    pub tools: Option<Value>,
    pub provider: Option<Value>,
}

/// Build the upstream /chat/completions request body for a streaming chat.
/// Always asks for usage in the final SSE chunk.
pub fn chat_request_body(model: &str, messages: &[Value], opts: &ChatOptions) -> Value {
    let mut body = json!({
        "model": model,
        "messages": messages,
        "stream": true,
        "stream_options": {"include_usage": true},
    });
    if let Some(t) = opts.temperature {
        body["temperature"] = json!(t);
    }
    if let Some(m) = opts.max_completion_tokens {
        body["max_completion_tokens"] = json!(m);
    }
    if let Some(p) = opts.top_p {
        body["top_p"] = json!(p);
    }
    if let Some(s) = opts.seed {
        body["seed"] = json!(s);
    }
    if let Some(e) = opts.reasoning_effort.as_deref() {
        if matches!(e, "low" | "medium" | "high") {
            body["reasoning"] = json!({"effort": e});
        }
    }
    if let Some(s) = opts.session_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        body["session_id"] = json!(s);
    }
    if let Some(t) = opts.tools.as_ref().filter(|t| !t.is_null()) {
        body["tools"] = t.clone();
    }
    if let Some(p) = opts.provider.as_ref().filter(|p| p.is_object()) {
        body["provider"] = p.clone();
    }
    body
}


/// Default STT/TTS models used by the compose dictation and read-aloud buttons.
pub const DEFAULT_STT_MODEL: &str = "openai/whisper-1";
pub const DEFAULT_TTS_MODEL: &str = "openai/gpt-4o-mini-tts";
pub const DEFAULT_TTS_VOICE: &str = "alloy";

/// Maps a recorded audio MIME type to the format name the transcription API expects.
fn audio_format_from_mime(mime: &str) -> Option<&'static str> {
    match mime.trim().to_ascii_lowercase().as_str() {
        "audio/webm" => Some("webm"),
        "audio/ogg" => Some("ogg"),
        "audio/mp4" | "audio/x-m4a" | "audio/m4a" => Some("m4a"),
        "audio/mpeg" | "audio/mp3" => Some("mp3"),
        "audio/wav" | "audio/x-wav" | "audio/wave" => Some("wav"),
        "audio/aac" => Some("aac"),
        "audio/flac" | "audio/x-flac" => Some("flac"),
        _ => None,
    }
}

fn is_base64(s: &str) -> bool {
    !s.is_empty()
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
}

/// Parses a `data:audio/...;base64,...` URL into `(format, base64 data)`.
pub fn parse_audio_data_url(url: &str) -> Option<(String, String)> {
    let raw = url.trim();
    let rest = raw.strip_prefix("data:")?;
    let (header, data) = rest.split_once(',')?;
    let mut parts = header.split(';');
    let mime = parts.next()?;
    if !parts.any(|p| p.trim().eq_ignore_ascii_case("base64")) {
        return None;
    }
    let format = audio_format_from_mime(mime)?;
    let data: String = data.chars().filter(|c| !c.is_whitespace()).collect();
    if !is_base64(&data) {
        return None;
    }
    Some((format.to_string(), data))
}

/// Builds the upstream /audio/transcriptions JSON body from an audio data URL.
pub fn transcription_request_body(audio_data_url: &str, model: Option<&str>) -> Option<Value> {
    let (format, data) = parse_audio_data_url(audio_data_url)?;
    let model = model.map(str::trim).filter(|m| !m.is_empty()).unwrap_or(DEFAULT_STT_MODEL);
    Some(json!({
        "model": model,
        "input_audio": { "data": data, "format": format },
    }))
}

/// Builds the upstream /audio/speech JSON body.
pub fn speech_request_body(input: &str, model: Option<&str>, voice: Option<&str>) -> Option<Value> {
    let input = input.trim();
    if input.is_empty() {
        return None;
    }
    let model = model.map(str::trim).filter(|m| !m.is_empty()).unwrap_or(DEFAULT_TTS_MODEL);
    let voice = voice.map(str::trim).filter(|v| !v.is_empty()).unwrap_or(DEFAULT_TTS_VOICE);
    Some(json!({
        "model": model,
        "voice": voice,
        "input": input,
        "response_format": "mp3",
    }))
}

/// Standard base64 encoding (no line breaks) for returning audio bytes as JSON.
pub fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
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
                "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
                "top_provider": {"context_length": 128000}
            }
        ]});
        let out = trim_models(&upstream);
        assert_eq!(
            out,
            vec![json!({
                "id": "m/one", "name": "Model One", "context_length": 128000,
                "prompt": 0.000001, "completion": 0.000002, "request": 0.0,
                "input_modalities": ["text", "image"], "output_modalities": ["text"]
            })]
        );
    }

    #[test]
    fn trims_credits_and_key_without_leaking_extras() {
        let credits = json!({"data": {"total_credits": 50.0, "total_usage": 3.5, "secret": "no"}});
        let c = trim_credits(&credits);
        assert_eq!(c["total_credits"], json!(50.0));
        assert_eq!(c["total_usage"], json!(3.5));
        assert!(c.get("secret").is_none());
        let key = json!({"data": {"label": "k", "limit": 10.0, "usage": 2.0, "limit_remaining": 8.0,
            "limit_reset": "monthly", "is_free_tier": false, "is_management_key": false,
            "usage_daily": 0.5, "expires_at": null, "extra": "no"}});
        let out = trim_key(&key);
        assert_eq!(out["limit_remaining"], json!(8.0));
        assert!(out.get("extra").is_none());
    }

    #[test]
    fn parses_sse_delta_finish_error() {
        let delta = parse_event("data: {\"choices\":[{\"delta\":{\"content\":\"Hi\",\"reasoning\":\"think\",\"reasoning_details\":[]}}],\"id\":\"gen-1\"}");
        assert_eq!(delta, vec![SseEvent::Delta { content: "Hi".into(), reasoning: "think".into(), id: "gen-1".into() }]);
        let finish = parse_event("data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"total_tokens\":7}}");
        assert_eq!(finish, vec![SseEvent::Finish { finish_reason: "stop".into(), usage: json!({"total_tokens": 7}), id: "".into() }]);
        let err = parse_event("data: {\"error\":{\"message\":\"boom\",\"code\":500}}");
        assert_eq!(err, vec![SseEvent::Error("boom".into())]);
        assert_eq!(parse_event("data: {\"error\":null,\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}"), vec![SseEvent::Delta { content: "Hi".into(), reasoning: "".into(), id: "".into() }]);
        assert_eq!(parse_event("data: [DONE]"), vec![SseEvent::Done]);
        assert_eq!(parse_event(": keep-alive"), vec![SseEvent::Ignore]);
    }

    #[test]
    fn parses_finish_chunk_with_content_from_earlier_revision() {
        let evs = parse_event("data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"},\"finish_reason\":\"stop\"}],\"usage\":{\"total_tokens\":7},\"id\":\"gen-1\"}");
        assert_eq!(
            evs,
            vec![
                SseEvent::Delta { content: "Hi".into(), reasoning: "".into(), id: "gen-1".into() },
                SseEvent::Finish { finish_reason: "stop".into(), usage: json!({"total_tokens": 7}), id: "gen-1".into() }
            ]
        );
    }

    #[test]
    fn chat_body_requests_stream_usage() {
        let msgs = vec![json!({"role": "user", "content": "hi"})];
        let body = chat_request_body("m/one", &msgs, &ChatOptions::default());
        assert_eq!(
            body,
            json!({
                "model": "m/one",
                "messages": msgs,
                "stream": true,
                "stream_options": {"include_usage": true}
            })
        );
        let opts = chat_request_body(
            "m/one",
            &msgs,
            &ChatOptions {
                temperature: Some(0.5),
                max_completion_tokens: Some(64),
                top_p: Some(0.9),
                seed: Some(7),
                reasoning_effort: Some("high".to_string()),
                session_id: None,
                tools: None,
                provider: None,
            },
        );
        assert_eq!(opts["temperature"], json!(0.5));
        assert_eq!(opts["max_completion_tokens"], json!(64));
        assert_eq!(opts["top_p"], json!(0.9));
        assert_eq!(opts["seed"], json!(7));
        assert_eq!(opts["reasoning"], json!({"effort": "high"}));
        assert_eq!(opts["stream_options"]["include_usage"], json!(true));
    }

    #[test]
    fn chat_body_forwards_session_id_only_when_non_empty() {
        let msgs = vec![json!({"role": "user", "content": "hi"})];
        let opts = |s: Option<&str>| ChatOptions { session_id: s.map(str::to_string), ..ChatOptions::default() };
        let with = chat_request_body("m/one", &msgs, &opts(Some("  orbit-38b29a05  ")));
        assert_eq!(with["session_id"], json!("orbit-38b29a05"));
        let blank = chat_request_body("m/one", &msgs, &opts(Some("   ")));
        assert!(blank.get("session_id").is_none());
        let none = chat_request_body("m/one", &msgs, &opts(None));
        assert!(none.get("session_id").is_none());
    }

    #[test]
    fn chat_body_forwards_provider_only_when_object() {
        let msgs = vec![json!({"role": "user", "content": "hi"})];
        let routing = json!({"sort": "price", "only": ["openai"], "data_collection": "deny"});
        let with = chat_request_body(
            "m/one",
            &msgs,
            &ChatOptions { provider: Some(routing.clone()), ..ChatOptions::default() },
        );
        assert_eq!(with["provider"], routing);
        let null = chat_request_body(
            "m/one",
            &msgs,
            &ChatOptions { provider: Some(Value::Null), ..ChatOptions::default() },
        );
        assert!(null.get("provider").is_none());
        let scalar = chat_request_body(
            "m/one",
            &msgs,
            &ChatOptions { provider: Some(json!("price")), ..ChatOptions::default() },
        );
        assert!(scalar.get("provider").is_none());
    }

    #[test]
    fn session_id_for_matches_js_and_hides_input() {
        assert_eq!(session_id_for("abc123"), "orbit-38b29a05");
        assert_eq!(session_id_for("conv-1"), "orbit-a8fecafd");
        assert_eq!(session_id_for("  abc123  "), "orbit-38b29a05");
        assert_eq!(session_id_for(""), "");
        assert_eq!(session_id_for("   "), "");
        assert_ne!(session_id_for("abc123"), session_id_for("abc124"));
        assert!(!session_id_for("secret-conv").contains("secret"));
    }

    #[test]
    fn chat_body_ignores_unknown_reasoning_effort() {
        let msgs = vec![json!({"role": "user", "content": "hi"})];
        let body = chat_request_body(
            "m/one",
            &msgs,
            &ChatOptions { reasoning_effort: Some("extreme".to_string()), ..ChatOptions::default() },
        );
        assert!(body.get("reasoning").is_none());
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
    fn trims_presets_and_keys_to_ui_fields() {
        let presets = json!({"data": [{
            "id": "p1", "name": "My Preset", "slug": "my-preset", "status": "active",
            "creator_user_id": "user-secret", "workspace_id": "ws",
            "designated_version": {"config": {"model": "m/one", "temperature": 0.5}},
            "created_at": "2026-04-20T10:00:00Z", "updated_at": "2026-04-21T10:00:00Z"
        }]});
        let out = trim_presets(&presets);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0], json!({
            "id": "p1", "name": "My Preset", "slug": "my-preset", "status": "active",
            "model": "m/one", "created_at": "2026-04-20T10:00:00Z",
            "updated_at": "2026-04-21T10:00:00Z"
        }));
        assert!(trim_presets(&json!({"data": null})).is_empty());

        let keys = json!({"data": [{
            "hash": "abc", "label": "Prod", "name": "My Key", "usage": 25.5,
            "limit": 100, "limit_remaining": 74.5, "disabled": false,
            "expires_at": "2027-12-31T23:59:59Z", "workspace_id": "ws",
            "creator_user_id": "user-secret"
        }]});
        let kout = trim_keys(&keys);
        assert_eq!(kout, vec![json!({
            "hash": "abc", "label": "Prod", "usage": 25.5, "limit": 100,
            "limit_remaining": 74.5, "disabled": false,
            "expires_at": "2027-12-31T23:59:59Z"
        })]);
        assert!(trim_keys(&json!({"data": []})).is_empty());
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
    fn endpoint_path_strips_variant_and_rejects_bad_ids() {
        assert_eq!(
            endpoint_path("m/one").as_deref(),
            Some("/models/m/one/endpoints")
        );
        assert_eq!(
            endpoint_path("deepseek/deepseek-v4.1-flash:free").as_deref(),
            Some("/models/deepseek/deepseek-v4.1-flash/endpoints")
        );
        assert_eq!(
            endpoint_path("m/one:online").as_deref(),
            Some("/models/m/one/endpoints")
        );
        for bad in ["", "m", "m/", "/one", "a/b/c", "a b/c", "m/one:"] {
            if bad == "m/one:" {
                // Stripping the empty variant still leaves a valid id.
                assert_eq!(endpoint_path(bad).as_deref(), Some("/models/m/one/endpoints"));
            } else {
                assert_eq!(endpoint_path(bad), None, "{bad:?}");
            }
        }
    }

    #[test]
    fn trims_endpoints_to_summary_fields() {
        let upstream = json!({"data": {
            "id": "m/one",
            "name": "Model One",
            "endpoints": [{
                "name": "Provider One",
                "provider_name": "provider_one",
                "context_length": 128000,
                "quantization": "fp8",
                "max_completion_tokens": 8192,
                "uptime_last_5m": 99.1,
                "uptime_last_30m": 98.7,
                "uptime_last_1d": 99.9,
                "latency_last_30m": {"p50": 1.2, "p95": 4.0},
                "throughput_last_30m": {"p50": 45.0, "p95": 80.0},
                "supported_parameters": ["temperature", "tools"],
                "pricing": {"prompt": "0.000001", "completion": "0.000002", "request": "0", "image": "0"},
                "stats": {"ignored": true}
            }]
        }});
        assert_eq!(
            trim_endpoints(&upstream),
            json!({
                "id": "m/one",
                "name": "Model One",
                "endpoints": [{
                    "name": "Provider One",
                    "uptime_last_5m": 99.1,
                    "uptime_last_30m": 98.7,
                    "uptime_last_1d": 99.9,
                    "latency_last_30m_p50": 1.2,
                    "throughput_last_30m_p50": 45.0,
                    "quantization": "fp8",
                    "context_length": 128000,
                    "max_completion_tokens": 8192,
                    "supported_parameters": ["temperature", "tools"],
                    "pricing": {"prompt": 0.000001, "completion": 0.000002, "request": 0.0}
                }]
            })
        );
        assert_eq!(
            trim_endpoints(&json!({})),
            json!({"id": null, "name": null, "endpoints": []})
        );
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
        let body = chat_request_body("m/one", &msgs, &ChatOptions { tools: Some(web_search_tools()), ..ChatOptions::default() });
        assert_eq!(
            body["tools"],
            json!([{"type": "openrouter:web_search"}])
        );
        let plain = chat_request_body("m/one", &msgs, &ChatOptions::default());
        assert!(plain.get("tools").is_none());
        let null_tools = chat_request_body("m/one", &msgs, &ChatOptions { tools: Some(Value::Null), ..ChatOptions::default() });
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

    #[test]
    fn audio_data_url_parsing_and_body_builders() {
        assert_eq!(
            parse_audio_data_url("data:audio/webm;codecs=opus;base64,QUJD"),
            Some(("webm".to_string(), "QUJD".to_string()))
        );
        assert_eq!(parse_audio_data_url("data:image/png;base64,QUJD"), None);
        assert_eq!(parse_audio_data_url("data:audio/webm,QUJD"), None);
        assert_eq!(parse_audio_data_url("data:audio/webm;base64,"), None);
        assert_eq!(parse_audio_data_url("QUJD"), None);

        assert_eq!(
            transcription_request_body("data:audio/mp4;base64,QUJD", None),
            Some(json!({
                "model": "openai/whisper-1",
                "input_audio": {"data": "QUJD", "format": "m4a"}
            }))
        );
        assert_eq!(
            transcription_request_body("data:audio/mpeg;base64,QUJD", Some("openai/whisper-large-v3-turbo"))
                .unwrap()["model"],
            json!("openai/whisper-large-v3-turbo")
        );
        assert_eq!(transcription_request_body("nope", None), None);

        assert_eq!(
            speech_request_body("  Hello  ", None, None),
            Some(json!({
                "model": "openai/gpt-4o-mini-tts",
                "voice": "alloy",
                "input": "Hello",
                "response_format": "mp3"
            }))
        );
        assert_eq!(speech_request_body("   ", None, None), None);
        assert_eq!(
            speech_request_body("Hi", Some("elevenlabs/eleven-v3"), Some("george")).unwrap()["voice"],
            json!("george")
        );
    }

    #[test]
    fn builds_image_and_video_request_bodies() {
        assert_eq!(
            image_request_body("img/one", "  a cat  ", &[]),
            Some(json!({"model": "img/one", "prompt": "a cat"}))
        );
        assert_eq!(image_request_body("img/one", "   ", &[]), None);
        assert_eq!(image_request_body("  ", "a cat", &[]), None);
        assert_eq!(
            video_request_body("vid/one", " a clip "),
            Some(json!({"model": "vid/one", "prompt": "a clip"}))
        );
        assert_eq!(video_request_body("vid/one", ""), None);
        assert_eq!(video_request_body("", "a clip"), None);
    }

    #[test]
    fn image_request_body_includes_only_sanitized_references() {
        let blank_refs = vec!["   ".to_string(), "".to_string()];
        assert_eq!(
            image_request_body("img/one", "a cat", &blank_refs),
            Some(json!({"model": "img/one", "prompt": "a cat"}))
        );
        let refs = vec![
            " data:image/png;base64,QUJD ".to_string(),
            "data:image/png;base64,QUJD".to_string(),
            "https://cdn.example/src.png".to_string(),
            "   ".to_string(),
        ];
        assert_eq!(
            image_request_body("img/one", "a cat", &refs),
            Some(json!({
                "model": "img/one",
                "prompt": "a cat",
                "input_references": [
                    {"type": "image_url", "image_url": {"url": "data:image/png;base64,QUJD"}},
                    {"type": "image_url", "image_url": {"url": "https://cdn.example/src.png"}}
                ]
            }))
        );
        assert_eq!(
            image_request_body("img/one", "  ", &["https://cdn.example/src.png".to_string()]),
            None
        );
        assert_eq!(
            image_request_body(" ", "a cat", &["https://cdn.example/src.png".to_string()]),
            None
        );
    }

    #[test]
    fn trims_image_and_video_models_to_three_fields() {
        let models = json!({"data": [
            {"id": "img/one", "name": "Img One", "description": "desc", "extra": "ignored"},
            {"id": "img/two", "name": "Img Two"}
        ]});
        assert_eq!(
            trim_image_models(&models),
            vec![
                json!({"id": "img/one", "name": "Img One", "description": "desc"}),
                json!({"id": "img/two", "name": "Img Two", "description": null})
            ]
        );
        assert_eq!(
            trim_video_models(&models),
            trim_image_models(&models)
        );
        assert!(trim_image_models(&json!({"data": []})).is_empty());
        assert!(trim_video_models(&json!({})).is_empty());
    }

    #[test]
    fn trims_image_urls_and_converts_b64_fallback() {
        let upstream = json!({"data": [
            {"url": "https://cdn.example/a.png"},
            {"b64_json": "QUJD"},
            {"url": ""},
            {},
            {"url": "https://cdn.example/b.jpg", "b64_json": "ignored"}
        ]});
        assert_eq!(
            trim_images(&upstream),
            vec![
                "https://cdn.example/a.png".to_string(),
                "data:image/png;base64,QUJD".to_string(),
                "https://cdn.example/b.jpg".to_string()
            ]
        );
        assert!(trim_images(&json!({"data": null})).is_empty());
        assert!(trim_images(&json!({})).is_empty());
    }

    #[test]
    fn trims_video_submit_and_status_with_polling_origin_allowlist() {
        assert_eq!(
            trim_video_submit(&json!({
                "id": "vid_123", "status": "queued", "polling_url": "https://openrouter.ai/api/v1/videos/vid_123",
                "extra": "ignored"
            })),
            json!({"id": "vid_123", "status": "queued"})
        );
        assert_eq!(
            trim_video_status(&json!({"status": "in_progress", "id": "vid_123"})),
            json!({"status": "in_progress"})
        );
        assert_eq!(
            trim_video_status(&json!({
                "status": "completed", "unsigned_urls": ["https://cdn.example/v.mp4"], "extra": 1
            })),
            json!({"status": "completed", "video_url": "https://cdn.example/v.mp4"})
        );
        let failed = trim_video_status(&json!({"status": "failed", "error": {"message": "boom"}}));
        assert_eq!(failed["status"], json!("failed"));
        assert_eq!(failed["error"], json!("boom"));

        let base = "https://openrouter.ai/api/v1";
        assert_eq!(
            video_polling_path(&json!({"polling_url": "https://openrouter.ai/api/v1/videos/vid_123"}), base).as_deref(),
            Some("/videos/vid_123")
        );
        assert_eq!(
            video_polling_path(&json!({"polling_url": "https://openrouter.ai/api/v1/videos/vid_123"}), "https://openrouter.ai/api/v1/").as_deref(),
            Some("/videos/vid_123")
        );
        assert_eq!(video_polling_path(&json!({"polling_url": "https://evil.example/api/v1/videos/vid_123"}), base), None);
        assert_eq!(video_polling_path(&json!({"polling_url": "http://openrouter.ai/api/v1/videos/vid_123"}), base), None);
        assert_eq!(video_polling_path(&json!({"polling_url": "https://openrouter.ai/api/v1/videos/../keys"}), base), None);
        assert_eq!(video_polling_path(&json!({"polling_url": "https://openrouter.ai/api/v1/models"}), base), None);
        assert_eq!(video_polling_path(&json!({}), base), None);
    }

    #[test]
    fn trim_models_includes_output_modalities() {
        let upstream = json!({"data": [
            {
                "id": "m/tts", "name": "TTS", "context_length": 10,
                "pricing": {"prompt": "0", "completion": "0", "request": "0"},
                "architecture": {"input_modalities": ["text"], "output_modalities": ["text", "audio"]}
            },
            {
                "id": "m/plain", "name": "Plain",
                "architecture": {"input_modalities": ["text"]}
            }
        ]});
        let out = trim_models(&upstream);
        assert_eq!(out[0]["output_modalities"], json!(["text", "audio"]));
        assert_eq!(out[1]["output_modalities"], json!([]));
    }

    #[test]
    fn base64_encodes_with_standard_padding() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"ID3"), "SUQz");
        assert_eq!(base64_encode(&[0, 255, 128, 1]), "AP+AAQ==");
    }
}
