# Orbit — Plan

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
  no runtime npm dependencies (`package.json` only pins `engines.node >= 18` and
  the `test` script). `app.js` gets a transport switch: `window.__TAURI__.core` present →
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

- Server crate: 18 tests green (8 unit + 10 API); live e2e (454 models, SSE stream, browser UI at 390 px).
- App logic: 24 tests green (`--no-default-features`, host has no glib; 18 unit + 6 config guards in
  `src-tauri/tests/config.rs`: main window, version equality, allowBackup=false, CSP, identifier/applicationId).
- Frontend Tauri transport (invoke + Channel) exercised in Chromium via an IPC shim
  against the preview server: key screen, save, model picker, streaming answer
  with reasoning + usage line.
- Release APK built and signed with the Android debug keystore
  (`dist/orbit-0.1.0-arm64-debugsigned.apk`, arm64-v8a, 15 MB).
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
- CI: `.github/workflows/ci.yml` runs `node --test tests/lib.test.mjs`, `cargo test`
  and `cargo test --manifest-path src-tauri/Cargo.toml --no-default-features`
  (no Android build). APK: `scripts/build-android.sh` (arm64-only, debug-signed
  via zipalign/apksigner → `dist/orbit-<version>-arm64-debugsigned.apk`).
- Open: Play upload keystore + AAB, release (non-debug) keystore.

## 5. Tests (red first)

- openrouter: model trim from fixture JSON, key trim, SSE delta parse
  (content/reasoning/finish+usage/[DONE]/error), upstream error → status passthrough.
- api: `/api/*` 401 without token, 200 with token; `/api/models` serves trimmed
  list from mock upstream; `/api/chat` streams mock upstream bytes unchanged;
  static routes served without token.

## 6. Observability: Credits / Activity / Logs (v1.1, 2026-12-29)

Admiral wants the app to show **Activity, Logs and Credits**. Live-probed on
2026-12-29 with the inference key (`/key` works, `/credits` works):

| Call | Result |
|---|---|
| `GET /credits` | 200 `{"data":{"total_credits":70,"total_usage":48.42}}` → remaining = credits − usage. Inference key OK. |
| `GET /activity` | **403** `Only management keys can fetch activity for an account` → needs a separate **management key** (Settings → Management Keys). Rows for the last 30 completed UTC days: `{date, model, provider_name, requests, prompt_tokens, completion_tokens, reasoning_tokens, cached_tokens, usage, endpoint_id, byok_usage_inference, model_permaslug}`; optional `?date=YYYY-MM-DD`. |
| `GET /generation?id=gen-…` | 200 detail `{id, model, provider_name, created_at, latency, generation_time, finish_reason, tokens_prompt, tokens_completion, tokens_reasoning, usage, streamed, cancelled, is_byok, request_id, …}`. Inference key OK. |
| `GET /generation/content?id=…` | 200 `{data:{input:{messages}, output:{reasoning, completion}, error}}` (input/output logging is on for this account). |
| generation **list** | does not exist via API → "Logs" is an **app-local** log of the app's own generations, keyed by the `id` (`gen-…`) of the SSE chunks. |

### Backend
- `src/openrouter.rs`: `trim_credits` → `{total_credits, total_usage, grant_credits?, grant_usage?}`;
  `trim_activity` → rows `{date, model, provider_name, requests, prompt_tokens,
  completion_tokens, reasoning_tokens, cached_tokens, usage}`; `trim_generation` →
  `{id, model, provider_name, created_at, latency, generation_time, finish_reason,
  tokens_prompt, tokens_completion, tokens_reasoning, usage, streamed, cancelled, is_byok}`;
  `trim_key` += `usage_weekly`; `SseEvent::Delta` carries `id: String` (chunk `id`,
  empty when absent).
- `src-tauri/src/stream_logic.rs`: `StreamEvent::Delta { content, reasoning, id }`.
- `src-tauri/src/tauri_app.rs`: commands `credits`, `activity`, `generation(id)`,
  `has_mgmt_key`, `save_mgmt_key(key)`. Management key in `<app_config_dir>/mgmt_key`
  (0600, same store as `key`). `activity` without a saved management key →
  `Err("no management key")`; a 403 from upstream → the upstream message.
