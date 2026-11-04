------------------------------ MODULE GroqBudget ------------------------------
(* Groq audio budget shared by meetings and dictation (docs/meeting-mode-plan.md
   3.2, 8.4). One unit = 5 minutes of audio. Groq: 7,200 s an hour = 24 units,
   the meeting share 4,800 s = 16, dictation keeps 8. A whole upload fits 25 MB
   up to ~85 min = 17; longer recordings are cut into ~80 min (16) chunks.
   The Host sends a chunk as soon as the budget allows. *)
EXTENDS Naturals, Sequences, TLC

CONSTANTS Fix

W == 12
Limit == 24
MeetingCap == 16
Reserve == 8
MaxUpload == 17
Horizon == 36
Lengths == {7, 17, 20}

Chunks(L) ==
  IF Fix THEN (IF L <= MeetingCap THEN <<L>> ELSE <<MeetingCap, L - MeetingCap>>)
         ELSE (IF L <= MaxUpload THEN <<L>> ELSE <<16, L - 16>>)

RECURSIVE Sum(_, _)
Sum(f, n) == IF n = 0 THEN 0 ELSE f[n - 1] + Sum(f, n - 1)

VARIABLES t, mWin, dWin, pending, rejected
vars == <<t, mWin, dWin, pending, rejected>>

Init ==
  /\ t = 0
  /\ mWin = [i \in 0..W - 1 |-> 0]
  /\ dWin = [i \in 0..W - 1 |-> 0]
  /\ pending \in {Chunks(L) : L \in Lengths}
  /\ rejected = FALSE

Slot == t % W
Used == Sum(mWin, W) + Sum(dWin, W)
CanSend == pending # <<>> /\ Sum(mWin, W) + Head(pending) <= MeetingCap /\ Used + Head(pending) <= Limit

SendMeeting ==
  /\ CanSend
  /\ mWin' = [mWin EXCEPT ![Slot] = @ + Head(pending)]
  /\ pending' = Tail(pending)
  /\ UNCHANGED <<t, dWin, rejected>>

\* The user dictates within their share; Groq answers 429 past its own limit.
Dictate ==
  /\ dWin[Slot] = 0 /\ Sum(dWin, W) < Reserve
  /\ IF Used + 1 > Limit
       THEN rejected' = TRUE /\ UNCHANGED dWin
       ELSE dWin' = [dWin EXCEPT ![Slot] = 1] /\ UNCHANGED rejected
  /\ UNCHANGED <<t, mWin, pending>>

Tick ==
  /\ t < Horizon /\ ~CanSend
  /\ t' = t + 1
  /\ mWin' = [mWin EXCEPT ![(t + 1) % W] = 0]
  /\ dWin' = [dWin EXCEPT ![(t + 1) % W] = 0]
  /\ UNCHANGED <<pending, rejected>>

Next == SendMeeting \/ Dictate \/ Tick
Spec == Init /\ [][Next]_vars

DictationNeverRejected == ~rejected
\* Within three hours every chunk of the meeting is sent.
MeetingSent == t = Horizon => pending = <<>>
==============================================================================
