------------------------- MODULE PickleInputRoute -------------------------
(* Auto delivery of a message sent to a working Pickle: agentd/src/application/pickle-input-router.ts with
   SessionSupervisor.interruptForInput, against Pi 1.6.0's queues (rechecked on 1.12.0). Not product code;
   docs/pickle-input-routing.md says what each rule is for. Change a rule in the router and here together, then run run.sh.

   Pi, as read from pi-agent-core's agent-loop.js and pi-coding-agent's agent-session.js:
   - The steering queue gives one message at a turn boundary (after a tool batch, or after a reply without tool calls) and
     one right after the messages that start a run.
   - abort() empties no queue. A turn stopped while tools run still ends its batch, takes one steer, and then ends; a turn
     stopped while it writes a reply ends at once. A stopped run does not go on with what is queued.
   - Follow-ups are taken only when a run would otherwise end.
   - The stop button empties both queues (the app puts their text back in the composer) and stops the turn.

   MODE:
     "plan"     the first plan: the decision is applied to what the deciding model saw, in whatever order decisions arrive;
                tools are stopped only when they had run for N at that moment.
     "deadline" + applied to the turn as it is, a steer with a deadline. The turn is stopped with the queue left as it is.
     "built"    as built: + the queued steers are taken out before the stop and sent again in order.
   SERIAL        decisions are applied in the order the messages were sent.
   STOP_CANCELS  the stop button cancels messages that were not applied yet.
   FOLLOWUP_WAITS  a follow-up the user chose waits behind earlier messages still waiting for their decision. *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS K, N, MAX_T, MODE, SERIAL, STOP_CANCELS, FOLLOWUP_WAITS

Msgs == 1..K
\* What auto delivery may decide. A follow-up is never decided: only the user queues one (UserFollowUp).
Routes == {"steer", "interrupt", "urgent"}
Takes == MODE = "built"
Deadlines == MODE # "plan"

VARIABLES
  phase,        \* "idle" | "stream" (thinking or writing) | "tool"
  abortSig, now, batchStart,
  steerQ, followQ,
  ctx,          \* what the model was given, in order
  answered,     \* messages a finished reply has seen
  ms,           \* per message: "unsent" | "held" (decision pending) | "resending" | "done" | "restored" (back in the composer)
  route, appliedAt, snapPhase, snapElapsed,
  opActive, opSteers,   \* a stop-and-deliver under way, and the steers it still has to send again
  killedShortBatch, stopped, runAfterStop, stopVictims, stops

vars == <<phase, abortSig, now, batchStart, steerQ, followQ, ctx, answered, ms, route, appliedAt, snapPhase, snapElapsed,
          opActive, opSteers, killedShortBatch, stopped, runAfterStop, stopVictims, stops>>

Range(s) == {s[i] : i \in DOMAIN s}
InSeq(m, s) == m \in Range(s)

Init ==
  /\ phase = "idle" /\ abortSig = FALSE /\ now = 0 /\ batchStart = 0
  /\ steerQ = <<>> /\ followQ = <<>> /\ ctx = <<>> /\ answered = {}
  /\ ms = [m \in Msgs |-> "unsent"] /\ route = [m \in Msgs |-> "none"]
  /\ appliedAt = [m \in Msgs |-> 0] /\ snapPhase = [m \in Msgs |-> "idle"] /\ snapElapsed = [m \in Msgs |-> 0]
  /\ opActive = FALSE /\ opSteers = <<>>
  /\ killedShortBatch = FALSE /\ stopped = FALSE /\ runAfterStop = FALSE /\ stopVictims = {} /\ stops = 0

\* ---------------------------------------------------------------- Pi
\* A run starts with msgs and takes one queued steer right after them.
StartRun(msgs, q) ==
  /\ phase' = "stream" /\ abortSig' = FALSE
  /\ IF q # <<>> THEN ctx' = ctx \o msgs \o <<Head(q)>> /\ steerQ' = Tail(q)
                 ELSE ctx' = ctx \o msgs /\ steerQ' = q
  /\ runAfterStop' = (runAfterStop \/ stopped)

\* The long task the user is watching.
TaskStarts ==
  /\ phase = "idle" /\ ctx = <<>> /\ \A m \in Msgs : ms[m] = "unsent"
  /\ phase' = "stream"
  /\ UNCHANGED <<abortSig, now, batchStart, steerQ, followQ, ctx, answered, ms, route, appliedAt, snapPhase, snapElapsed,
                 opActive, opSteers, killedShortBatch, stopped, runAfterStop, stopVictims, stops>>

\* A message that asks to be read soon and is still in the steering queue.
Waiting(m) == route[m] \in {"interrupt", "urgent"} /\ InSeq(m, steerQ)
\* Its deadline: a reply is being written with it still queued, or the tool batch has run for N.
Due(m) ==
  /\ Deadlines /\ Waiting(m) /\ ~abortSig /\ ~opActive
  /\ phase = "stream" \/ (phase = "tool" /\ now - batchStart >= N)
AnyDue == \E m \in Msgs : Due(m)

RouterUnchanged == UNCHANGED <<now, ms, route, appliedAt, snapPhase, snapElapsed, opActive, opSteers, killedShortBatch,
                               stopped, runAfterStop, stopVictims, stops>>

StreamAborted ==
  /\ phase = "stream" /\ abortSig
  /\ phase' = "idle" /\ abortSig' = FALSE
  /\ UNCHANGED <<batchStart, steerQ, followQ, ctx, answered>> /\ RouterUnchanged

StreamToTools ==
  /\ phase = "stream" /\ ~abortSig /\ ~AnyDue
  /\ answered' = answered \cup Range(ctx)
  /\ phase' = "tool" /\ batchStart' = now
  /\ UNCHANGED <<abortSig, steerQ, followQ, ctx>> /\ RouterUnchanged

StreamFinish ==
  /\ phase = "stream" /\ ~abortSig /\ ~AnyDue
  /\ answered' = answered \cup Range(ctx)
  /\ IF steerQ # <<>>
       THEN ctx' = ctx \o <<Head(steerQ)>> /\ steerQ' = Tail(steerQ) /\ phase' = "stream" /\ UNCHANGED followQ
       ELSE IF followQ # <<>>
         THEN ctx' = ctx \o <<Head(followQ)>> /\ followQ' = Tail(followQ) /\ phase' = "stream" /\ UNCHANGED steerQ
         ELSE phase' = "idle" /\ UNCHANGED <<ctx, steerQ, followQ>>
  /\ UNCHANGED <<abortSig, batchStart>> /\ RouterUnchanged

\* The batch ends, also right after a stop: one steer is taken, then the next reply (which a stop ends at once).
ToolBatchEnd ==
  /\ phase = "tool"
  /\ phase' = "stream"
  /\ IF steerQ # <<>> THEN ctx' = ctx \o <<Head(steerQ)>> /\ steerQ' = Tail(steerQ) ELSE UNCHANGED <<ctx, steerQ>>
  /\ UNCHANGED <<abortSig, batchStart, followQ, answered>> /\ RouterUnchanged

\* Time passes only when nothing the router does at once is pending.
Tick ==
  /\ now < MAX_T /\ ~abortSig /\ ~opActive /\ ~AnyDue
  /\ now' = now + 1
  /\ UNCHANGED <<phase, abortSig, batchStart, steerQ, followQ, ctx, answered, ms, route, appliedAt, snapPhase, snapElapsed,
                 opActive, opSteers, killedShortBatch, stopped, runAfterStop, stopVictims, stops>>

\* ---------------------------------------------------------------- the router
Send(m) ==
  /\ ms[m] = "unsent" /\ IF m = 1 THEN TRUE ELSE ms[m-1] # "unsent"
  /\ IF ctx # <<>> THEN TRUE ELSE phase # "idle"
  /\ ms' = [ms EXCEPT ![m] = "held"]
  /\ snapPhase' = [snapPhase EXCEPT ![m] = phase]
  /\ snapElapsed' = [snapElapsed EXCEPT ![m] = now - batchStart]
  /\ stopped' = FALSE
  /\ UNCHANGED <<phase, abortSig, now, batchStart, steerQ, followQ, ctx, answered, route, appliedAt, opActive, opSteers,
                 killedShortBatch, runAfterStop, stopVictims, stops>>

\* Stop the turn for m. `first`: the steers to send again, m among them or last.
StopAndDeliver(m, r, first) ==
  /\ abortSig' = TRUE /\ opActive' = TRUE
  /\ killedShortBatch' = (killedShortBatch \/ (phase = "tool" /\ r # "urgent" /\ now - batchStart < N))
  /\ IF Takes THEN opSteers' = first /\ steerQ' = <<>>
              ELSE opSteers' = <<m>> /\ UNCHANGED steerQ

Apply(m, r) ==
  /\ ms[m] = "held" /\ ~opActive /\ ~abortSig
  /\ (route[m] = "followUp") = (r = "followUp")
  /\ SERIAL => \A j \in Msgs : j < m => ms[j] # "held"
  /\ route' = [route EXCEPT ![m] = r]
  /\ appliedAt' = [appliedAt EXCEPT ![m] = now]
  /\ LET ph == IF MODE = "plan" THEN snapPhase[m] ELSE phase
         el == IF MODE = "plan" THEN snapElapsed[m] ELSE now - batchStart
         stopNow == r = "urgent" \/ (r = "interrupt" /\ (ph = "stream" \/ (ph = "tool" /\ el >= N)))
     IN
     IF phase = "idle"
     THEN /\ StartRun(<<m>>, steerQ) /\ ms' = [ms EXCEPT ![m] = "done"]
          /\ UNCHANGED <<followQ, opActive, opSteers, killedShortBatch>>
     ELSE IF r = "followUp"
       THEN /\ followQ' = Append(followQ, m) /\ ms' = [ms EXCEPT ![m] = "done"]
            /\ UNCHANGED <<phase, abortSig, steerQ, ctx, opActive, opSteers, killedShortBatch, runAfterStop>>
     ELSE IF ~stopNow
       THEN /\ steerQ' = Append(steerQ, m) /\ ms' = [ms EXCEPT ![m] = "done"]
            /\ UNCHANGED <<phase, abortSig, followQ, ctx, opActive, opSteers, killedShortBatch, runAfterStop>>
     ELSE /\ StopAndDeliver(m, r, steerQ \o <<m>>) /\ ms' = [ms EXCEPT ![m] = "resending"]
          /\ UNCHANGED <<phase, followQ, ctx, runAfterStop>>
  /\ UNCHANGED <<now, batchStart, answered, snapPhase, snapElapsed, stopped, stopVictims, stops>>

\* A follow-up the user chose (Option + Return). Nothing is decided: with no earlier message waiting for its decision it goes
\* straight to Pi's follow-up queue; otherwise it is held behind them (FOLLOWUP_WAITS) and applied as a follow-up in turn.
UserFollowUp(m) ==
  /\ ms[m] = "unsent" /\ IF m = 1 THEN TRUE ELSE ms[m-1] # "unsent"
  /\ phase # "idle" /\ ~abortSig /\ ~opActive
  /\ route' = [route EXCEPT ![m] = "followUp"]
  /\ stopped' = FALSE
  /\ IF FOLLOWUP_WAITS /\ \E j \in Msgs : ms[j] = "held"
       THEN /\ ms' = [ms EXCEPT ![m] = "held"]
            /\ UNCHANGED <<followQ, appliedAt>>
       ELSE /\ followQ' = Append(followQ, m)
            /\ ms' = [ms EXCEPT ![m] = "done"]
            /\ appliedAt' = [appliedAt EXCEPT ![m] = now]
  /\ UNCHANGED <<phase, abortSig, now, batchStart, steerQ, ctx, answered, snapPhase, snapElapsed, opActive, opSteers,
                 killedShortBatch, runAfterStop, stopVictims, stops>>

Overdue(m) ==
  /\ Due(m)
  /\ StopAndDeliver(m, "interrupt", steerQ) /\ ms' = [ms EXCEPT ![m] = "resending"]
  /\ UNCHANGED <<phase, now, batchStart, followQ, ctx, answered, route, appliedAt, snapPhase, snapElapsed, stopped,
                 runAfterStop, stopVictims, stops>>

\* After the stopped turn ended: send the next steer again. The first one starts the turn; the rest queue behind it.
Resend ==
  /\ opActive /\ ~abortSig
  /\ IF opSteers = <<>>
       THEN /\ opActive' = FALSE
            /\ ms' = [m \in Msgs |-> IF ms[m] = "resending" THEN "done" ELSE ms[m]]
            /\ UNCHANGED <<phase, abortSig, steerQ, ctx, opSteers, runAfterStop>>
       ELSE /\ opSteers' = Tail(opSteers)
            /\ IF phase = "idle" THEN StartRun(<<Head(opSteers)>>, steerQ)
                                 ELSE steerQ' = Append(steerQ, Head(opSteers)) /\ UNCHANGED <<phase, abortSig, ctx, runAfterStop>>
            /\ UNCHANGED <<opActive, ms>>
  /\ UNCHANGED <<now, batchStart, followQ, answered, route, appliedAt, snapPhase, snapElapsed, killedShortBatch, stopped,
                 stopVictims, stops>>

\* ---------------------------------------------------------------- the stop button
\* It waits for a stop-and-deliver under way, then ends whatever that started.
ManualStop ==
  /\ stops = 0 /\ ~opActive
  /\ phase # "idle" \/ \E m \in Msgs : ms[m] = "held"
  /\ stops' = 1 /\ stopped' = TRUE
  /\ steerQ' = <<>> /\ followQ' = <<>>
  /\ abortSig' = (phase # "idle")
  /\ stopVictims' = stopVictims \cup (Range(ctx) \ answered)
  /\ ms' = [m \in Msgs |-> IF InSeq(m, steerQ) \/ InSeq(m, followQ) \/ (STOP_CANCELS /\ ms[m] = "held") THEN "restored" ELSE ms[m]]
  /\ UNCHANGED <<phase, now, batchStart, ctx, answered, route, appliedAt, snapPhase, snapElapsed, opActive, opSteers,
                 killedShortBatch, runAfterStop>>

Next ==
  \/ TaskStarts \/ StreamAborted \/ StreamToTools \/ StreamFinish \/ ToolBatchEnd \/ Tick
  \/ \E m \in Msgs : Send(m) \/ UserFollowUp(m) \/ Overdue(m)
  \/ \E m \in Msgs, r \in Routes \cup {"followUp"} : Apply(m, r)
  \/ Resend \/ ManualStop

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------- what must hold
Pos(m) == CHOOSE i \in DOMAIN ctx : ctx[i] = m /\ \A j \in DOMAIN ctx : ctx[j] = m => i <= j

\* The model is never given the same message twice.
NoDuplicate == \A i, j \in DOMAIN ctx : i # j => ctx[i] # ctx[j]

\* Messages are read in the order they were sent. A follow-up the user chose may be passed.
OrderKept == \A a, b \in Msgs :
  (a < b /\ InSeq(a, ctx) /\ InSeq(b, ctx) /\ ~(route[a] = "followUp" /\ route[b] # "followUp")) => Pos(a) < Pos(b)

\* A message that asks to be read soon waits at most N, and N more for each earlier steer that may still be queued ahead of
\* it: sent again, such a steer starts a turn whose first tool batch gets its own N.
SteersBefore(m) == Cardinality({j \in Msgs : j < m /\ route[j] \notin {"none", "followUp"}})
BoundedWait == \A m \in Msgs :
  (route[m] \in {"interrupt", "urgent"} /\ (InSeq(m, steerQ) \/ ms[m] = "resending")) => now - appliedAt[m] <= N * (1 + SteersBefore(m))

\* Only a tool batch that has run for N is stopped, unless the message says the running step must not finish.
NoKillShortBatch == ~killedShortBatch

\* After the stop button, nothing starts a turn until the user sends again.
NoRunAfterStop == ~runAfterStop

AtRest == phase = "idle" /\ ~opActive /\ \A m \in Msgs : ms[m] # "held"

\* At rest every message the model was given got a reply, unless the user stopped it,
\* and no queue holds a message no turn will take.
NoDeadDelivery == AtRest => \A m \in Range(ctx) : m \in answered \/ m \in stopVictims
NoStranded == AtRest => steerQ = <<>> /\ followQ = <<>>

\* Every message sent is somewhere: given to the model, queued, held, being sent again, or back in the composer.
NoLoss == \A m \in Msgs : ms[m] # "unsent" =>
  InSeq(m, ctx) \/ InSeq(m, steerQ) \/ InSeq(m, followQ) \/ InSeq(m, opSteers) \/ ms[m] \in {"held", "restored"}
=============================================================================
