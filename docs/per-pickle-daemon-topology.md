# Per-Pickle daemon topology

_Last updated: 2026-10-23_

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
| `PICKY_AGENTD_HOST_PID` | background Host only, instead of `PICKY_AGENTD_PARENT_PID`: the Host's pid; the daemon outlives the Host and ends by the orphan rule ([background mode](./host-background-mode.md)) | same |
| `PICKY_AGENTD_BUILD_ID` | background Host only: its build; a live background Host of this build named in the connection file also stops the orphan clock | same |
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
   between sockets is held for it (40 s and 10 s, `agentd/src/host/session-relay-timing.ts`), never sent elsewhere.
5. `releaseChild` asks the Host to release that generation (`releasePickleDaemon`:
   the Host checks the generation and signals in one turn, then answers after the
   real exit) and marks the id retired. A follow-up to a retired or exited child
   makes the Host start the child again with the same id (same cwd); ownership
   returns to the child only once it is ready. The decision when to release an
   archived child stays with the app (the undo toast).

Pickle completion notifications are routed by the Host, not the app (docs/multi-platform-plan.md, step 2g).
Every daemon (each child for its own Pickle; the primary only for a session it still runs itself, which no
Pickle is under a Host) sends a finished Pickle's completion to the Host's own connection to it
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

A completion goes to the Host also when both of the Pickle's notifications are off (the default for a new
Pickle), with both destinations false. The Host announces nothing for it, but a finished Pickle is also what
ends the meeting actions it ran (`MeetingService.pickleCompleted`, called before the router). Until 2026-11-27
a daemon kept such a completion to itself (two checks: the terminal commit in
`agentd/src/application/terminal-durable-commit.ts` and the coordinator in
`agentd/src/application/pickle-completion-coordinator.ts`), and an action handed to a Pickle with the default
settings stayed In Progress for good. The coordinator alone decides now: it forwards whenever a forward is wired,
which `agentd/src/bootstrap.ts` does for every daemon. Only a supervisor built without one (it delivers to its
own main runtime) keeps a completion that asks for no destination.

Daemons inherit the Host's stdout and stderr, whose read end the app holds, so
their logs reach `Logs/agentd.stdout.log` and `agentd.stderr.log` as before, also
after a Host restart; the app keeps draining a replaced pipe until EOF. The Host
records every daemon in `<app support>/Host/daemons.json` as soon as it exists.
When the primary exits, the Host exits with the same code and leaves children
running, so the app's launcher restart and failure handling apply as before. A
restarted Host binds its port first, then adopts a recorded daemon only when its
`hello.instance` matches the recorded pid, mode, and session, terminates one that never
became ready, and leaves anything it cannot verify alone. If another Host holds the support
folder (`Host/host.pid`, or the port with a live Host in the connection file), the Host exits with 73 and a
`picky-host-already-running` line on stderr before opening anything; a port held by another program is the plain
`EADDRINUSE` failure (exit 1), found by a probe before anything is opened (a Host that wins the port between the probe
and the listen is found only at the listen). The launcher's restart backoff retries; a daemon left
by an earlier app exits on its own once that app's pid is gone. On SIGTERM (app quit, update relaunch) it signals
every daemon at once and kills what is left after 1.5 s.

A background Host (`PICKY_HOST_LIFETIME=background`, [Host background mode](./host-background-mode.md)) changes
three of these: it opens the log files itself and hands them to its daemons, it adopts a recorded daemon only when the
daemon's recorded build matches its own (not by the app pid), and a second Host for the same support folder exits
with 0 (not 73) before touching anything. Its daemons get `PICKY_AGENTD_HOST_PID` and end by themselves only after no Host has
owned them for 10 minutes and they are idle.

### Process control on Windows