- Preview server `/api/credits`, `/api/activity` (management key from
  `OPENROUTER_MANAGEMENT_KEY`, else 400 `{"error":"no management key"}`),
  `/api/generation?id=` — same token middleware, same trim helpers.

### UI (`web/app.js` + `style.css`)
- `☰` sheet top rows: **Credits**, **Activity**, **Logs** (sheetMode
  `credits` | `activity` | `logs`), above `+ New chat`.
- **Credits**: remaining big (`total_credits − total_usage`), used / total,
  `today · week · month` from `key_info`, key limit line.
- **Activity**: no management key → hint + password field + Save button; else
  30-day summary (requests, tokens, cost) + rows grouped by date
  (`date · model · N req · N tok · $x`).
- **Logs**: local `orm.logs` (localStorage, cap 200) entry per successful stream:
  `{id, ts, model, prompt, reply, reasoning, tokens, cost, ms}`; row
  `DD.MM HH:MM · model · N tok · $cost`; tap → detail view (prompt, reply,
  reasoning, tokens/cost, and server metadata via `generation(id)` when available).
  Capture happens at the end of a successful (not cancelled) stream:
  id from the stream events (`ev.id`), prompt = last user text, usage.total_tokens /
  usage.cost, ms = wall clock.
- Transport switch: `TAURI` → `invoke`; preview → `fetch('/api/…')` (same shapes).

### Tests (red first)
- rust: `trim_credits`, `trim_activity`, `trim_generation`, `parse_event` keeps the
  chunk id, `map_event` passes it on.
- api: `/api/credits` 200 trimmed, `/api/activity` 400 without the management key
  and 200 trimmed with it, `/api/generation?id=` 200.
- frontend (browser shim): Credits view numbers, Activity hint + rows, Logs row
  after a stream, detail view.

## 7. UX package v1.2: markdown, image attachments, model favorites (2026-12-29)

### 7.1 Shared frontend helpers: new file `web/lib.js`
Served by the preview server at `/lib.js` (`const LIB = include_str!("../web/lib.js")`
+ route, same as `app.js`), loaded in `index.html` before `app.js`. Plain script,
no modules; attaches to `globalThis` and also `module.exports` when available so
Node can test it (CommonJS pattern, `.js` file).

- `MDLib.parse(text)` → array of blocks (pure, no DOM):
  `{type:'code', lang, text}` (fenced ```lang … ```),
  `{type:'heading', level, text}` (`#`..`######`),
  `{type:'ul', items:[text]}` / `{type:'ol', start, items:[text]}`,
  `{type:'p', text}` (blank-line separated paragraphs).
- `MDLib.appendInline(parent, text)` → builds DOM nodes (textContent only!):
  `` `code` ``, `**bold**`, `*italic*` (also `_italic_`), `[label](url)` only for
  `http://`/`https://` URLs — any other scheme stays plain text.
- `MDLib.render(el, text)` → clears `el`, renders blocks: `pre > code` with a
  `button.copy-btn` ("Copy" → `navigator.clipboard.writeText`, fallback to a
  temporary textarea + `document.execCommand('copy')`; label flips to "Copied"
  for 1.2 s); headings, lists, paragraphs. No tables, no raw HTML, no syntax
  highlighting (ponytail).
- `ModelLib.contentText(content)` → plain text of a message content
  (string as-is; array → join the `text` parts with `\n`).
- `ModelLib.userContent(text, imageUrls)` → `text` when no images, else
  `[{type:'text', text}, {type:'image_url', image_url:{url}}…]` (omit the text
  part when `text` is empty).
- `ModelLib.filterModels(list, {q, favs, filter, sort})` → filtered array;
  `filter` ∈ `all` | `fav` | `free` | `vision` (free = prompt and completion
  both 0; vision = `input_modalities` includes `"image"`); `q` matches
  name+id (case-insensitive); `sort` ∈ `name` (default, name/id) | `price`
  (prompt price ascending, free first, ties by name).

### 7.2 Markdown in chat (`web/app.js`)
- Assistant bubbles render their content through `MDLib.render` once the
  stream is finished; while streaming they keep plain `textContent` (render
  per delta would be O(n²) on a phone).
- Streaming state: a field on the message object (`m.streaming = true` while
  the stream runs, cleared in `finally`), `paint()` checks it.
- User bubbles keep plain text (+ image thumbnails, see 7.3).

