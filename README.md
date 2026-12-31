<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="128" alt="Orbit icon"><br>
  <h1 align="center">Orbit – OpenRouter Dashboard</h1>
  <p align="center"><em>Chat with any OpenRouter model — and see exactly what it costs.</em></p>
</p>

---

**Orbit** is a lean, mobile-first OpenRouter client for Android (Tauri v2 + Rust)
with a cost dashboard built in: pick a model, chat (markdown, code copy, image
attachments), and at any moment check **credits**, **activity per day/model** and
a **local chat log** with tokens and dollars per message.

There is no backend of your own, no telemetry, no login — your API key stays on
the device, and every request goes straight to `openrouter.ai`.

## Screenshots

| Chat | Model picker | Activity |
|---|---|---|
| <img src="docs/screenshots/orbit_chat.png" width="230"> | <img src="docs/screenshots/orbit_models.png" width="230"> | <img src="docs/screenshots/orbit_activity.png" width="230"> |

| Top models | Credits & key | Logs |
|---|---|---|
| <img src="docs/screenshots/orbit_activity_models.png" width="230"> | <img src="docs/screenshots/orbit_credits.png" width="230"> | <img src="docs/screenshots/orbit_logs.png" width="230"> |

## Features

**Chat**

- Any model of the live OpenRouter catalogue (~450), with search, **Free**,
  **Vision**, **★ Favorites** filters and price/name sorting
- Streaming answers, Markdown rendering, **Copy** button on code blocks
- Attach images from the gallery for vision models
- Each answer shows its exact model, token count and cost
- Daily spend in the header (`$2.71 today`), updated after every answer

**Dashboard**

- **Credits** — remaining balance, used/total with progress bar, today / week /
  month, key limit, and an account card (key type, tier, limit reset, expiry,
  BYOK-in-limit)
- **Activity** — 7/14/30 days from the OpenRouter activity API: stat grid (cost,
  requests, tokens, prompt, completion, avg/req), daily spend bars, per-day
  model breakdown, top models ranking, model filter and refresh
- **Logs** — every chat you sent, stored locally with model, tokens and cost;
  search, delete single entries, clear all

**Design**

- Glassmorphism pass following NN/g's best practices: translucent header/footer/
  sheets/cards over a quiet ambient gradient, plenty of blur and mostly-opaque
  fills, 1-px strokes and inset highlights — with solid-colour fallbacks for
  `prefers-reduced-transparency`, `prefers-contrast: more` and WebViews without
  `backdrop-filter`
- Light and dark theme (follows the system), custom Orbit launcher icon

## Install

Grab the latest APK from the **[Releases](../../releases)** page
(`orbit-<version>-arm64-debugsigned.apk`, arm64-v8a, Android 7.0+).

```sh
adb install -r orbit-0.1.0-arm64-debugsigned.apk
```

> The APK is signed with a debug key — fine for sideloading and testing, not for
> the Play Store. No Play listing exists yet.

On first start Orbit asks for two keys:

| Key | Where | Needed for |
|---|---|---|
| **API key** (`sk-or-v1-…`) | <https://openrouter.ai/keys> | Chat, credits, header spend |
| **Management key** | <https://openrouter.ai/settings/management-keys> | Activity view only |

Both are stored only on the phone. On Android they are encrypted at rest with
AES-256-GCM; the encryption key never leaves the AndroidKeyStore
(`KeyStoreCipher.kt`, called from Rust via JNI). Existing plaintext key files
from older versions are migrated (re-encrypted in place) on first read. On the
desktop preview server the key stays a mode-0600 plaintext file in the
app-private config directory (`…/de.st0pfen.openroutermobile/`). Keys never
leave the device except as the `Authorization` header towards `openrouter.ai`.
You can change either key later via **Change API key** in the menu.

Optional **biometric app lock** (Chat options → App lock) stores a local toggle
and shows a lock overlay on start and after resuming (hidden ≥ 15 s). It calls
`window.__TAURI__.biometric.authenticate` when the optional Tauri biometric
plugin exports it; without that plugin the toggle is stored but unlock is a
no-op. The plugin is not bundled in this repo.

## How it works

One UI (`web/`), two runtimes:

| Runtime | Purpose | Build |
|---|---|---|
| **Android app** (Tauri v2) | On-device APK/AAB; all HTTP in Rust (`src-tauri/src/tauri_app.rs`), web UI talks over Tauri IPC | `scripts/build-android.sh` |
| **`or-mobile`** (Axum) | Desktop preview at `http://127.0.0.1:8791` (loopback by default; LAN opt-in via `HOST`/`PREVIEW_LAN`); the server proxies the API so the key never reaches the browser | `cargo run --release` |

