//! Upstream HTTP error formatting shared by the preview and Tauri backends.
use serde_json::Value;

/// Parse a Retry-After header value given in seconds.
/// HTTP-date values are ignored (returns None); never negative.
pub fn retry_after_secs(value: Option<&str>) -> Option<u64> {
    let raw = value?.trim();
    if raw.is_empty() {
        return None;
    }
    raw.parse::<u64>().ok()
}

/// Extract OpenRouter's error message from a JSON error body.
pub fn body_error_message(body: &str) -> Option<String> {
    let v: Value = serde_json::from_str(body).ok()?;
    let msg = v["error"]["message"]
        .as_str()
        .or_else(|| v["error"].as_str())?;
    if msg.is_empty() {
        None
    } else {
        Some(msg.to_string())
    }
}

/// Format an upstream error for display. On 429 the Retry-After header (seconds)
/// is folded into the message so clients can show/back off on a clear hint.
pub fn format_http_error(status: u16, retry_after: Option<&str>, body: &str) -> String {
    let base = body_error_message(body).unwrap_or_else(|| {
        if status == 429 {
            "Rate limited".to_string()
        } else {
            format!("HTTP {status}")
        }
    });
    if status != 429 {
        return base;
    }
    match retry_after_secs(retry_after) {
        Some(secs) => format!("{base} — retry after {secs}s"),
        None => format!("{base} — try again shortly"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_retry_after_seconds_only() {
        assert_eq!(retry_after_secs(Some("3")), Some(3));
        assert_eq!(retry_after_secs(Some(" 12 ")), Some(12));
        assert_eq!(retry_after_secs(Some("0")), Some(0));
        assert_eq!(retry_after_secs(Some("-1")), None);
        assert_eq!(retry_after_secs(Some("Wed, 30 Dec 2026 12:00:10 GMT")), None);
        assert_eq!(retry_after_secs(Some("")), None);
        assert_eq!(retry_after_secs(None), None);
    }

    #[test]
    fn formats_429_with_retry_after_hint() {
        assert_eq!(
            format_http_error(429, Some("5"), r#"{"error":{"message":"Rate limit exceeded"}}"#),
            "Rate limit exceeded — retry after 5s"
        );
        assert_eq!(
            format_http_error(429, Some("2"), ""),
            "Rate limited — retry after 2s"
        );
    }

    #[test]
    fn formats_429_without_header_and_other_statuses() {
        assert_eq!(format_http_error(429, None, ""), "Rate limited — try again shortly");
        assert_eq!(
            format_http_error(400, Some("3"), r#"{"error":{"message":"Unknown model"}}"#),
            "Unknown model"
        );
        assert_eq!(format_http_error(502, None, "bad gateway"), "HTTP 502");
        assert_eq!(
            format_http_error(401, None, r#"{"error":"unauthorized"}"#),
            "unauthorized"
        );
    }
}
