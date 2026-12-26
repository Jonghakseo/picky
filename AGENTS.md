# AGENTS.md - Picky router

Picky is a local-first macOS command center for Pi sessions: the app captures neutral desktop context, the Host and `picky-agentd` run Pi, and long-running Pickles show in the dock. Keep the Swift app thin (capture, HUD, session control); Pi decides intent, skills, and tools. Approved product wording and claim limits: `design/UX_WRITING.md`.

This file is a router loaded into every session. It holds only rules no check can enforce; code, tests, guards, and the linked docs own the rest. Find code with `rg`. `python3 scripts/check-agent-docs.py` keeps it under its byte budget and every linked doc existing.

## Working rules

- Always answer the user in Korean.
- A request to change or fix something authorizes the scoped work: inspect, implement, validate, commit, then report. Ask only when the answer changes product outcome, compatibility, data safety, or authorization.
- Commit finished, validated work in the same turn without being asked (`.agents/skills/picky-commit/SKILL.md` owns scope, message format, hooks). Unchecked parts go in the commit message and final answer; they are not a reason to hold the commit.
- Never without explicit request: restart the running Picky app, change signing defaults, push, open PRs, publish, or run destructive operations. `release`/`릴리즈` means follow `runbook/release.md` end to end.
- Before editing, `git status --short`; protect other sessions' changes.
- Resolve conflicting guidance by the most recent decision verified with `git log`/`git blame` and current code. Proposals are not shipped behavior.
- Unfinished work goes to a GitHub issue (`Jonghakseo/picky`), decisions to the commit message. Do not add plan, PRD, archive, or prototype files, and do not append feature summaries to this file or other docs (`scripts/check-agent-docs.py` fails on them).
- Parallel reviews: one owner runs heavy builds/tests; others stay read-only. Run long commands in the background and await the real result.

## Validation

- Test observable contracts (user-visible outcome, public I/O, persisted state, protocol compatibility), not implementation structure. A bug fix reproduces the reported condition and asserts the fix. Do not add tests just because a file changed. Skill: `.agents/skills/test-writing-guidelines/SKILL.md`.
- Start with the affected test file plus required domain checks; stop when they cover the change. Routing/state changes must reach the persisted/rendered outcome through the production event path. Protocol changes need Swift/TypeScript compatibility checks.
- Docs-only edits: check the diff and links, no product suites.
- Report only what actually ran. A build proves compilation; zero selected tests or a blocked launch is not a pass.
- Xcode, DerivedData, display-sleep, Node-on-PATH, and flaky-vitest traps: `docs/build-and-test.md` (read it before any `xcodebuild`). Short form: Xcode 27.1 via `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`, `-skipPackagePluginValidation` (SwiftTerm build plugin is trusted), `-derivedDataPath "$HOME/Library/Caches/Picky/AgentDD"` reused across runs, never under `/tmp`, never two jobs on one path.
- WindowServer UI tests run only in an isolated VM (`scripts/vm-ui-gate/run.sh`, `docs/test-desktop-isolation.md`).

## Architecture invariants

- Local-first: agent/tool execution and session files stay on the Mac. Login (`picky-backend/`) and any backend are never prerequisites. No remote analytics, no required remote STT/TTS. Remote access is opt-in with device pairing (`docs/remote-pwa-plan.md`).
- Topology: `Picky.app -> Host (agentd/src/host, 127.0.0.1:17631, no Pi SDK) -> primary daemon + one child per Pickle (agentd, Pi SDK)`. The Host owns session routing and Pickle creation (`docs/per-pickle-daemon-topology.md`). Background lifetime keeps the Host up after the app quits (`docs/host-background-mode.md`).
- Only `agentd/src/runtime/` and `agentd/src/bootstrap.ts` import `@earendil-works/*`.
- Context packets stay neutral (transcript, app/window, URL/title/selection, screenshots, cwd, selected session). Follow-up routing is explicit; no surprising session capture. Extension UI and confirmations stay visible in the HUD.
- Remote actions (phone PWA, Telegram) do not attach desktop screenshots as context by default, change the Mac's selected conversation, or trigger desktop voice, cursor, or permission prompts. An agent may still take a screenshot on purpose (`picky device screenshot`) when the task needs it.
- Porting a Pi feature into the bundled runtime: compare the original's triggers, process ownership, behavior after exit, and resume; report preserved, changed, and dropped contracts.
- Preserve long-running Pickle UX: multiple sessions, states, tool activity, follow-up, abort, completion notice, artifacts, reconnect.
- Bundle identifier, logging subsystem, Keychain service names, Sparkle feed and key, and ad-hoc default signing never change (`scripts/tests/test_distribution_identity.py`); use `./scripts/package-signed-app.sh` for a signed bundle.
- Session fields: edit `agentd/src/protocol-session-fields.ts`, run `pnpm --dir agentd run gen:contracts`, never hand-edit `contracts/projection/session-field-ownership.json` or `Picky/Protocol/Generated/*`.
- Third-party code/ports/bumps update `third-party/watchlist.json` in the same change (`scripts/check-third-party-watchlist.js`).

## Checks

`scripts/pre-push-checks.sh` runs every guard; their messages name the fix. A push runs only the tests its commits affect; the full set runs on GitHub for main and releases (`docs/build-and-test.md`). Web and remote pushes need headless Chrome (`PICKY_CHROME_PATH`, see `docs/build-and-test.md`). The fast ones to run before finishing: `node scripts/check-architecture-rules.js` (file-size limits and the UI/runtime pitfalls), `pnpm --dir agentd run lint`, `python3 scripts/lint-ui-design-tokens.py`, `scripts/check-localizations.sh`, `python3 scripts/check-agent-docs.py`.
