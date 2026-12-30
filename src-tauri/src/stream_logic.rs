//! Pure logic for the Tauri chat stream: no tauri dependency, unit-tested on the host.
use openrouter_mobile::openrouter::{parse_event, SseEvent};
use serde::Serialize;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum StreamEvent {
    Delta { content: String, reasoning: String, id: String },
    Finish { finish_reason: String, usage: Value },
    Error { message: String },
    Done,
}

/// Maps one parsed SSE event to a channel event. `Done`/`Ignore` map to `None`
/// because the stream loop always emits exactly one `Done` at the end.
pub fn map_event(ev: SseEvent) -> Option<StreamEvent> {
    match ev {
        SseEvent::Delta { content, reasoning, id } => Some(StreamEvent::Delta { content, reasoning, id }),
        SseEvent::Finish { finish_reason, usage: _ } if finish_reason == "error" => {
            Some(StreamEvent::Error { message: "stream ended with error".to_string() })
        }
        SseEvent::Finish { finish_reason, usage } => Some(StreamEvent::Finish { finish_reason, usage }),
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

/// Consumes upstream SSE byte chunks, emitting mapped events. Checks `cancelled`
/// between chunks and lines so Stop stops the upstream read promptly. Stops at
/// `[DONE]` without waiting for EOF; a silent EOF without `[DONE]` or a
/// `finish_reason` is reported as an error. Always emits exactly one `Done`.
pub async fn pump<S, F>(chunks: S, cancelled: &AtomicBool, mut emit: F) -> Result<(), String>
where
    S: futures_util::Stream<Item = Result<Vec<u8>, String>>,
    F: FnMut(StreamEvent) -> Result<(), String>,
{
    use futures_util::StreamExt;
    let mut chunks = Box::pin(chunks);
    let mut buf: Vec<u8> = Vec::new();
    let mut finished = false;
    let mut done = false;
    'outer: while let Some(chunk) = chunks.next().await {
        if cancelled.load(Ordering::Relaxed) {
            break;
        }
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
            if cancelled.load(Ordering::Relaxed) {
                break;
            }
        }
    }
    if !cancelled.load(Ordering::Relaxed) && !done && !buf.is_empty() {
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
        if !cancelled.load(Ordering::Relaxed) && !finished {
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
    use std::sync::atomic::AtomicBool;

    async fn collect(events: Vec<Result<Vec<u8>, String>>, cancelled: &AtomicBool) -> Vec<Value> {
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
                usage: json!({"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7, "cost": 0.0001})
            }))
            .unwrap(),
            json!({
                "type": "finish",
                "finish_reason": "stop",
                "usage": {"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7, "cost": 0.0001}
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
        let cancelled = AtomicBool::new(false);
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
                json!({"type": "finish", "finish_reason": "stop", "usage": {"total_tokens": 7}}),
                json!({"type": "done"}),
            ]
        );
    }

    #[tokio::test]
    async fn pump_reports_mid_stream_error_chunk() {
        let cancelled = AtomicBool::new(false);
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
        let cancelled = AtomicBool::new(false);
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
        let cancelled = AtomicBool::new(true);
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
        let cancelled = AtomicBool::new(false);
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
    async fn done_stops_pump_immediately_without_reading_more() {
        let cancelled = AtomicBool::new(false);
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
    async fn eof_without_done_or_finish_is_an_error() {
        let cancelled = AtomicBool::new(false);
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
        let cancelled = AtomicBool::new(false);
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
        let cancelled = AtomicBool::new(false);
        let events = collect(
            vec![Ok(b"data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"total_tokens\":7}}\n".to_vec())],
            &cancelled,
        )
        .await;
        assert_eq!(
            events,
            vec![
                json!({"type": "finish", "finish_reason": "stop", "usage": {"total_tokens": 7}}),
                json!({"type": "done"}),
            ]
        );
    }
}
