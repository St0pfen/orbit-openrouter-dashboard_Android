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

## 4b. Android delivery (steer 2026-12-28)

Admiral: the app must ship as an Android APK, with a Google Play release possible
later. Consequences:

- The phone app is self-contained: the user's OpenRouter key lives on the device,
  the app calls `api.openrouter.ai` directly. The Axum binary stays as the
  desktop/LAN preview of the same UI, not the Android runtime.
- Target: Tauri v2 Android (`src-tauri/`), frontend = the existing `web/` files
  (frontendDist). Transport changes from `fetch('/api/*')` to Tauri commands:
  `models`, `key_info`, `save_key`, `chat` (streaming through `tauri::ipc::Channel`).
  `src/openrouter.rs` trim/parse helpers stay shared.
- Key storage: app-private config dir (`tauri::Manager::app_config_dir`), file
  mode 600. No cloud sync. Settings sheet gets the key field.
- Application id: `de.st0pfen.openroutermobile`. Version 0.1.0.
- Play Store later: AAB via Gradle `bundleRelease`, own upload keystore (never in
  the repo), target SDK per Play policy, closed testing for new personal
  developer accounts.
- Verification: build debug APK, install in a local x86_64 emulator, exercise
  model list + a real streaming chat, screenshot.

### Fixed Tauri integration decisions (researched 2026-12-28)

- Tauri 2.13.1 (MSRV rustc 1.92, host 1.101). tauri-cli 2.13.1 pins Android SDK
  platform 37 + NDK 29.0.13846066; template: Gradle 9.9.2, AGP 9.5.2, targetSdk 37,
  minSdk 24, INTERNET permission, cleartext false in release. JAVA_HOME must be
  JDK 21 (`/usr/lib/jvm/java-21-openjdk-amd64`), ANDROID_HOME `~/Android/Sdk`.
- New crate `src-tauri/` (package `openrouter-mobile-app`, lib
  `openrouter_mobile_app_lib`, crate-type `[staticlib, cdylib, rlib]`), depends on
  the existing `openrouter-mobile` path crate and reuses `openrouter::trim_models`,
  `trim_key`, `parse_event`. Existing Axum binary stays untouched and green.
- Frontend: same `web/` dir as `frontendDist`, `withGlobalTauri: true`, no bundler,
  no npm. `app.js` gets a transport switch: `window.__TAURI__.core` present →
  `invoke` + `Channel`; otherwise the existing `fetch('/api/*')` preview path.
- All HTTP in Rust (reqwest, rustls). No HTTP-Referer header (creates a public
  app listing); send `X-OpenRouter-Title: OpenRouter Mobile` and
  `X-OpenRouter-App-Visibility: hidden`.
- Commands: `has_key`, `save_key`, `clear_key`, `models`, `key_info`,
  `chat(model, messages, temperature?, max_tokens?, stream_id, on_event: Channel)`,
  `cancel_chat(stream_id)`. Channel events are tagged JSON:
  `{type:"delta",content,reasoning}`, `{type:"finish",finish_reason,usage}`,
  `{type:"error",message}`, `{type:"done"}`. Cancellation via an
  `AtomicBool` per stream id in state.
- Key store: file `key` (0600) in `app_config_dir()`. Plaintext with a
  `shortcut:` comment (upgrade path: Android Keystore / stronghold plugin).
- CSP: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
  img-src 'self' data:; connect-src ipc: http://ipc.localhost`.
- `cargo tauri android init` output (`src-tauri/gen/android`) is committed, except
  `keystore.properties` and any keystore. Release signing + Play upload are a
  later, separate step (own keystore outside the repo).

## Verification status (2026-12-29)

- Server crate: 9 tests green; live e2e (454 models, SSE stream, browser UI at 390 px).
- App logic: 9 tests green (`--no-default-features`, host has no glib);
  `src-tauri/tests/config.rs` guards that `app.windows` declares the `main`
  window the capability expects.
- Frontend Tauri transport (invoke + Channel) exercised in Chromium via an IPC shim
  against the preview server: key screen, save, model picker, streaming answer
  with reasoning + usage line.
- Release APK built and signed with the Android debug keystore
  (`dist/openrouter-mobile-0.1.0-arm64-debugsigned.apk`, arm64-v8a, 15 MB).
- **Real device** (Samsung SM-F776B, Android 17 / API 37, wireless ADB, 2026-12-29):
  - Bug found: blank screen on the phone — `app.windows` was missing from
    `tauri.conf.json`, so `tauri::app::setup` created no WebView at all (view
    hierarchy had no `android.webkit.WebView`, no chromium logs, no panic).
    The emulator symptom looked like a TCG limit but was this config gap;
    `src-tauri/tests/config.rs` now guards the declaration.
  - After the fix: key screen renders (`docs/device-key-screen.png`), the
    73-char OpenRouter key is stored, model list + key info load (credit chip
    `$0.20 today`), streaming chat works: `Say ok one word please` → `ok`
    with reasoning block + `moonshotai/kimi-k3.2-flash · 133 tok · $0.0001`
    (`docs/device-chat.png`).
- Open: Play upload keystore + AAB, release (non-debug) keystore.

## 5. Tests (red first)

- openrouter: model trim from fixture JSON, key trim, SSE delta parse
  (content/reasoning/finish+usage/[DONE]/error), upstream error → status passthrough.
- api: `/api/*` 401 without token, 200 with token; `/api/models` serves trimmed
  list from mock upstream; `/api/chat` streams mock upstream bytes unchanged;
  static routes served without token.
