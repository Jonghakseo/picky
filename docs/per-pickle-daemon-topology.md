# Per-Pickle daemon topology

_Last updated: 2026-10-20_

Picky.app talks to more than one `picky-agentd` process. This document is the
reference for who hosts what, how connections are keyed, and which rules decide
session ownership when several daemons report the same session id. The rules
themselves live in `Picky/Sessions/Projection/PickyProjectionOwnershipLedger.swift`
and are unit-tested in `PickyTests/PickyProjectionOwnershipLedgerTests.swift`.

## 1. Processes

```text
Picky.app
  └─ Host             random port       agentd/src/host (dist/host/index.js); no Pi SDK
        ├─ primary daemon   127.0.0.1:17631   PICKY_AGENTD_MODE=primary (default)
        │     hosts: main Picky agent, CLI/external Pickles, handoff/pinned Pickles,
        │            settings/dock-group/push-to-talk bridges, Pi OAuth, package ops
        └─ child daemon ×N  random port       PICKY_AGENTD_MODE=child
              hosts: exactly one manual Pickle, bound to that Pickle's workspace cwd
```

The app launches the Host with the environment it builds for the primary. The Host
starts the primary with that environment unchanged and builds each child's from it
(`agentd/src/host/environment.ts`). Since step 2b of `docs/multi-platform-plan.md` the
app no longer launches daemons itself, but it still connects to each of them directly.

| Env var | Primary | Child |
|---|---|---|
| `PICKY_AGENTD_TOKEN` | shared bearer token | same token |
| `PICKY_AGENTD_PORT` | fixed (17631) | omitted; child binds a random port |
| `PICKY_AGENTD_PARENT_PID` | app pid, daemon exits with the app | same; daemons watch the app, not the Host, so a Host crash leaves them running |
| `PICKY_AGENTD_READY_FD` | set by the Host: the ready line also goes to fd 3 | set by the Host: the ready line goes only to fd 3, nothing on stdout |
| `PICKY_AGENTD_SESSION_ID` | – | required; the only session id the child may create |
| `PICKY_AGENTD_SESSION_CWD` | – | required; initial default cwd |
| `PICKY_AGENTD_PRIMARY_URL` | – | parsed and logged only; nothing connects to it |
| `PICKY_APP_SUPPORT_DIR` | app support root | same root; sessions share one store |

`agentd/src/bootstrap.ts` validates the mode. In child mode the session id
factory is single-use: the first `create` returns the configured id and any
second create throws, so a child can never grow a second session.

## 2. Lifecycle

1. The HUD asks `PickySessionListViewModel` to create a manual Pickle. The view
   model calls `PickyManualPickleChildSpawning.spawnManualPickleChild` on the
   router.
2. `PickyAgentDaemonPool.spawnChild` asks the Host (`spawnPickleDaemon`, through
   `PickyHostClient`) with the launch values it reads fresh from settings. The Host
   starts `picky-agentd` in child mode, waits for its ready line on fd 3 (30 s), and
   answers with the port and a per-session generation. It allows one live daemon per
   session, so the pool waits for an earlier released child of the same session to
   exit first. The pool does not retry.
3. `PickyAgentClientRouter.spawnChildClient` builds a websocket client for the
   endpoint, registers app capabilities (including `sessionProjectionV2`), and
   starts forwarding events under the owner key `child:<sessionId>`.
4. Commands addressed to that session id are routed to the child; everything
   else goes to the primary (`connectedClient(for:)`).
5. `releaseChild` tears the websocket down, asks the Host to release that
   generation (`releasePickleDaemon`: the Host checks the generation and signals in
   one turn, then answers after the real exit), and marks the id retired. A retired id can be respawned with the same
   id (same cwd) after a HUD restart; ownership returns to the child only once
   the pool has actually recreated it.

Pickle completion notifications never originate in the app, but the app routes
them. Every daemon (the primary for CLI and handoff Pickles, each child for its
own Pickle) asks the app over its own socket with the `notifyMainOfPickleCompletion`
bridge operation (`forwardPickleCompletionToPrimary` in `agentd/src/bootstrap.ts`,
which despite its name does not contact the primary). The app-owned coordinator
honors the user's Main Picky / macOS destination: it posts the macOS notification
itself and sends the main agent delivery to the primary.

Daemons inherit the Host's stdout and stderr, whose read end the app holds, so
their logs reach `Logs/agentd.stdout.log` and `agentd.stderr.log` as before, also
after a Host restart; the app keeps draining a replaced pipe until EOF. The Host
records every daemon in `<app support>/Host/daemons.json` as soon as it exists.
When the primary exits, the Host exits with the same code and leaves children
running, so the app's launcher restart and failure handling apply as before. A
restarted Host adopts a recorded daemon only when its `hello.instance` matches the
recorded pid, mode, and session, terminates one that never became ready, and leaves
anything it cannot verify alone. On SIGTERM (app quit, update relaunch) it signals
every daemon at once and kills what is left after 1.5 s.

