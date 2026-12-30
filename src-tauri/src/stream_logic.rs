//! Pure logic for the Tauri chat stream: no tauri dependency, unit-tested on the host.
use openrouter_mobile::openrouter::{parse_event, SseEvent};
use serde::Serialize;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::sync::Notify;

/// Maximum time to wait for the next upstream chunk before aborting a stream.
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(90);

/// Cancellation handle for one chat stream. Keeps an `AtomicBool` for cheap
/// flag checks and pairs it with a `Notify` so cancelling wakes a pending
/// `chunks.next().await` immediately.
#[derive(Debug, Default)]
pub struct CancelToken {
    flag: AtomicBool,
    notify: Notify,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    /// Token that starts out already cancelled.
    pub fn from_flag(cancelled: bool) -> Self {
        Self {
            flag: AtomicBool::new(cancelled),
            notify: Notify::new(),
        }
    }

    pub fn cancel(&self) {
        if !self.flag.swap(true, Ordering::AcqRel) {
            self.notify.notify_waiters();
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::Acquire)
    }

    /// Resolves as soon as `cancel()` is called or the flag is already set.
    pub async fn cancelled(&self) {
        if self.is_cancelled() {
            return;
        }
        let notified = self.notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if self.is_cancelled() {
            return;
        }
        notified.await;
    }
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum StreamEvent {
    Delta { content: String, reasoning: String, id: String },
    Finish { finish_reason: String, usage: Value, id: String },
    Annotations { annotations: Value },
    Error { message: String },
    Done,
}

/// Maps one parsed SSE event to a channel event. `Done`/`Ignore` map to `None`
/// because the stream loop always emits exactly one `Done` at the end.
pub fn map_event(ev: SseEvent) -> Option<StreamEvent> {
    match ev {
        SseEvent::Delta { content, reasoning, id } => Some(StreamEvent::Delta { content, reasoning, id }),
        SseEvent::Finish { finish_reason, usage: _, id: _ } if finish_reason == "error" => {
            Some(StreamEvent::Error { message: "stream ended with error".to_string() })
        }
        SseEvent::Finish { finish_reason, usage, id } => {
            Some(StreamEvent::Finish { finish_reason, usage, id })
        }
        SseEvent::Annotations(annotations) => Some(StreamEvent::Annotations { annotations }),
        SseEvent::Error(message) => Some(StreamEvent::Error { message }),
        SseEvent::Done | SseEvent::Ignore => None,
    }
}

/// Extracts the OpenRouter error message from a non-200 response body.
pub fn error_message(status: u16, body: &str) -> String {
    let msg = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| {
            v["error"]["message"]
                .as_str()
                .or_else(|| v["error"].as_str())
                .map(String::from)
        })
        .unwrap_or_default();
    if msg.is_empty() {
        format!("HTTP {status}")
    } else {
        msg
    }
}

/// Consumes upstream SSE byte chunks, emitting mapped events. Cancellation,
/// idle timeout and incoming chunks race in a `tokio::select!`, so Stop and
/// stalled upstreams return promptly even while `chunks.next()` is pending.
/// Stops at `[DONE]` without waiting for EOF; a silent EOF without `[DONE]` or
/// a `finish_reason` is reported as an error. Always emits exactly one `Done`.
pub async fn pump<S, F>(chunks: S, cancel: &CancelToken, emit: F) -> Result<(), String>
where
    S: futures_util::Stream<Item = Result<Vec<u8>, String>>,
    F: FnMut(StreamEvent) -> Result<(), String>,
{
    pump_with_idle(chunks, cancel, IDLE_TIMEOUT, emit).await
}

