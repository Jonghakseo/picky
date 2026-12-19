# Subagent roles

Picky owns the roles a Pickle delegates to, the switch that turns subagents off, and the three skills that use them.
This records what was decided on 2026-11-15 and how it is built.

## Decisions

- **The engine was already Picky's.** Pickles load the subagent provider from Picky's capsule
  (`agentd/vendor/async-task-providers/packages/subagent`, 0.7.2), never a copy the user installed. What was still
  outside Picky was the role definitions, which the provider read from `~/.pi/agent/agents/*.md`, and the skills.
- **Pickles only.** The main agent delegates with Tasks and has no subagent tool.
- **On by default, can be turned off.** There is no install or remove. Off means a Pickle gets no `subagent` tool, no
  `/sub:*` command, and no subagent prompt hook.
- **A role names a tier, not a model.** The tiers are the main agent's Task tiers (fast, balanced, powerful), so a role
  follows Settings > Models > Task models and keeps working when the user switches provider.
- **Five roles ship**: `worker` (balanced), `reviewer`, `verifier`, `challenger` (powerful), `searcher` (fast). The
  user can change a role's tier and prompt, add roles, delete any role, and bring a deleted shipped role back.
- **No tool settings.** Shipped roles keep the tool lists of their definitions; a role the user writes has every tool.
  Four of the five shipped lists include `bash`, so a list restrains behavior more than it enforces anything, and a
  picker would ask the user to know tool names. A "read only" switch can be added if someone needs one.
- **Three skills ship with it**: `self-healing`, `stress-interview`, `dynamic-workflow` (`pi-skills/`). Picky installs
  them without asking and the Skills tab lists them as one group, each with its own switch.

## Compared with the Pi extension

| Contract | In Picky |
|---|---|
| User-level roles come from `~/.pi/agent/agents/*.md` | Changed: from Picky's own files. The user's Pi files are not read and not imported. |
| Project roles from `.pi/agents` and `.claude/agents` override user-level ones | Kept. |
| A role file names `model` and `thinking` | Changed: Picky writes them from the role's tier each time the tier models change. |
| A role file may list `tools` | Kept for shipped roles; not offered for the user's roles. |
| `/subagents` offers a starter pack of 8 agents and 2 skills copied into `~/.pi/agent` | Removed in Picky: it ships 5 roles and 3 skills itself. |
| `defaultAgent` and `symbolMap` from `~/.pi/agent/settings.json` or `.pi/subagent.json` | Kept as is. A symbol mapped to a role Picky does not have fails as an unknown agent would. |
| Run, batch, chain, continue, abort, async completion delivery | Unchanged. |
| The provider appends two lines to Pi session files itself: a run's short label in the parent's session, and a completion marker in the child's | Changed: each is chained to the entry before it. Without that, Pi reopened the session at a line with no parent: a restarted Pickle lost its conversation, and `subagent continue` started the child without its earlier one. |
| Each child assistant message's usage is recorded in the parent session (`pi.appendUsage()`, kind `subagent`, 0.7.0) | Kept. Hub Statistics counts it under the Pickle that started the run; the child's own transcript is never read for usage. |

Checked on the packaged agentd at each release (`scripts/verify-packaged-async-runtime.mjs`): a subagent run from start
to its delivered result, with its usage recorded in the Pickle's session. The app loads the capsule's providers through
a loader of their own, composed with the ordinary one (`agentd/src/runtime/qualified-async-providers.ts`), and every
action Pi binds on a session must be handed to both: 0.23.15 shipped without `appendUsage` there, so the provider's
usage records were dropped. Not checked on a packaged build yet: the off switch reaching a running Pickle after a
plugin reload, and a subagent run using the tier model end to end.

## How it is built

```text
Hub (roles dialog, switch)
  -> getSubagents / setSubagentsEnabled / saveSubagentRole / deleteSubagentRole / restoreSubagentRole
primary daemon: SubagentRolesService
  -> <app support>/Core/subagents.json            what the user chose
  -> <app support>/Subagents/agents/<role>.md      one file per role in use, naming its tier's model
  -> <app support>/Subagents/disabled              present while subagents are off
every daemon: PI_SUBAGENT_AGENTS_DIR, PI_SUBAGENT_DISABLED_FILE
  -> the vendored provider reads the role files on each use, and the marker each time it loads
```

- `agentd/src/domain/subagent-roles.ts`: the state, its rules, and the role file format.
- `agentd/src/features/subagents/`: store, service, wire schema, handlers, paths. Shipped roles are read from the
  provider's own `seeds/agents` so a shipped prompt exists once; `BUILTIN_ROLE_TIERS` says which seeds are Picky roles.
- The store keeps only what differs from a shipped role. An edit of the tier alone keeps following the shipped prompt,
  so a later release's prompt reaches it.
- Tier models come from `MainTaskEvaluationContext.tierSelections()`. They are unknown until the main agent has
  started, so the last known ones are kept in `subagents.json`; before the first start a role file names no model and
  the run uses Pi's default.
- The two environment variables are a local patch on the vendored provider (`PROVENANCE.txt`), covered by
  `agentd/vendor/async-task-providers/tests/host-owned-agents.test.ts`; `picky-subagent-roles.test.ts` runs Picky's
  service against the provider's own role discovery.
- App side: `Picky/Protocol/PickySubagentRolesProtocol.swift`, `Picky/Hub/Subagents/`, and the subagent skills in
  `Picky/App/PickySkillInstaller.swift`.

## Known limits

- Roles the user kept under `~/.pi/agent/agents` stop applying in Picky. They still work in the Pi CLI.
- Turning subagents off reaches a running Pickle at its next resource reload, not mid-turn.
- Usage of a subagent that a subagent started is recorded in its parent child's transcript, which Hub Statistics does
  not read, so only the first level counts. Runs before subagent 0.7.0 recorded no usage and stay uncounted.
- Deleting a shipped role a skill uses leaves that skill unable to delegate to it. The delete confirmation names the
  skills; nothing blocks the deletion.
