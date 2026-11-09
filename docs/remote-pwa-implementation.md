# Remote PWA implementation

Status: implementation spec for the remote PWA in `docs/remote-pwa-plan.md` (stages 1 to 4). The plan owns the product decisions; this document owns how the pieces fit and the rules each piece must keep. Wire contracts are code: `agentd/src/remote/protocol.ts` (PWA and gateway) and `agentd/src/remote/hub-protocol.ts` (hub and gateway), with examples in `contracts/remote/hub/`.

## 1. Topology

```mermaid
flowchart LR
  P[iPhone PWA] -->|https: Tailscale Serve or Cloudflare Tunnel| G
  G[gateway<br/>agentd/dist/gateway/main.js<br/>127.0.0.1:17640]
  H[remote hub<br/>Picky.app, Swift] -->|ws /hub, bearer token| G
  G -->|core client + sessionProjectionV2| HO[Host session endpoint<br/>agentd/dist/host/index.js<br/>127.0.0.1:17631]
  HO --> PR[primary agentd<br/>random port]
  HO --> CH[child agentd ×N]
  H -. launches .-> G
  G -.->|Web Push| PS[Apple/Google push services]
```

Two changes from the plan's "구조" section, both recorded in `.audit/remote-pwa-build.tsv` and plan decisions 8 and 9:

1. **Frames come from the daemons through the Host, not through the app.** The gateway connects to the Host's session endpoint (`hub.host`) as a `core` client that registers `sessionProjectionV2`. That endpoint behaves like one daemon: it opens one upstream socket per daemon for this client, relays each daemon's snapshots and transactions without folding them, and presents them under one epoch (step 2d-1 of `docs/multi-platform-plan.md`). The app does not relay frames. Swift drops the raw frame JSON after decoding (`Picky/PickyAgentClient.swift` `decodeFrame`) and its projection types are decode-only, while the daemon broadcaster already supports several subscribers and gates recovery per socket (`agentd/src/server.ts` `registerAppCapabilities`, `application/session-projection-recovery.ts`).
2. **Session commands go to the owning daemon through the Host.** The HUD's session commands validate and then send one daemon command (`PickySessionViewModel.followUp` sends `followUp {sessionId, text}`). The gateway sends those same commands to the Host, which passes each to the session's owner. What remains in the app is UI side effects the plan says the phone must avoid (`select`, restoring queued text into the Mac composer). The hub handles only actions the app owns: the main conversation (remote-owned context so the Mac stays silent) and dictation. A new Pickle, archive, and restore go to the Host like the CLI's do. Unread is session state on the owning daemon (`unread`, cleared by `markSessionRead`), so the phone reads and clears it there like the Mac does. CLI entry commands (`submitMainFromExternal`, `createPickleFromExternal`, `controlPickle`) are never used.

Session ownership is the Host's: a session belongs to the Pickle child the Host runs for it, otherwise to the primary. Every daemon shares one session store, so the primary also lists sessions a child hosts; the Host drops those frames (`docs/per-pickle-daemon-topology.md` 1 and 3, `docs/multi-platform-plan.md` 6.3).

## 2. Gateway

Node process in the agentd package. Entry `agentd/src/gateway/main.ts`, built to `agentd/dist/gateway/main.js`. It is the only process that accepts input from outside the Mac.

### 2.1 Process

| Env | Meaning |
|---|---|
| `PICKY_GATEWAY_PORT` | Listen port on `127.0.0.1` (default `17640`). Never binds another address. |
| `PICKY_GATEWAY_HUB_TOKEN` | Required. Bearer token the hub presents on `/hub`. |
| `PICKY_APP_SUPPORT_DIR` | App support root. Gateway data lives in `<root>/Remote/`. |
| `PICKY_GATEWAY_WEB_ROOT` | Optional. Directory with the built PWA; defaults to `../web/` next to the compiled entry (`dist/web/`). |
| `PICKY_AGENTD_PARENT_PID` | Parent watchdog, same as agentd (`agentd/src/parent-watchdog.ts`). |

