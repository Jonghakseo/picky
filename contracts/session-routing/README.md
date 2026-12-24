# Session routing scenarios

Step 2 of `docs/multi-platform-plan.md` moved daemon lifecycle, session ownership, and projection
fan-in from the Mac app into the TypeScript Host. These scenarios pin what a user sees through that
move: which sessions the session list shows, which daemon's state a card shows, and which daemon a
follow-up reaches. They describe outcomes, not routing internals, so they outlive the code that
implements them.

Runners: `agentd/src/host/session-routing-scenarios.test.ts` plays them against the Host's session
endpoint, the routing the Mac app and the gateway use. `agentd/src/domain/session-routing-scenarios.test.ts`
pins the file format. `web/client-core/src/fold/contracts.test.ts` plays them once more with the
Windows client's own fold in place of the fake client. The Swift runner that played them against the app's old multi-connection
router (`PickySessionRoutingScenarioTests`) is retired: since step 2d-2b-2 the app has one connection
to the Host, so its router has no ownership rules of its own left to run them against.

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
| `seedChildPickle` | `session`, `title`, `status` (default `running`), `cwd` (default `/tmp/<session>`) | A Pickle an earlier app run left behind: its folder and file are on disk (`sessions/<session>/`) with this state, and no child daemon runs. The primary may list it, but only a child the Host starts for it ever runs it. Put it before `start`. |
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
| `route` | `session`, `to` (`primary` or `child:<id>`), `spawnsChild` (default false) | A follow-up for the session is delivered to that daemon and to no other. While that daemon's socket is down the follow-up is held until the socket is back. With `spawnsChild`, the Host lends the session's write lease, starts exactly one child daemon for it, in the folder the session's file names (the folder of its `spawnChild` or `seedChildPickle` step), and delivers the follow-up to that child once it has reported the session. Without `spawnsChild`, no child is started. A session with no child folder (one the primary created itself) is never given a child: its follow-up goes to the primary. |

### Host runner

`agentd/src/host/session-routing-scenarios.test.ts` plays every file against the Host's session endpoint (its root path) (`SessionEndpoint`, `SessionRelay`) with fake daemons, a fake supervisor topology, and a fake client. The client folds what it receives with `domain/session-projection-reducer.ts`, prunes on its own registration's completion, requests `getSessionProjectionSnapshot` on a revision gap, and reconnects and registers again when the Host closes it with code 4000. Steps map like this:

- `start`: the client connects to the Host and registers; the primary is ready.
- `snapshot`, `update`, `complete`, `completeStale`: that fake daemon sends the frame on the upstream of the client's current registration (`update` is a `metaPatch` title transaction).
- `spawnChild`: the app asks the Host to spawn a child for the session (`spawnPickleDaemon` with the step's `cwd` and the app's launch values); the supervisor reports it ready and the Host opens its upstream. This also gives the session a child folder, which is what makes it a session the Host starts a child for when a runtime command needs one.
- `seedChildPickle`: the session gets a child folder and a file (its `cwd`) and a fake child daemon that holds the step's title and status, but no child runs. The Host starts that daemon's process when a follow-up needs it.
- `releaseChild`, `childExits`: the supervisor reports that child's exit, requested or not.
- `reconnect D`: if the client's own connection is down, the client reconnects and registers again; otherwise the Host's upstream to D drops and reconnects to the same process (same epoch).
- `disconnect D`: the Host's upstream to D drops while the process lives. `disconnectAll`: the client's connection to the Host drops.
- `restart primary <epoch>`: the primary restarts, so the Host restarts too: a new relay and table with a new Host epoch, live children adopted, the client reconnects and registers again.
- A fake daemon holds the sessions it listed in its latest accepted `complete` step (before any, the sessions it sent snapshots for), each at its latest title, status, and revision. It answers a recovery request with a snapshot of that session. It answers a registration itself (snapshots of what it holds, then a completion) unless the scenario's next step that is not an `expect` is a `snapshot`, `complete`, or `completeStale` for that daemon. That one rule covers registrations after `start`, `reconnect`, `spawnChild`, and `restart`, and the ones the Host causes itself (an upstream reconnect, or the 4000 close). After `disconnect D`, the fake D accepts the Host's reconnect as soon as it is attempted.
- `expect visible` and `expect title` read the client's folded state. `expect route`: the client sends `followUp` and the runner checks which fake daemon received it, and that no other did.

Every expectation in every scenario runs, including the three `route` expectations with `spawnsChild: true` (`released-child-respawns-on-follow-up`, `exited-child-keeps-the-card-and-respawns-on-follow-up`, and `interrupted-child-pickle-gets-a-new-child-on-follow-up-after-restart`). Since step 2c-2a the Host decides to start a child for a command, and since step 2c-2b-2 it does so for every session with a child folder, whether its last child ran in this app run or an earlier one: the runner plays the real `ChildLifecycle` against a fake supervisor whose `spawnPickleDaemon` makes the new fake child daemon, which holds the session its earlier process held and reports it when the Host registers on it, and against a primary whose lease commands (lend before the child starts, return after it exits) answer at once. The runner checks that a `spawnsChild` route started exactly one child with the `cwd` of the session's `spawnChild` or `seedChildPickle` step, and that every other route started none. A new Host also starts with no memory of which children reported their sessions, as after the primary restarts.

Step 2c-2b-2 changed one scenario on purpose. `interrupted-child-pickle-continues-on-the-primary-after-restart` described the earlier-run child Pickle's follow-up running in the primary's own process; it is now `interrupted-child-pickle-gets-a-new-child-on-follow-up-after-restart` (a `seedChildPickle` step stands for the earlier run, and the follow-up starts a child and reaches it). The other fourteen scenarios did not change. The other half of the lease, which the file format cannot show (record commands such as a read mark, a rename, or a Git summary never start a child; the primary never runs a child session; a card stays on screen while its lease moves; a wait for a final status is sent again to the new holder; a return the primary cannot take is retried until it does; a restarted Host gives back every lease the primary still has lent when no child holds it; the app's start of a child waits for a handover in flight), is covered by `agentd/src/host/child-lifecycle.test.ts`, `agentd/src/session-lease.test.ts`, and the real-process `agentd/src/host/session-lease-e2e.test.ts`.
