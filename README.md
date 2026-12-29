# openrouter-mobile

Display name: **Orbit - OpenRouter Dashboard** (package `de.st0pfen.openroutermobile`).

Lean, mobile-first OpenRouter chat client. One UI (`web/`), two runtimes:

| Runtime | Purpose | Build |
|---|---|---|
| `or-mobile` (Axum) | Desktop / LAN preview at `http://<host>:8791` | `cargo run --release` |
| Android app (Tauri v2) | On-device APK/AAB, key stored on the phone | `cargo tauri android build --apk --debug` |

## Preview server

```sh
set -a; . ~/.hermes/.env; set +a   # provides OPENROUTER_API_KEY
APP_TOKEN=$(openssl rand -hex 16) cargo run --release
```

Open `http://localhost:8791`, enter the printed access token. The API key never
reaches the browser; the server proxies `/api/models`, `/api/key`, `/api/chat`
(SSE passthrough). Env: `OPENROUTER_API_KEY` (required), `OPENROUTER_BASE_URL`,
`APP_TOKEN` (else generated in `~/.config/openrouter-mobile/token`), `PORT`.

## Android app

Needs JDK 21, Android SDK (`~/Android/Sdk`), NDK `29.0.13846066`, Rust targets
`aarch64-linux-android`, `x86_64-linux-android`, `armv7-linux-androideabi`,
`i686-linux-android`, and `cargo install tauri-cli --version '^2'`.

```sh
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
export ANDROID_HOME=$HOME/Android/Sdk
export NDK_HOME=$ANDROID_HOME/ndk/29.0.13846066
export PATH=$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH

cargo tauri android build --apk --debug     # -> src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
cargo tauri android build --aab             # Play bundle, needs a release keystore (not in repo)
```

The app asks for the OpenRouter API key on first start and stores it in the
app-private config dir (`.../de.st0pfen.openroutermobile/key`, mode 0600).
All HTTP happens in Rust (`src-tauri/src/tauri_app.rs`); the web UI switches
between Tauri IPC (`invoke` + `Channel`) and the preview server's `fetch` API.

## Tests

```sh
cargo test                                                    # server crate + router tests
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features   # app logic without tauri/glib
```

## Layout

- `src/` — Axum server, OpenRouter client (`openrouter.rs`: trim/parse helpers shared with the app)
- `src-tauri/` — Tauri app crate, commands, key store, ICON set, generated Android project
- `web/` — index.html, style.css, app.js (both runtimes)
- `docs/PLAN.md` — scope, architecture, fixed decisions
