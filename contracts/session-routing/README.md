# Session routing scenarios

Step 2 of `docs/multi-platform-plan.md` moves daemon lifecycle, session ownership, and projection
fan-in from the Mac app (`PickyAgentClientRouter`, `PickyProjectionOwnershipLedger`,
`PickyAgentDaemonPool`) into the TypeScript Host. These scenarios pin what a user sees while that
happens: which sessions the session list shows, which daemon's state a card shows, and which daemon a
follow-up reaches. They describe outcomes, not ledger internals, so the Swift router passes them today
and the Host must pass the same files later.

Runners: `PickyTests/PickySessionRoutingScenarioTests.swift` (the current Swift router) and
`agentd/src/domain/session-routing-scenarios.test.ts` (the file format; the Host runner joins it in
step 2).

## Daemons

`primary` is the primary daemon. `child:<sessionId>` is the child daemon that hosts one manual Pickle.
Every daemon starts at epoch `<daemon>-e1` (for example `primary-e1`, `child:c1-e1`) unless a step
says otherwise. Frames carry the daemon's current epoch; a `restart` step changes it.

## Steps

Each step is an object with `do` or `expect`.

| `do` | Fields | Meaning |
|---|---|---|
| `start` | | The app starts and connects to the primary, which begins a bootstrap. |
| `snapshot` | `daemon`, `session`, `title`, `status` (default `running`), `revision` (default 1), `epoch` (optional override) | The daemon sends a full snapshot of the session. |
| `update` | `daemon`, `session`, `title`, `revision` | The daemon sends a transaction that sets the title; its base revision is the previous revision that daemon sent for the session. |
| `complete` | `daemon`, `sessions`, `epoch` (optional override) | The daemon completes its current bootstrap and lists every session it has. |
| `completeStale` | `daemon`, `sessions` | A late completion for an earlier bootstrap of that daemon arrives. |
| `spawnChild` | `session`, `cwd` (default `/tmp/<session>`) | The app creates a manual Pickle; a new child daemon for it becomes ready and begins a bootstrap. |
| `releaseChild` | `session` | The Pickle is archived and its child daemon is released. |
| `childExits` | `session` | The child daemon process exits on its own. |
| `reconnect` | `daemon` | The socket to that daemon drops and reconnects to the same process (same epoch); a new bootstrap begins. |
| `restart` | `daemon`, `epoch` | The daemon process restarts with a new epoch and the app reconnects; a new bootstrap begins. |
| `disconnect` | `daemon` | The socket to that daemon drops; the process keeps running. |
| `disconnectAll` | | Every socket drops. |

| `expect` | Fields | Meaning |
|---|---|---|
| `visible` | `sessions` (exact set) or `includes` / `excludes` | Sessions the session list shows. |
| `title` | `session`, `title` | The title the session's card shows. |
| `route` | `session`, `to` (`primary` or `child:<id>`), `spawnsChild` (default false) | A follow-up for the session is delivered to that daemon and to no other. While that daemon's socket is down the follow-up is held until the socket is back. With `spawnsChild`, a child daemon is started for it first. |

### Host runner

`agentd/src/host/session-routing-scenarios.test.ts` plays every file against the Host's session endpoint (its root path) (`SessionEndpoint`, `SessionRelay`) with fake daemons, a fake supervisor topology, and a fake client. The client folds what it receives with `domain/session-projection-reducer.ts`, prunes on its own registration's completion, requests `getSessionProjectionSnapshot` on a revision gap, and reconnects and registers again when the Host closes it with code 4000. Steps map like this:

- `start`: the client connects to the Host and registers; the primary is ready.
- `snapshot`, `update`, `complete`, `completeStale`: that fake daemon sends the frame on the upstream of the client's current registration (`update` is a `metaPatch` title transaction).
- `spawnChild`: the supervisor reports a ready child for the session; the Host opens its upstream.
- `releaseChild`, `childExits`: the supervisor reports that child's exit, requested or not.
- `reconnect D`: if the client's own connection is down, the client reconnects and registers again; otherwise the Host's upstream to D drops and reconnects to the same process (same epoch).
- `disconnect D`: the Host's upstream to D drops while the process lives. `disconnectAll`: the client's connection to the Host drops.
- `restart primary <epoch>`: the primary restarts, so the Host restarts too: a new relay and table with a new Host epoch, live children adopted, the client reconnects and registers again.
- A fake daemon holds the sessions it listed in its latest accepted `complete` step (before any, the sessions it sent snapshots for), each at its latest title, status, and revision. It answers a recovery request with a snapshot of that session. It answers a registration itself (snapshots of what it holds, then a completion) unless the scenario's next step that is not an `expect` is a `snapshot`, `complete`, or `completeStale` for that daemon. That one rule covers registrations after `start`, `reconnect`, `spawnChild`, and `restart`, and the ones the Host causes itself (an upstream reconnect, or the 4000 close). After `disconnect D`, the fake D accepts the Host's reconnect as soon as it is attempted.
- `expect visible` and `expect title` read the client's folded state. `expect route`: the client sends `followUp` and the runner checks which fake daemon received it, and that no other did.

Until the Host respawns children (step 2d-2), the runner skips `route` expectations with `spawnsChild: true` in exactly two scenarios, named in the runner: `released-child-respawns-on-follow-up` and `exited-child-keeps-the-card-and-respawns-on-follow-up`. Every other expectation in every scenario runs.
