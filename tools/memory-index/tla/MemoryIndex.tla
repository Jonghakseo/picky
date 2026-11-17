---------------------------- MODULE MemoryIndex ----------------------------
(* The memory title index of one Pi session that Picky runs, and what the model reading its requests believes the
   memory titles are. Not product code: it checks the rule in agentd/src/features/memory/memory-index.ts.

   The index is the `memory_layer` section of the system prompt. Pi keeps what a session was given in the session
   file: the section is part of the leading system message, a later change of it is a system message appended to
   the conversation, and a compaction stores the section as it is then. A change of single titles is told in an
   update message. Memories change at any time, from this session or another one.

   A session may have begun on a build before 2026-11-17 (`upgraded` = FALSE). That build replaced the prompt, so
   the list it showed is not in the session file: the file holds a marker entry and the update messages.

   MODE picks the rule the current build follows:
     "live"    the section is the list as it is now, every turn
     "marker"  the first rule on sections (never shipped): the list is frozen in a marker entry until a compaction,
               and a turn tells the difference between the files and that list changed by every update in context
     "fixed"   what the session was given is read back from the session file in reading order; the list is sent
               again only when the session has none, or when it reads no update and more than half the list differs *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS MODE, N_TITLES, MAX_LOG, MAX_CHANGES

Titles == 1..N_TITLES

VARIABLES
  store,        \* the memory titles on disk
  branch,       \* the entries of the session branch, oldest first
  upgraded,     \* the session runs on the current build
  changes,      \* how many times the store changed (bound)
  beliefOK,     \* ghost: after every turn of the current build that read the store, the reader's belief was the store
  noiseFree,    \* ghost: every update told the reader only what it did not believe already
  listOwed      \* ghost: the whole list was sent again only when the rule allows it

vars == <<store, branch, upgraded, changes, beliefOK, noiseFree, listOwed>>

Entry(k, s, a, r, kept) == [k |-> k, set |-> s, add |-> a, rem |-> r, kept |-> kept]
List(s) == Entry("list", s, {}, {}, 0)      \* the section, in a system message: the head, or an appended change
Delta(a, r) == Entry("delta", {}, a, r, 0)  \* an update message
Marker(s) == Entry("marker", s, {}, {}, 0)  \* a frozen list in a custom entry: never in context
User == Entry("user", {}, {}, {}, 0)        \* the user's message that starts a turn
(* A compaction that kept the entries from index i on. `s` and `has`: the section as Pi stores it with the compaction. *)
Comp(i, has, s) == [k |-> "comp", set |-> s, add |-> {}, rem |-> {}, kept |-> i, has |-> has]

Max(S) == CHOOSE x \in S : \A y \in S : y <= x
Kinds(b, k) == {i \in 1..Len(b) : b[i].k = k}
Last(b, k) == IF Kinds(b, k) = {} THEN 0 ELSE Max(Kinds(b, k))
LastComp(b) == Last(b, "comp")

(* The section the session file replays: the newest list on the branch, or the one a compaction stored. *)
RECURSIVE Replay(_, _, _)
Replay(b, i, cur) ==
  IF i > Len(b) THEN cur
  ELSE IF b[i].k = "list" THEN Replay(b, i + 1, [has |-> TRUE, set |-> b[i].set])
  ELSE Replay(b, i + 1, cur)
Given(b) == Replay(b, 1, [has |-> FALSE, set |-> {}])

(* Pi's buildContextEntries: with a compaction on the branch, the context is the compaction (read first, with the
   section it stored), then the entries it kept that are not system messages, then the entries after it. *)