Readiness: print `picky-gateway listening on 127.0.0.1:<port>` once the server listens. SIGINT/SIGTERM close sockets and exit 0.

Data in `<root>/Remote/` (directory mode 0700, files 0600): `devices.json` (devices with token hashes and push subscriptions), `vapid.json`, `audit.jsonl` (rotated at 5 MB, 3 kept), `uploads/` (deleted after 7 days), `tmp/` (dictation recordings, deleted after use; leftovers older than 1 hour are swept). Uploads and `tmp/` are swept at start and then every hour.

### 2.2 HTTP routes

| Route | Auth | Purpose |
|---|---|---|
| `GET /`, `/room/*`, `/pair`, `/settings`, static assets | none | PWA shell; unknown non-API paths serve `index.html` |
| `GET /sw.js`, `/manifest.webmanifest` | none | Service worker at root scope, manifest |
| `GET /api/me` | cookie optional | `RemoteMeResponse` |
| `POST /api/pair` | none, rate limited | `RemotePairRequest`; sets the device cookie |
| `POST /api/unpair` | cookie | Removes this device |
| `GET /api/ws` | cookie | WebSocket upgrade, `RemoteClientMessage` / `RemoteServerMessage` |
| `POST /api/uploads` | cookie | Raw image body, `RemoteUploadResponse` |
| `GET /api/uploads/:id` | cookie | Thumbnail/original of an upload for the composer chip |
| `GET /api/files/meta` | cookie | `RemoteFileMetaResponse` for a path referenced by a session |
| `GET /api/files/raw` | cookie | Bytes of a referenced image, PDF, HTML or SVG |
| `POST /api/dictation` | cookie | Raw audio body, `RemoteDictationResponse` |
| `GET /api/push/key` | cookie | `{ publicKey }` |
| `POST /api/push/subscription` / `DELETE` | cookie | Save or remove this device's subscription |
| `POST /api/push/test` | cookie | Sends a test notification to this device |
| `GET /api/push/preferences` / `POST` | cookie | `RemotePushPreferences`: whether this device also gets Pickle pushes while someone uses the Mac |
| `GET /hub` | hub bearer token, loopback peer only | Hub WebSocket |

### 2.3 Security rules

