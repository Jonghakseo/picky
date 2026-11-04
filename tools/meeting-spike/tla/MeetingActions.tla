---------------------------- MODULE MeetingActions ----------------------------
(* Follow-up actions and their handoff to Pickles (docs/meeting-mode-plan.md 4.5,
   4.6, 5.2 meeting_actions). The card, the summary post, the meeting page, and
   the CLI all send the Host the same handoff command; Pickle creation is async. *)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Fix

A == {"a1", "a2"}
P == {"p1", "p2", "p3"}
Clients == {"screen", "cli"}

VARIABLES act, links, created, alive, reqs, resummarized
vars == <<act, links, created, alive, reqs, resummarized>>

TypeOK ==
  /\ act \in [A -> {"open", "handing", "running", "done"}]
  /\ links \in [A -> SUBSET P]
  /\ created \subseteq P /\ alive \subseteq created
  /\ resummarized \in BOOLEAN

Init ==
  /\ act = [a \in A |-> "open"]
  /\ links = [a \in A |-> {}]
  /\ created = {} /\ alive = {} /\ reqs = {}
  /\ resummarized = FALSE

\* "Handle the selected N": one Pickle per action, or one for all. Fix: the Host claims the actions at once.
Handoff(c, S, group) ==
  /\ S # {} /\ \A a \in S : act[a] = "open"
  /\ ~\E r \in reqs : r.c = c
  /\ reqs' = reqs \cup (IF group THEN {[c |-> c, acts |-> S]} ELSE {[c |-> c, acts |-> {a}] : a \in S})
  /\ act' = IF Fix THEN [a \in A |-> IF a \in S THEN "handing" ELSE act[a]] ELSE act
  /\ UNCHANGED <<links, created, alive, resummarized>>

Created(r) ==
  /\ r \in reqs
  /\ \E p \in P \ created :
       /\ created' = created \cup {p}
       /\ alive' = alive \cup {p}
       /\ links' = [a \in A |-> IF a \in r.acts THEN links[a] \cup {p} ELSE links[a]]
  /\ act' = [a \in A |-> IF a \in r.acts THEN "running" ELSE act[a]]
  /\ reqs' = reqs \ {r}
  /\ UNCHANGED resummarized

\* Creation failed (no folder, child did not start). Fix: the actions go back to open.
CreateFailed(r) ==
  /\ r \in reqs
  /\ reqs' = reqs \ {r}
  /\ act' = IF Fix THEN [a \in A |-> IF a \in r.acts THEN "open" ELSE act[a]] ELSE act
  /\ UNCHANGED <<links, created, alive, resummarized>>

PickleDone(p) ==
  /\ p \in alive
  /\ \E a \in A : p \in links[a] /\ act[a] = "running"
  /\ act' = [a \in A |-> IF p \in links[a] /\ act[a] = "running" THEN "done" ELSE act[a]]
  /\ UNCHANGED <<links, created, alive, reqs, resummarized>>

\* The user deletes the Pickle. Fix: its unfinished actions go back to open and lose the link.
PickleDeleted(p) ==
  /\ p \in alive
  /\ alive' = alive \ {p}
  /\ act' = IF Fix THEN [a \in A |-> IF p \in links[a] /\ act[a] = "running" THEN "open" ELSE act[a]] ELSE act
  /\ links' = IF Fix THEN [a \in A |-> links[a] \ {p}] ELSE links
  /\ UNCHANGED <<created, reqs, resummarized>>

\* meeting-summarize, or a retranscription that summarizes again. As planned the action list is regenerated;
\* Fix: only open actions are regenerated (modelled as no change).
Resummarize ==
  /\ ~resummarized
  /\ resummarized' = TRUE
  /\ act' = IF Fix THEN act ELSE [a \in A |-> "open"]
  /\ links' = IF Fix THEN links ELSE [a \in A |-> {}]
  /\ UNCHANGED <<created, alive, reqs>>

Next ==
  \/ \E c \in Clients, S \in SUBSET A, g \in BOOLEAN : Handoff(c, S, g)
  \/ \E r \in reqs : Created(r) \/ CreateFailed(r)
  \/ \E p \in P : PickleDone(p) \/ PickleDeleted(p)
  \/ Resummarize

Spec == Init /\ [][Next]_vars

\* An action is handed to at most one Pickle (no duplicate from a double click or screen + CLI).
OnePicklePerAction == \A a \in A : Cardinality(links[a]) <= 1
\* "Pickle running" on an action points to a Pickle that exists.
RunningHasPickle == \A a \in A : act[a] = "running" => links[a] \cap alive # {}
\* Every Pickle started from a meeting is still reachable from one of its actions.
NoLostPickle == \A p \in alive : \E a \in A : p \in links[a]
==============================================================================