Visible(b) ==
  IF LastComp(b) = 0 THEN 1..Len(b)
  ELSE {i \in 1..Len(b) : (i >= b[LastComp(b)].kept /\ i < LastComp(b) /\ b[i].k # "list") \/ i > LastComp(b)}

VisibleDeltas(b) == {i \in Visible(b) : b[i].k = "delta"}

(* A reader of the conversation as it is sent: each list replaces what it believed, each update changes it. *)
RECURSIVE Read(_, _, _, _)
Read(b, idx, i, s) ==
  IF i > Len(b) THEN s
  ELSE IF i \notin idx THEN Read(b, idx, i + 1, s)
  ELSE IF b[i].k = "list" THEN Read(b, idx, i + 1, b[i].set)
  ELSE IF b[i].k = "delta" THEN Read(b, idx, i + 1, (s \cup b[i].add) \ b[i].rem)
  ELSE Read(b, idx, i + 1, s)
BeliefInPlace(b) ==
  LET c == LastComp(b)
  IN Read(b, Visible(b), 1, IF c # 0 /\ b[c].has THEN b[c].set ELSE {})

(* A reader of a session whose prompt another extension replaces: the newest list leads the request, and every
   update in context follows it. *)
RECURSIVE Apply(_, _, _, _)
Apply(b, idx, i, s) ==
  IF i > Len(b) THEN s
  ELSE IF i \in idx /\ b[i].k = "delta" THEN Apply(b, idx, i + 1, (s \cup b[i].add) \ b[i].rem)
  ELSE Apply(b, idx, i + 1, s)
BeliefAtHead(b) == Apply(b, Visible(b), 1, Given(b).set)

SymDiff(a, c) == (a \ c) \cup (c \ a)

(* When the whole list may be sent again: the session has none, or it reads no update and more than half of its
   list differs from the files. Telling single titles is cheaper in every other case. *)
Owed(b) ==
  \/ ~Given(b).has
  \/ VisibleDeltas(b) = {} /\ 2 * Cardinality(SymDiff(Given(b).set, store)) > Cardinality(Given(b).set)

Init ==
  /\ store \in SUBSET Titles
  /\ branch = <<>>
  /\ upgraded \in BOOLEAN
  /\ changes = 0
  /\ beliefOK = TRUE
  /\ noiseFree = TRUE
  /\ listOwed = TRUE

(* The build before 2026-11-17, as the earlier version of this model checked it: the list is frozen in a marker
   until a compaction and shown at the head of every request, without a trace in the session file. *)
OldBuildTurn ==
  LET m == Last(branch, "marker")
      valid == m > LastComp(branch)
      b1 == IF valid THEN branch ELSE Append(branch, Marker(store))
      base == IF valid THEN branch[m].set ELSE store
      b2 == Append(b1, User)
      known == Apply(b2, Visible(b2), 1, base)
      add == store \ known
      rem == known \ store
  IN
  /\ branch' = IF (add \cup rem) # {} THEN Append(b2, Delta(add, rem)) ELSE b2
  /\ UNCHANGED <<store, upgraded, changes, beliefOK, noiseFree, listOwed>>

(* The end of a turn of the current build that read the store. `b` holds the user's message and, when the section
   changed, the list. `known` is what the code takes the reader to believe. *)
Finish(b, known, sentList, owed) ==
  LET add == store \ known
      rem == known \ store
      said == (add \cup rem) # {}
      b2 == IF said THEN Append(b, Delta(add, rem)) ELSE b
      inPlace == BeliefInPlace(b)
      atHead == BeliefAtHead(b)
  IN
  /\ branch' = b2
  /\ beliefOK' = (beliefOK /\ BeliefInPlace(b2) = store /\ BeliefAtHead(b2) = store)
  \* Where the two readers agree, an update names nothing they already believe.
  /\ noiseFree' = (noiseFree /\ ((said /\ inPlace = atHead) => (add \cap inPlace = {} /\ rem \subseteq inPlace)))
  /\ listOwed' = (listOwed /\ (sentList => owed))
  /\ UNCHANGED <<store, upgraded, changes>>

(* Pi appends the section when it differs from what the session file replays. *)
WithSection(b, has, s) ==
  LET given == Given(b)
      differs == (has /\ (~given.has \/ given.set # s)) \/ (~has /\ given.has)
  IN IF differs THEN Append(b, List(s)) ELSE b

TurnLive ==
  LET b1 == WithSection(branch, store # {}, store)
      b2 == Append(b1, User)
  IN Finish(b2, store, Len(b1) > Len(branch), Owed(branch))

TurnMarker ==
  LET m == Last(branch, "marker")
      valid == m > LastComp(branch)
      b0 == IF valid THEN branch ELSE Append(branch, Marker(store))
      base == IF valid THEN branch[m].set ELSE store
      b1 == WithSection(b0, base # {}, base)
      b2 == Append(b1, User)
  IN Finish(b2, Apply(b2, Visible(b2), 1, base), Len(b1) > Len(b0), Owed(branch))

TurnFixed ==
  LET b1 == IF Owed(branch) THEN WithSection(branch, store # {}, store) ELSE branch
      b2 == Append(b1, User)
      inPlace == BeliefInPlace(b2)
      atHead == BeliefAtHead(b2)
      \* Told so that both readers end at the store: a title either of them lacks, a title either of them has.
      known == IF inPlace = atHead THEN inPlace
               ELSE (inPlace \cap atHead) \cup ((inPlace \cup atHead) \ store)
  IN Finish(b2, known, Len(b1) > Len(branch), Owed(branch))

Turn ==
  /\ Len(branch) + 4 <= MAX_LOG
  /\ \/ /\ ~upgraded
        /\ OldBuildTurn
     \/ /\ upgraded
        /\ \/ \* The files could not be read: the section stays as the session has it, and nothing is told.
              /\ branch' = Append(branch, User)
              /\ UNCHANGED <<store, upgraded, changes, beliefOK, noiseFree, listOwed>>
           \/ CASE MODE = "live" -> TurnLive
                [] MODE = "marker" -> TurnMarker
                [] OTHER -> TurnFixed

Upgrade ==
  /\ ~upgraded
  /\ upgraded' = TRUE
  /\ UNCHANGED <<store, branch, changes, beliefOK, noiseFree, listOwed>>

(* Any memory change, from any session. A fork that cannot read its parent's session memories is one too. *)
StoreChange ==
  /\ changes < MAX_CHANGES
  /\ \E s \in SUBSET Titles : s # store /\ store' = s
  /\ changes' = changes + 1
  /\ UNCHANGED <<branch, upgraded, beliefOK, noiseFree, listOwed>>

Compact ==
  /\ Len(branch) > 0 /\ Len(branch) < MAX_LOG
  /\ \E i \in 1..(Len(branch) + 1) : branch' = Append(branch, Comp(i, Given(branch).has, Given(branch).set))
  /\ UNCHANGED <<store, upgraded, changes, beliefOK, noiseFree, listOwed>>

(* The user goes back to one of their messages: the branch ends before it. *)
Rewind ==
  /\ \E n \in 1..Len(branch) : branch[n].k = "user" /\ branch' = SubSeq(branch, 1, n - 1)
  /\ UNCHANGED <<store, upgraded, changes, beliefOK, noiseFree, listOwed>>

(* Nothing is kept in the process, so a restart, a woken Pickle, and a fork are not steps of their own. *)
Next == Turn \/ Upgrade \/ StoreChange \/ Compact \/ Rewind
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ store \subseteq Titles
  /\ upgraded \in BOOLEAN
  /\ Len(branch) <= MAX_LOG
  /\ \A i \in 1..Len(branch) : branch[i].k \in {"list", "delta", "marker", "user", "comp"}

(* After a turn that read the store, the reader believes exactly the titles that exist, wherever the list stands
   in the request it reads. *)
BeliefMatches == beliefOK
(* Nothing is told twice, and nothing the reader already believes. *)
NoNoise == noiseFree
(* The whole list is sent again only when the session has none, or reads no update and more than half differs. *)
ListOnlyWhenOwed == listOwed
=============================================================================
