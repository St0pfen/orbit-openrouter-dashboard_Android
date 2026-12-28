# openrouter-mobile — Plan

Single-user Rust service that replaces the cluttered OpenRouter web playground on a
phone browser with a lean, mobile-first chat UI. One binary, one port, no build
toolchain on the phone side.

## 1. Scope (V1)

In scope:

- Rust/Axum binary serving an embedded mobile-first web UI on `0.0.0.0:8791`.
- Server-side OpenRouter proxy. The API key stays on the server and is never sent
  to the browser.
- Access token guard on every `/api/*` route (LAN trust boundary). Token from env
  `APP_TOKEN`, else auto-generated once into `~/.config/openrouter-mobile/token`
  and printed to stdout at startup. Browser sends it as `X-Access-Token` header.
- Routes:
  - `GET /`, `/style.css`, `/app.js` — embedded static files
  - `GET /api/models` — trimmed model list from OpenRouter
  - `GET /api/key` — trimmed key/credit info
  - `POST /api/chat` — SSE byte passthrough of an OpenRouter streaming chat
    completion
- UI: header with model button + credit chip, chat bubbles, collapsed reasoning
  blocks, fixed bottom composer with stop button while streaming, model picker
  sheet with search, conversations kept in `localStorage`, token prompt screen on
  401.
- No database, no login, no multi-user, no streaming multiplexing.

Out of scope: images/files, model parameters beyond temperature/max_tokens,
prompt presets, cost analytics, history sync across devices.

## 2. Architecture

```
Cargo.toml            package `openrouter-mobile`, bin `or-mobile`
src/lib.rs            pub mod openrouter; pub mod api; pub fn app(state) -> Router
src/main.rs           config, token bootstrap, bind 0.0.0.0:8791, serve
src/openrouter.rs     API client: trim_models, trim_key, event parsing, upstream calls
src/api.rs            axum handlers, token middleware, static embed (include_str!)
web/index.html|style.css|app.js
tests/api.rs          router tests against a mock upstream
```

Dependencies (nothing more): axum 0.8, tokio 1, reqwest 0.12 (json, stream,
rustls-tls), serde, serde_json, futures-util, bytes, tower (tests), http-body-util
(tests).

Config env: `OPENROUTER_API_KEY` (required), `OPENROUTER_BASE_URL` (default
`https://openrouter.ai/api/v1`), `APP_TOKEN` (optional), `PORT` (default 8791).

## 3. Layout (UI)

Mobile-first, one column, max-width 720px, dark by default (`prefers-color-scheme`),
safe-area insets for notches.

- Header (sticky): model name button (opens sheet) · credit chip (`$used` today)
- Message list: user bubbles right, assistant left, `white-space: pre-wrap`;
  reasoning inside `<details>`; footer under assistant message: model, tokens, cost
- Composer (fixed bottom): auto-growing textarea, send button turns into stop
- Model sheet: search input, rows with name, id, context size, prompt/completion
  price per 1M tokens, modality badges; tap selects and closes

## 4. Verified OpenRouter facts (live probe, 2026-12-28)

- `GET /api/v1/models` → `{data:[{id,name,description,context_length,pricing:{prompt,completion},architecture:{input_modalities}}]}`
  (454 models).
- `GET /api/v1/key` → `{data:{label,usage,usage_daily,usage_monthly,limit,limit_remaining,...}}`.
- `POST /api/v1/chat/completions` with `"stream": true` → SSE lines:
  `data: {...choices:[{delta:{content,reasoning}}]}`, final chunk carries
  `finish_reason` + `usage{prompt_tokens,completion_tokens,cost}`, then
  `data: [DONE]`.
- Error body: `{"error":{"message":"…","code":400}}` (HTTP 400 for unknown model).
- Auth: `Authorization: Bearer <key>`.

## 5. Tests (red first)

- openrouter: model trim from fixture JSON, key trim, SSE delta parse
  (content/reasoning/finish+usage/[DONE]/error), upstream error → status passthrough.
- api: `/api/*` 401 without token, 200 with token; `/api/models` serves trimmed
  list from mock upstream; `/api/chat` streams mock upstream bytes unchanged;
  static routes served without token.