/// Same as [`pump`] with a custom idle timeout (used by tests).
pub async fn pump_with_idle<S, F>(
    chunks: S,
    cancel: &CancelToken,
    idle: Duration,
    mut emit: F,
) -> Result<(), String>
where
    S: futures_util::Stream<Item = Result<Vec<u8>, String>>,
    F: FnMut(StreamEvent) -> Result<(), String>,
{
    use futures_util::StreamExt;
    let mut chunks = Box::pin(chunks);
    let mut buf: Vec<u8> = Vec::new();
    let mut idle_timed_out = false;
    let mut finished = false;
    let mut done = false;
    'outer: loop {
        if cancel.is_cancelled() {
            break;
        }
        let next = tokio::select! {
            biased;
            _ = cancel.cancelled() => break,
            next = chunks.next() => next,
            _ = tokio::time::sleep(idle) => {
                emit(StreamEvent::Error { message: "stream idle timeout".to_string() })?;
                idle_timed_out = true;
                break;
            }
        };
        let Some(chunk) = next else { break };
        match chunk {
            Ok(bytes) => buf.extend_from_slice(&bytes),
            Err(message) => {
                emit(StreamEvent::Error { message })?;
                finished = true;
                break;
            }
        }
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line = String::from_utf8_lossy(&buf[..pos]).into_owned();
            buf.drain(..=pos);
            for ev in parse_event(&line) {
                let is_finish = matches!(ev, SseEvent::Finish { .. });
                let is_done = matches!(ev, SseEvent::Done);
                if let Some(mapped) = map_event(ev) {
                    emit(mapped)?;
                }
                if is_finish {
                    finished = true;
                }
                if is_done {
                    if !done {
                        emit(StreamEvent::Done)?;
                        done = true;
                    }
                    break 'outer;
                }
            }
            if cancel.is_cancelled() {
                break 'outer;
            }
        }
    }
    if !cancel.is_cancelled() && !idle_timed_out && !done && !buf.is_empty() {
        let line = String::from_utf8_lossy(&buf).into_owned();
        for ev in parse_event(&line) {
            let is_finish = matches!(ev, SseEvent::Finish { .. });
            let is_done = matches!(ev, SseEvent::Done);
            if let Some(mapped) = map_event(ev) {
                emit(mapped)?;
            }
            if is_finish {
                finished = true;
            }
            if is_done {
                if !done {
                    emit(StreamEvent::Done)?;
                    done = true;
                }
                break;
            }
        }
    }
    if !done {
        if !cancel.is_cancelled() && !idle_timed_out && !finished {
            emit(StreamEvent::Error {
                message: "stream ended unexpectedly".to_string(),
            })?;
        }
        emit(StreamEvent::Done)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::stream;
    use serde_json::json;
    use std::sync::Arc;

    async fn collect(events: Vec<Result<Vec<u8>, String>>, cancelled: &CancelToken) -> Vec<Value> {
        let mut out = Vec::new();
        pump(stream::iter(events), cancelled, |ev| {
            out.push(serde_json::to_value(&ev).unwrap());
            Ok(())
        })
        .await
        .unwrap();
        out
    }

    #[test]
    fn maps_delta_finish_error() {
        assert_eq!(
            serde_json::to_value(map_event(SseEvent::Delta {
                content: "Hi".into(),
                reasoning: "think".into(),
                id: "gen-abc".into(),
            }))
            .unwrap(),
            json!({"type": "delta", "content": "Hi", "reasoning": "think", "id": "gen-abc"})
        );
        assert_eq!(
            serde_json::to_value(map_event(SseEvent::Finish {
                finish_reason: "stop".into(),
                usage: json!({"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7, "cost": 0.0001}),
                id: "gen-abc".into(),
            }))
            .unwrap(),
            json!({
                "type": "finish",
                "finish_reason": "stop",
                "usage": {"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7, "cost": 0.0001},
                "id": "gen-abc"
            })
        );
        assert_eq!(
            serde_json::to_value(map_event(SseEvent::Error("boom".into()))).unwrap(),
            json!({"type": "error", "message": "boom"})
        );
        assert_eq!(map_event(SseEvent::Done), None);
        assert_eq!(map_event(SseEvent::Ignore), None);
    }

    #[test]
    fn finish_reason_error_becomes_error_event() {
        let ev = map_event(SseEvent::Finish {
            finish_reason: "error".into(),
            usage: Value::Null,
            id: String::new(),
        })
        .unwrap();
        assert!(matches!(ev, StreamEvent::Error { .. }));
    }

    #[test]
    fn error_message_extracts_openrouter_error_body() {
        assert_eq!(
            error_message(400, r#"{"error":{"message":"Unknown model","code":400}}"#),
            "Unknown model"
        );
        assert_eq!(error_message(502, "bad gateway"), "HTTP 502");
        assert_eq!(error_message(401, r#"{"error":"unauthorized"}"#), "unauthorized");
    }

    #[tokio::test]
    async fn pump_maps_stream_and_emits_one_done() {
        let cancelled = CancelToken::new();
        let events = collect(
            vec![
                Ok(b"data: {\"id\":\"gen-xyz\",\"choices\":[{\"delta\":{\"reasoning\":\"hmm\"}}]}\n\n".to_vec()),
                Ok(b"data: {\"id\":\"gen-xyz\",\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n".to_vec()),
                Ok(b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"total_tokens\":7}}\n".to_vec()),
                Ok(b"data: [DONE]\n".to_vec()),
            ],
            &cancelled,
        )
        .await;
        assert_eq!(
            events,
            vec![
                json!({"type": "delta", "content": "", "reasoning": "hmm", "id": "gen-xyz"}),
                json!({"type": "delta", "content": "Hi", "reasoning": "", "id": "gen-xyz"}),
                json!({"type": "finish", "finish_reason": "stop", "usage": {"total_tokens": 7}, "id": ""}),
                json!({"type": "done"}),
            ]
        );
    }

    #[tokio::test]
    async fn pump_reports_mid_stream_error_chunk() {
        let cancelled = CancelToken::new();
        let events = collect(
            vec![
                Ok(b"data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n".to_vec()),
                Ok(b"data: {\"error\":{\"message\":\"provider died\",\"code\":502}}\n".to_vec()),
                Ok(b"data: [DONE]\n".to_vec()),
            ],
            &cancelled,
        )
        .await;
        assert_eq!(
            events,
            vec![
                json!({"type": "delta", "content": "Hi", "reasoning": "", "id": ""}),
                json!({"type": "error", "message": "provider died"}),
                json!({"type": "done"}),
            ]
        );
    }

    #[tokio::test]
    async fn pump_handles_split_chunks_and_multibyte() {
        let cancelled = CancelToken::new();
        let line = "data: {\"choices\":[{\"delta\":{\"content\":\"Grüße\"}}]}\n\ndata: [DONE]\n";
        let bytes = line.as_bytes().to_vec();
        let events = collect(
            vec![Ok(bytes[..10].to_vec()), Ok(bytes[10..].to_vec())],
            &cancelled,
        )
        .await;
        assert_eq!(
            events,
            vec![
                json!({"type": "delta", "content": "Grüße", "reasoning": "", "id": ""}),
                json!({"type": "done"}),
            ]
        );
    }

    #[tokio::test]
    async fn cancel_flag_stops_the_loop_and_still_emits_done() {
        let cancelled = CancelToken::from_flag(true);
        let events = collect(
            vec![
                Ok(b"data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n".to_vec()),
                Ok(b"data: [DONE]\n".to_vec()),
            ],
            &cancelled,
        )
        .await;
        assert_eq!(events, vec![json!({"type": "done"})]);
    }

    #[tokio::test]
    async fn upstream_read_error_becomes_error_event() {
        let cancelled = CancelToken::new();
        let events = collect(vec![Err("connection reset".into())], &cancelled).await;
        assert_eq!(
            events,
            vec![
                json!({"type": "error", "message": "connection reset"}),
                json!({"type": "done"}),
            ]
        );
    }
    #[tokio::test]
    async fn cancel_wakes_pending_stream_promptly_and_emits_one_done() {
        let token = Arc::new(CancelToken::new());
        let wake = token.clone();
        let canceller = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            wake.cancel();
        });
        let chunks = stream::pending::<Result<Vec<u8>, String>>();
        let mut out = Vec::new();
        tokio::time::timeout(Duration::from_millis(500), pump(chunks, &token, |ev| {
            out.push(serde_json::to_value(&ev).unwrap());
            Ok(())
        }))
        .await
        .expect("cancel must wake a pending stream")
        .unwrap();
        canceller.await.unwrap();
        assert_eq!(out, vec![json!({"type": "done"})]);
    }

    #[tokio::test]
    async fn idle_timeout_emits_error_and_done() {
        let token = CancelToken::new();
        let chunks = stream::pending::<Result<Vec<u8>, String>>();
        let mut out = Vec::new();
        pump_with_idle(chunks, &token, Duration::from_millis(30), |ev| {
            out.push(serde_json::to_value(&ev).unwrap());
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(
            out,
            vec![
                json!({"type": "error", "message": "stream idle timeout"}),
                json!({"type": "done"}),
            ]
        );
    }

    #[tokio::test]
    async fn done_stops_pump_immediately_without_reading_more() {
        let cancelled = CancelToken::new();
        let events = collect(
            vec![
                Ok(b"data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\ndata: [DONE]\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"late\"}}]}\n".to_vec()),
                Err("should not be read after DONE".into()),
            ],
            &cancelled,
        )
        .await;
        assert_eq!(
            events,
            vec![
                json!({"type": "delta", "content": "Hi", "reasoning": "", "id": ""}),
                json!({"type": "done"}),
            ]
        );
    }

    #[tokio::test]
    async fn idle_timeout_resets_on_each_chunk() {
        let token = CancelToken::new();
        let chunks = stream::unfold(0u8, |n| async move {
            if n >= 4 {
                return None;
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
            let line = if n == 3 {
                b"data: [DONE]\n".to_vec()
            } else {
                b"data: {\"choices\":[{\"delta\":{\"content\":\"x\"}}]}\n".to_vec()
            };
            Some((Ok(line), n + 1))
        });
        let mut out = Vec::new();
        pump_with_idle(chunks, &token, Duration::from_millis(60), |ev| {
            out.push(serde_json::to_value(&ev).unwrap());
            Ok(())
        })
        .await
        .unwrap();
        assert!(out.iter().all(|v| v["type"] != json!("error")), "no idle error expected: {out:?}");
        assert_eq!(out.last(), Some(&json!({"type": "done"})));
        assert_eq!(out.iter().filter(|v| v["type"] == json!("delta")).count(), 3);
    }

    #[tokio::test]
    async fn eof_without_done_or_finish_is_an_error() {
        let cancelled = CancelToken::new();
        let events = collect(
            vec![Ok(b"data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n".to_vec())],
            &cancelled,
        )
        .await;
        assert_eq!(
            events,
            vec![
                json!({"type": "delta", "content": "Hi", "reasoning": "", "id": ""}),
                json!({"type": "error", "message": "stream ended unexpectedly"}),
                json!({"type": "done"}),
            ]
        );
    }

    #[tokio::test]
    async fn truncated_trailing_json_is_an_error() {
        let cancelled = CancelToken::new();
        let events = collect(
            vec![Ok(b"data: {\"choices\":[{\"delta\":{\"content\":\"Hi\"}}]}\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"tru".to_vec())],
            &cancelled,
        )
        .await;
        assert_eq!(
            events,
            vec![
                json!({"type": "delta", "content": "Hi", "reasoning": "", "id": ""}),
                json!({"type": "error", "message": "stream ended unexpectedly"}),
                json!({"type": "done"}),
            ]
        );
    }

    #[tokio::test]
    async fn eof_after_finish_reason_is_not_an_error() {
        let cancelled = CancelToken::new();
        let events = collect(
            vec![Ok(b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"total_tokens\":7}}\n".to_vec())],
            &cancelled,
        )
        .await;
        assert_eq!(
            events,
            vec![
                json!({"type": "finish", "finish_reason": "stop", "usage": {"total_tokens": 7}, "id": ""}),
                json!({"type": "done"}),
            ]
        );
    }
}
