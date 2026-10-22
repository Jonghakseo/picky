# Per-Pickle daemon topology

_Last updated: 2026-10-21_

Picky runs more than one `picky-agentd` process, and Picky.app reaches all of
them through one Host connection. This document is the reference for who hosts
what, how commands find their daemon, and which rules decide session ownership
when several daemons report the same session id. Since step 2d-2b-2 of
`docs/multi-platform-plan.md` the rules live only in the Host
(`agentd/src/host/session-directory.ts`, `session-relay.ts`, `command-routing.ts`),
and the scenarios in `contracts/session-routing/` play them against it.

## 1. Processes

```text
Picky.app
  └─ Host             127.0.0.1:17631   agentd/src/host (dist/host/index.js); no Pi SDK
        ├─ primary daemon   random port       PICKY_AGENTD_MODE=primary (default)
        │     hosts: main Picky agent, CLI/external Pickles, handoff/pinned Pickles,
        │            settings/dock-group/push-to-talk bridges, Pi OAuth, package ops
        └─ child daemon ×N  random port       PICKY_AGENTD_MODE=child
              hosts: exactly one manual Pickle, bound to that Pickle's workspace cwd
```

The app launches the Host with the environment it builds for the primary. The Host
listens on that environment's `PICKY_AGENTD_PORT` (`PICKY_HOST_PORT` overrides it in
tests), starts the primary with the same environment except `PICKY_AGENTD_PORT=0`, and
builds each child's from it (`agentd/src/host/environment.ts`). The app does not launch
daemons itself (since step 2b) and does not connect to them (since step 2d-2b-2): its
one daemon client reaches the Host's session endpoint on 17631, and `PickyHostClient`
reaches the Host's lifecycle protocol at `/host`. The Host writes
`agentd-connection.json` (step 2f, F10): `url` is the Host's session endpoint, which the
CLI, `picky-debug`, and the Pi handoff extension use for everything, and `primaryHttpUrl`
is the primary's HTTP base, which the app's Edge TTS requests use because the Host answers
plain HTTP with 426. `defaultCwd` follows the user's setting. The primary a Host started
never writes the file; one no Host started (a test, a standalone daemon) writes it with its
own endpoint and no `primaryHttpUrl`.