## 3. Session projection ownership

Every connection (primary or child) delivers its own v2 projection stream:
`sessionProjectionSnapshot` per session during bootstrap,
`sessionProjectionBootstrapComplete` with the full membership it observed, then
live `sessionProjectionTransaction` frames. Because all daemons share one
session store, the primary can also list sessions a child currently hosts.
The ledger decides how those overlapping views combine:

- **Owner assignment.** A session id is owned by the first connection whose
  current bootstrap snapshot reports it. A later snapshot from a different
  connection is forwarded for rendering but never transfers ownership.
- **Generation and correlation.** `registerAppCapabilities` starts a bootstrap
  generation per owner key. A completion is accepted only if it matches the
  current generation and bootstrap id, was not already accepted, and its epoch
  equals the epoch the snapshots of that bootstrap carried. A bootstrap that
  observes two epochs is poisoned until the next registration.
- **Pruning scope.** An accepted completion removes only records owned by that
  connection that the completed index no longer lists. Primary cannot prune a
  live child's record and a child cannot prune primary records.
- **Booting children.** A child completion becomes destructive only after that
  connection generation has produced the snapshot for its own session and the
  router still holds a live, non-retired client for it. An empty index that
  arrives before the first scoped snapshot is consumed for correlation only.
- **Released children.** `releaseChild` transfers ownership to primary but
  remembers the primary epoch at release time. A primary completion that omits
  the released id is not authoritative until its epoch differs from the release
  epoch, which proves a daemon restart rehydrated the shared store rather than a
  same-process socket reconnect.
- **Disconnect.** Dropping all sockets clears per-connection correlation and the
  known primary epoch but keeps session ownership, so a reconnect cannot
  reassign records to the wrong owner.

The five failed approaches that led to these rules are recorded in
`docs/archive/cross-daemon-session-ownership.md`.

### Remote access uses the same execution owners

The optional phone PWA reaches these daemons through a local gateway. Since step 2d-1 of `docs/multi-platform-plan.md` the gateway connects only to the Host's session endpoint (the Host's root path; the Mac app's remote hub reports its URL as `hub.host`). That endpoint behaves like one daemon: per client it opens one socket to each daemon, drops frames from daemons that do not own the session (the primary also lists child sessions), shows one epoch, and sends commands to the session's owner (`agentd/src/host/session-relay.ts`, `session-directory.ts`, scenarios in `contracts/session-routing/`). It refuses connections with HTTP 503 until the primary is ready. A few commands name a Pickle but belong to the primary, such as `notifyMainOfPickleCompletion` for the main agent and the CLI-entry commands; `agentd/src/host/command-routing.ts` lists every command with a `sessionId` and where it goes, and a test fails when one is missing. `createEmptyPickleSession` carries the new Pickle's `sessionId` so it reaches that child (the child checks the id; the primary refuses one). `reloadPlugins` and `reloadPiAuthentication` go to every daemon after a `commandFanout { commandId, daemonCount }` event tells the client how many answers to expect. When a daemon acknowledges `deleteSession`, the Host drops the session and closes its other client connections with 4000 so they bootstrap without it. The gateway and browser do not host another Pi runtime or create an independent copy of a Pickle.

App-owned actions, including creating and archiving Pickles, still go through the Mac hub and its existing lifecycle. The Mac app itself still connects to each daemon and uses the ownership ledger above until step 2d-2 moves it onto the Host endpoint too. The gateway's link rules are in the [remote implementation guide](remote-pwa-implementation.md#25-host-link).

## 4. Where to look

| Concern | File |
|---|---|
| Daemon processes, registry, adoption | `agentd/src/host/` (`supervisor.ts`, `adoption.ts`, `registry.ts`), `contracts/host/` |
| Child lifecycle as the app sees it | `Picky/PickyAgentDaemonPool.swift`, `Picky/PickyHostClient.swift`, `Picky/PickyHostChildSpawner.swift` |
| Command routing, child client cache, retirement | `Picky/PickyAgentClientRouter.swift` |
| Ownership and completion rules (pure) | `Picky/Sessions/Projection/PickyProjectionOwnershipLedger.swift` |
| Mode/env validation, single-use session id | `agentd/src/bootstrap.ts` |
| Projection bootstrap on the daemon | `agentd/src/application/session-projection-v2-broadcaster.ts` |
| Completion forwarding | `agentd/src/application/pickle-completion-coordinator.ts` |
