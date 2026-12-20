# Changelog

All notable changes to **BotArk** (formerly BotHub) are documented in this file.

## [0.23.0] - 2026-12-20

### Added

- **Mission Control Live Runs overview & quota-aware account suggestions** (#215): adds a unified **Live runs** overview to Workspace → Overview covering active 1:1 bot turns and collaboration room turns plus unresolved failed/stalled turns, with waiting-on classification (`approval` → `quota` → `failed` → `stalled` → `retrying` → `running`), honest exact vs. approximate (`~`) elapsed timing, and one-click **Stop**, **Retry**, and **Jump** actions. Adds an aggregated **Quota** strip normalizing **Meta Muse**, **Antigravity**, and **Dot** quota snapshots (with coalesced reads and 60s TTL) and inline `Recommended: <account> (xx% left) [Switch]` hints when the active account is low (≤20%) or exhausted and another connected same-platform account has known remaining quota; platforms without a numeric quota API are omitted rather than guessed.
- **Decision Inbox & mobile quick-reply approvals (Hermes + Muse Sentinel)** (#216): upgrades Workspace → **Needs you** with a keyboard-accessible **Decision Inbox** offering quick-reply option buttons, optimistic pending state, double-click guards, resolved/expired feedback, and **Jump to conversation**, wired end-to-end for **Hermes** gateway approvals and **Meta Muse Sentinel** approvals (preserving per-option `scope` and `opensUrl`). Adds the capability-gated `decisions-v1` mobile sync protocol and authenticated, idempotent `POST /api/mobile/v1/decisions/:id/decide` endpoint so iOS and Android companions render the same quick-reply buttons, coalesce concurrent cross-device submissions, deduplicate standalone Hermes cards, and broadcast resolutions to every paired device in real time while legacy clients receive byte-identical payloads. BotArk-internal / MCP-dispatch / workspace-portal confirmations can plug in via `DecisionSourceRegistry`.
- **Gemini Web outgoing image attachments via resumable upload** (#226, refs #92): enables outgoing `image/png`, `image/jpeg`, `image/webp`, and `image/gif` attachments (up to 10 images per message and 20 MiB per image, with or without prompt text) in direct 1:1 Gemini Web chats using Google Scotty resumable upload (`content-push.googleapis.com`) inside the account's isolated partition with clock-skew-aware `SAPISIDHASH` signing, positive magic-byte sniffing, strict HTTPS upload-URL allowlisting before any bytes are sent, sequential upload-before-`StreamGenerate` ordering, and pre-acceptance abort/error handling. Protocol framing, validation, encoding, IPC, and composer gating are covered by fixture and mocked unit tests; **live resumable upload and multimodal `StreamGenerate` turns still require verification with a signed-in Google AI Pro/Ultra account** (see `docs/gemini-web/README.md`). PDFs, text/code files, audio, video, SVG, and AVIF remain out of MVP scope.
- **Persistent Dispatch MCP server mode, env autostart & `/healthz`** (#213): adds opt-in headless/server deployment options (`BOTARK_DISPATCH_AUTOSTART=1`, `BOTARK_DISPATCH_PERSISTENT=1` or `BOTARK_DISPATCH_IDLE_TIMEOUT_MS=0`, `BOTARK_DISPATCH_HOST` / `BOTARK_DISPATCH_PORT`, `BOTARK_DISPATCH_TOKEN_SHA256` / `BOTARK_DISPATCH_TOKEN`, and optional `BOTARK_DISPATCH_TUNNEL=1`) alongside an unauthenticated `GET`/`HEAD /healthz` liveness endpoint returning `{ ok, service, uptime_ms, in_flight }` without exposing tokens, accounts, or allowlist details. Default desktop behavior is unchanged when env vars are unset.
- **Catalan (`ca`) UI locale** (#222): adds a full Catalan dictionary (2,515 keys; also recognized from `ca-ES` preferences) across the desktop renderer, native dialogs, the macOS Settings menu, dates and canvas labels, and starter bot templates, joining English, Simplified Chinese, Japanese, Spanish, and Korean.

### Fixed

- **Muse heartbeat tolerance, neutral superseded turns & stuck quota loading** (#224, #225, fixes #223, #221): raises the Muse Noise gateway heartbeat silence budget from a single 10s ping timeout to ≥60s without any pong or inbound frame (20s ping interval / 20s per-ping timeout, with any decrypted inbound frame resetting the silence clock) so transient slow pongs no longer abort active streams; transitions superseded turns (`Muse turn superseded`) into a neutral `superseded` delivery state with no red error bubble, no Retry button, and no Needs You / Live Runs / room failure notices (cleaning up legacy persisted copy on load); clears stuck 「正在加载用量…」 states on offline transitions, terminal quota events, and a 30s renderer watchdog; bounds `fetchSubscription` with 12s discovery / 20s overall budgets and abort-aware response-body reads; resolves split RSC flight `$`-references, `__next_f.push` bootstrap chunks, renamed usage fields, Webpack chunk maps, and broader Server Action discovery routes; and appends redacted stage counters to remaining `action_not_found` / `timeout` diagnostics.
- **Gemini Web candidate timestamp parsing** (#200): rejects stray small numbers (< `1e12` ms) inside candidate tuples so assistant messages are no longer misdated to January 1, 1970 and sorted above real replies.
- **Chat rendering, KaTeX, media previews, Composer drafts & downloads** (#190, #196): fixes adjacent inline KaTeX formulas (`$a$$b$`) and math inside links, emphasis, and strikethrough; prevents handler-free Markdown block-cache entries from stripping click handlers on later interactive renders; stops media/artifact previews from cancelling and restarting IPC fetches or revoking audio/video blob URLs on every streaming delta; ignores Markdown image syntax inside fenced code blocks and inline code spans; keeps **Stop** visible while drafting a follow-up during streaming and blocks unsupported attachments up front without wiping drafts; preserves composer text and staged attachments across built-in web-session toggles while isolating drafts per bot/account/session; routes Gemini Web, Cue, and `data:` files through the document preview loader; guards against same-frame duplicate downloads, sanitizes saved filenames with inferred MIME extensions, and parses uppercase and non-base64 `data:` URLs.
- **Dot MCP connector Settings crash (React #185) & Settings/Info panel correctness** (#182, #220, #227, fixes #218): fixes the Zustand v5 selector infinite re-render (`Maximum update depth exceeded`, React error #185) that crashed Settings → Dot MCP Connector on v0.22.1, locked in with mounted React 19 regression tests (#220); preserves the session bearer token across allowlist/confirmation updates and shows accurate persistent/loopback state in the Dispatch MCP panel; keys Muse Info sections and Account Proxy by `accountId` with stale-response guards so drafts, search snippets, and late RPCs never leak across accounts or refetch on `online ↔ busy ↔ attention` flips; validates proxy ports (`1..65535`) and localizes proxy test failure prefixes; guards Proxy Pool clear/remove mutations against unhandled rejections and double-clicks; stops Enter bot rename from clobbering custom account labels and adds Escape-to-cancel for inline renames; and replaces misleading Apple Developer ID copy on packaged Linux/Windows builds while surfacing vault permission-hardening errors.
- **Linux AppImage / `.deb`, portable mode & auto-updater** (#186, #192, #197): resolves Linux portable data (`BotArkData` / `.botark-portable`) and Cue `cuedev://` OAuth protocol registration relative to `process.env.APPIMAGE` instead of the ephemeral squashfs mount path; restricts native auto-install to AppImages so `.deb` installs and failed AppImage installs fall back cleanly to the GitHub Release page instead of leaving a stuck banner; compares versions with full SemVer 2.0 rules (offering stable releases over same-version prereleases) and rejects prerelease tags even when unflagged on GitHub; and fixes macOS `.app` bundle signature inspection when a parent directory contains `.app`.
- **Dot, Grok, Cue, DS Bot, Orca & Hark adapter reliability** (#187, #191, #197, #198, #204, #205): uses Node `fetch` for direct DS Bot DSH Web `?token=` exchanges so 302 + `Set-Cookie` responses succeed; cancels non-OK Dot `/live` response bodies to stop socket leaks, stops retrying non-idempotent Dot POSTs (`/tbo`, `/pages`, uploads) while allowing a single pre-execution 429/5xx `DELETE` retry, and reads Dot web-session cookies from `partitionForAccount` for hashed account IDs; bounds Grok Sand `/auth/poll` with a 25s timeout and aborts in-flight polls immediately on login close/cancel; aligns the Cue native Socket.IO handshake and `user_message` payload with Cue desktop 1.2.8; isolates Orca cached session IDs and DS Bot conversation-agent bindings per account and clears them on sign-out or host changes; preserves user-renamed bot names (`nameLocked`) across Cue/Grok/DS Bot/Muse roster syncs (#205); and forwards spontaneous bot messages into collaboration rooms while recovering missed Hark replies via conversation-snapshot fallback (#204).
- **Workspace portal, MCP dispatch lifecycle & sharded storage recovery** (#191, #192, #196, #197, #206): invalidates pending workspace-portal and dispatch-connector opens on close/stop so late `cloudflared` tunnels never start after cancellation, bounds dispatch task confirmation with a 60s timeout and blocks stale task executions or file writes after close, detects `cloudflared` quick-tunnel URLs split across stdout/stderr chunks, and remembers the Hark workspace-portal Publish / Chat-only choice per scope (#206); rolls back touched workspace shards if manifest compaction fails under `QuotaExceededError` so existing chat histories are never wiped, retries full-fidelity shard writes first once quota pressure clears, prunes malformed percent-encoded shard keys safely, and sweeps crash-orphaned room shards once after rehydrate; clears orphaned per-account proxy entries on sign-out or account removal.
- **Mobile sync auto-restart & phone sleep tolerance** (#207, #210): persists the mobile sync server's running state (`mobile-sync-enabled.json`) and restarts it on launch so paired phones reconnect after a desktop restart; tolerates sleeping/backgrounded phones by dropping sockets only after 6 consecutive missed WebSocket pongs (~90s), treating any inbound message as liveness, enabling TCP keepalive, and refreshing advertised LAN hosts on heartbeat ticks.
- **Localization & UI polish** (#181, #182, #184, #185, #187, #189, #193, #194, #211): localizes built-in prompt templates and room scenario presets in Japanese (#181), the **Configure sections** dialog and default section names (#184), auto-created coordinator room titles (#194), Electron IPC `ERR_FAILED` network errors (#189), and minified React ErrorBoundary fallback copy (#187); adds Linux and Windows `cloudflared` install hints alongside macOS (#193); keeps native `<select>` dropdown options legible in dark mode (#185) and file filter chips on one line without mid-label wrapping (#182); and re-measures segmented-control glide thumbs on label/locale/font resize via `ResizeObserver` (#211).

### Performance

- **Round 7 core hot paths: mobile sync encoding & fan-out, Orca history reconciliation, and MCP dispatch** (#228): caches canonical room JSON sub-fragments and whole `messages`/`rooms` section fragments in `WeakMap`s and encodes each distinct outbound WebSocket frame once into a shared UTF-8 `Buffer` sent as an opcode-1 text frame (`binary: false`); streams `orcaHistoryHash` FNV-1a without string concatenation inside a bounded LRU and aligns sliding-window history only at candidate suffix matches, with single-pass `mergeHydratedMessages` that skips redundant sorts; and shares one `AjvJsonSchemaValidator` across stateless per-request MCP `Server` instances while hoisting static dispatch tool schemas. In interleaved A/B benchmarks (`NODE_ENV=production`), Orca history reconciliation (2,000 messages × 100 refreshes) dropped from 31.90 ms to 12.80 ms (**-59.9%**, 7-round full suite) and from 25.86 ms to 9.18 ms (**-64.5%**, 11-round focused suite); mobile room-streaming snapshot encoding (100 encodes) dropped from 8.06 ms to 4.67 ms (**-42.0%**, full suite) and from 7.45 ms to 4.27 ms (**-42.8%**, focused suite); and Dispatch MCP CPU time (400 stateless requests) dropped from 265.44 ms to 207.81 ms (**-21.7%**, full suite) and from 250.56 ms to 165.90 ms (**-33.8%**, focused suite), with wall-clock time down from 173.92 ms to 143.55 ms (**-17.5%**, full suite) and 159.12 ms to 109.99 ms (**-30.9%**, focused suite). Wire JSON bytes, message ordering, IPC/WS byte counts (1.81 MiB IPC, 29.03 MiB full-snapshot WS, and 29.04 MiB snapshot-patch WS over 50 pushes), and persisted byte counts are unchanged.
- **Mission Control Live Runs row memoization & selector caching** (#215): caches per-bot turn metadata (bounded to the last 30 messages) and per-room run/progress metadata in `WeakMap`s behind referentially stable selectors, stabilized row callbacks, and primitive elapsed labels so streaming deltas on one bot never re-render sibling rows. In the mounted render-count test (15 bots + 5 rooms across 50 streaming deltas), row renders drop from 1,000 (20 rows × 50 deltas) to **50** for the streaming bot row (plus at most 1 render for its room avatar, with all 18 other rows rendering 0 times).

### Security & Dependencies

- **Shared Noise XX module & cryptographic hardening** (#212, #214, refs #195): moves Muse `Noise_XX_25519_AESGCM_SHA256` into `src/main/crypto/noise/` with byte-identical empty-prologue transcript vectors, adds validated persistent X25519 static-key injection (copying caller key material so handshake teardown never mutates vault keys) and `NoiseXXResponder`, adds idempotent `destroy()` zeroization of handshake-owned scalars, shared secrets, and cipher keys with fail-closed post-destroy behavior and independent transport cipher copies from `split()`, and enforces a hard `2^32` nonce ceiling that throws before counter wrap/reuse with default `needsRehandshake` signaling at `2^32 - 2^16`.
- **Fail-closed Linux credential storage & KaTeX safety checks** (#190, #192, #197): rejects Electron's `basic_text` fixed-key backend across Hermes, Cue, DS Bot, Dot, MCP, Grok, Muse proxy, and security vault write paths when no Linux Secret Service (`gnome-keyring` / `KWallet`) is available, surfacing localized Secret Service guidance and accurate vault status badges instead of writing plaintext-equivalent ciphertexts; and verifies KaTeX `trust: false` blocks `javascript:` URLs and injected HTML attributes.

### CI & Build

- **Regression & benchmark coverage** (#220, #228): adds mounted React 19 regression tests reproducing the v0.22.1 Dispatch MCP connector React #185 crash (#218), differential tests comparing optimized Orca history reconciliation against the original reference across sliding windows and duplicate runs, and the `core-round7.bench.test.ts` A/B benchmark suite covering Orca reconcile/merge, Dispatch MCP wall-clock + CPU time, and room-streaming snapshot encoding.

### Docs & Site

- **Website Linux downloads & full Japanese site localization** (#209): adds Linux download buttons (hero CTA and download dock card) on `https://botark.space` and adds Japanese (`ja`) as a third site language alongside Chinese and English (205 localized keys with browser language detection).
- **PeerSync design RFC** (#180, refs #175): adds `docs/peer-sync/README.md` documenting the proposed isolated BotArk-to-BotArk PeerSync architecture, Noise handshake reuse, staged PR plan, and day-1 taint/credential-isolation guardrails (design draft only; no PeerSync runtime transport ships in this release).

## [0.22.1] - 2026-12-19

### Added

- **Linux desktop builds (AppImage + `.deb`)** (#158, #160): adds Linux x64 release targets (`BotArk-<version>-linux-x86_64.AppImage` and `BotArk-<version>-linux-amd64.deb`, plus `latest-linux.yml`) alongside macOS and Windows in the Release workflow, adds `npm run dist:linux`, exercises Linux packaging in PR CI, and bundles `build/icon.png` via `extraResources` so `BrowserWindow`s resolve the BotArk window icon in packaged builds (including AppImages launched directly without desktop-menu integration).
- **Japanese (`ja`), Spanish (`es-ES`), and Korean (`ko`) UI locales** (#159, #168, #179): adds full Japanese (1,850 entries; machine-translated and placeholder-validated), Peninsular Spanish (2,308 entries), and Korean UI dictionaries wired across the desktop renderer, native macOS menus, initial system-locale detection (`ja*`, `es*`, `ko*`), the Settings language selector, starter bot templates, shared/exported conversations, and Workspace Canvas relative-time / summary helpers, alongside English and Simplified Chinese.
- **KaTeX math rendering in chat** (#172, fixes #166): renders inline `$...$` / `\(...\)` and display `$$...$$` / `\[...\]` LaTeX formulas via `katex` (with bundled CSS and fonts under the existing CSP), skipping fenced code blocks and inline code spans, guarding currency `$` pairs and escaped `\$`, keeping unclosed streaming formulas as plain text until closed, and tracking multi-line display-math delimiters across incremental Markdown blocks.

### Fixed

- **Gemini Web (experimental MVP) sign-in, credential import & streaming recovery** (#161, #178, fixes #157): resolves HTTP 401 on Google sign-in and cURL / Cookie import in the experimental `gemini-web` MVP introduced in v0.22.0 by classifying sign-in state from final redirect URLs and real sign-in DOM/Wiz markers instead of embedded `ServiceLogin` links, using cookie-authenticated browser navigation headers on `GET /app` instead of XHR `SAPISIDHASH` headers, scoping host-only `OSID` cookies to `gemini.google.com` while preferring `.google.com` session cookies, aligning BardChatUi bootstrap fields (`cfb2h` / `FdrFJe`) and current RPC IDs, and adding redacted `[gemini-web-auth]` diagnostics. Also fixes `StreamGenerate` replies freezing after the first chunk when `rc_` candidate IDs are assigned late (#178) and normalizes bare `MaZiqc` conversation IDs to `c_`-prefixed IDs so active-chat highlighting and active-chat deletion work. Live Google-account smoke testing is still recommended (see `docs/gemini-web/README.md`).
- **Muse quota fetch across deploys & actionable errors** (#165, fixes #162): validates all discovered Next.js Server Action candidates with real `POST`s, forwards `x-deployment-id` and evicts retired cached action IDs on redeploy, decodes split RSC flight chunks and hexadecimal flight row IDs, short-circuits logged-out `/oidc/logged-out` pages, sends Electron-45-compatible `Sec-Fetch-*` headers with a 15s request timeout, isolates per-account quota view state and stale IPC responses, and surfaces localized signed-out / security-challenge / endpoint / timeout / HTTP error categories instead of silently showing 「用量不可用」.
- **Antigravity follow-up turns (`SendUserCascadeMessage`)** (#170, fixes #167): aligns turn-2+ JSPB payloads with the first-party web client — explicit field 5 `delivery_strategy` (`NEXT_INVOCATION` / `WHEN_IDLE`), setting field 6 `continue_execution` only on empty continuation nudges, and avoiding duplicated plain text in field 4 `items` — fixing gRPC 3 `INVALID_ARGUMENT` failures on follow-ups in both 1-1 chats and collaboration rooms.
- **Muse generated-image deduplication, history rehydration & shrink-wrapped media cards** (#171, #176, fixes #169, #173): matches generated images by `imageId` or canonical path across workspace paths, `/fs/raw/`, and signed URLs and filters cross-bubble duplicates within a turn during both streaming and history hydration; reconciles post-stream history merges so streamed and hydrated single-owner attribution no longer duplicates images after reload, poll, focus, or conversation switch; deduplicates nested `data` artifact widgets; and shrink-wraps `MediaPreview` / `WorkspaceImage` cards to the rendered image width.
- **Muse conversation artifact preview & download** (#172, fixes #166): parses pathless file/artifact presentations (including nested `data` envelopes and name-only widgets) into `muse-artifact://` file parts, resolves bytes over the account's Noise gateway and isolated partition (`fs.raw` / `fs.read` / `artifacts.fetch_url` / `artifacts.list` / `fs.library` with HTTPS-only, no-credentials, and no-private-IP checks), and adds native save-dialog downloads (`muse.downloadWorkspaceFile`), inline text snippets, and Preview / Download actions on chat file cards, the Document Canvas, and the Muse Library panel.
- **v0.22.0 new-user fixes in mobile sync, sidebar & onboarding** (#178): applies renderer mobile-sync snapshots that arrive after the 3s refresh timeout when no newer request is pending so slower first-run syncs no longer leave phones on stale snapshots with rejected patches; reseeds **Configure sections** drafts from the store on every open and guards Enter during IME composition; and routes Onboarding **Add now** for Meta Muse, Hark, and ChatGPT Dot through the platform sign-in flow instead of stopping on the platform picker.

### Performance

- **Per-room sharded collaboration room persistence with dirty-only writes** (#164): stores room transcripts in per-room `localStorage` shards (`botark-collaboration-rooms:room:<id>`) behind a compact metadata manifest, rewriting only the dirty room's shard on turn completion, caching serialized messages/transcripts in `WeakMap`s, committing dirty shards before the manifest for crash safety, migrating legacy single-key snapshots transparently, and compacting oversized room transcripts on `QuotaExceededError`. In interleaved 5-pair A/B benchmarks (10 rooms × 300 messages, 50 single-room turn-completion flushes), real Electron/Chromium median save time dropped from 146.40 ms to 7.50 ms (**-94.9%**, ~19.5× faster) and bytes written dropped from 101.19 MiB to 11.82 MiB (**-88.3%**); Node median save time dropped from 63.40 ms to 5.01 ms (**-92.1%**) and bytes written from 82.72 MiB to 9.69 MiB (**-88.3%**).

### CI & Build

- **Node e2e suite in CI & mobile snapshot-patch coverage** (#156): adds `npm run test:e2e` and runs it in the CI `verify` job after `npm test`, and extends `mobile-rooms.e2e.test.ts` to verify `snapshot-patch-v1` room creation, live turn deltas, and final `[FINAL]` patches alongside legacy full snapshots.
- **Linux packaging in PR CI & Release gate** (#158, #160): adds `ubuntu-latest` (`--linux`) to the PR `package` matrix (uploading `.AppImage` and `.deb` artifacts and verifying `latest-linux.yml`) and requires `.AppImage`, `.deb`, and `latest-linux.yml` in the Release `publish` gate.

### Docs & Site

- **Official website moved to `https://botark.space`** (#174): switches the official website URL from `https://qybaihe.github.io/botark/` to `https://botark.space` across the `README`s, `package.json` `homepage`, site Open Graph image metadata, and Vite site config comments (keeping relative asset paths so the legacy GitHub Pages URL continues to work).

## [0.22.0] - 2026-12-18

### Added

- **Gemini Web (`gemini.google.com`) MVP alongside Gemini API Key** (#146, refs #92): adds a separate, experimental `gemini-web` platform (**Gemini 网页版**) alongside **Google Gemini (API Key)** (`gemini`), using the Antigravity-style isolated Chromium partition login (or cURL / Cookie / JSON import with rollback on failed verification), multi-account Google `authuser` probing, main-process `SAPISIDHASH` signing, BardChatUi bootstrap (`WIZ_global_data` / `AF_initDataCallback`) extraction, incremental `batchexecute` framing and `StreamGenerate` (`hNvQHb`) stream reassembly with history fallback recovery, cloud conversation list / history / rename / delete, optional Gem (`gemini.google.com/gem/...`) targeting, authenticated Google-media proxy preview (`fetchMedia`) under renderer CSP, stop-generation and session-expired / rate-limit / network error handling, and collaboration-room support with post-acceptance `no-reply` semantics. Existing `gemini` API Key bots, vault keys, and local SQLite sessions are untouched; `gemini-web` is gated as desktop-only alongside `gemini` until companion apps decode it in their platform enum. Shared Google first-party auth and cookie-import helpers are factored out and reused by Antigravity and Gemini Web. Protocol parsing, stream reassembly, normalization, credential import, media proxy, adapter behavior, registration, mobile gating, and Gemini API Key coexistence are covered by fixture unit tests; live Google-account sign-in and current production RPC IDs still require manual verification (see `docs/gemini-web/README.md`).
- **Orca bots on the iOS & Android companions** (#133, #145): Orca bots, account status, and Home-chat history now sync over the LAN Mobile Sync bridge, and phone sends relay through the desktop Orca adapter. Sync is capability-gated for backward compatibility — updated apps advertise `orca-platform-v1` (WebSocket `caps`/`hello`, plus `caps` on the pair and snapshot HTTP endpoints), while older builds, whose platform enum cannot decode `orca`, receive snapshots with Orca stripped, full filtered snapshots instead of snapshot patches, and no Orca live events; the offline `.botark-sync` bundle omits Orca for the same reason. Orca remains desktop-configured and is excluded from the phone-side standalone add picker.
- **Create desktop collaboration rooms from iOS & Android** (#151, #154, refs #110): the Rooms tab on both companions gains a **New Collaboration Room** flow while paired with an updated desktop — optional room name and initial goal/brief, 2–6 connected room-eligible desktop bots (Orca 1-1 bots and phone-local standalone bots excluded), `auto` / `manual` reply mode, and a 1–24 turn limit — and opens the new room immediately. Room creation reuses the desktop renderer's `addRoom` + `submitBrief` path over authenticated, idempotent `POST /api/mobile/v1/rooms`, gated by the `room-create-v1` capability so older desktops hide the entry and older phones receive byte-identical payloads. Idempotency keys are scoped per authenticated paired `deviceId` on the desktop, and retrying an unchanged form on iOS/Android reuses the same `clientRequestId` so network retries reconcile with the already-created room instead of colliding across devices or returning `409 duplicate_request`.
- **Drag to reorder sidebar sections** (#141): sidebar section headers can now be dragged up or down (including to the end of the list via a trailing drop zone) to reorder groups, persisted in workspace state across reloads using a private drag type that leaves bot and room-member drags unaffected.

### Fixed

- **Muse multi-account session isolation, revoked-session recovery & duplicate-login detection** (#147, fixes #143): applies a consistent platform-accurate Chrome User-Agent and matching Client Hints across each Muse partition's login window, embedded web view, control plane, native gateway, and quota requests; closes competing `WebContentsView`s on the same partition before interactive login; marks server-revoked sessions signed out only after confirmed consecutive non-HTML 401 / signed-out JSON rejections (preserving healthy cookies and active streams through transient HTML challenges, single 401/403s, 5xx, or network errors); detects duplicate logins resolving to the same Muse `viewer_id` with a bilingual warning in Settings → Muse Accounts; and caches per-account `node_id` in memory so transient Windows file locks never rotate it. Existing partitions, cookies, and device IDs are preserved without forced migration.
- **Dedupe signed Dot attachment cards across history syncs** (#144, fixes #142): matches media by stable `fileId`/`attachmentId` or signature-stripped URL across history syncs, live replies, and deltas, so rotating Azure Blob SAS / `oaiusercontent.com` / `backend-api` signed URLs refresh the existing card in place without appending duplicates, remounting previews, or re-emitting unchanged Dot room replies.
- **Android Orca avatar fallback** (#145): `BotAvatar` now renders Orca's embedded icon via `PlatformIcon` in its fallback branch instead of falling back to the Muse drawable, with regression coverage for capability URLs, offline-bundle Orca stripping, and mobile-to-desktop Orca send routing.
- **Grok, Hermes, Hark & Cue stream lifecycle and account isolation hardening** (#149): maps Grok Connect stream error trailers (`unauthenticated` → 401, `permission_denied` → 403, `resource_exhausted` → 429) so expired tokens trigger single-flight refresh instead of retry loops; rejects Hermes OpenAI-compatible SSE streams that close before `[DONE]` / `finish_reason` (`502 stream_incomplete`) and bounds Hermes streams with 45s connect, 90s idle, and 10-minute turn timeouts; advances Hark `observeProject` fallback poll cursors on frameless responses and stops on 401; clears cached Cue agents, conversation bindings, and approvals on sign-out or account switch; and marks Cue turns accepted on post-send agent activity while classifying post-acceptance failures/cancellations as `no-reply` / `AbortError` and backing off on transient OpenAPI reply polls.
- **Cue & Hermes protocol hardening follow-ups** (#152, #155): Cue OpenAPI polling now fails fast on terminal agent errors (`turn_failed`) and non-auth 4xx instead of retrying until the idle budget expires, drains cold `join_session` replay bursts before sending `user_message` and blocks unverified replayed statuses or snapshots from marking turns accepted or settling empty turns, and compares stable `accountSlot` first for cache invalidation (preserving non-offline state when a secondary login window closes); Hermes caps error bodies (64 KiB) and non-SSE JSON fallback bodies (8 MiB) with idle/total read deadlines, and treats `finish_reason` `error` / `failed` / `cancelled` / `canceled` / `interrupted` as failures or aborts instead of successful replies.
- **Sidebar inline rename & collapsed-rail overlay lock** (#141, fixes #134): holds the web-view overlay lock across the menu → rename handoff and while `InlineEdit` is mounted so re-attaching the native `WebContentsView` no longer blurs and cancels renaming on bot rows and section headers, renders the inline editor for pinned bot tiles, guards IME composition during editing, and ignores right-clicks on collapsed-rail bot rows so the chat pane is not left permanently detached.
- **Deterministic proxy & room goal-strip tests** (#153): replaces the ephemeral-port listen/close race in `proxyHealthCheck.test.ts` with an injected `ECONNREFUSED` failure and pins `roomGoalStrip.test.ts` to English locale in `beforeEach`, eliminating intermittent CI proxy 407 failures and host-locale test leakage.

### Performance

- **Per-source Workspace Canvas caches & single-pass extraction** (#148): `collectArtifacts` and `collectNeedsYou` cache per-bot and per-room slices in `WeakMap`s instead of re-deriving every bot and room on each streaming delta, with single-pass fence/heading scanning and a bounded preview-strip cache. In real Electron/Chromium (`scripts/bench/client-bench.mjs`, 7 alternating A/B pairs × 5 rounds, 15 bots + 5 rooms, 200 deltas), median `WorkspaceCanvas` render time dropped from 70.10 ms to 30.70 ms (**-56.2%**); in Node (`scripts/bench/compare.mjs`, 7 alternating A/B rounds), artifact collection dropped from 53.05 ms to 27.25 ms (**-48.6%**) and NeedsYou derivation dropped from 11.98 ms to 1.21 ms (**-89.9%**).
- **Shared handler-free Markdown block cache** (#148): blocks without link/file handlers now share an LRU-cached `(locale, suppressWorkspaceImages)` bucket across bubbles instead of allocating a fresh bucket per handler identity. In real Electron/Chromium (7 alternating A/B pairs × 5 rounds), streaming a 60-section Markdown document across 200 deltas dropped from 9.50 ms to 7.00 ms (**-26.3%**), and Node cold-mount `MessageList` rendering (500 messages, 200 deltas) dropped from 932.90 ms to 717.77 ms (**-23.1%**).
- **Linear Orca history timestamp synthesis** (#148): undated Orca CLI history rows now carry the previous resolved timestamp forward in a single O(n) pass instead of an O(n²) rescan. In a targeted interleaved A/B harness (50 syncs of a 1,001-row history with 1 dated anchor + 1,000 undated entries), median total time dropped from 153.63 ms to 1.46 ms (**-99.0%**, ~3.07 ms → ~0.03 ms per sync).

### Security & Dependencies

- **`ws` 8.23.1 → 8.23.2** (#138): fixes a remote memory exhaustion DoS vulnerability ([GHSA-rx28-c24h-x234](https://github.com/websockets/ws/security/advisories/GHSA-rx28-c24h-x234)) and a remote DoS vulnerability caused by an uncaught exception ([GHSA-w7p6-25gg-jppr](https://github.com/websockets/ws/security/advisories/GHSA-w7p6-25gg-jppr)).
- **Dependency updates** (#136, #137, #139): updated `@slack/web-api` from 8.5.0 to 8.8.0, `electron` from 45.4.1 to 45.7.0, and `@vitejs/plugin-react` from 6.2.1 to 6.3.1.

## [0.21.0] - 2026-12-14

### Added

- **Native Orca bot adapter via the `orca` CLI** (#125, closes #124): manage local and paired-host (`--environment`) Orca bots alongside Grok Bot and Meta Muse through the documented `orca` CLI (`orca status`, `bot list`, `bot chats`, `agent send`/`wait`/`read`, JSON output, no shell interpolation, no stored credentials), targeting each bot's Home chat with hardened CLI flag validation and well-known CLI path probing. Home-chat history syncs into BotArk on select/connect/focus and every 30s while selected with stable sliding-window ID reconciliation so repeated messages never collide or duplicate; accepted-before-reply semantics ensure a timed-out wait never re-sends, Stop cancels in-flight CLI runs, IPC sender validation is enforced, and mobile platforms remain gated as desktop-only. CLI JSON schemas were verified against Orca v1.4.305 and v1.4.309 (see `docs/orca/README.md`).
- **ChatGPT / Dot MCP dispatch connector** (#122, Issue #109): opt-in Settings tab to delegate single tasks from a native Dot/ChatGPT chat to allowlisted Grok Bot agents via an authenticated temporary HTTPS MCP tunnel (`list_agents`, `delegate_task`, `get_task_result`), with isolated fresh conversations, optional per-task desktop confirmation, and 15-minute idle auto-close.

### Performance

- **Incremental mobile sync snapshots & dirty-section patches** (#131): consecutive mobile snapshots now share unchanged sections and push only dirty sections over IPC, cutting renderer IPC structured-clone time by **85.7%** and IPC bytes by **93.5%** (27.96 MiB → 1.81 MiB over 50 pushes). Updated mobile clients can negotiate optional `snapshot-patch-v1` WebSocket frames (**91.3% fewer WS bytes**), while legacy iOS/Android clients continue receiving byte-identical full snapshots.
- **Workspace Canvas & collaboration room caching** (#131): cached per-message artifact extraction and room task/mention derivation. In 5 interleaved A/B rounds across 200 streaming deltas, real Chromium `WorkspaceCanvas` rendering dropped from 2744 ms to 71 ms (**38.6x faster**) and collaboration room task derivation dropped from 246.9 ms to 21.4 ms (**11.5x faster**).

### Fixed

- **Refresh bot history on selection, focus, and visible polling** (#129, Issue #126): opening or selecting a bot, switching accounts, leaving an embedded web session, or refocusing the window now pulls the latest platform messages across platforms without needing to send first, deduplicated and skipping healthy live streams.
- **Prevent failed or hung turns from stalling collaboration rooms** (#130, Issue #128): bounded prep, turn, and predecessor waits, visible coordinator failure notices, accurate member failure attribution, superseded-task cleanup, and a **Retry round** button keep rooms moving when a turn fails or hangs.
- **Dot image attachments in native DMs** (#123): images are registered in the destination room before sending, and uploads to recognized Azure Blob hosts send the required `x-ms-blob-type: BlockBlob` header without leaking `Authorization` headers.
- **Grok client header & upload alignment** (#101, #108): dropped fabricated headers, scoped `x-cursor-timezone` to message sends for valid non-UTC zones, aligned attachment upload mode/refusal enums, and aborted uploads on cancel, timeout, or failure.

## [0.20.0] - 2026-12-09

### Added

- **Mobile collaboration rooms on iOS & Android** (#112): continue desktop collaboration rooms from the LAN-paired iOS and Android companions over the existing Mobile Sync bridge. Both apps gain a **Rooms** tab with room cards showing live speaker/turn and task progress, plus a room chat view with a goal/task strip, tappable member chips, `@mention` autocomplete, and a stop-round button.
- **Grok agent avatar fields** (#103): parse `avatar_url` and `avatar_version` from Grok Bot agent profiles.

### Performance

- **Per-bot sharded workspace persistence** (#120): workspace history is now stored in per-bot `localStorage` shards and each debounced flush writes only dirty shards, skipping the manifest envelope when unchanged. In 5 interleaved A/B rounds in Electron/Chromium (`scripts/bench/client-bench.mjs`, 15 bots × 400 messages across 50 streaming flushes), median save time dropped from 583.60 ms to 8.30 ms (**70.3x faster**, -98.6%) and bytes written dropped from 211.56 MiB to 14.20 MiB (**93.3% less I/O**), with rehydration 1.46x faster (5.70 ms → 3.90 ms).
- **O(n) protocol stream framing & batched Grok hydration** (#118): replaced quadratic buffer rescans in Muse Noise NDJSON, Antigravity jspb-JSON, and Hark, Dot, and DS Bot SSE readers with incremental line/SSE splitters and a token-sliced jspb parser. Grok transcript hydration now fetches omitted bodies concurrently, resolves page media in one batched RPC, and seeds the watch cursor from the fetched page, cutting RPCs for a 60-entry page from 22 to 8 (2.59x faster at 2 ms RTT). In 5 interleaved A/B rounds, a 12 MiB Muse snapshot dropped from 599.78 ms to 7.73 ms (**77.6x faster**), a 4 MiB Antigravity jspb stream dropped from 113.55 ms to 14.85 ms (**7.6x faster**), and 4 MiB Hark SSE dropped from 59.26 ms to 15.80 ms (**3.8x faster**).
- **Renderer streaming Markdown, transcript rows, and sidebar previews** (#116): incremental Markdown block segmentation resumes from the last completed block with a two-generation cache and memoized completed blocks; memoized transcript rows re-render only the active streaming bubble; sidebar previews reuse a shared `Intl.DateTimeFormat` and bounded whitespace collapsing; store updates use tail-first lookups and cached JSON serialization. In 5 interleaved A/B rounds, real Chromium `MessageList` rendering (500 messages, 200 deltas) dropped from 54.00 ms to 15.20 ms (**3.55x faster**), and Node Markdown block segmentation dropped from 14.67 ms to 2.52 ms (**5.82x faster**).
- **Native Grok frame decoding & cached proxy config reads** (#111): Grok Connect frames are now base64-decoded natively, and per-account proxy URLs are cached instead of re-reading the encrypted store on every lookup. In 5 interleaved A/B rounds, 300 Grok streaming frames decoded **10.2x faster** (83.77 ms → 8.20 ms) and 1,000 proxy lookups across 100 accounts ran **14.1x faster** (76.60 ms → 5.45 ms).
- **Grok single-watch reply waits, shared attachment cache & concurrent uploads** (#117): reply waiters tap frames directly from the existing account-level `WatchGrokBotTranscripts` stream instead of opening a duplicate single-agent stream and 4s history poller; `downloadAttachment` reuses the shared presigned-read cache; multipart uploads run up to 3 parts concurrently; Muse approval polling backs off on errors and relaxes when live stream events keep approvals fresh.
- **Dot WebSocket-aware adaptive polling** (#119): while the Dot Celsius realtime WebSocket is live, fallback room history polling stretches from 1.8s to 8s (~4.4x fewer requests) while keeping prompt settle checks on pushed events, and redundant App-Server WebSocket busy probes are skipped when recent WS activity already confirms the turn is running.

### Fixed

- **Antigravity repeated HTTP 401 during macOS login & verification** (#114): `SAPISIDHASH` now signs cookies with RPC-origin (`aicode.clients6.google.com`) precedence so the signature matches the transmitted cookie jar; session probing falls back across multi-account `authuser` indices on 401/403; `SAPISIDHASH` timestamps compensate for local clock skew using Google's `Date` header; JSPB gRPC error envelopes inside HTTP 200 responses are detected instead of being misread as profiles; DevTools "Copy Request Headers" paste import keeps multi-line headers; macOS Client Hints report the real `process.getSystemVersion()`; and redacted `[antigravity-auth]` diagnostics are written to `~/Library/Logs/BotArk/antigravity-auth.log` without logging secrets.
- **Grok & Hark stream lifecycle hardening** (#113): the persistent Grok watch refreshes rejected tokens once on HTTP 401, honors `Retry-After` and `RetryInfo.retryDelay` rate-limit backoff, recovers monotonically from `cursor_too_old` without full transcript replays, prunes per-agent cursors on `access_denied`, cleans up cleared generations in the UI via `message_deleted`, and applies incremental `roster_changed` payloads without a redundant `ListGrokBotAgents` round-trip. Hark sync now advances cursors on frame-less polls, backs off on transient errors, and stops immediately on 401.
- **Dot retry loops, native turn errors & Gemini stall timeouts** (#115): Dot background Celsius WS and room polling stop on 401 (instead of looping on expired tokens) and back off exponentially on transient errors; Dot native App-Server turns now surface `turn/failed` and non-retried errors instead of returning empty replies or hanging for 120s; Gemini streams now enforce a 45s connect/headers timeout and 90s per-chunk SSE idle timeout inside the 10-minute budget.
- **Dot & Gemini post-acceptance no-reply classification** (#119): errors and cancellations after a turn has been accepted are now classified as `no-reply` so collaboration rooms do not misclassify accepted turns as unsent and double-send.
- **Dependency updates** (#93, #95, #96, #97): updated `undici` to 8.14.1, `ws` to 8.23.1, `lucide-react` to 1.83.0, and `vitest` to 5.1.2.

## [0.19.0] - 2026-12-07

### Added

- **Unified Workspace Canvas** (#100): a visual home base (`⇧⌘W` / `Ctrl+Shift+W`, sidebar **Workspace** entry, or Command Palette) that brings every agent and room into one view. **Overview** combines a quick-brief composer (send to any bot or room), a ranked **Needs you** queue (pending platform approvals with inline Allow/Deny, failed or unanswered turns, room errors, unread replies, and latest `[FINAL]` deliverables), live **Working now** cards with turn progress and Stop controls, and an account health card with one-click reconnect. **Artifacts** is a searchable, filterable card gallery of documents, final deliverables, code blocks, HTML pages, images, and files produced across direct chats and rooms, each linking back to its exact source message.
- **Room Goal & Task strip and live member status** (#100): collaboration rooms show a collapsible goal bar above the transcript with a live task checklist derived from the room transcript (`@mentions`, `[HANDOFF]`, coordinator delegation and return, failures, and `[FINAL]` completion). Clicking a task jumps to its message. The room inspector's member list now shows each member's live task state and a Coordinator badge.

### Fixed

- **Windows `~/.claude.json` MCP config discovery** (#98): `detectConfigs` now matches project keys written by newer Claude Code versions with forward slashes (`C:/Users/me/app`) as well as legacy backslashes, case differences, and trailing separators on Windows, while keeping exact case-sensitive matching on macOS and Linux.

## [0.18.0] - 2026-11-30

### Added

- **Portable packages and portable data directory** (#87): added a Windows `portable` target (`BotArk-Portable-<version>-x64.exe`) alongside the NSIS installer. Startup resolves the data directory in order of `--user-data-dir=<path>`, `PORTABLE_EXECUTABLE_DIR`, or a sibling `BotArkData` folder / `.botark-portable` marker (next to the executable on Windows/Linux, or next to `BotArk.app` on macOS). Portable mode skips the legacy `BotHub` migration, creates missing directories, and falls back to the default `userData` with a warning when the location is read-only.

### Changed

- **Smaller production bundles and on-demand inspector**: enabled `build.minify` for Electron main, preload, and renderer (`electron-vite` defaults to unminified output), cutting total JS from 5.06 MB to 2.65 MB. Lazy-loaded the right-side `InfoPanel` and its platform inspectors on first open, reducing the renderer entry chunk from 2,048.81 kB to 729.07 kB.
- **Incremental Markdown streaming**: `MarkdownText` caches completed blocks separated by blank lines outside fenced code blocks in a bounded, locale- and handler-aware cache, so streaming appends only re-parse the trailing block instead of the full reply on every chunk. Stabilized `MessageBubble` link callbacks so memoized bubbles skip re-parsing and subtree reconciliation across unrelated renders. In 5 interleaved A/B pairs (`node scripts/bench/compare.mjs`), parser-only time for 80 incremental renders of a 30-section report dropped from 8.73 ms to 3.67 ms (-58.0%), and 40 full re-renders dropped from 26.20 ms to 20.78 ms (-20.7%).
- **Debounced collaboration room persistence**: room updates use the 350 ms debounced, lazy-serialized storage path already used by direct chats, flush on `pagehide`, and cancel queued writes when clearing saved data.

### Fixed

- **Grok Connect stream framing and memory bounds**: `WatchGrokBotTranscripts` rejects frame headers above 4 MiB immediately and reassembles fragmented frames with one copy per completed frame instead of concatenating the buffer on every read. In interleaved A/B sampling, median decode time for a 2 MiB frame delivered in 1 KiB chunks dropped from 110.84 ms to 26.91 ms (-75.7%).
- **Grok background watch cursor growth**: removed roster agents and conversations now drop their stale cursors without dropping incremental watch registrations from sending messages, listing agents, or reading transcripts, and standalone session pins keep only the latest viewed session per agent.
- **DS Bot duplicate relay connections**: concurrent relay connects share one in-flight connection, preventing leaked WebSockets and duplicated stream deltas across `ensureRelayClient` and connection probes.
- **MCP slow tool discovery**: the connect timeout is cleared as soon as the transport connects, so servers that connect quickly but take longer to finish paginated `tools/list` are no longer torn down prematurely.
- **Non-blocking macOS signature check**: replaced the synchronous `spawnSync` `codesign` probe (up to 3.5 s on the main thread) with a single-flight async `spawn` shared by the security vault status and auto-updater.

## [0.17.1] - 2026-11-28

### Changed

- Expanded English and Simplified Chinese across the desktop workspace and iOS companion ([PR 88](https://github.com/qybaihe/botark/pull/88)). New desktop profiles use the first supported system language; existing profiles keep their saved preference. Native account dialogs and the macOS Settings menu follow the app language.
- Open Settings on macOS from the BotArk menu or with `⌘,`. An active modal keeps focus, so opening Settings cannot silently discard an in-progress dialog. On iOS, the built-in standalone group follows the current language without renaming custom groups.
- Clarified browser sign-in handoffs and local MCP consent in English, including which program, arguments and working directory are being approved. Known delivery and IPC errors are translated at display time; conversation text, provider messages outside the catalog, and stored protocol values are left alone.
- Switching languages no longer reloads the desktop workspace or clears an unsaved group name. Both languages now explain that live mobile sync uses HTTP and should only be used on a trusted network.

## [0.17.0] - 2026-11-27

### Added

- **Native Google Gemini platform adapter** (#86, closes #72): full desktop integration for Google AI Studio API keys (with custom Base URL and per-account proxy support, encrypted vault storage, and isolated `gemini.google.com` WebSession), SSE streaming chat with signed `thoughtSignature` preservation and thought summaries, Google Search grounding citations & sandboxed search cards, multimodal image/PDF/audio/text attachments, dynamic model discovery & switching, per-turn token usage metadata, local SQLite (`0o600`) multi-session history, and independent Cancellation in Collaboration Rooms.
- **Reusable Slash Prompt Templates & Prompt Library** (#85): type `/` or click the toolbar slash button in either direct chats or Collaboration Rooms to fuzzy-search and insert prompt templates at the caret with `{{date}}`, `{{bot}}`, `{{clipboard}}`, and `{{cursor}}` expansion, IME & `@mention` priority handling, 6 editable Chinese starter templates, pinning, usage-based ranking, and JSON import/export via a lazy-loaded library dialog (`⌘K` or General Settings).
- **In-Conversation Find (`⌘F`), Collaboration Room Search (`⌘K`) & Multi-Format Local Export** (#84): added `⌘F`/`Ctrl+F` find bar with match counter, keyboard stepping, transient row highlight, and automatic older-window expansion across direct chats and Collaboration Rooms; extended `⌘K` Command Palette to search room posts by text or sender with direct jump-to-message; added scoped Markdown (`.md`) and sanitized JSON (`.json`, stripping inline binary/base64 payloads) exports alongside standalone HTML in `ShareConversationDialog` and room header menus.

## [0.16.1] - 2026-11-27

### Fixed

- **Muse `session.start` & `{ method, params }` envelope compatibility** (#83, fixes #81): sent `{ method: '/api/session/start', params: {} }` when creating new Muse conversations and added automatic `requiresParamsEnvelope` self-healing & caching in `MuseNativeGateway` for daemon endpoints requiring `{ method, params }`.
- **Muse quota discovery & fallback UX** (#83, fixes #82): prioritized `/` over `/settings` for `fetchSubscriptionAction`, prevented `403` on stale hashes from aborting rediscovery, added minified Turbopack `(0,e.createServerReference)(...)` + nested lazy chunk scanning and inline RSC flight fallback, synced quota IPC event errors, and added a quick 「前往 Muse 查看」 link when usage is unavailable.
- **Consecutive send error bar layout & IPC error cleanup** (#83, fixes #82): replaced fixed `h-5` with `min-h-5 flex-wrap` and `shrink-0 whitespace-nowrap` action controls on `MessageBubble` so long errors never crush buttons or overlap subsequent bubbles; stripped Electron `Error invoking remote method` prefixes and mapped `Muse turn superseded` to concise Chinese copy.
- **Collaboration room delivery vs. silence distinction** (#80): separated delivered-but-silent turns from undelivered failures so users avoid accidental duplicate resends.
- **Hark connect card OAuth links** (#79): opened the provider authorization link (with connected-accounts fallback) instead of posting literal `Connect <provider>` into chat.
- **PDF preview rendering** (#78): allowed `frame-src 'self' blob:` in CSP and enabled the built-in PDF viewer (`plugins: true`) so PDF previews render instead of showing a blank frame.

## [0.16.0] - 2026-11-26

### Added

- **Native DS Bot (`Fei-Craft/DS-Bot`) platform adapter** (#75, #73): full multi-protocol support covering Noise_IK encrypted Relay, DSH Web/Docker HTTP+SSE, and MCP HTTP (local & remote), with automatic team roster & group chat sync, streaming chat, multimodal attachments, interactive tool approvals, `ask_user` prompt cards, `MEMORY.md` editor, scheduled tasks, and token usage tracking.
- **Proxy availability & latency testing** (#77): real end-to-end proxy probing through BotArk's `proxyFetch` transport (HTTP, HTTPS TLS ALPN, SOCKS5/5H, authenticated proxies, and direct mode) with latency (`ms`), exit region/IP lookup, per-account draft testing in Inspector, concurrent batch pool testing (`全部测速`), and one-click failed-proxy cleanup (`移除失效`).
- **Hardened Hark Workspace Portal** (#74): scoped workspace portal bridge for Hark collaboration room members using cloudflared HTTPS tunnels with strict path containment and access guards.
- **Cue embedded WebSession & persistent background watch** (#76): enabled one-click isolated `cue.im` WebSession view in chat/inspector and warm Socket.IO background watching for scheduled tasks and cross-device replies.

### Fixed

- **Cue adapter hardening** (#76): wired end-to-end `stopRun` cancellation across chat and Collaboration Rooms (`platformCancel.ts`, `CueAdapter`, native Socket.IO, and Manus OpenAPI v2 `task.stop`), replaced the fixed 120s timeout with an activity-refreshed inactivity deadline (up to 10 min), prevented premature WebSocket close on idle settle, forwarded image/file attachments via `file.upload` (+ presigned `PUT`) instead of silently dropping them, extracted tool calls & rich media across streaming and history sync (with allowlisted `downloadMedia` proxy), implemented OpenAPI v2 paginated `getHistory` and live polling progress, enforced live credential verification on UI import, propagated real `401/403` errors on `health`/`listAgents` with same-identity partition cookie recapture, and added Cue to `OnboardingGuide`.

### Changed

- Updated Electron to `45.4.1`, `https-proxy-agent` to `9.1.0`, `tailwindcss` / `@tailwindcss/vite` to `4.3.5`, and `vitest` to `5.1.1`.

## [0.15.1] - 2026-11-25

### Added

- Antigravity universal credential paste import (Cookie header, Bash / Windows cURL, and Cookie-Editor JSON) with verification and rollback on failure.
- Incremental 80-message windowing in long chats with scroll preservation and automatic search expansion.
- Collaboration room search in Command Palette (`⌘K`) with pinned rooms prioritized first.

### Fixed

- Hardened Google OAuth desktop browser fingerprinting across Windows, macOS, and Linux (`window.chrome`, PDF plugins/MIME types, full high-entropy `Sec-CH-UA-*` / `userAgentData`, native `Function.prototype.toString` masking, synchronous iframe realm patching, and Firefox compatibility fingerprint with stale rejection cookie cleanup) to resolve Antigravity Windows login blocks and recognition (#63).
- Persisted verified Antigravity Google `authuser` indices across restarts and kept compatibility mode intact during sign-in polling.
- Used plain-language collaboration room framing for Hark members and allowed `blob:`/`data:` media playback in renderer CSP.

### Changed

- Refactored major monoliths (`SettingsView`, `muse-native/chat`, `MessageBubble`, `dotClient`, `RoomView`, `botStore`), deduplicated inspector parsers into shared helpers, removed unused `AddAccountsDialog`, and code-split non-startup panels into `React.lazy` chunks (−15.6% initial web JS).

## [0.15.0] - 2026-11-24

### Added

- Pin group chats and administrator dispatch rooms to the top of the sidebar.
- Preview Muse browser activity inline in native chat.

### Fixed

- Room handoffs resolve full `@mentions`, survive member renames, and recover when a direct request is mislabeled `[FINAL]`. Bots can also hand off explicitly by ID, and queued members receive the original assigning message.
- Slack replies stay in their original thread, and workspace tool arguments stay local.
- Reduced background work from inspector polling, workspace saves, and idle mobile sync. Hardened account proxy routing and vault writes.

## [0.14.1] - 2026-11-23

### Fixed

- Kept selected workspace excerpts separate from room routing and delivered them to late participants.
- Recovered interrupted handoffs and isolated Hermes sessions across Slack threads.

## [0.14.0] - 2026-11-23

### Added

- Native administrator dispatch with revocable permissions, delegation to room members, and review of their replies.
- Scoped Hark browser previews with refresh in native conversations.
- MCP setup for connecting authorized DS Bot teams to native rooms.

### Fixed

- Discarded pending turns when a room member changes account or agent.

## [0.13.2] - 2026-11-23

### Fixed

- Corrected Muse `session.start` requests and recovered stale gateway routes after HTTP 404 or 400 responses.
- Let room turns fall back to session creation during chat when the Muse session endpoint fails.

## [0.13.1] - 2026-11-23

### Fixed

- Parsed Muse Sentinel approval snapshots and scopes correctly and recovered subscriptions interrupted mid-reply.

## [0.13.0] - 2026-11-23

### Added

- Native Cue streaming chat, agent discovery, full history sync, and an inspector for credits, files, scheduled tasks, skills, and cloud computers.
- Drag and drop bots into and between rooms, and configure workspace MCP tools from the room.
- Recognized Cue bots in iOS and Android workspace sync.

### Fixed

- Improved Cue sign-in and macOS `cuedev://` handoff, Google OAuth popups, and Windows startup.
- Kept Hark projects in sync across windows and restored automatic conversation titles.

## [0.12.1] - 2026-11-22

### Added

- Photo and video attachments in the mobile sync apps, with fullscreen image previews and native video playback.
- Hermes model presets and a persistent custom model ID.

### Fixed

- Migrated Muse session calls to `/api/session/*` and repaired avatar, persona, memory, and quota sync.
- Added HTTPS and authenticated proxy support, and improved Google OAuth in embedded login windows.

## [0.12.0] - 2026-11-22

### Added

- Sand desktop redesign with updated room controls, a room inspector, and a workspace MCP panel.
- Quote replies across six platforms, HTML and Markdown conversation sharing, and in-app Cloud Browser, Cloud Computer, and Credential Vault views.

### Changed

- Reduced desktop memory use by starting native Muse sessions without a WebView and suspending idle embedded views.

## [0.11.1] - 2026-11-22

### Fixed

- Native rooms run independently of the optional Slack bridge.

## [0.11.0] - 2026-11-22

### Added

- Native collaboration rooms with bounded mention-based turns, scoped workspaces, and approval-based local MCP tools.
- Optional Slack Socket Mode bridge for routing channels and threads into rooms.
- Hark project selection and conversation-scoped history, with live subscriptions between sends.

### Fixed

- Reconciled queued mobile messages with desktop acknowledgments and kept reconnect and export snapshots current.
- Kept Hermes approvals and activity with the current run and waited for gateway acceptance before acknowledging a send.

## [0.10.1] - 2026-11-21

### Added

- Standalone iOS and Android bot sessions with a platform picker and isolated sign-ins.
- Expanded image, video, and audio attachments across Hark, Dot, Grok, Hermes, and Muse, and polished PDF previews and the image lightbox.

### Fixed

- Assembled and previewed Muse-generated images reliably and kept old history from appearing beneath new replies.

## [0.10.0] - 2026-11-20

### Added

- Google Antigravity Cloud Agents with native chat and a dedicated inspector.

### Changed

- Refreshed the mobile interface and improved Muse sign-in and Google SSO popups.

## [0.9.0] - 2026-11-19

### Added

- Native Jetpack Compose Android companion with QR pairing, live desktop sync, and direct Hermes access.

### Changed

- Updated the native Android and iOS companion interfaces.

## [0.8.0] - 2026-11-19

### Added

- Native SwiftUI iOS companion with direct QR pairing to BotArk Desktop, live chat and approvals, and encrypted offline export for direct Hermes access.

## [0.7.0] - 2026-11-19

### Added

- Nous Research Hermes Agent integration for local and remote servers, with streaming chat, tool approvals, persistent sessions, scheduled jobs, and skills.
- Public BotArk website on GitHub Pages.

### Fixed

- Restored Hark session and artifact handling.

## [0.6.0] - 2026-11-18

### Changed
- **Rebranded to BotArk**: Official project, repository (`qybaihe/botark`), macOS signed & notarized `.dmg`/`.zip`, and Windows NSIS installer renamed to **BotArk** — with automatic local `userData` migration so existing accounts and sessions carry over seamlessly.
- **Flagship Documentation Overhaul**: Upgraded all 16 localized READMEs with visual Bento workflow galleries, inline platform icons, streamlined quick-start guides, and updated `1280×640` social preview cards.

## [0.5.1] - 2026-11-17

### Changed
- **Redesigned Flagship 3D App Icon ("The Living Nexus")**: Brand-new macOS continuous-curvature squircle `.icns` (10-layer Retina iconset) and Windows `1024×1024` installer icon crafted with dark anodized titanium, four refractive dichroic glass petals, and a sculpted 3D ceramic Bot core.
- **Refreshed Brand Assets & Documentation**: Updated README brand emblem, `1280×640` GitHub social preview card, 16-language README guides, and repository community health templates.

## [0.5.0] - 2026-11-16

### Added
- **Official Apple Developer ID Signed & Notarized macOS Builds**: Both `arm64` (Apple Silicon) and `x64` (Intel) `.dmg` & `.zip` installers open directly without Gatekeeper warnings and support 1-click in-app updates.
- **Grok Bot 1-Account → Multi-Bot Sidebar Sync**: Signing into or importing a single Grok Bot account automatically populates every agent and group room under that account as an individual Bot in the left sidebar. Create new bots on an existing account without re-authenticating.
- **Zero-Bounce Grok Sign-In & Universal Credential Import**: Keeps OAuth popups (Google, X, Apple, GitHub) inside the login partition, blocks external deep-link app hijacking, honors OS system proxies (e.g. Clash / Surge), supports **1-click default browser authorization**, and imports Access Tokens, Cookies, JSON, or API Keys directly.
- **Tailored Right-Side Workbench (`⌘I`)**: Product-specific panels for **Grok Bot**, **ChatGPT Dot**, **Meta Muse**, and **Hark** covering sessions, subagent tasks, memories, skills, schedules, cloud sandboxes, and file libraries.
- **Full-Screen Interactive Quick Guide**: Step-by-step visual walkthrough of the three-column layout, account import entry points, and right-side workbench.

## [0.4.0] - 2026-11-09

### Added
- Multi-platform workspace uniting **Meta Muse**, **Grok Bot**, **Hark**, and **ChatGPT Dot** in one Electron + React desktop client.
- Per-account isolated partitions, Keychain-encrypted token storage, and 1-to-1 HTTP / SOCKS5 proxy pool routing.
- Streaming chat with tool-call traces, interactive approvals, document canvas, and animated `GrokBotMark` avatars.