| Env var | Primary | Child |
|---|---|---|
| `PICKY_AGENTD_TOKEN` | shared bearer token | same token |
| `PICKY_AGENTD_PORT` | 0, a random port (the Host listens on the app's 17631) | omitted; child binds a random port |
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

1. Every new Pickle gets its own child, started by the Host. A client names the new
   session (the HUD's `createEmptyPickleSession`, the phone's `pickle.create`, a
   `duplicatePickleSession` whose `sessionId` is the copy and `sourceSessionId` the
   Pickle copied) and sends the creation command through the app's one Host client.
   The Host (`ChildLifecycle.placeCreation`) refuses an id that already has a home,
   a running child, or a creation in progress; otherwise it starts the session's
   child in the folder the command names (the source's folder for a duplicate),
   holds the command until the child is ready (30 s start deadline, `fail` after
   it), and delivers it there. A creation the child rejects, or a child that exits
   before it reported the session, leaves no child and no home without a session
   file; a session the child created and then marked failed stays, as failed.
2. The primary never creates a Pickle for a client. The main agent's delegation,
   `picky pickle-create`, and the Pi handoff's busy case ask the Host instead: the
   primary resolves the context, the folder, and the notification defaults, and sends
   `pickleCreationRequested` to the holder of the `pickleCreation` capability, which is
   the Host's own client link (`host/primary-client-link.ts`). `PickleCreator` mints the
   id, starts the child through the same lifecycle, sends it the creation command on its
   own connection, and answers (`completePickleCreation`) once the child has the session
   and every client that keeps a projection view has been sent its first frame (5 s
   bound), so a group broadcast the primary sends afterwards never overtakes the card. One
   60 s bound covers a request: the child's start (30 s), its creation (20 s), the wait.
   The Pi handoff's idle pin is the one creation the primary writes itself: it makes the
   session's child home first and starts no process (`pinPickleSession`); the first runtime
   command lends the lease to a child like it does for any idle child Pickle.
3. The Host starts `picky-agentd` in child mode with the launch values it reads itself
   (the Pi folder and binary from its own environment, the new-Pickle model and
   thinking level from the primary's core settings), waits for its ready line on fd 3
   (30 s), and gives it a per-session generation. It allows one live daemon per
   session. The app opens no socket per child: the Host links to the new child and
   relays its sessions to every client.
4. Every command goes through that client. The Host sends a command with a session
   id to the session's owner and everything else to the primary
   (`agentd/src/host/command-routing.ts`). A command for a child that is starting or
   between sockets is held for it (35 s and 10 s), never sent elsewhere.
5. `releaseChild` asks the Host to release that generation (`releasePickleDaemon`:
   the Host checks the generation and signals in one turn, then answers after the
   real exit) and marks the id retired. A follow-up to a retired or exited child
   makes the Host start the child again with the same id (same cwd); ownership
   returns to the child only once it is ready. The decision when to release an
   archived child stays with the app (the undo toast).

Pickle completion notifications are routed by the Host, not the app (docs/multi-platform-plan.md, step 2g).
Every daemon (each child for its own Pickle; the primary only for the flat Pickles created before every new Pickle
got its own child) sends a finished Pickle's completion to the Host's own connection to it
(`forwardPickleCompletionToPrimary` in `agentd/src/bootstrap.ts`, which despite its name does not contact the
primary). The Host keeps one such connection per live daemon, registered as a core client holding
`pickleCompletion` (`agentd/src/host/completion-links.ts`), so a daemon always has a holder, with or without an
app or phone connected. A daemon that finds none (the Host is starting, reconnecting, or restarting around a daemon
that stayed up) waits for one for up to 60 s and then logs the loss. `agentd/src/host/completion-router.ts` honors
the Pickle's snapshotted Main Picky / macOS destination and de-duplicates by completion id and channel in Host
memory: the main agent's share goes to the primary over the Host's connection to it
(`notifyMainOfPickleCompletion`, accepted once, refused with the primary's own reason when it has no main
runtime), and the macOS banner notice (`pickleCompletionNotice`) goes to every desktop client. The app keeps what
only it knows: whether the Pickle's card is open (then no banner). A phone never gets the notice. A completion
announced by a run that loaded an already settled session (a primary start, a lease taken back, a child's own
load) is not announced again.

Daemons inherit the Host's stdout and stderr, whose read end the app holds, so
their logs reach `Logs/agentd.stdout.log` and `agentd.stderr.log` as before, also
after a Host restart; the app keeps draining a replaced pipe until EOF. The Host
records every daemon in `<app support>/Host/daemons.json` as soon as it exists.
When the primary exits, the Host exits with the same code and leaves children
running, so the app's launcher restart and failure handling apply as before. A
restarted Host binds its port first, then adopts a recorded daemon only when its
`hello.instance` matches the recorded pid, mode, and session, terminates one that never
became ready, and leaves anything it cannot verify alone. If the port is taken, the Host
exits before adopting anything and the launcher's restart backoff retries; a daemon left
by an earlier app exits on its own once that app's pid is gone. On SIGTERM (app quit, update relaunch) it signals
every daemon at once and kills what is left after 1.5 s.

## 3. Session projection ownership

Every daemon delivers its own v2 projection stream to the Host:
`sessionProjectionSnapshot` per session during bootstrap,
`sessionProjectionBootstrapComplete` with the full membership it observed, then
live `sessionProjectionTransaction` frames. Because all daemons share one
session store, the primary can also list sessions a child currently hosts. The
Host's `SessionDirectory` turns those views into what one daemon would send:

- **Owner.** The Host's supervisor is the only source of ownership: a session
  belongs to the ready or adopted child the supervisor holds for it, otherwise
  to the primary. Frames from any other daemon are dropped but remembered, so
  that daemon's later completion can still prove a session gone.
- **One epoch, one revision numbering.** Clients see the Host's epoch. Each
  (daemon, daemon epoch) segment gets an offset above every revision forwarded so
  far, so revisions never move backwards when a session moves from the primary to
  a child and back.
- **Pruning.** A completion counts only for the bootstrap id and the epoch its
  snapshots carried. It removes only sessions that the completing daemon owns,
  reported earlier at the same epoch, and no longer lists. A primary that never
  saw a child's session therefore cannot remove it.
- **Bootstrap to clients.** The Host lists what it holds when every daemon has
  completed, or after 30 s with `partial: true`. A partial completion removes
  nothing on the client.
- **Membership shrinking.** When a daemon acknowledges `deleteSession`, or a
  completion removes sessions that other clients know, the Host closes those
  connections with 4000 (`membership-changed`) so they bootstrap again.

The Mac app keeps only the checks that still mean something on one connection
(`Picky/Sessions/Projection/PickyProjectionBootstrapTracker.swift`): a completion
counts once, for the current registration's bootstrap id, at the epoch its
snapshots carried; a bootstrap that saw two epochs removes nothing; a partial
completion removes nothing; a dropped connection, including the 4000 close, keeps
every card until the next completion. The rules the app used to apply across
several connections (`PickyProjectionOwnershipLedger`, deleted in step 2d-2b-2)
and the five failed approaches behind them are in
`docs/archive/cross-daemon-session-ownership.md`.

### Remote access uses the same execution owners

The optional phone PWA reaches these daemons through a local gateway. Since step 2d-1 of `docs/multi-platform-plan.md` the gateway connects only to the Host's session endpoint (the Host's root path; the Mac app's remote hub reports its URL as `hub.host`), the same endpoint the Mac app uses since step 2d-2b-2. That endpoint behaves like one daemon: per client it opens one socket to each daemon, drops frames from daemons that do not own the session (the primary also lists child sessions), shows one epoch, and sends commands to the session's owner (`agentd/src/host/session-relay.ts`, `session-directory.ts`, scenarios in `contracts/session-routing/`). It refuses connections with HTTP 503 until the primary is ready. A few commands name a Pickle but belong to the primary, such as `notifyMainOfPickleCompletion` for the main agent and the CLI-entry commands; `agentd/src/host/command-routing.ts` lists every command with a `sessionId` and where it goes, and a test fails when one is missing. `createEmptyPickleSession` carries the new Pickle's `sessionId` so it reaches that child (the child checks the id; the primary refuses one), and so does `createPickleFromHandoff` when the app names the Pickle; without an id it goes to the primary. `asyncTaskCommand` goes by the session id inside the command it wraps. `reloadPlugins` and `reloadPiAuthentication` go to every daemon after a `commandFanout { commandId, daemonCount }` event tells the client how many answers to expect. When a daemon acknowledges `deleteSession`, the Host drops the session and closes its other client connections with 4000 so they bootstrap without it. The gateway and browser do not host another Pi runtime or create an independent copy of a Pickle.

App-owned actions, including creating and archiving Pickles, still go through the Mac hub and its existing lifecycle. The phone and the Mac now see the same ownership rules because both use this endpoint. The gateway's link rules are in the [remote implementation guide](remote-pwa-implementation.md#25-host-link).

## 4. Where to look

| Concern | File |
|---|---|
| Daemon processes, registry, adoption | `agentd/src/host/` (`supervisor.ts`, `adoption.ts`, `registry.ts`), `contracts/host/` |
| Child lifecycle as the app sees it | `Picky/PickyHostClient.swift`, `Picky/PickyHostChildReleaser.swift` (the app starts no child) |
| Creating a Pickle in its own child | `agentd/src/host/child-lifecycle.ts` (`placeCreation`, `createForHost`), `agentd/src/host/pickle-creator.ts`, `agentd/src/host/primary-client-link.ts` |
| Ownership, revision mapping, completion pruning | `agentd/src/host/session-directory.ts`, `session-relay.ts`; scenarios in `contracts/session-routing/` |
| Which daemon each command goes to | `agentd/src/host/command-routing.ts` |
| Retirement, broadcast (one Host client); the Host respawns a child for a follow-up | `Picky/PickyAgentClientRouter.swift` |
| Completion checks on the app's one connection | `Picky/Sessions/Projection/PickyProjectionBootstrapTracker.swift` |
| Mode/env validation, single-use session id | `agentd/src/bootstrap.ts` |
| Projection bootstrap on the daemon | `agentd/src/application/session-projection-v2-broadcaster.ts` |
| Completion forwarding | `agentd/src/application/pickle-completion-coordinator.ts` |