- **Device token.** 32 random bytes, base64url. Cookie `picky_remote`: `HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000`, plus `Secure` when the request is https (section 2.4). Only `sha256(token)` is stored.
- **Pairing.** Only while the hub has started pairing (`hub.pairing.start`). Code: 8 characters from `23456789ABCDEFGHJKMNPQRSTVWXYZ`, shown `XXXX-XXXX`, case- and dash-insensitive, single use, 5 minutes, one active code. Five wrong guesses end the code (`gateway.pairing.ended` reason `exhausted`).
- **Lockout.** Per client IP: 5 failures (wrong pairing code, or a cookie that matches no device) in 10 minutes block the IP for 15 minutes with 429. Client IP is `CF-Connecting-IP` (Cloudflare overwrites it at the edge), else the right-most `X-Forwarded-For` entry (the one the local tunnel appended; earlier entries come from the client), else the socket address.
- **Same origin.** The WebSocket upgrade and every non-GET `/api` request must carry an `Origin` whose host equals the request host (`X-Forwarded-Host` when present, else `Host`). A `Sec-Fetch-Site` other than `same-origin` or `none` is rejected.
- **Revocation.** Removing a device closes its sockets at once (close code 4401) and its cookie stops working.
- **Headers on every response:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy: camera=(self), microphone=(self), geolocation=()`.
- **CSP on the app shell:** `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' wss://<host> ws://<host>; worker-src 'self'; manifest-src 'self'; frame-src 'self'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'; form-action 'self'`.
- **Mac files** (`/api/files/*`, plan "파일 미리보기"): the requested path is resolved like the HUD (`Picky/HUD/Conversation/Bubbles/PickyMarkdownLinkHandler.swift`: relative to the session `cwd`, `~` is home, standardized), then `realpath`. It must equal the realpath of a path the session references: markdown link targets in messages, string `path`/`file_path`/`filePath`/`paths` arguments of tool calls, artifact paths, changed file paths (relative to `cwd`), tool image paths, and the screenshots a user message sent (`screenContext.screenshots`, in both Pickle rooms and the Picky room). Images are sniffed by magic bytes and capped at 20 MB. HTML and SVG get `Content-Security-Policy: sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:` and are shown in a sandboxed iframe. Text previews return the first 1 MB.
- **Limits.** JSON bodies 1 MB, uploads 20 MB, dictation 15 MB, WebSocket inbound frames 1 MB (`REMOTE_LIMITS`).
- **Audit log.** One JSON line per pairing attempt, revocation, command (type, session, text length; for `!` shell messages, the command length and its first 80 characters with tokens, passwords and `Bearer` credentials masked), file access, upload and push subscription. Message text, recordings and transcripts are not logged.

### 2.4 Request scheme

The gateway only listens on loopback, so a request whose host is not `localhost`/`127.0.0.1` came through Tailscale Serve or a tunnel and is https. `X-Forwarded-Proto: https` also counts. Plain http on localhost is the local test path: the cookie has no `Secure`, and `RemoteMeResponse.insecure` is true so the PWA can say push is unavailable.

### 2.5 Host link

One link, to the URL in `hub.host` (`agentd/src/gateway/daemon-link.ts`, `daemon-pool.ts`): connect with `Authorization: Bearer <token>`, wait for `hello`, send `registerAppCapabilities { capabilities: ["sessionProjectionV2"], profile: "core" }` (command `id` doubles as the bootstrap id), then fold `sessionProjectionSnapshot` / `sessionProjectionTransaction` with `agentd/src/domain/session-projection-reducer.ts`. The link also sends `listMainMessages` and follows `mainMessageAppended`, `mainActivityUpdated`, `mainExtensionUiRequested`, `mainExtensionUiCancelled`, `mainTurnSettled`, `mainTasksUpdated`, `quickReply`. Reconnect with backoff (0.5 s doubling to 10 s). The Host refuses the connection with HTTP 503 until its primary daemon is ready (about 15 s after the app starts), as a daemon that is not listening yet would, and the backoff covers it. Commands carry `protocolVersion` from `agentd/src/protocol-base.ts` and resolve on `ack` or `error` with the same `commandId` (10 s timeout). The Host answers a command it cannot deliver with an `error` (`primaryUnavailable`, `sessionOwnerUnavailable`); the gateway reports both to the phone as `macOffline`, as it did when it found no owning daemon itself.

The gateway decides no ownership. Projections outlive the link: when the socket drops, the Host restarts, or the app goes away, rooms keep their last content and the phone sees `macOffline`. The Host's `sessionProjectionBootstrapComplete` for the link's current registration lists every session it holds, and the gateway drops projections it does not list; a completion with another `bootstrapId` is ignored. A completion marked `partial: true` means the Host did not hear from every daemon in time (a daemon slow, reconnecting, or gone), so it prunes nothing. The Host closes the socket with 4000 `membership-changed` when its membership shrinks later (an archived Pickle deleted, for example), and the reconnect's bootstrap prunes the rest. The primary still reads the shared store only at startup, so a session a child created after that is unknown to it. After the child is released the room keeps the child's last state; a new gateway, or a gateway connected to a restarted Host, does not see that session until the app restarts (step 2c of the plan removes this limit).

When a client opens a room the gateway sends the newest snapshot it holds; if that snapshot is incomplete it first asks the Host with `getSessionProjectionSnapshot`. Afterwards it forwards each accepted transaction. A gap or an epoch change (a restarted Host) sends a fresh snapshot.

### 2.6 Rooms

The room list is rebuilt (debounced 150 ms) from projections plus `hub.overlay`: the main room first (`MAIN_ROOM_ID`, title "Picky"), then sessions in `activeSessionIds` and `archivedSessionIds` (without an overlay: every session, archived by the projection flag). Order: active rooms keep the Mac Dock order from `activeSessionIds` (the app flattens `PickyDockLayout` with `PickyDockProjector.cycleSessionIDs`, so group members are contiguous); ungrouped pinned rooms go first; archived rooms follow, newest `updatedAt` first. Without an overlay, `createdAt` ascending stands in for dock order. Activity never reorders a room. `preview` prefers a pending question prompt, then `lastSummary`, then the last assistant message. Status presentation uses `agentd/src/remote/status-presentation.ts`. An active room carries `nextScheduledMessageAt` (the earliest timed message in its projection) and `cronRuns`, the session-scoped Cron runs the app reads from Cron's `jobs.json` and sends in `hub.overlay.cronSchedules` (`Picky/Sessions/PickyCronSessionScheduleStore.swift`); the phone drops runs its own clock has passed and words them with `agentd/web/src/app/schedule-marks.ts`, the port of the Mac dock's wording.

Every projection frame of every Pickle schedules a rebuild, a log line included, and the whole list with the archive runs to hundreds of KB (489 rooms were 225 KB on a real Mac, where one Pickle's extension logged once a second). So the gateway sends phones only what a rebuild changed (`diffRoomList` in `rooms.ts`, `GatewayCore.publishRooms`): nothing when the list is unchanged, `rooms.update` with the changed rooms when ids, order, groups and folders are as before, and the full `rooms` otherwise. Only a phone whose `hello` set `roomUpdates` gets `rooms.update`, and only after that `hello` was answered with a full `rooms`; a phone without it gets the full list on every change.

### 2.7 Commands

| `RemoteCommand` | Goes to | Daemon command / hub request |
|---|---|---|
| `session.send` | owner daemon | `steer` or `followUp` `{ sessionId, text }` |
| `session.schedule` | owner daemon | `scheduleMessage` |
| `session.abort` | owner daemon | `abort { scope }` |
| `session.answer` | owner daemon | `answerExtensionUi` (cancel is `{ cancelled: true }`, as `PickySessionViewModel.cancelExtensionUi`) |
| `session.queue.*`, `session.scheduled.*` | owner daemon | `removeQueuedInput`, `editQueuedFollowUp`, `sendQueuedFollowUpNow`, `clearQueue`, `cancelScheduledMessage`, `sendScheduledMessageNow`, `editScheduledMessage` |
| `session.setModel` / `setThinking` / `setFast` / `setNotify` | owner daemon | `setSessionModel`, `setSessionThinkingLevel`, `setSessionFastMode`, `setNotifyMainOnCompletion` / `setNotifyMacOSOnCompletion` |
| `session.markRead` | owner daemon | `markSessionRead { sessionId }`; the room's `unread` comes from the session projection |
| `session.archive` | owner daemon | `setPickleArchived { sessionId, archived }` with no `archiveMode`, 60 s wait (a restore starts the child). The owner refuses with `archive_mode_required (continue \| stopThenArchive)` while work is running, as for the app's archive without a choice; an archive the Mac already made is a no-op that keeps `archivedAt`. The app still releases the archived child once its undo window ends. A restore answers only after the child serves it |
| `pickle.create` | Host, then owner daemon | `createEmptyPickleSession { sessionId, context }` with a 60 s wait, then a best-effort `recordPickleFolder { cwd }` that the answer does not wait for and only the try that created the Pickle sends (the Host link also registers `pickleFolders`). The gateway names the Pickle: `session-<UUID v5 of (device id, command id)>`, so the phone's resend of an unanswered command finds the same Pickle (`sessionAlreadyExists` waits up to 60 s, the creation bound, for its projection and answers with the id). A retried create answers ok without sending the first message the first attempt never sent: the gateway cannot tell a delivered message from a lost one, so it sends none a second time. The PWA sends no `text` with `pickle.create` today, so no message is lost in practice; a client that does would have to check the room before sending the message again. A creation the Host could not carry out reaches the phone as `rejected` with the Host's reason (`macOffline` stays for a missing or down Host link). The audit entry carries the derived session id. The context is the app's neutral one (`source: "system"`, no screen or app data, `warnings: ["manualPickle=true"]`, trimmed `cwd`). No notification flags: the Host hands the user's new-Pickle defaults to the child. When `text` is set, the gateway waits up to 15 s for the session to appear and sends `followUp` |
| `main.send`, `main.abort`, `main.answer` | hub | same-named `HubRequest` |
| `main.task.control`, `main.delegation.resolve` | primary daemon | `controlMainTask { taskId, action }`, `resolveMainDelegation { decisionId, choice }`; the phone never starts a Task, it stops or resumes one or answers a decision the main agent raised |

Text with uploads is built like `PickyConversationComposerView.submissionText`: attachment paths joined by newlines after the trimmed draft, and a leading space when the result starts with `!` (so attachments never become `!` shell arguments). `commandId`s are remembered per device (last 1000); a repeat returns the first result instead of running again. Commands for a room fail with `macOffline` while the hub is disconnected.

**Room open.** Opening a Pickle's room sends the Host a `warmSession` hint so a sleeping child starts early (`docs/per-pickle-daemon-topology.md`, "Idle children sleep"), at most once per room per 30 s. The gateway sends it only when it knows the Pickle is not archived (`pickleArchivedState` in `rooms.ts` reads the Mac's overlay, then the daemon's `archived`); an archived Pickle or a state not known yet gets no hint, because an archived Pickle's child is never idle-released.

**Archived rooms.** An archived Pickle's room shows a restore bar (the Mac's notice and "Restore" label) instead of the composer until the Pickle is restored, and the gateway refuses `session.send` and `session.schedule` to a Pickle it knows is archived (`rejected`, "Cannot send input to an archived session") without forwarding them, because every forwarded command would start that Pickle's child; an unknown state still forwards.

**Known limits.** The phone has no recovery action for `workingDirectoryMissing`: a message to a Pickle whose working folder was deleted comes back as the refusal text (`Working folder does not exist: <path>`), and the Pickle is recovered from the Mac. Before the child stopped recreating folders (`docs/multi-platform-plan.md` 6.7, "2단계 마무리") the same message went through because the child made the folder silently. Creating, archiving, and restoring from the phone still need the Mac app running (the `hubConnected` gate), because the Host runs only while the app does.

### 2.8 Push

VAPID keys (P-256) are created on first start. Payloads use `aes128gcm` (RFC 8291) and VAPID JWTs (RFC 8292) with Node `crypto`, no dependency. The subject is `hub.config.publicUrl`; without it, push is off. Endpoints must be on `fcm.googleapis.com`, `*.push.apple.com`, `updates.push.services.mozilla.com` or `*.notify.windows.com`. At most 5 subscriptions per device; a 404 or 410 deletes the subscription.

The primary daemon's `mainTasksUpdated` folds into the main room (`agentd/src/gateway/main-tasks.ts`): `backgroundTasks` counts Tasks still holding a worker, a pending delegation decision counts as a pending question, and a bounded view goes to the phone as `main.tasks`. The room places each Task and decision in the conversation turn where it started, with the same rule as the Mac (`agentd/web/src/room/policy/main-tasks.ts`, `Picky/MainAgent/PickyMainTaskPresentation.swift`); there is no Tasks section above the composer. A pending decision uses the pinned-question bar when no extension question is open, and an answered one links to the Pickle room it created.

Triggers (per device; skipped while that device has the room open and visible): a room gains a pending question; a session becomes `completed`; a session becomes `failed` or `blocked`; a main reply arrives within 30 minutes of a `main.send` from that device. One notification per room per 10 seconds. The badge counts rooms with a pending question.

**While someone uses the Mac.** Before a Pickle room push, the gateway asks the hub `mac.presence` (a `gateway.request` without `deviceId`) and gets `HubMacPresence`: seconds since the last keyboard, mouse or trackpad input in the login session, and whether the screen is locked or asleep or the session is off the console. Input in the last 120 s on an unlocked Mac means the Mac is in use, and then the push skips every device that left "also while using the Mac" off (`DeviceRecord.pushWhileMacInUse`, off by default; the phone's settings change it through `/api/push/preferences`). The dock on the Mac already shows that Pickle. The hub reads both values without any permission prompt (`Picky/Remote/PickyRemoteMacPresence.swift`). The gateway asks only when a Pickle push would reach such a device, keeps one answer for 5 s so a burst asks once, and treats a missing hub, an error or no answer within 1 s as "not in use", so a slow Mac never costs a push. A skipped push is not sent later. The main room is never filtered: its questions and replies often follow a request sent from the phone, which the Mac deliberately does not show.

## 3. Remote hub (Swift)

Lives in `Picky/Remote/`; the settings UI in `Picky/Hub/Settings/`. Responsibilities:

1. **Gateway process.** While remote access is on: launch `node <agentdRoot>/dist/gateway/main.js` with the env of 2.1, resolving Node and the agentd root the same way `PickyAgentDaemonLauncher` does. Logs go to `Logs/gateway.stdout.log` / `gateway.stderr.log`. Restart with backoff if it exits while enabled; stop when turned off or when the app quits.
2. **Hub socket.** `ws://127.0.0.1:<port>/hub` with the bearer token, reconnecting. Send `hub.hello`, `hub.host` (the Host's session endpoint from the launcher, absent while no Host runs; it changes when the Host restarts on a new port), `hub.overlay`, `hub.config` on connect and again when they change (overlay throttled to 300 ms, sent only when different). Subscribe to narrow publishers; never re-render HUD views (`docs/perf-profiling.md`).
3. **Requests.** `main.send` (context without screen capture, registered first as a new `PickyContextOwner` case `.remote` that shows no cursor bubble and plays no voice), `main.abort`, `main.answer`, `dictation.transcribe` (decode the file to PCM buffers, feed a session from `BuddyTranscriptionProviderFactory.makeDefaultProvider()`, delete the file), `mac.presence` (input idle time and screen lock, section 2.8). Never open a system permission prompt for a remote request.
4. **Hub page** "웹 접속" (its own sidebar entry, `Picky/Hub/Pages/PickyHubRemotePage.swift`; it was a Settings group before): on/off, status, "This Mac" (**Open in browser** asks the gateway for a one-time loopback link over the hub socket, `hub.localOpen.start` → `gateway.localOpen`; `GET /api/local-open` spends it only from a loopback peer with no forwarding header, keeps an already-paired browser's device and otherwise adds one marked `local`), "Remote access" (Off, Tailscale Serve with on/off buttons that run `tailscale serve`, or Cloudflare with a temporary address or a URL on the user's domain), connect-a-device sheet with QR (`<publicUrl>/#pair=<code>`) and code, device list with revoke, keep-awake toggle, and the speech recognition pre-grant from plan "폰 받아쓰기".
5. **Temporary Cloudflare address.** With the Cloudflare entrance in `quick` mode, `PickyCloudflareQuickTunnel` runs the user's Homebrew `cloudflared tunnel --no-autoupdate --protocol http2 --url http://127.0.0.1:<port>` while remote access is on (HTTP/2 because a Quick Tunnel otherwise pins QUIC and never connects on networks that drop UDP 7844), independent of gateway restarts so the address survives them. The address is taken from `cloudflared`'s log once it also logs `Registered tunnel connection`, then sent as `hub.config.publicUrl`. A crash-orphaned `cloudflared` is stopped on the next start through `Remote/cloudflared.pid` (checked against the executable path); its log is `Logs/cloudflared.log`. The last address is remembered, and a different one while phones are paired shows "pair again" until the next pairing.

## 4. PWA

Source `agentd/web/`, built by `agentd/web/build.mjs` (esbuild) into `agentd/dist/web/`. Preact + TSX, `@preact/signals` for state, `marked` (lexer only) for markdown, `jsqr` for the in-app QR scanner. The session reducer is imported from `agentd/src/domain/session-projection-reducer.ts`, wire types from `agentd/src/remote/protocol.ts`.

Why Preact:

- Components and props map one to one onto the SwiftUI HUD views the PWA ports.
- The runtime is a few KB (the whole app bundle is about 214 KB), which matters on a first open over a temporary tunnel; React would add roughly ten times that for the same JSX.
- `@preact/signals` keeps one signal per room, so a streaming Pickle re-renders its own room and nothing else.
- esbuild compiles TSX directly: one `build.mjs`, no dev-server toolchain, and the output is static files the gateway serves.
- It is TypeScript, so the browser imports the daemon's session reducer and protocol types and renders the same session as the Mac.

Plain DOM was too heavy for the state-driven bubbles, questions and panels; Svelte or Solid would be as small but need their own compiler, while JSX and hooks are the most familiar shape for contributors. The cost is that Preact ships no accessible primitives: dialogs, focus and tabs are hand-built (`agentd/web/src/ui/use-dialog.ts`). If such widgets keep growing, reconsider a headless accessible component library.

- **Same look as the HUD.** Port the reviewed prototypes in `docs/prototypes/picky-remote-pwa/` (tokens, base, room list, header, chat bubbles, presence and activity, question, composer). `tokens.css` is generated from the Swift design system by the prototype tool and copied verbatim.
- **Copy** comes from `Picky/Resources/Localizable.xcstrings` (keys extracted at build time), plus phone-only keys in `agentd/web/i18n/remote-strings.json` (ko and en, reviewed with `.agents/skills/picky-ux-writing/SKILL.md`).
- **Bundle hygiene.** Browser code imports runtime values only from `agentd/src/remote/constants.ts`, `agentd/src/remote/status-presentation.ts` and `agentd/src/domain/session-projection-reducer.ts` (about 3.5 KB gzip together). `agentd/src/protocol.ts` and `agentd/src/remote/protocol.ts` are `import type` only: their runtime values pull in zod and every daemon schema (about 100 KB gzip).
- **No HTML strings.** Markdown and agent output render to VNodes; `dangerouslySetInnerHTML` and `innerHTML` are banned outside the sandboxed preview iframe. Links: `http(s)` open in the browser, local paths open the file preview, anything else is plain text.
- **Routes.** `/` room list, `/room/<id>` conversation (`main` for Picky), `/settings`, `/pair` (also `#pair=<code>` on any route).
- **Service worker** (`/sw.js`): caches the shell for offline start, network-only for `/api`, shows push notifications, opens `/room/<id>` on click, sets the app badge. The notification badge (`icons/badge-96.png`) is a white glyph on transparency because Android paints only its alpha channel; `web/tools/make-icons.sh` cuts it from the app icon.
- **Saved copy** (plan decision 12): `agentd/web/src/app/offline-cache.ts` keeps the latest live room list, the Picky room and every Pickle room the phone opened (the newest 40 rooms, each with its newest 200 messages) in IndexedDB, written at most every 1.5 s per room and flushed when the app is hidden (`offline-copy.ts`). Each record names the device that received it. At launch the copy is read while `/api/me` is still being asked, so a phone whose Mac is asleep opens to its rooms at once; a copy exists only on a phone that was paired, which is why the shell may show it before the answer. Live data replaces it as it arrives (`AppStore.showSavedCopy`, `RoomRuntime.savedAt`), and the connection banner adds "Last received" with the open room's (else the list's) saved time. `paired: false`, a revoked device, disconnecting in settings, or another device's id from `/api/me` removes the copy from the phone and the screen. Nothing is sent from it: the composer stays off until the socket is back. Known limits: images and file previews need the Mac, and a room saved while running still shows its running line.
- **Updates after a Picky update.** `index.html` names its build in `<meta name="picky-build">`, hashed from the files the browser loads, and settings shows the same id. The gateway sends the id of the bundle it serves in every `welcome` (`agentd/src/gateway/web-bundle.ts`). A page running another build reloads itself once it is on screen, no text field, sheet or menu is in use, and nothing only that page holds is in flight: an unanswered command, image chips, a recording, or a queued-message edit (`agentd/web/src/app/app-update.ts`; drafts survive the reload). It checks again when focus leaves a field, when the app returns to the foreground, and every 15 s while it waits. `sessionStorage` records the build it reloaded for, so a stale shell cannot make it reload in a loop.
- **Launch splash**: `web/index.html` paints the mascot before the bundle runs; `web/src/app/splash.ts` removes it once `/api/me` settles the pairing state, after the 0.84 s opening at most. Demo builds remove it at once unless the URL has `splash=1`.
- **Demo mode.** `?demo=1` swaps the gateway transport for an in-browser fixture transport so every screen renders without a Mac.

## 5. Dev harness and tests

`pnpm --dir agentd run dev:remote` starts a Host with the mock runtime (temporary app support dir; `agentd/src/gateway/dev/host-process.ts`), which starts the primary on port 17732, the gateway (port 17741) and a Node stand-in for the hub that reports the Host (`hub.host`), a small overlay, and answers hub requests. The gateway creates and archives Pickles through the Host itself (`pickle.create`, `session.archive` never reach the stand-in). The stand-in seeds its demo Pickles the way the app creates one (`createEmptyPickleSession { sessionId }` through the Host's session endpoint), and, like the app, releases an archived Pickle's child (`releasePickleDaemon`) when it sees the archived projection. `main.send` goes through the primary and `dictation.transcribe` returns fixed text. `--public-url <https origin>` makes the stand-in hub report a tunnel's address (for example `cloudflared tunnel --url http://127.0.0.1:17741`), so the pairing link and the Web Push subject use it. It starts pairing and prints the URL and code, stops the Host (and with it every daemon) on exit, and never touches the user's running Picky or `~/Library/Application Support/Picky`.

Tests: gateway units and end-to-end tests over real sockets in `agentd/src/gateway/*.test.ts`. `gateway-e2e.test.ts` drives the gateway, a real Host with the mock runtime, the stand-in hub and a WebSocket client; `gateway-child-daemon-e2e.test.ts` runs real child daemons through the Host and fails if a Pickle created before the gateway attached stays invisible, its room vanishes when the child is released, a phone follow-up does not reach the child, or rooms lose their content when the Host closes the gateway's socket with 4000. `daemon-pool.test.ts` covers the single Host link: projections kept across a disconnect, pruned only by the current registration's completion, gap recovery, and a new epoch replacing state; shared rules in `agentd/src/remote/*.test.ts`; Swift Testing suites `PickyTests/PickyRemote*Tests.swift` that decode `contracts/remote/hub/` and drive the request handler with fakes; `PickyRemoteGatewayIntegrationTests`, opt-in with `TEST_RUNNER_PICKY_REMOTE_GATEWAY_INTEGRATION=1` and skipped otherwise, runs `agentd/dist/gateway/main.js` (build it first) through the production launcher, hub client and access controller: turn on, connect, pair over HTTP, revoke, turn off; browser checks at 390 pt in light and dark from the demo mode and the dev harness. `pnpm --dir agentd run check:web-taps` (web/tools/hit-test.mjs, needs Chrome) checks that every visible control on the demo screens receives a tap at its center; screenshots cannot show a transparent layer that swallows taps. `pnpm --dir agentd run check:web-keyboard` (web/tools/keyboard-check.mjs, needs Chrome) sends real key events at desktop size: every sheet and menu takes focus, keeps Tab inside, closes with Esc and returns focus to its control, and each screen has one main landmark and one h1. Dialog behaviour comes from one hook, `agentd/web/src/ui/use-dialog.ts`. Contrast is fixed in `agentd/web/src/styles/a11y.css`, a web-only layer over the generated `tokens.css`: the Mac's tertiary text and the light destructive and warning text fall under WCAG AA 4.5:1 at the PWA's 10-11 px, and the layer shifts only those values.

## 6. Packaging

`agentd/package.json` `build` compiles TypeScript and then runs the web build, so `dist/gateway/` and `dist/web/` ship inside `Picky.app/Contents/Resources/agentd` through `scripts/package-agentd-runtime.sh`. The script fails when `dist/gateway/main.js` or the PWA entry files (`index.html`, `sw.js`, `manifest.webmanifest`) are missing from the runtime, because the app starts the gateway only when the user turns remote access on and a missing file would surface only then. Remote access is off by default and nothing listens until the user turns it on.
