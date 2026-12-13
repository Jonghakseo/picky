---
name: dynamic-workflow
description: Use when a long, parallel, or large task should be split across subagents, with separate agents doing and checking the work.
compatibility: Requires Picky's subagents and the `searcher`, `worker`, `verifier`, `reviewer`, and `challenger` roles. When one is missing, tell the user to bring it back under Hub > Plugins > Extensions > Subagents > Role settings.
---

# dynamic-workflow

Design and run a workflow for the current request: split the work, run subagents, verify independently, then synthesize or repeat.

You are the orchestrator. You combine the `subagent` tool, `todo_write`, and other skills. Subagents never delegate further.

## Why

- A long task pushed through one context gets lazy near the end.
- An agent that checks its own output prefers its own output. Separate the maker from the checker.
- Writing the goal, the non-goals, and the success criteria down first keeps the work from drifting.
- Independent work runs in parallel. Work that can collide runs behind sequential gates.

## When to use

Use it when the user asks for a workflow or for the work to be split across subagents.

Without that request, consider it when two or more of these hold:

- There are three or more independent units of research, change, or verification.
- Trust improves when the implementer and the verifier are different agents.
- The decision needs several viewpoints: security, UX, data, architecture, performance.
- The failure condition is unclear and the work needs a loop until done.
- There is a lot of context: many files, many items, long logs, past sessions, documents.
- A single context would be polluted by intermediate results or forget them.

Do not use it for:

- A one-file change, a short question, or anything small that can be verified right away.
- A user who wants a quick direct answer and no extra cost or time.
- Parallel workers that would edit the same files with no way to isolate them.

## Workflow

### 1. Lock the scope

Fix the following in five to ten lines. If something is ambiguous, ask the user once, for everything.

```markdown
## Workflow Scope
- Objective:
- Non-goals / do-not-do:
- Source of truth:
- Success criteria: falsifiable (what to run or check to call it done)
- Constraints: time / tokens / permissions / commits / deploys / outside messages
- Stop condition:
```

Do not start a long run while the success criteria cannot be written as checkable statements. "Works well" is not one.

### 2. Choose patterns

Combine one or more, by the nature of the work.

| Pattern | When | How |
| --- | --- | --- |
| classify-and-act | The kind of work or its risk must be decided first | Ask `worker` or `challenger` to classify |
| fan-out-and-synthesize | Many files, items, documents, or sources handled independently | `subagent batch`, then synthesize yourself |
| worker -> verifier -> reviewer | Quality gate for an implementation task | `subagent chain` |
| adversarial verification | Higher trust in a fact, a change, or a design | `verifier` + `reviewer` + `challenger` in parallel, or the `stress-interview` skill |
| generate-and-filter | Many ideas or solutions, then a selection | Several `worker` runs, then a `reviewer` filter |
| tournament | Comparing designs, names, or approaches | N candidates, then pairwise judging by `reviewer` |
| loop until done | Unknown root cause, flaky test, repeated triage | A stop condition and a cycle limit, then repeat |
| quarantine triage | Untrusted content such as public input or review comments | A read-only agent reads, a different agent acts |

### 3. Write the workflow spec

Before starting any subagent, write the plan and mirror it in `todo_write`.

```markdown
## Workflow Plan
- Pattern(s):
- Work units:
  1. [unit] owner role / mode (main|isolated) / expected output / validation
- Parallel groups:
- Sequential gates:
- Conflict risks:
- Verification gates:
- Max cycles / budget:
- Human approval gates:
```

Rules:

- Keep exactly one `todo_write` item `in_progress`.
- Results of an independent fan-out are merged at one synthesis step, by you.
- An implementation is verified by `verifier` or `reviewer`, never by its implementer.
- Workers that edit the same files do not run in parallel.
- Put a long prompt or context in a temporary markdown file and give the subagent its path.

### 4. Run subagents

`subagent` is a tool, not a shell command. Call it as `subagent({ command: "subagent ..." })`. If the interface is unclear in this session, call `subagent help` first, and `list-agents` to see the roles available.

