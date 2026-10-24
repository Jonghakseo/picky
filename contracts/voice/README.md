# Voice scenarios

Step 3b-1 of `docs/multi-platform-plan.md` (section 7). Each file freezes what a push-to-talk turn shows and says, as data:
a list of events with the time each one arrives and, after each event, the record users meet. The Swift half is
`PickyTests/PickyVoiceScenarioTests.swift`, which plays every file through the production machine the file names. A
second implementation (a web desktop client in step 4, an OS adapter in step 5) must give the same records.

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