### 7.3 Image attachments
- Footer: attach button `#attachBtn` ("＋"), hidden `input#fileInput`
  `type=file accept="image/*" multiple`. On change: for each file (max 4 per
  message) read via FileReader → canvas downscale so the long edge is ≤ 1568 px
  → JPEG data URL (quality 0.8). Pending previews (`#pending` row above the
  input) with a remove ✕ per image; cleared on send/cancel/new chat.
- `send()` builds the user message content via `ModelLib.userContent(text,
  imageUrls)`; allow sending with images and empty text.
- User bubble rendering shows thumbnails (`img.msg-img`) then the text.
- Payload mapping passes `m.content` through unchanged (array content is
  valid OpenRouter/OpenAI message format; backend needs no change — both
  `api.rs::chat` and `tauri_app.rs::chat` take `messages: Vec<Value>`).
- Logs prompt: `ModelLib.contentText(content)`; chat title likewise.
- Conversation list title: first user message's `contentText`, 60 chars.

### 7.4 Model sheet toolbar
- Sheet mode `models` gets a toolbar above the rows: filter chips
  `All · ★ Favs · Free · Vision` (`#sheetBody .model-filters`) and a sort
  toggle `Name / Price`; star button (`★`/`☆`, `aria-label="Favourite"`) on
  each row toggles the id in `localStorage['orm.favs']` (JSON array) without
  selecting the model.
- `fillSheet()` for models uses `ModelLib.filterModels(...)`.

### 7.5 Static UI test page
`web/uitest.html` (route `/uitest.html` in the preview server): a plain page
with a textarea for markdown (live render via `MDLib.render`), sample image
bubbles and a fake model list using `ModelLib.filterModels` with filter/sort
controls. Uses `/lib.js` and `/style.css`. Lets the parent check the UI in a
browser without a phone or API key.

### 7.6 Tests (red first)
- `node --test tests/lib.test.mjs`: MDLib.parse (code fence with lang,
  heading levels, ul/ol, paragraphs, inline handled by DOM builder in uitest),
  ModelLib.contentText, userContent, filterModels (q, fav, free, vision,
  sort name/price).
- Existing suites stay green: `cargo test`, `cargo test --manifest-path
  src-tauri/Cargo.toml --no-default-features`, `node --test tests/lib.test.mjs`.
- One local commit on main, no push; no Android build, no adb.
- Explicitly out of scope: markdown tables, syntax highlighting, image
  lightbox, model-list cache, dragging.

## 8. Activity & Logs expansion (v1.3, 2026-12-29)

### 8.1 New pure helpers in `web/lib.js` (tested in Node)

- `ActivityLib.aggregate(rows, {days, model})` →
  `{days: [{date, requests, tokens, usage, models: [row]}], total: {requests, tokens, usage}}`
  - `days`: lookback window counted back from the **newest date present in rows**
    (inclusive; default 30) — no dependence on the wall clock, so it is testable.
  - `model`: case-insensitive substring filter on `row.model` (empty = all).
  - `tokens` per row = `prompt_tokens + completion_tokens` (as before); `usage` = `usage`.
  - Days sorted newest first; `models` sorted by model name; rows without a
    valid `YYYY-MM-DD` date are ignored. Empty rows → `{days: [], total: all zero}`.
  - Replaces `aggregateActivity` in `app.js` (delete it there).
- `LogLib.filter(logs, q)` → case-insensitive substring match over
  `prompt`, `reply`, `reasoning`, `model`; empty query returns all in order.
- `LogLib.totals(logs)` → `{count, tokens, cost}` (sum of non-null token/cost fields).

### 8.2 Activity view (`web/app.js` + `style.css`)

- Filter bar inside the activity sheet: range chips `7d · 14d · 30d` (state var
  `activityDays`, default 30) and a model filter input (`placeholder="Filter model…"`)
  that re-renders from the **cached** rows without refetching.
- Activity rows are fetched once per sheet open (and via a `Refresh` button in the
  toolbar); the summary line shows `{days}d · N req · N tok · $x` from
  `ActivityLib.aggregate(...).total` and the day/model rows come from its `days`.
- Empty result → note `No activity in this range.`

### 8.3 Logs view (`web/app.js` + `style.css`)

- The existing `#search` field is shown in logs mode too (`placeholder="Search logs…"`)
  and filters via `LogLib.filter`; the input handler only re-renders (no refetch).