Windows has no signals another process can handle and no `ps`. There the Host, every daemon, and the gateway a Host runs
open a named pipe at start (`agentd/src/platform/process-control.ts`). Its name is random: the Host picks it for the processes it starts
and records it as `controlId` in `Host/daemons.json`, and its own is in `Host/host-control.json` beside `host.pid`. Both sides prove
themselves with the folder's `Host/control-key`, which every build and both lifetimes read. The process says which entry, build, and
support folder it runs, and a stop request on the same connection runs the shutdown SIGTERM runs elsewhere. The rules above are the same
with these substitutions: "SIGTERM" is that request, a command line check is the process's answer (a daemon is ours when it names this
support folder, or when its recorded pipe exists and says nothing: it hangs), `host.pid` is created exclusively instead of linked, and
daemons are spawned detached, because Windows would otherwise end them with their Host. A port Windows reserves for itself ends the
Host with `EACCES` and exit 1 before it opens anything. The stop bounds are longer (`platform/process-timing.ts`): a client that stops
a Host waits 13 s (`clientStopWaitMs`) before it kills it.

Whoever starts a Host on Windows (the desktop shell, Task Scheduler, a service) keeps to this:

- No job object that ends its processes when it closes, or one that allows breakaway. Daemons are detached but stay in the job of the
  Host's starter, so ending such a job ends every Pickle. A scheduled task has no execution time limit.
- The Host's end is its `exit` event, not `close`: daemons inherit the Host's stdout and stderr and hold them open.
- `stopHost`'s answer, or exit code 0, does not mean that every daemon is gone. Before replacing files, check that every pid in
  `Host/daemons.json` is gone (`primary`, `children`, `undecided`, `gateway`), or give each build its own folder.
- Closing a console window reaches the Host as SIGHUP. Logoff and shutdown do not reach a Host without a console: a shell with a window
  sends `stopHost` when Windows asks it to end the session, and waits.

### Without the app (background mode)

In background mode (`PICKY_HOST_LIFETIME=background`, `docs/host-background-mode.md`) the Host and its daemons keep running after the
app quits. What the app used to do for them while it ran is covered this way: a finished Pickle's macOS banner that reaches no desktop
client becomes an inbox item from that Pickle (`host/completion-inbox.ts`), announced once to the next app that connects and settled when the Pickle is read; every request
for an app capability ends at once with a reason, except a Vault approval, which waits for the app or the phone; a daemon copies an
extension's OSC 52 request to the clipboard itself, since its stdout is a log file nobody reads; and the Host holds `caffeinate -i -w`
while it has the work `hostStatus` reports (`host/keep-awake.ts`).

### Legacy flat Pickles move into child homes

