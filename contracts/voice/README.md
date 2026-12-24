# Voice scenarios

Step 3b-1 of `docs/multi-platform-plan.md` (section 7). Each file freezes what a push-to-talk turn shows and says, as data:
a list of events with the time each one arrives and, after each event, the record users meet. The Swift half is
`PickyTests/PickyVoiceScenarioTests.swift`, which plays every file through the production machine the file names. A
second implementation (a web desktop client in step 4, an OS adapter in step 5) must give the same records. The first one is
the TypeScript port in `web/client-core/src/interaction/`; it plays these files and the two folders below.

The rules these files freeze are the Swift machines `PickyInteractionReducer` (`Picky/Interaction/`) and
`PickyVoiceInteractionMachine`. The files record what they do today. Nothing here changes either machine.

## Two machines

A file names one machine in `machine`. Where both machines own a part of a behaviour there is one file per machine
(`<name>.interaction.json` and `<name>.cursor.json`); a file never drives both, because the rule that connects them
lives in `CompanionManager` and stays there until a second implementation needs it (plan 7.7, decision 2).

| `machine` | production type | owns |
|---|---|---|
| `interaction` | `PickyInteractionReducer` | input and output phases, the overlay, the reply bubble, the speech queue with prefetch, context ownership |
| `cursor` | `PickyVoiceInteractionMachine` | the cursor's listening, processing, and responding phase, the prompt bubble, the speech queue, the abort commands |

## Scenario file

```json
{
  "name": "04-reply-arrives",
  "description": "what the scenario covers",
  "machine": "interaction | cursor",
  "steps": [ ... ]
}
```

The file name is `<name>.<machine>.json`. `PickyVoiceScenarioTests` lists every name, so a file that is added but not
listed fails the suite instead of going unrun.

### Steps

Steps run in order on one machine that starts in its initial state.

| field | meaning |
|---|---|
| `at` | seconds from the scenario's start. The machine reads time only from here (the envelope's `occurredAt`, or the `now` of a cursor event) |
| `event` | the event to feed (below) |
| `id` | `interaction` only. The envelope id, chosen by the fixture. A `quickReply` uses it as its minimum display timer id |
| `correlation` | `interaction` only, optional. `PickyInteractionCorrelation` as it encodes (`inputID`, `contextID`, `speechID`, `source`, ...) |
| `expect` | the record after the event (below). A step without `expect` only sets the machine up |
| `orderedEffects` | `true` when the order of `effects` is part of the scenario. Otherwise `effects` compare as a set |

Ids (inputs, speeches, timers) are written by the fixture, in lowercase.

### Events

- `interaction`: `{ "<case>": { fields } }` exactly as `PickyInteractionEvent` encodes (`voicePressed`, `voiceReleased`,
  `transcriptFinal`, `voiceContextCaptured`, `agentSubmissionAccepted`, `quickReply`, `speechFinished`,
  `minimumDisplayTimerFired`, ...). A context packet is `{ "id", "source", "capturedAt" (ISO 8601), "transcript", "cwd" }`
  and may leave out the rest.
- `cursor`: `{ "<case>": { fields } }` with the argument names of `PickyVoiceInteractionEvent`'s cases (`pttPressed`,
  `pttReleased`, `sttPartial`, `sttFinal`, `agentReply`, `speechFinished`, `speechInterrupted`,
  `minimumDisplayTimerFired`, ...). Those events are not `Codable` in the app, so this encoding belongs to the fixtures.
  `now` is never written; it is the step's `at`.

## The record

A record names what users meet and what the app is told to do. A field that is empty, false, or absent is left out.
Journal messages, state fields no user can see, timer deadlines as absolute dates, annotation geometry, and pointer
positions are not part of it.

`interaction`:

| field | value |
|---|---|
| `input` | `idle`, `listening`, `finalizing`, `submitting`, `typing` |
| `output` | `idle`, `waiting`, `textReply`, `speaking`, `suppressed` |
| `prompt` | the transcript shown while waiting for the agent |
| `speaking` | the text being spoken |
| `finishPending` | the speech has ended but the minimum display keeps the reply on screen |
| `bubble` | the text the cursor bubble would show (`PickyInteractionProjection.latestDisplayText`). It stays after the turn ends, so it is on screen only while `overlay` is not empty |
| `queued` | texts waiting behind the speech, in order |
| `overlay` | the reasons the overlay is shown, sorted by name |
| `hiding` | the overlay is in its transient hide |
| `ignored` | the event was recorded as stale and changed nothing |
| `effects` | commands for the outside, below |

`cursor`:

| field | value |
|---|---|
| `cursor` | `idle`, `listening`, `processing`, `responding` |
| `prompt` | the recognized text in the prompt bubble |
| `promptRecognizing` | the bubble shows its recognizing state |
| `response` | the reply bubble text |
| `finishPending` | as above |
| `queued` | texts waiting behind the speech, in order |
| `effects` | commands for the outside, below |

### Effects