OpenRouter responses are trimmed to the fields the UI needs (`src/openrouter.rs`,
shared by both runtimes: `/api/v1/models`, `/key`, `/credits`, `/activity`,
generation stats). Activity and logs are filtered client-side from the cached
window, so filtering costs no requests.

### Preview server

```sh
export OPENROUTER_API_KEY=sk-or-v1-…      # required
APP_TOKEN=$(openssl rand -hex 16) cargo run --release
```

Open `http://127.0.0.1:8791` and enter the access token. The token is **not printed
to stdout/logs**: use your `APP_TOKEN`, or read the generated token from
`~/.config/openrouter-mobile/token` (mode 0600). Environment: `OPENROUTER_API_KEY`,
`OPENROUTER_BASE_URL`, `APP_TOKEN` (otherwise generated in
`~/.config/openrouter-mobile/token`), `PORT` (default 8791), `HOST` (default
`127.0.0.1`) or `PREVIEW_LAN=1` to bind `0.0.0.0`. `uitest.html` is only served
in debug builds. The preview speaks plain HTTP; only expose it on LAN behind a
trusted network.
`OPENROUTER_MANAGEMENT_KEY` is optional and enables the Activity view.

### Build the Android app

Builds only the `arm64-v8a` target (not a universal APK). Needs JDK 21, Android
SDK (build-tools for `zipalign`/`apksigner`), NDK `29.0.13846066`, the
`aarch64-linux-android` Rust target and `cargo install tauri-cli --version '^2'`.

```sh
scripts/build-android.sh
# runs: cargo tauri android build --apk --target aarch64
#       zipalign -p 4 <unsigned.apk> <aligned.apk>
#       apksigner sign --ks ~/.android/debug.keystore --ks-key-alias androiddebugkey ...
#       apksigner verify --verbose <signed.apk>
# output: dist/orbit-0.1.0-arm64-debugsigned.apk
```

The script defaults `JAVA_HOME` to `/usr/lib/jvm/java-21-openjdk-amd64` and
`ANDROID_HOME` to `$HOME/Android/Sdk` (override via env) and creates the debug
keystore with `keytool` if it is missing. For a Play Store bundle use
`cargo tauri android build --aab` with your own release keystore outside the
repo.

Regenerate the icon set from `src-tauri/icons/source.png` (1600×1600; motif kept
inside the central 55 % so the Android adaptive mask never clips the ring):

```sh
cargo tauri icon src-tauri/icons/source.png
```

## Tests

```sh
node --test tests/lib.test.mjs                                         # 82 UI logic tests (filters, activity, logs, SSE, storage)
cargo test                                                             # 18 tests: server crate + OpenRouter router tests
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features  # 24 tests: app logic + config guards (no tauri/glib)
```

CI runs the same three commands on every push/PR (`.github/workflows/ci.yml`).
`npm test` is a shortcut for the Node suite (`package.json`, Node >= 18, no
dependencies).

## Layout

```
web/          index.html, style.css, app.js, lib.js (pure logic), uitest.html
src/          Axum preview server, OpenRouter client (openrouter.rs: trim/parse helpers)
src-tauri/    Tauri app crate, commands, key store, icon set, generated Android project
tests/        lib.test.mjs (web logic), api.rs (server), src-tauri/tests
docs/         PLAN.md (scope & decisions per version), screenshots/
scripts/      build-android.sh (build, zipalign, sign, verify arm64 debug APK)
dist/         gitignored; signed APK built by scripts/build-android.sh
```

## License

**Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (CC BY-NC-SA 4.0)** —
full text in [LICENSE](LICENSE).

- **Non-commercial only:** no selling, no paid access, no distribution bundled with advertising.
- **Attribution required:** any copy, fork or derivative must name the original project
  (*Orbit – OpenRouter Dashboard* by Steffen / St0pfen) and link to
  https://github.com/St0pfen/orbit-openrouter-dashboard_Android.
- **Share-alike:** derivatives must be released under the same license.

## Status

Early but usable. Version 0.1.0 covers chat, models, credits, activity, logs and
the redesign (see `docs/PLAN.md` §1–§12). Not done yet: multi-chat history,
model favourites sync, Play Store release with a proper release keystore.