Before step 2f Phase 2 the primary ran Pickles itself and stored them flat (`sessions/<id>.json`). A primary the Host started moves
each such Pickle into a child home once, first thing in its own `load()` (`agentd/src/application/flat-pickle-migration.ts`). The
Host's list of live children is set only on a primary it started, so that is the guard; a child's store never migrates, and a live
child's session is skipped. A file moves when it has no `sessions/<id>/` beside it, parses as a session of its own id, and carries a
Pickle marker log. The bytes are written to a staging folder outside `sessions/` (`.flat-pickle-migration/<id>/`, flushed), the folder
is renamed to `sessions/<id>`, and the flat file is removed. Bytes move, they are never saved again: an archived Pickle's release
evidence is compared field by field with its journal. The folder rename keeps the Host, which places a command from one stat of
`sessions/<id>/`, from ever seeing a home without its file. Stale staging folders are cleared first, and a crash between the rename and
the removal leaves an identical pair that `consolidateFlatCopies` resolves at the next start. After the pass the primary restores
these Pickles like any child-home Pickle (no runtime; the next runtime command makes the Host start the child), so they sleep like
the others. What stays flat: sessions without a Pickle marker (the mock runtime's `route` and `createTask`), and everything in a
primary no Host started, which runs its Pickles itself. A runtime command placed while the primary is still loading cannot lend yet
(new clients get HTTP 503 until the primary is ready, so only a client connected across a primary-only restart can hit it).

### A child never creates the folder of a session it resumes

The Host tells a child whether it resumes an existing session (`PICKY_AGENTD_RESUME=1`, set from the spawn request's `resume`; an empty
`sessions/<id>/` folder says nothing). A child that creates its Pickle keeps `mkdir -p` of the folder it was started for. A child that
resumes enters its folder without creating it, and when the folder is gone it stands in the filesystem root, outside the user's home
tree, and logs `child cwd stabilized ... resume=1 missing=1`. Pi refuses to resume there, so input is refused with
`workingDirectoryMissing` and the card offers the existing recovery (a Pickle woken by a view, a hint, or a follow-up keeps its
`completed` state). A recovery moves the process into the chosen folder before the runtime attaches and back if the attach fails; a
folder the user restores by hand is entered after the first resume that succeeds. The primary never changes its process folder. A
duplicate takes its source's folder, which the request does not name, so a gone folder fails the copy with `workingDirectoryMissing`
and starts no child.

Restoring an archived Pickle whose folder is gone:

- without release evidence (`asyncControl.releasePrepared` absent) the restore only clears the archive, needs no runtime, and the next
  message is offered the recovery;
- with release evidence it needs a fresh runtime, which cannot attach without the folder. Only this explicit restore makes the folder
  (empty, as the recovery's "recreate" does), resumes, and then records the system message and arms the agent notice. If the restore
  still fails, it removes the folder it made while it is empty and announces nothing.

Views, warm hints, and follow-ups never create a folder.

### Idle children sleep

A child holds 125 to 205 MB while its Pickle sits idle (14 children measured 3.2 GB), so a quiet child releases itself and the
Host starts it again for the next runtime command. The Pickle stays on the dock, unarchived and unchanged; only its process goes.

**Policy** (`agentd/src/application/child-idle-release.ts`). A child asks to release itself after 10 minutes without activity when a
turn ran in it or it was started to create the Pickle, and after 3 minutes when only a view or a hint woke it. The numbers come from
the user's logs: the next message after a finished turn arrives within 10 minutes for 75% of Pickles, and 55% of messages after an
opened idle card come within 3 minutes. `PICKY_CHILD_IDLE_RELEASE_MS` and `PICKY_CHILD_VIEW_IDLE_RELEASE_MS` override them for
tests (`0` turns a threshold off). Only children do this, and only for their own Pickle; the primary never does.

Quiet means no external activity: a command for this session from a client (not the Host's own housekeeping: capability
registration, completion and idle release answers, lease commands, `listOwnedSessions`), a Pi runtime event (not `context_usage` or
`log`), or either end of a completion forward. The daemon's own writes (a title refresh, the scheduled-message projection, recovery
and reconcile commits, an unread commit) do not count, or a child would never sleep.

The child stays up while any of these holds (`child-idle-eligibility.ts`, one function that returns the first reason):

- the Pickle is running or queued, streaming, compacting, or owes SDK or async background work, or an async control operation,
  input lease, or settling stop is in flight; it is archived; it is not async-tracked; a release was already committed
- a question waits for an answer (read from the runtime's extension UI bridge as well as from the stored session)
- queued steering or follow-up input, a queue delivery, or a user operation is in progress; a scheduled message is pending
- a terminal overlay tails the Pi session file; a completion forward is in flight; a plugin or Pi authentication reload runs
- the Pickle could not come back: its Pi session file does not exist on disk. A Pickle that never wrote a Pi session file (one with
  no turn yet) therefore stays up as well. A missing working folder alone does not keep the child up: the child that wakes for the
  Pickle refuses input with `workingDirectoryMissing` and offers the recovery, the state a restart reaches as well
- the daemon is shutting down

**Handshake.** The child sends `pickleIdleReleaseRequested { requestId, sessionId, quietMs, viewedOnly }` on the Host's per-child link
(the same link as `pickleCompletion`; the Host registers it with capability `pickleIdleRelease`, `host/completion-links.ts`) and waits
up to 10 s for the answer. `ChildLifecycle.decideIdleRelease` (`host/child-lifecycle.ts`) decides in one synchronous step. It approves
only the session's live child of that generation in phase `ready`, and only when the session is not releasing, stopping, being created,
or in a handover, the Host is not shutting down, no `reloadPlugins` or `reloadPiAuthentication` fan-out is in flight, and no command
was placed on that child in the last 5 s (a frame sitting in a socket buffer is invisible to the child's own check). An approval also
holds every new command for the session, as a `commitRuntimeRelease` does. The hold has an owner (`release-commit` for the relay's
archive commit, `idle-release` for this one), and each owner ends only its own mark.

On `completePickleIdleRelease { requestId, approved: true }` the child yields one macrotask so frames already parsed are counted,
then in one synchronous turn checks again that no activity arrived since its request and that it is still eligible. If so it fences
the session the way an archive release does, disposes the runtime, drains its writes, acks, and exits after the reply. What the Host
does with the answer:

| Answer | Hold | Then |
|---|---|---|
| ack | stays | waits 3 s for the exit, then `stopChild` (SIGTERM, then SIGKILL) |
| error `async_control_blocked` (refused before the fence) | ends | held commands go to the same child |
| error `runtime_release_failed` (failed after the fence; the child exits) | stays | as after an ack |
| no answer in 10 s | stays | as after an ack: the Host cannot tell whether the child fenced, and a child that asked was quiet |
| link closed | stays 3 s | ends only if the child is still alive after that |

The exit goes through the usual `noteChildExited`: the lease returns to the primary, and commands held for the session start the next
generation.

**Waking.** Nothing new is needed for correctness: the next runtime command for the session makes the Host lend the lease and start
the child again (about 1.2 s: 0.7 s spawn and module load, 0.5 s Pi runtime). The `warmSession` command only starts that early. It is
a `runtime` command with no answer to wait for, and a failure (an older Host answers "Unknown command") is logged and never shown. The
Mac app sends it from `Picky/Sessions/PickySessionWarmHintController.swift`, at most once per session per 30 s, when a Pickle's
composer gains focus or receives its first keystroke, when push-to-talk goes down with a Pickle as its target, and when Quick Input
opens for a Pickle. Opening a card already wakes the child through the composer's `onAppear`. The gateway sends it when a phone opens a
Pickle's room (not the main room), at most once per room per 30 s, not while the Mac hub is disconnected, and only when it knows the
Pickle is not archived (the overlay or the daemon's own flag says archived, and a Pickle whose state is not known yet gets no hint).
No hint path in the app can reach an archived Pickle: the archived list has restore and delete rows and no composer. After a plugin
reload the app asks for slash commands only for composers that are open, not for every session it ever requested.

**Scheduled messages wake their child** (`agentd/src/host/scheduled-message-wake.ts`). A scheduled message is a timer of the
delayed-action Pi extension inside the Pickle's child, so it exists only while that child runs. Idle release never stops such a child,
but an app or Host restart and a crash do. The session file keeps `scheduledMessages` (a daemon's shutdown does not clear it), so the
Host reads every child home once the primary is ready, and a session's file again after each of its child's exits, and starts the
child 15 s before the earliest message is due (`ChildLifecycle.wakeForHost`, the same lend and start as `warmSession`). A message
that fell due while the app was closed goes out right after the child resumes; the extension sends it from `session_start`. Archived
Pickles are skipped. The Host never sends the message itself.

That startup send arrives before the daemon has reopened the admission its restart recovery closed. The model fence would reject it
(`Async model admission aborted`), and sending it into the agent loop would make the runtime busy, which the reopen refuses. So
`AsyncTaskModelFence` holds an extension's `sendUserMessage` while admission is closed until `SessionSupervisor.load()` has decided
that session's idle reopen (`AsyncControlCoordinator.holdAdmissionDecision`), then lets it through to the fence.

**Cron deliveries wake their child** (`agentd/src/host/cron-session-delegates.ts`). The cron extension
(`@ryan_nookpi/pi-extension-cron`) delivers a `--scope session` job to the Pi process that owns the session's lease, through a local
socket (`queued`). A sleeping child owns nothing, so before this the cron daemon resumed the session with its own `pi --mode rpc`
process (`settled`): the turn ran outside Picky, landed only in the Pi session file, and never showed in the conversation or notified
anyone. Now the Host holds the lease while the child sleeps, with the extension's own delegate module, so the session's turns still
run in its child:

1. Right before a child asks to release itself, it asks the extension on its runtime's event bus where that module is
   (`cron.session-delegate.query`, answered only while the extension's bridge owns the session) and sends the answer with
   `pickleIdleReleaseRequested` (`cronSessionDelegate`). The Host keeps it, also in `cron-session-delegates.json`.
2. After any exit of the session's child (not during the Host's shutdown, and not for an archived or deleted Pickle), the Host loads
   the module and claims the lease. The claim replaces only a provably dead owner, so it never takes a lease from a running Pi.
3. A delivery to the Host is answered `deferred` by the module: nothing was accepted, and the daemon tries again on its next tick
   (30 s). The Host wakes the child as `warmSession` does.
4. Right before any child of the session is spawned (`HostSupervisor.spawnPickleDaemon`, resume only), the Host turns the lease into
   a reservation and puts it in the child's `PI_CRON_SESSION_RESERVATION`. The daemon defers on a reservation, so no RPC process
   opens the session file the child is about to open. The extension in the child adopts the reservation while `load()` resumes the
   runtime, exactly as a cron RPC process adopts one, and the daemon's retry reaches the child's own bridge. The turn then runs as a
   delivery to an awake Pickle does: an extension follow-up, recorded and notified like any other turn.
5. A reservation the child did not adopt (it runs without the extension, or its runtime failed to start) is removed when the child
   exits, or 60 s after it was handed over, and the Host claims again while the Pickle sleeps. The child deletes whatever is left of
   the variable after `load()`, so no process it starts inherits it.
6. The Host quitting stops every lease it holds. A Host that dies leaves leases of a dead process, which the daemon removes.
   Either way the daemon falls back to its RPC resume, as before.

A cron delivery to a sleeping Pickle therefore arrives up to one daemon tick later than one to an awake Pickle. Without the extension,
or with an extension older than the delegate, the child sends nothing, and nothing changes.

**Why no release evidence.** An archive release leaves evidence so the next start knows the runtime was released on purpose. An idle
release leaves none. Without it the restart recovery runs on every wake, but it finishes inside `load()` before the child serves, so
clients never see the `blocked` placeholder it writes (build 2418: the woken sessions read `completed` with admission open). The costs
that remained were fixed instead: `reconcileAsyncControl` adds one entry to `asyncControlJournal` on each start, so the journal and
`asyncControl.operations` keep unresolved entries, the entry a release approval names, and the newest 64 finished ones, which makes the
1024-entry hard cap unreachable; and a Pickle whose runtime returns with the same settled cycle is not marked unread
(`domain/session-unread.ts`).

**Known limits.**

- A Host that dies between approval and the child's exit leaves no mark. The restarted Host adopts the exiting child and returns the
  lease as it does for an archive release.
- A Pickle whose folder disappears while it sleeps, or is already gone when its child would sleep, wakes into the existing
  missing-folder guidance, as after an app restart.
- A crash in the middle of an async control operation leaves its `accepted` journal entry, which retention pins for the life of the
  session.
- Messages scheduled in many Pickles that all fell due while the app was closed start all of those children at once when it opens.
- A `warmSession` for an archived Pickle starts a child that nothing asks for, and an archived Pickle's child is never idle-released, so
  it stays until the app quits. Neither the app nor the gateway sends those hints. Any other runtime command for an archived Pickle (a
  restore that fails, for example) still starts such a child; this is not fixed.
- Between a child's exit and the Host's claim (the time to load the delegate module) a cron tick finds no owner and resumes the
  session over RPC, as before. A claim that finds such a run waits for it and tries again every 30 s, 20 times.
- The Host learns where a session's delegate is only from its child's idle release request. A Pickle that has not slept since the cron
  package gained the delegate is resumed over RPC until its child first sleeps.
- A Pickle whose last turn failed does not keep the runtime its woken child resumes, so the extension in that child drains its lease
  at once. The delivery waits until that child sleeps again (the view threshold, 3 minutes); its idle request then carries no
  delegate, the Host stops holding the lease, and the daemon resumes the session over RPC, as before.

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

The phone creates, archives, and restores Pickles through this endpoint as the CLI does: the gateway names a new Pickle and sends `createEmptyPickleSession`, and sends `setPickleArchived` for an archive or a restore. The Mac hub keeps only what the app owns (the main conversation, dictation, the overlay snapshot). The phone and the Mac now see the same ownership rules because both use this endpoint. The gateway's link rules are in the [remote implementation guide](remote-pwa-implementation.md#25-host-link).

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
| Idle children sleep and wake | `agentd/src/application/child-idle-release.ts`, `child-idle-eligibility.ts`, `agentd/src/host/child-lifecycle.ts` (`decideIdleRelease`), `agentd/src/host/scheduled-message-wake.ts`, `agentd/src/host/cron-session-delegates.ts`, `agentd/src/host/completion-links.ts`, `Picky/Sessions/PickySessionWarmHintController.swift` |