- Totals line above the list: `N entries · N tok · $x` from `LogLib.totals`
  (when a query is active: `X of Y entries …`).
- Each log row gets a `✕` delete button (`aria-label="Delete log entry"`) that
  removes the entry from `logs` and saves; tapping the row still opens the detail.
- A `Clear all` row at the top (only when `logs.length > 0`) asks `confirm()` and
  clears all logs plus the active detail view.
- Log detail unchanged (back button, prompt/reply/reasoning, server metadata).

### 8.4 Tests (red first) & scope

- `node --test tests/lib.test.mjs`: ActivityLib.aggregate (grouping, token/cost
  sums, 7/30-day window relative to newest row, model substring filter, ignores
  invalid dates, empty input), LogLib.filter, LogLib.totals.
- Existing tests stay green (`node --test`, `cargo test`, `cargo test --manifest-path
  src-tauri/Cargo.toml --no-default-features`).
- No server/Rust changes. One local commit on main, no push, no Android build, no adb.
- Out of scope: export, per-model charts, log editing, server-side log list.

## 9. Dashboard-style Activity + account card (v1.4, 2026-12-29)

Inspiration (not a copy): a monitoring app's Overview/Activity screens with a
summary metric grid, daily spend bars, top-model ranking and an account card.
We adopt the *ideas* in our own layout.

### 9.1 `ActivityLib.aggregate` v2 (`web/lib.js`)

- `total` gains `prompt_tokens`, `completion_tokens`, `avg` (`usage / requests`,
  0 when requests == 0).
- New `byModel`: `[{model, requests, tokens, usage}]` over the filtered window,
  sorted by `usage` desc then model name; `model` values missing → `(unknown)`.
- `days` rows gain `prompt_tokens` / `completion_tokens` too (same sums).
- Pure function, same `{days, model}` options; tests in `tests/lib.test.mjs`.

### 9.2 Activity view (`web/app.js` + `style.css`)

- Toolbar unchanged (7d/14d/30d, Refresh, model filter). Add a small
  `Updated HH:MM` line (local time of the last successful fetch; `activityFetchedAt`).
- Stat grid (`div.stat-grid` with 6 `div.stat` cards): **Cost**, **Requests**,
  **Tokens**, **Prompt**, **Completion**, **Avg / req** from `agg.total`
  (compact numbers for tokens: 28.6M / 447.8k / 123, see `compactNum`).
- Section `Daily spend (UTC)`: one row per day with a horizontal bar
  (`div.bar > div.bar-fill`, width = day.usage / max(day usage) * 100%) plus the
  existing `date · N req · N tok · $x` text; per-day model sub-rows stay.
- Section `Top models`: up to 8 entries from `agg.byModel` with bar
  (width = usage / max * 100%), text `model · $x · N req · N tok`.
- Empty result keeps `No activity in this range.`
- No server changes for this part.

### 9.3 Account card in the Credits sheet (Rust + JS)

- `trim_key` (`src/openrouter.rs`, used by both runtimes) additionally returns:
  `label`, `is_management_key`, `is_provisioning_key`, `limit_reset`,
  `expires_at`, `is_free_tier`, `include_byok_in_limit`, `byok_usage`.
  Update the unit test in `src/openrouter.rs` (`trims_key_to_usage_and_limits`)
  to cover the new fields (existing ones unchanged).
- Credits sheet gets a horizontal bar for remaining/total and a short account
  card below: `key: <label or —> · type: inference|management|provisioning ·
  tier: free|paid` and `limit reset: X · expires: Y · BYOK in limit: yes|no`
  (missing values shown as `—`; `tier` from `is_free_tier`).

### 9.4 Tests (red first) & scope

- `node --test tests/lib.test.mjs`: new `aggregate` v2 assertions (prompt /
  completion totals, avg, byModel sorting and sum, `(unknown)` model).
- `cargo test`, `cargo test --manifest-path src-tauri/Cargo.toml --no-default-features`
  stay green; `trim_key` test extended.
- One local commit on main, no push, no Android build, no adb.
- Out of scope: new tabs/navigation, ads, purchase/restore, Settings screen,
  charts library, per-day UTC bucketing of local logs.

## 10. Glassmorphism design pass (v1.5, 2026-12-29)