- Independent work: `subagent batch [--main|--isolated] --agent <role> --task "..." ...`
- Dependent work: `subagent chain [--main|--isolated] --agent <role> --task "..." --agent <role> --task "..."`
- One delegation: `subagent run <role> [--main|--isolated] -- <task>`

Modes:

- `--main`: implementation and verification that need this conversation's context.
- `--isolated`: independent research, idea generation, counter-arguments, verification that must not be influenced. It isolates only the conversation: files are shared with `--main` runs.

Notes:

- An apostrophe in the task text after `--` makes the command fail with "Unclosed quote". Remove it, or write the task to a file and run `subagent run <role> -- read PATH and follow the instructions there`.
- Do not poll `status` or `detail` right after starting a run. Completion and failure arrive as follow-up messages.
- Do not ask read-only roles (`challenger`, `reviewer`, `verifier`) for file output. Take their result from the reply and save it yourself when it must be kept.
- `continue` does not bring a run up to date with this conversation. State the changes and conclusions it needs in the prompt.
- Outside messages, deletions, deploys, bulk changes, and expensive work wait for the user's approval.

#### After a failed run that could write

Before retrying, continuing, or reassigning a failed or interrupted run that could write, read its failure log and inspect the workspace it actually used. `--main` and `--isolated` choose only the conversation context it starts with: both run in this session's working folder and share its files, so check that folder and any other path the run wrote to. A clean worktree elsewhere is not evidence about the one it used. When runs must not share files, prepare a separate worktree yourself, name it in the task, and tell the run to use absolute paths and to `cd` there in every shell command, since every run starts in this session's working folder.

In a Git workspace record `HEAD`, whether the worker committed, `git status --short`, the staged and unstaged diff, and related untracked output. Classify what you saw as `complete`, `partial`, or `unknown`, and put that state and the worktree or revision to continue from in the next prompt. Never assume a failure rolled its writes back.

Without a log, record what you could not check. If the workspace cannot be inspected, the gate is not met: escalate to the user before a retry or a reassignment.

### 5. Roles

- `searcher`: finding files, researching the codebase, documents, and the web.
- `worker`: breaking a goal down, design, implementation, multi-file changes.
- `verifier`: evidence from tests, type checks, builds, and reproductions.
- `reviewer`: correctness, regressions, maintainability.
- `challenger`: hidden assumptions, failure scenarios, counter-arguments.

The user may have added roles of their own. `list-agents` shows them with what each is for.

### 6. Verification gate

A work unit is done only with at least one of:

- Execution evidence: a test, lint, type check, build, request, or UI flow.
- Spec conformance: nothing required is missing and nothing extra was built.
- Independent review by `reviewer` or `challenger`.
- For data and documents: source citations, claim checks, recomputed samples.

Do not move past a blocker or a high-priority finding. Escalate anything that needs a judgment call to the user.

### 7. Loop policy

Set the stop condition before a loop starts.

```markdown
Loop stops when:
- no new findings, or
- all tests pass twice, or
- reviewer reports no blocker, or
- max N cycles reached, or
- budget exhausted
```

No endless loops. The default limit is two or three cycles. For more, report the intermediate result and ask the user.

### 8. Synthesize and report

Keep the final answer short.

```markdown
## Workflow Result
- Pattern used:
- Roles used:
- Completed work units:
- Validation evidence:
- Remaining risks:
- Next step:
```

After code changes, name the files and the verification commands. For a check that did not run, say why and give the command the user can run.

## With other skills

- Pressure-testing a finished change: `stress-interview`.
- A short automatic fix loop after collecting defects: `self-healing`.
- A simple task: do it directly, without this skill.

## Safety

- An agent that read untrusted public content does not get high-privilege actions. Separate the reading agent from the acting agent.
- Keep secrets, tokens, and personal data out of subagent prompts unless the work needs them.
- No destructive action, push, deploy, or outside message without the user's explicit approval.
- State a token or time budget when you can. Prefer verifying a small slice first.
