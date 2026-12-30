# Changelog

All notable changes to Orbit are documented here. Versions follow the APK release tags.

## 0.2.0 — 2026-12-30

### Added
- **Generation mode menu** (header `Chat ▾`): Chat, Image, Video, Audio (text-to-speech), each with its own model list, remembered model pick and input placeholder.
- **Image creation** via OpenRouter's Images API, results shown inline; **image-to-image editing** by attaching reference images (`input_references`).
- **Video creation** via the asynchronous Videos API: job submit, status polling, inline video player.
- **Audio mode**: text-to-speech through `/audio/speech`.
- **Chat options**: system prompt profiles, prompt snippets, per-chat parameters, `@preset` support.
- **Model duel**: compare mode sends one prompt to two models and isolates failures.
- **Provider routing & privacy profile** per chat (sort, only/ignore, max price, data collection, ZDR).
- **Web search** toggle with source citations and tool cost.
- **Conversation management**: rename, delete with undo, search, pin; cost/tokens per conversation.
- **Text/code file upload** (max 3 files, 200 KB each, 12k characters per file).
- **Dictation (STT) and read-aloud (TTS)** in chat.
- **Cost dashboard**: budget with monthly projection, free-tier quota counter, model insights / provider endpoints.
- **Offline read cache** with a stale-data banner.
- **Export/Import**: JSON backup without secrets, chat Markdown export, activity CSV export.
- **Generation feedback** and a read-only API key list.
- **Android**: share target (text/images), app shortcuts and Quick Settings tile, API keys encrypted with AndroidKeyStore (AES-256-GCM), optional biometric app lock.
- **Light/dark glassmorphism UI**, accessibility fallbacks, new Orbit icon.

### Fixed
- Android release startup crash: R8 keep rules for JNI/reflection classes and class-loader-aware JNI lookup for `KeyStoreCipher`.
- Assorted P0/P1 fixes across SSE streaming, cancellation, error handling, activity time zones, image handling and config tests.

### APK
- `orbit-0.2.0-arm64-debugsigned.apk` — arm64-v8a, Android 7.0+, debug-signed (sideload/update only, not Play-ready).
- Install: `adb install -r orbit-0.2.0-arm64-debugsigned.apk`

## 0.1.0 — 2026-12-29

- First release: Android client for OpenRouter with chat, model picker, credits, activity, logs, cost tracking and glassmorphism UI.
