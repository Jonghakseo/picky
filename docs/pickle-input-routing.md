# Auto delivery of messages to a working Pickle

A plain send to a Pickle that is working is a steer: the model reads it at its next turn boundary. With the bundled
**Auto delivery** plugin on (Hub > Plugins, core setting `pickleAgent.autoRoute`, off by default), Picky reads the message
and the work in progress and picks the delivery itself. This records what was decided on 2026-11-27 and how it is built.

## What a message can become

| Decision | When the deciding model picks it | What Picky does |
| --- | --- | --- |
| `steer` | The work under way is still wanted as it is: extra information, one more request, what to do next, a question. Also when late or failed, and while a push, publish, or install runs that the message is not against | The plain steer |
| `interrupt` | The user wants the agent to hold off, rules something out, wants the work done another way or in another order, or corrects a misunderstanding. Also when the agent is waiting and the message ends the wait | A reply being written is stopped at once. Running tools are stopped once their batch has run 10 seconds |
| `urgent` | The step running now must not finish (wrong branch, deleting, sending) | Everything is stopped at once |

Holding a message until the task ends (a follow-up) is not a decision: only the user chooses it, with `Option + Return`.
Until 2026-12-05 the model could also answer `queue`; it held back requests the user meant for now, so the choice went back
to the user. A reply of `queue` from a model is now a steer, like any other word.

The deciding model is its own setting, Settings > Models > Message auto delivery (core setting `pickleAgent.autoRouteModel`,
`features/pickle-input-routes/model.ts`): the Task fast tier unless the user chooses a model, never the Pickle names model,
since a wrong decision stops the Pickle's work. It is asked for one word, with the least reasoning, and a 6 second limit. A model may
still think first, so the reply has room for 1,000 tokens: at 200, a longer prompt had some replies cut off, and a cut-off reply
is a steer.
The primary daemon asks it (`classifyPickleInput`); a Pickle's own daemon reads `<app support>/Core/settings.json` first,
so with the plugin off a send never waits for the primary.

Only the `steer` command is weighed: the composer's default send, on the Mac and on the phone. A follow-up the user chose
(`Option + Return`) is not weighed, but goes through the router to keep its place (rule 6). The stop button, `picky pickle-steer`, slash commands, and `!` shell lines go as they always did. So does
a send to a Pickle whose turn is not running, is compacting, or waits for an answer to a question.

What the user sees is the existing UI: a steer or a follow-up appears in its queue, where it can be edited, removed, or sent
now. A stop for a message leaves no line in the conversation, since the message itself follows; the user's own stop leaves
"Cancelled by user". Until 0.24.6 it left "Stopped the task to deliver your message" (`turnStoppedForMessage`), which the user
asked to remove because it piled up. Saved conversations keep that line, and the Mac and the phone hide it by its code.

## Rules

Pi 1.6.0 facts, rechecked on 1.12.0, the rules rest on (`pi-agent-core/dist/agent-loop.js`,
`pi-coding-agent/dist/core/agent-session.js`): the steering queue gives one message at a turn boundary and one right after the messages that start a run; `abort()` empties no
queue; a turn stopped while tools run still ends its batch and takes one steer before it ends; a stopped run does not go on
with what is queued; follow-ups are taken only when a run would otherwise end.

1. **Decisions are asked for at once and applied in the order the messages were sent.** A slow decision holds the later
   messages back, never the other way round.
2. **A decision is applied to the turn as it is then**, not as it was when the deciding model was asked. A reply can have
   turned into a tool call in between.
3. **The tool deadline counts from the first tool of the batch**, the tool calls of one model reply. Counting per tool
   would never stop a run of short tools. A message that arrives while tools run goes in as a steer with that deadline: if
   the batch ends in time, the model takes the steer by itself and nothing is stopped. The deadline has also passed when a
   new reply starts with the message still queued, since the model took at most one steer before it.
4. **Before the turn is stopped, the queued steers are taken out**, in the same tick that reads them, and sent again in
   order with the message last (or in its place, when it was queued). The first one starts the new turn. Left in the queue,
   one would be read by the stopped turn and the rest after the newer message, or the message itself would be read twice.
   Follow-ups stay queued: a stopped turn does not take them, and the new turn ends with them.
5. **The user's stop cancels messages that were not applied yet.** Their send fails with `stoppedBeforeDelivery`, and the
   composer puts the text back as it does for any failed send. A stop-and-deliver already under way finishes first, so the
   stop ends whatever it started and nothing starts a turn after the stop.