One object per effect: `kind` is the case name of the production effect and the other fields are its arguments, with
ids as lowercase strings and an absent optional left out. Effects that carry geometry (a pointer target, an annotation
scene) carry only their id. The Swift runner builds these from the production effects with a `switch` that has no
default, so a new effect case breaks the build until a decision is made on how a fixture names it.

Effects compare as a set unless the step says `orderedEffects`. The first slice uses it where a reply starts speaking:
the minimum display timer is armed before the text is sent to speech, as today's tests asserted.

## Adding a scenario

Write the events with their expectations, run `PickyVoiceScenarioTests`, and on a mismatch read the actual records the
failure prints (the full list is also written to `picky-voice-scenario-actual/` in the temporary folder). Check each
value against the machine's source before it goes into `expect`: a fixture that copies the output unread freezes defects.
Then add the name to `voiceScenarioNames`.

## Scenarios

The first slice is one push-to-talk turn, eight behaviours, each in the machines that own it.

| scenario | covers |
|---|---|
| `01-press` | press starts listening and dictation, and cuts speech and pointer flight |
| `02-release` | release stops dictation; a release for another input is ignored |
| `03-final-transcript` | partial and final text in the prompt bubble, the context capture, the submit to the main agent |
| `04-reply-arrives` | a reply is spoken at the cursor |
| `05-second-reply-queues` | a second reply waits behind the first and starts after it |
| `06-speech-ends-before-minimum-display` | speech that ends within 0.35 s keeps the reply shown until the timer, which ends the turn or starts the next reply |
| `07-minimum-display-timer-fires` | timers and finishes that match nothing are ignored; the matching timer while speaking changes nothing visible |
| `08-press-while-speaking` | barge-in: stop speech, drop the queue, listen; late stops do nothing |

Quick Input, CLI, remote input, narration, and annotations are later slices (plan 7.8, 3b-2).

## The TypeScript port

The files above are the shared slice, and both test suites play them. Two folders hold what proves the port beyond it. Only
`web/client-core/src/interaction/*.test.ts` plays them; `PickyVoiceScenarioTests` reads this folder alone.

### `port/`: answers of the Swift machines

Nobody writes these files. `scripts/interaction-fixture/run.sh` compiles `Picky/Interaction/` with `swiftc`, runs it, and records
what it does; the talk machine of virtual meetings and the text rules of the speech services come from their own files the same way.
Pre-push runs it with `--check`, which fails when the machines, their tests or a generator changed and the files here did not. After recording, run the port's tests: they fail until the port does what Swift does now.

- `<Suite>.<machine>.json`: the app's own tests of the machines as scenarios. The harness runs the Swift tests unchanged and writes
  down each transition they make, so a scenario has the name of its test (`-2` when a test takes two ways from one state). They
  use the format above with these additions:
  - One file holds many: `source`, `machine` and `record` once, then `scenarios`.
  - `initial`: the state to start from, for a test that builds one. `PickyInteractionState` as it encodes, only with the fields
    that differ from the initial state, and dates as seconds from the scenario's start.
  - `"record": "drawings"`: the record also has `drawings` and `spotlights` (ids of the visible ones), `dismissControl`, `pointer`
    (the id of its target), `waitingAtCursor`, and `upcoming` (sentences after the one being read).
  - The machine gives the reveal timer of a buffered drawing a random id. Here the first is `reveal-1`, the next `reveal-2`.
  - `delay` is rounded to a millionth of a second. Random ids of a test start with `9`.
- `generated.json`: digests. `tests` has one for each scenario, over the whole state, projection, effects and journal instead of
  the record.

#### Generated sequences

`sets` has a digest for every 20 sequences that `scenario/generated-sets.ts` makes from the seeds 1 to `sequences`: random events for
both machines, and random inputs for the rules around them:

- `text`, `weight`, `policy`, `repeat`, `guide`, `settle`, `stability`, `scene`: spoken text, pace, the cursor, guides, and the
  comparison of screens.
- `talk`: conversations for `PickyTalkMachine` (`web/client-core/src/voice/talk-machine.ts`), 40 inputs each.
- `services`: what the speech services are sent and what is told of their answers: silence phrases and quiet recordings, spelling
  hints, usage limits, redacted failures, server addresses, and how long a silent reply stays.

The digest covers the canonical text that `scenario/canonical.ts` and the harness write alike. A change of a generator, of a digest's
text or of a Swift rule needs a new recording; a digest that no longer matches otherwise is a bug in the port. To find it,
`run.sh --compare <set> <first seed> <count>` prints the first step where the two part.

### `turn/`: the wiring around the machines

`CompanionManager` connects the machines, and its Swift code cannot run without the app. These scenarios were read from its tests:
`swiftTest` names the test, and `expect` holds only what that test asserts. They prove the port against the tests, not against
running Swift code. `input` is a `TurnInput` of `turn-state.ts`, or one of three events of the made-up world in
`scenario/turn-player.ts`: `voiceEnds`, `stopAnswer`, `wait`. That file also explains `world` and the fields of `expect`.
`web/client-core/src/voice/turn-scenarios.test.ts` plays the same files through the running turn, from fake ports to the overlay.