Reference: NN/g "Glassmorphism: Definition and Best Practices" (Megan Brown, 2024).
Rules taken from it and applied to our UI:

- Use glass **sparingly** to create depth: only on the app chrome (header, footer),
  the bottom sheet (`dialog`), the chat bubbles (assistant only) and the stat/account
  cards. Content areas that carry small text keep a solid-enough fill for contrast.
- **More blur, low translucency**: blur 18–28px + saturate(140–160%) with a fill
  that is mostly opaque (dark ≈ 78–82 %, light ≈ 70–78 %), so the busy chat
  scrolling behind the sheet does not hurt readability.
- **Strokes and gradients** add the glass edge: 1px rgba border (white 10–14 % in
  dark, black 6–8 % in light) + a 1px inset top highlight on the glass surfaces;
  stat/account cards get a subtle diagonal gradient fill.
- **Accessible fallback**: `@media (prefers-reduced-transparency: reduce)` and
  `@media (prefers-contrast: more)` replace all glass fills with the solid theme
  colours and drop the blur; `@supports not (backdrop-filter: ...)` gets the same
  solid fallback. The user bubble and primary buttons stay opaque (white text on
  solid accent).
- An **ambient background** (fixed radial gradients, low intensity, theme-aware)
  gives the glass something to blur — no busy imagery, no wallpapers.

### 10.1 Where (all in `web/style.css`, no JS changes)

- `:root` / dark `:root` gain glass tokens: `--glass`, `--glass-strong`,
  `--glass-border`, `--glass-hi` (inset highlight), `--blur`, `--blur-lg`.
- `body` gets the fixed ambient gradient layer (behind all content; `background-attachment: fixed`).
- `header`, `footer`: translucent + blur, thin glass border instead of the hard line.
- `.pill`, `.chip`, `textarea`, `#search`, `.activity-model`: subtle glass fills.
- `dialog`: glass sheet (blur-lg, strong fill, top highlight, soft shadow) +
  `dialog::backdrop` darker with slight blur.
- `.msg.assistant`: light glass fill + blur; `.msg.user` unchanged (opaque accent).
- `.stat`, `.account-card`, `.credits-big` context: gradient + glass border.
- `#tokenForm` card may get the same glass treatment on `#tokenScreen` ambient.
- Light theme mirrors the tokens (white glass, dark hairlines).

### 10.2 Verification

- No unit tests (CSS-only); `node --test tests/lib.test.mjs`, `cargo test` and
  `cargo test --manifest-path src-tauri/Cargo.toml --no-default-features` must
  stay green.
- Visual check in Chromium against the preview server (`/` and `/uitest.html`)
  and a device screenshot after the APK build (done by the parent).
- One local commit on main, no push, no Android build, no adb.

Out of scope: glass on the model list rows, animations, blurred images, themes.

## 11. App name: Orbit - OpenRouter Dashboard (v1.6, 2026-12-29)

Store-search constraint: the Play/Apple search for "openrouter" must find the app,
so the display name carries the keyword (28 chars, fits the 30-char title limit).

- Android label + activity title (`src-tauri/gen/android/app/src/main/res/values/strings.xml`):
  `Orbit - OpenRouter Dashboard`.
- `src-tauri/tauri.conf.json`: `productName` = `Orbit` (keeps desktop/binary names
  short), window `title` = `Orbit - OpenRouter Dashboard`.
- `web/index.html` `<title>` = `Orbit - OpenRouter Dashboard`; `web/uitest.html`
  title mentions Orbit.
- OpenRouter attribution header `X-OpenRouter-Title` = `Orbit`.
- Package identifier `de.st0pfen.openroutermobile` and repo name stay unchanged;
  the README notes the display name.
- No test changes needed (no logic touched); rebuild the APK afterwards (parent).

## 12. App icon "Orbit" (v1.6, 2026-12-29)

- New launcher icon: glossy dark-glass sphere with a tilted light-blue orbit
  ring on the ambient navy/violet/teal background, matching the glass UI.
- Motif kept inside the central ~55 % of the square so the Android adaptive
  mask (central 66 % of the 108dp canvas) does not clip the ring — verified by
  cropping the source to the mask before generating the icon set.
- Source PNG (1600×1600) committed as `src-tauri/icons/source.png`; all sizes
  and the Android mipmaps regenerated with `cargo tauri icon <source>`.
- No code/tests touched.