6. **A follow-up the user chose waits behind earlier messages still waiting for their decision.** It is never weighed, and
   with nothing waiting it is queued at once. Queued at once behind a waiting steer, a turn that ends before the decision
   would read the follow-up first (the TLA+ model found this on 2026-12-05). The user's stop cancels it like rule 5.

`tools/pickle-input-routing/tla/` holds the TLA+ model of these rules and the counterexamples of the versions without them.

## Where it lives

- `agentd/src/domain/pickle-input-route.ts`: routes, the deciding prompt, the reply parser, the description of the work in
  progress, and `pickleInputRouteAction`, the decision as a pure function.
- `agentd/src/application/pickle-input-router.ts`: the router. One per daemon, in front of the `steer` command
  (`server.ts`); the `abort` command calls `beforeStop` first.
- `SessionQueueCommandService.takeQueuedSteers` and `SessionSupervisor.abortResponse(id, "input")`: the take-back and the
  stop. Every queued delivery keeps what its sender gave (`PendingQueueDelivery.resend`, in memory only) so it can be sent
  again with its screenshots.
- `agentd/scripts/eval-pickle-input-route.ts`: the check of the prompt against a real model, run by hand.
- `agentd/src/features/pickle-input-routes/`: the primary's deciding service and the child's client and settings gate.
- App: `PickyBundledFeature` and the `.feature` kind of `PickyExtensionsSectionViewModel` (a bundled plugin row that
  switches a setting and copies no files), `PickyCoreSettingsMirror`.

## Known limits

- The deadline is 10 seconds (`PICKLE_INPUT_ROUTE_TOOL_DEADLINE_MS`), not a setting yet: the core settings have no number
  type.
- A stop reaches every tool of the batch. One tool cannot be stopped while its neighbors finish, and a tool that ignores the
  stop signal, or work a tool moved to the background, keeps running.
- A stopped tool leaves what it already did: a shell command is killed with its children, and nothing is rolled back. The model
  sees the tool as aborted and then the message. Only the deciding prompt protects a running push or release.
- An `interrupt` message waits at most the deadline, plus one more deadline for each earlier steer still queued ahead of it:
  sent again, that steer starts a turn whose first tool batch gets its own deadline. It needs a tool to start within the
  milliseconds between two sends.
- A follow-up can be read before an earlier message that asked to be read soon, when a whole model reply ends between two
  of the sends that follow a stop (the turn the first steer started ends and takes the follow-up before the next steer is
  sent again). The model finds this with three messages; a reply does not end in those milliseconds.
- A steer queued without a delivery record (queued by an extension, or before a daemon restart) is sent again as text only.
- The user's stop pressed while a stop-and-deliver is under way (the time the stopped turn needs to end) lets it finish and
  then stops the new turn. The message that started that turn is in the conversation; steers sent again behind it are
  dropped with the queue, and the composer does not get them back, because the app read the queue before they returned to
  it.
- The decision costs one fast model call per message sent to a working Pickle, and delays that message by the call
  (usually about a second, 8.5 seconds at most).
- Not tried yet with a real model in the running app. The tests run the real supervisor and router against a runtime
  double.

## How well it decides

Until 2026-12-24 the prompt named only a task "going the wrong way or no longer wanted" as an `interrupt` and sent every
"correction of detail" and every doubt to `steer`. In nine days of one user's log 94 of 99 decisions were a steer, none failed or
timed out, and a steer waited a median of 9 seconds and over 30 seconds one time in five. The prompt now asks whether the work
under way is still wanted as it is.

Measured on messages from before that log, labelled by one reader before the run and not used to write the prompt (15 that
should interrupt, 118 that should not, 8 unclear ones left out, three runs each, the work in progress rebuilt from the saved session without its todo list):

| Prompt and model | Interrupts caught | Needless stops |
| --- | --- | --- |
| Before, Claude Haiku 5.5 | 13% | 1.7% |
| After, Claude Haiku 5.5 | 47% | 5.4% |
| Before, Claude Sonnet 5.6 | 16% | 0% |
| After, Claude Sonnet 5.6 | 64% | 5.4% |

Sonnet takes about 0.6 seconds longer to decide. Showing the model the agent's last finished steps as well did not help beyond
the noise, so it is not shown. `agentd/scripts/eval-pickle-input-route.ts` asks a model about made-up messages; run it after
changing the prompt. It catches a broken prompt, and is easier than real messages.
