# Actual-provider projection v2 replay data

`bash.json` and `subagent.json` are test recordings, **not** a wire protocol. Each has `provenance`, `frames` (ordered, complete projection v2 socket frames from registration bootstrap onward), and `checkpoints` (`name`, zero-based inclusive `through` index into `frames`, and selected state read back from the real SessionStore at that revision). Send each `frames` element as a JSON event through the production Swift envelope decoder and registry/v2 application path. At every `through`, inspect the production session, task and composer projections; compare its revision, status, task identities/presence, tickets, and retention to `disk`. Do not apply `disk` as an input. The bootstrap snapshot and bootstrap-complete frame are required; do not start at a checkpoint transaction.

## Recording provenance

These fixtures were recorded with Pi SDK 0.87.1. An offline model emitted a real `bash_async` or `subagent` tool call from `SessionSupervisor.followUp`; the providers, PiSdkRuntime, SessionSupervisor, SessionStore and a port-0 AgentdServer generated the events. `subagent` used a finite local `pi` child over a Unix socket. No nested model or network request ran. `bash` records tool-returned running, settled-execution/pending-ticket (still retained), and handled/settled. `subagent` records handled result while the native child remains alive, ordinary follow-up while only that child is active, and actual child exit/settlement. These do **not** cover archive, reconnect, uncertain owner, mixed provider versions, IME, or a live Swift socket/UI.

Provider checkout revision at recording time: `23e3fddae3f042330b305afb710573bd67384d90`; package trees: bash `e695d1f3d3becb56a00ee2025d7971d95f9f1b38`, subagent `2d2a6d70123d2de404d61eefce911f9dbb5db024`. Those were checkout sources, not released npm artifacts. The original raw files and comparison script were local `.audit/pickle-async-tasks/` artifacts, not checked-in prerequisites or current reproduction commands.

Normalization is deterministic across each entire envelope: one-to-one mappings for UUID strings (valid canonical UUIDs), ISO timestamps (valid ISO timestamps), SDK session-file paths (consistent `<fixture-root>/home/.pi/agent/sessions/session-N.jsonl`), the fixture root and its basename. Frame order, revisions, mutations, task identifiers and every other field remain intact. The SDK file paths are inert replay data, not files for Swift to open.

## Export from the current implementation

The recorder and normalizer now live in `agentd/src/runtime/async-task-provider-admission.integration.test.ts`. From the repository root, export both scenarios to a temporary folder:

```bash
OUT="$(mktemp -d /private/tmp/PickyProviderReplay.XXXXXX)"
W7_REPLAY_EXPORT_DIR="$OUT/normalized" W7_REPLAY_RAW_DIR="$OUT/raw" \
  pnpm --dir agentd exec vitest run \
  src/runtime/async-task-provider-admission.integration.test.ts \
  -t 'records real (bash|subagent) v2'
printf 'Replay output: %s\n' "$OUT"
```

This uses the current SDK/provider inputs and records their provenance; it does not recreate the old dependency versions above. Confirm both named tests executed, inspect the raw and normalized envelopes, and review any contract change before replacing committed fixtures. Do not replace a recording merely to make a failing test pass. The integration harness uses temporary session storage and a port-0 daemon, not the running Picky app.

## Provider rename

These recordings predate enhanced-bash, which replaced bash-async in the Picky capsule. They keep `providerId: "bash-async"` and tool `bash_async` on purpose: sessions saved by earlier releases carry exactly that data, and the Swift replay path must keep reading it. enhanced-bash changes only the provider id, the tool names (`bash` with `runInBackground`, `bash_stop`), and the completion text prefix (`[bash job <id>]`); the wire shape and the `bash-async-completion` custom type are unchanged.
