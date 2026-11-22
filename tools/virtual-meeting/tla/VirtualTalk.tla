----------------------------- MODULE VirtualTalk -----------------------------
(***************************************************************************)
(* The virtual meeting's talk loop (docs/virtual-meeting-plan.md 3.2, 3.4; *)
(* docs/virtual-meeting-implementation.md): one meeting, the app's talk    *)
(* machine, the Host's meeting service, and the two ordered message queues *)
(* between them (one WebSocket, so each direction is first in, first out). *)
(*                                                                         *)
(* The app owns the turn counter: every utterance of the user is one turn, *)
(* and the persona's reply to it carries the same number. The Host owns    *)
(* the meeting's status and the transcript. The primary is folded into the *)
(* Host: while a reply is being written it emits sentences one at a time,  *)
(* then its end, or an error.                                              *)
(*                                                                         *)
(* What is one step here is one synchronous stretch in the code: the Host  *)
(* takes one command from its queue (its meeting changes are serialized),  *)
(* the app handles one event on the main actor.                            *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS
  MODE,        \* "draft" | "tagged" | "settled" | "turned" | "full", see below
  OPENS,       \* the persona speaks first
  MAX_TURN, MAX_SENT, MAX_PAUSE, MAX_RESUME, MAX_CONT, MAX_CRASH, MAX_QUEUE

\* "draft":  the first design. A reply's sentences carry no turn; the Host keeps writing a reply through a pause; after the
\*           user asked to end, the Host takes no more reports; a resume or a continue never starts a reply.
\* "tagged": sentences carry their turn and the app drops another turn's; a pause cancels the reply being written; reports
\*           are taken until the app says the capture finished.
\* "settled": "tagged", a resume or a continue answers the user's last utterance when nothing answered it, or asks again for
\*           the persona's opening when it opens the meeting and nothing is in the transcript yet; and the app, told to pause or
\*           end while it listens, first finishes what it was hearing and sends it as an utterance (self-healing cycle 1). A
\*           resume or a continue sets the app's turn to the Host's.
\* "turned": "settled", and a resume or a continue keeps the app's own turn when it is past the Host's (an utterance finished
\*           while pausing that the Host did not have yet when it sent the resume) and waits for that turn's reply (self-healing
\*           cycle 2).
\* "full":   "turned", and the app reports each start and resume it handled (`started`, `resumed`); after sending a start or a
\*           resume with a reply on its way, the Host drops every cancel until that report comes: the app sent it before it handled
\*           the request, about the reply it played before. A pause, an end, the worker coming back, and the end of the capture stop
\*           the wait.
TurnTag == MODE # "draft"
CancelOnPause == MODE # "draft"
ReportsWhileStopping == MODE # "draft"
PendingOnResume == MODE \in {"settled", "turned", "full"}
SettleOnPause == MODE \in {"settled", "turned", "full"}
KeepOwnTurn == MODE \in {"turned", "full"}
AwaitReport == MODE = "full"

VARIABLES
  hStatus,    \* "recording" | "paused" | "stopping" | "ready"
  hGen,       \* the meeting's generation: a continue starts a new one
  hTurn,      \* the last turn the Host has an utterance for
  hOn, hRTurn, hRSent,   \* the reply being written: is there one, for which turn, how many sentences were sent
  hAwait,     \* "none" | "start" | "resume": the request with a reply on its way whose report the Host waits for
  tr,         \* the transcript, oldest first: [who |-> "me" | "p", turn |-> n]; one "p" entry per sentence heard
  aState,     \* "off" | "listening" | "thinking" | "speaking" | "paused"
  aGen, aTurn,
  aQueued,    \* sentences of the reply that arrived and are not played to the end yet (the one playing included)
  aDone,      \* the reply's end arrived
  aErr,       \* the turn whose reply failed in front of the user (0: none; the opening's failure counts as none)
  oErr,       \* ghost: the opening's reply failed in front of the user
  toHost, toApp,
  heard,      \* ghost: per turn, how many sentences the user heard (to the end, or until cut)
  pauses, resumes, conts, crashes,
  stale       \* ghost: the app played a sentence that answers another turn

vars == <<hStatus, hGen, hTurn, hOn, hRTurn, hRSent, hAwait, tr, aState, aGen, aTurn, aQueued, aDone, aErr, oErr, toHost, toApp, heard, pauses, resumes, conts, crashes, stale>>

Turns == 0..MAX_TURN
Msg(k, g, t, x) == [k |-> k, g |-> g, t |-> t, x |-> x]
Pending == tr # <<>> /\ tr[Len(tr)].who = "me"
\* A reply is owed: to the user's last words, or the opening of a persona that opens and was not heard yet.
Owed == Pending \/ (OPENS /\ tr = <<>>)
Live == hStatus \in {"recording", "paused", "stopping"}

Init ==
  /\ hStatus = "recording" /\ hGen = 1 /\ hTurn = 0
  /\ hOn = OPENS /\ hRTurn = 0 /\ hRSent = 0
  /\ hAwait = IF AwaitReport /\ OPENS THEN "start" ELSE "none"
  /\ tr = <<>>
  /\ aState = "off" /\ aGen = 0 /\ aTurn = 0 /\ aQueued = 0 /\ aDone = FALSE /\ aErr = 0 /\ oErr = FALSE
  /\ toHost = <<>> /\ toApp = <<Msg("start", 1, 0, OPENS)>>
  /\ heard = [t \in Turns |-> 0]
  /\ pauses = 0 /\ resumes = 0 /\ conts = 0 /\ crashes = 0 /\ stale = FALSE

\* ---------------------------------------------------------------- the Host
HostTake(k) == toHost # <<>> /\ Head(toHost).k = k
Rest == Tail(toHost)
hUnchangedReply == UNCHANGED <<hOn, hRTurn, hRSent>>
aUnchanged == UNCHANGED <<aState, aGen, aTurn, aQueued, aDone, aErr, oErr, heard, stale>>
counters == <<pauses, resumes, conts, crashes>>

\* submitMeetingUtterance: the words are kept whenever the meeting is still live (they are in the recording); a reply is
\* started only while it records.
HUtter ==
  /\ HostTake("utter")
  /\ LET m == Head(toHost) IN
     IF m.g = hGen /\ (hStatus \in {"recording", "paused"} \/ (hStatus = "stopping" /\ ReportsWhileStopping)) THEN
       /\ tr' = Append(tr, [who |-> "me", turn |-> m.t])
       /\ hTurn' = m.t
       /\ IF hStatus = "recording" THEN hOn' = TRUE /\ hRTurn' = m.t /\ hRSent' = 0
          ELSE IF hStatus = "paused" /\ ~CancelOnPause THEN hUnchangedReply
          ELSE hOn' = FALSE /\ UNCHANGED <<hRTurn, hRSent>>
     ELSE UNCHANGED <<tr, hTurn, hOn, hRTurn, hRSent>>
  /\ toHost' = Rest
  /\ UNCHANGED <<hStatus, hGen, hAwait, toApp, counters>> /\ aUnchanged

\* reportMeetingSpoken: one sentence the user heard.
HSpoken ==
  /\ HostTake("spoken")
  /\ LET m == Head(toHost) IN
     IF m.g = hGen /\ (hStatus \in {"recording", "paused"} \/ (hStatus = "stopping" /\ ReportsWhileStopping))
     THEN tr' = Append(tr, [who |-> "p", turn |-> m.t])
     ELSE tr' = tr
  /\ toHost' = Rest
  /\ UNCHANGED <<hStatus, hGen, hTurn, hAwait, toApp, counters>> /\ hUnchangedReply /\ aUnchanged

\* cancelMeetingReply: the user talked over the reply. Dropped while the Host waits for the report of a start or resume with a reply.
HCancel ==
  /\ HostTake("cancel")
  /\ LET m == Head(toHost) IN
     IF m.g = hGen /\ hOn /\ hRTurn = m.t /\ hAwait = "none" THEN hOn' = FALSE ELSE hOn' = hOn
  /\ toHost' = Rest
  /\ UNCHANGED <<hStatus, hGen, hTurn, hRTurn, hRSent, hAwait, tr, toApp, counters>> /\ aUnchanged

\* reportMeetingCapture started or resumed: the app handled the start or the resume; a cancel after this is about its reply.
HReported(kind) ==
  /\ HostTake(kind)
  /\ toHost' = Rest
  /\ hAwait' = IF Head(toHost).g = hGen /\ hAwait = kind THEN "none" ELSE hAwait
  /\ UNCHANGED <<hStatus, hGen, hTurn, hOn, hRTurn, hRSent, tr, toApp, counters>> /\ aUnchanged

HPause ==
  /\ HostTake("pause")
  /\ toHost' = Rest
  /\ IF hStatus = "recording" THEN
       /\ hStatus' = "paused"
       /\ hOn' = IF CancelOnPause THEN FALSE ELSE hOn
       /\ toApp' = Append(toApp, Msg("pauseReq", hGen, hTurn, FALSE))
       /\ hAwait' = "none"
     ELSE UNCHANGED <<hStatus, hOn, hAwait, toApp>>
  /\ UNCHANGED <<hGen, hTurn, hRTurn, hRSent, tr, counters>> /\ aUnchanged

HResume ==
  /\ HostTake("resume")
  /\ toHost' = Rest
  /\ IF hStatus = "paused" THEN
       LET answer == PendingOnResume /\ Owed IN
       /\ hStatus' = "recording"
       /\ IF answer THEN hOn' = TRUE /\ hRTurn' = hTurn /\ hRSent' = 0 ELSE hUnchangedReply
       /\ toApp' = Append(toApp, Msg("resumeReq", hGen, hTurn, answer))
       /\ hAwait' = IF AwaitReport /\ answer THEN "resume" ELSE hAwait
     ELSE UNCHANGED <<hStatus, hOn, hRTurn, hRSent, hAwait, toApp>>
  /\ UNCHANGED <<hGen, hTurn, tr, counters>> /\ aUnchanged

HStop ==
  /\ HostTake("stop")
  /\ toHost' = Rest
  /\ IF hStatus \in {"recording", "paused"} THEN
       /\ hStatus' = "stopping" /\ hOn' = FALSE
       /\ toApp' = Append(toApp, Msg("stopReq", hGen, hTurn, FALSE))
       /\ hAwait' = "none"
     ELSE UNCHANGED <<hStatus, hOn, hAwait, toApp>>
  /\ UNCHANGED <<hGen, hTurn, hRTurn, hRSent, tr, counters>> /\ aUnchanged

\* reportMeetingCapture finished: the notes are written next. "ready" stands for that and everything after it.
HFinished ==
  /\ HostTake("finished")
  /\ toHost' = Rest
  /\ IF Head(toHost).g = hGen /\ Live THEN hStatus' = "ready" /\ hOn' = FALSE /\ hAwait' = "none" ELSE UNCHANGED <<hStatus, hOn, hAwait>>
  /\ UNCHANGED <<hGen, hTurn, hRTurn, hRSent, tr, toApp, counters>> /\ aUnchanged

\* continueVirtualMeeting: a finished meeting records again, as a new generation.
HContinue ==
  /\ HostTake("continue")
  /\ toHost' = Rest
  /\ IF hStatus = "ready" THEN
       LET answer == PendingOnResume /\ Owed IN
       /\ hStatus' = "recording" /\ hGen' = hGen + 1
       /\ IF answer THEN hOn' = TRUE /\ hRTurn' = hTurn /\ hRSent' = 0 ELSE hUnchangedReply
       /\ toApp' = Append(toApp, Msg("start", hGen + 1, hTurn, answer))
       /\ hAwait' = IF AwaitReport /\ answer THEN "start" ELSE "none"
     ELSE UNCHANGED <<hStatus, hGen, hOn, hRTurn, hRSent, hAwait, toApp>>
  /\ UNCHANGED <<hTurn, tr, counters>> /\ aUnchanged

\* The worker registered again after the app went away: a meeting still live is finished from what its recording kept.
HWorkerBack ==
  /\ HostTake("workerBack")
  /\ toHost' = Rest
  /\ IF Live THEN hStatus' = "ready" /\ hOn' = FALSE /\ hAwait' = "none" ELSE UNCHANGED <<hStatus, hOn, hAwait>>
  /\ UNCHANGED <<hGen, hTurn, hRTurn, hRSent, tr, toApp, counters>> /\ aUnchanged

\* The primary writes the reply: a sentence, then its end (after at least one sentence), or an error at any point.
PSentence ==
  /\ hOn /\ hRSent < MAX_SENT /\ (hStatus = "recording" \/ ~CancelOnPause)
  /\ hRSent' = hRSent + 1
  /\ toApp' = Append(toApp, Msg("text", hGen, hRTurn, FALSE))
  /\ UNCHANGED <<hStatus, hGen, hTurn, hOn, hRTurn, hAwait, tr, toHost, counters>> /\ aUnchanged
PEnd ==
  /\ hOn /\ hRSent > 0
  /\ hOn' = FALSE
  /\ toApp' = Append(toApp, Msg("done", hGen, hRTurn, FALSE))
  /\ UNCHANGED <<hStatus, hGen, hTurn, hRTurn, hRSent, hAwait, tr, toHost, counters>> /\ aUnchanged
PError ==
  /\ hOn
  /\ hOn' = FALSE
  /\ toApp' = Append(toApp, Msg("err", hGen, hRTurn, FALSE))
  /\ UNCHANGED <<hStatus, hGen, hTurn, hRTurn, hRSent, hAwait, tr, toHost, counters>> /\ aUnchanged

\* ----------------------------------------------------------------- the app
AppTake(k) == toApp # <<>> /\ Head(toApp).k = k
hUnchanged == UNCHANGED <<hStatus, hGen, hTurn, hOn, hRTurn, hRSent, hAwait, tr>>
Talking == aState \in {"thinking", "speaking"}
\* The sentence playing when the reply is cut counts as heard and is reported, so the transcript says what the recording holds.
CutReport == IF aState = "speaking" /\ aQueued > 0 THEN <<Msg("spoken", aGen, aTurn, TRUE)>> ELSE <<>>
CutHeard == IF aState = "speaking" /\ aQueued > 0 THEN [heard EXCEPT ![aTurn] = @ + 1] ELSE heard

\* The app's report that it handled a start or a resume, after everything it sent before.
Reported(kind, g) == IF AwaitReport THEN <<Msg(kind, g, 0, FALSE)>> ELSE <<>>

\* The turn and state a resume or a continue leaves the app in. The app's own turn past the Host's is an utterance it finished while
\* pausing that reached the Host after the Host sent this; the Host answers it when it arrives, so the app keeps that turn and waits.
TakeTurn(m) ==
  IF KeepOwnTurn /\ aTurn > m.t THEN aTurn' = aTurn /\ aState' = "thinking"
  ELSE aTurn' = m.t /\ aState' = IF m.x THEN "thinking" ELSE "listening"

AStart ==
  /\ AppTake("start")
  /\ LET m == Head(toApp) IN
     /\ aGen' = m.g /\ TakeTurn(m)
  /\ aQueued' = 0 /\ aDone' = FALSE /\ aErr' = 0 /\ oErr' = FALSE
  /\ toApp' = Tail(toApp)
  /\ toHost' = toHost \o Reported("start", Head(toApp).g)
  /\ UNCHANGED <<heard, stale, counters>> /\ hUnchanged

\* Told to pause or end while listening, the app finishes what it was hearing first: the user may have been in the middle of a
\* line, which goes out as an utterance before `rest` (or there was nothing, and nothing goes out).
SettleThen(rest) ==
  IF SettleOnPause /\ aState = "listening" /\ aTurn < MAX_TURN
  THEN \/ aTurn' = aTurn + 1 /\ toHost' = toHost \o <<Msg("utter", aGen, aTurn + 1, FALSE)>> \o rest
       \/ aTurn' = aTurn /\ toHost' = toHost \o rest
  ELSE aTurn' = aTurn /\ toHost' = toHost \o rest

APauseReq ==
  /\ AppTake("pauseReq")
  /\ toApp' = Tail(toApp)
  /\ IF aState \in {"listening", "thinking", "speaking"} THEN
       /\ SettleThen(CutReport) /\ heard' = CutHeard
       /\ aState' = "paused" /\ aQueued' = 0 /\ aDone' = FALSE
     ELSE UNCHANGED <<toHost, heard, aState, aTurn, aQueued, aDone>>
  /\ UNCHANGED <<aGen, aErr, oErr, stale, counters>> /\ hUnchanged

AResumeReq ==
  /\ AppTake("resumeReq")
  /\ toApp' = Tail(toApp)
  /\ IF aState = "paused" THEN
       /\ TakeTurn(Head(toApp))
       /\ aQueued' = 0 /\ aDone' = FALSE
     ELSE UNCHANGED <<aTurn, aState, aQueued, aDone>>
  /\ toHost' = toHost \o Reported("resume", Head(toApp).g)
  /\ UNCHANGED <<aGen, aErr, oErr, heard, stale, counters>> /\ hUnchanged

AStopReq ==
  /\ AppTake("stopReq")
  /\ toApp' = Tail(toApp)
  /\ IF aState # "off" THEN
       /\ SettleThen(CutReport \o <<Msg("finished", aGen, 0, FALSE)>>)
       /\ heard' = CutHeard
       /\ aState' = "off" /\ aQueued' = 0 /\ aDone' = FALSE
     ELSE UNCHANGED <<toHost, heard, aState, aTurn, aQueued, aDone>>
  /\ UNCHANGED <<aGen, aErr, oErr, stale, counters>> /\ hUnchanged

Accepts(m) == m.g = aGen /\ Talking /\ (~TurnTag \/ m.t = aTurn)

AText ==
  /\ AppTake("text")
  /\ toApp' = Tail(toApp)
  /\ LET m == Head(toApp) IN
     IF Accepts(m) THEN
       /\ aState' = "speaking" /\ aQueued' = aQueued + 1
       /\ stale' = (stale \/ m.t # aTurn)
     ELSE UNCHANGED <<aState, aQueued, stale>>
  /\ UNCHANGED <<aGen, aTurn, aDone, aErr, oErr, toHost, heard, counters>> /\ hUnchanged

ADone ==
  /\ AppTake("done")
  /\ toApp' = Tail(toApp)
  /\ LET m == Head(toApp) IN
     IF Accepts(m) THEN
       IF aQueued = 0 THEN aState' = "listening" /\ aDone' = FALSE ELSE aDone' = TRUE /\ aState' = aState
     ELSE UNCHANGED <<aState, aDone>>
  /\ UNCHANGED <<aGen, aTurn, aQueued, aErr, oErr, toHost, heard, stale, counters>> /\ hUnchanged

\* The reply failed. With nothing left to play the user gets their turn back and sees the failure; otherwise that happens when the
\* last sentence that did arrive has played.
AErr ==
  /\ AppTake("err")
  /\ toApp' = Tail(toApp)
  /\ LET m == Head(toApp) IN
     IF Accepts(m) THEN
       /\ aErr' = aTurn
       /\ oErr' = (oErr \/ aTurn = 0)
       /\ IF aQueued = 0 THEN aState' = "listening" /\ aDone' = FALSE ELSE aDone' = TRUE /\ aState' = aState
     ELSE UNCHANGED <<aState, aDone, aErr, oErr>>
  /\ UNCHANGED <<aGen, aTurn, aQueued, toHost, heard, stale, counters>> /\ hUnchanged

\* A sentence played to its end.
ASentenceEnds ==
  /\ aState = "speaking" /\ aQueued > 0
  /\ aQueued' = aQueued - 1
  /\ heard' = [heard EXCEPT ![aTurn] = @ + 1]
  /\ toHost' = Append(toHost, Msg("spoken", aGen, aTurn, FALSE))
  /\ IF aQueued = 1 /\ aDone THEN aState' = "listening" /\ aDone' = FALSE ELSE UNCHANGED <<aState, aDone>>
  /\ UNCHANGED <<aGen, aTurn, aErr, oErr, toApp, stale, counters>> /\ hUnchanged

\* The user finished saying something (the key came up, the end of speech was found, or a typed line was sent). While the
\* persona is thinking or speaking this is talking over it: the reply is cancelled first.
USpeak ==
  /\ aState \in {"listening", "thinking", "speaking"} /\ aTurn < MAX_TURN
  /\ toHost' = toHost \o CutReport
                \o (IF Talking THEN <<Msg("cancel", aGen, aTurn, FALSE)>> ELSE <<>>)
                \o <<Msg("utter", aGen, aTurn + 1, FALSE)>>
  /\ heard' = CutHeard
  /\ aTurn' = aTurn + 1 /\ aState' = "thinking" /\ aQueued' = 0 /\ aDone' = FALSE
  /\ UNCHANGED <<aGen, aErr, oErr, toApp, stale, counters>> /\ hUnchanged

\* The user started to speak over the persona and the speech stopped (hands-free); what they say comes later, or never.
UCutIn ==
  /\ aState = "speaking" /\ aQueued > 0
  /\ toHost' = toHost \o CutReport \o <<Msg("cancel", aGen, aTurn, FALSE)>>
  /\ heard' = CutHeard
  /\ aState' = "listening" /\ aQueued' = 0 /\ aDone' = FALSE
  /\ UNCHANGED <<aGen, aTurn, aErr, oErr, toApp, stale, counters>> /\ hUnchanged

\* Buttons, the CLI, and the silence timer all send the same commands.
UPause ==
  /\ pauses < MAX_PAUSE /\ aState \in {"listening", "thinking", "speaking"}
  /\ pauses' = pauses + 1 /\ toHost' = Append(toHost, Msg("pause", 0, 0, FALSE))
  /\ UNCHANGED <<resumes, conts, crashes, toApp>> /\ aUnchanged /\ hUnchanged
\* The screen turns its resume button on from the Host's state, so the user can press it while the app is still pausing.
UResume ==
  /\ resumes < MAX_RESUME /\ hStatus = "paused"
  /\ resumes' = resumes + 1 /\ toHost' = Append(toHost, Msg("resume", 0, 0, FALSE))
  /\ UNCHANGED <<pauses, conts, crashes, toApp>> /\ aUnchanged /\ hUnchanged
UStop ==
  /\ aState # "off" /\ hStatus \in {"recording", "paused"} /\ toHost = <<>>
  /\ toHost' = Append(toHost, Msg("stop", 0, 0, FALSE))
  /\ UNCHANGED <<counters, toApp>> /\ aUnchanged /\ hUnchanged
UContinue ==
  /\ conts < MAX_CONT /\ hStatus = "ready" /\ aState = "off" /\ toHost = <<>> /\ toApp = <<>>
  /\ conts' = conts + 1 /\ toHost' = Append(toHost, Msg("continue", 0, 0, FALSE))
  /\ UNCHANGED <<pauses, resumes, crashes, toApp>> /\ aUnchanged /\ hUnchanged

\* The app goes away. What it had sent still arrives; what was on its way to it is lost. When it is back it registers as the worker.
UCrash ==
  /\ crashes < MAX_CRASH /\ aState # "off"
  /\ crashes' = crashes + 1
  /\ aState' = "off" /\ aQueued' = 0 /\ aDone' = FALSE
  /\ toApp' = <<>> /\ toHost' = Append(toHost, Msg("workerBack", 0, 0, FALSE))
  /\ UNCHANGED <<pauses, resumes, conts, aGen, aTurn, aErr, oErr, heard, stale>> /\ hUnchanged

Next ==
  \/ HUtter \/ HSpoken \/ HCancel \/ HReported("start") \/ HReported("resume") \/ HPause \/ HResume \/ HStop \/ HFinished \/ HContinue \/ HWorkerBack
  \/ PSentence \/ PEnd \/ PError
  \/ AStart \/ APauseReq \/ AResumeReq \/ AStopReq \/ AText \/ ADone \/ AErr \/ ASentenceEnds
  \/ USpeak \/ UCutIn \/ UPause \/ UResume \/ UStop \/ UContinue \/ UCrash

Spec == Init /\ [][Next]_vars
QueueBound == Len(toHost) <= MAX_QUEUE /\ Len(toApp) <= MAX_QUEUE

\* -------------------------------------------------------------- invariants
AtRest == toHost = <<>> /\ toApp = <<>> /\ ~hOn
Count(who, t) == LET F[i \in 0..Len(tr)] == IF i = 0 THEN 0 ELSE F[i - 1] + (IF tr[i].who = who /\ tr[i].turn = t THEN 1 ELSE 0) IN F[Len(tr)]

\* The user never hears, as the answer to what they just said, a sentence written for something they said earlier.
NoStaleSpeech == ~stale

\* Nothing is left waiting for a message that will not come: not the app for a reply, not the Host for the end of the capture.
NoStuckWaiting ==
  AtRest => /\ aState # "thinking"
            /\ ~(aState = "speaking" /\ aQueued = 0)
            /\ hStatus # "stopping"

\* While the meeting records and the app listens, the user's last utterance was answered, unless its reply failed in front of them;
\* and a persona that opens the meeting was heard, unless its opening failed in front of them.
NoUnanswered ==
  /\ (AtRest /\ hStatus = "recording" /\ aState = "listening" /\ Pending) => aErr = tr[Len(tr)].turn
  /\ (AtRest /\ hStatus = "recording" /\ aState = "listening" /\ OPENS) => (tr # <<>> \/ oErr)

\* When the notes are written, the transcript holds every sentence the user heard.
HeardIsWritten ==
  (hStatus = "ready" /\ toHost = <<>>) => \A t \in Turns : Count("p", t) = heard[t]

\* The transcript reads in the order things were said: turns never go back, each utterance is there once, and no reply stands
\* before the utterance it answers.
TranscriptInOrder ==
  /\ \A i, j \in 1..Len(tr) : i < j => tr[i].turn <= tr[j].turn
  /\ \A t \in Turns : Count("me", t) <= 1
  /\ \A i, j \in 1..Len(tr) : (tr[i].who = "p" /\ tr[j].who = "me" /\ tr[i].turn = tr[j].turn) => j < i

\* With nothing on the way, both sides agree on whether the meeting is paused or over.
AgreeAtRest ==
  AtRest => /\ (hStatus = "paused") = (aState = "paused")
            /\ (hStatus = "ready") = (aState = "off")
=============================================================================
