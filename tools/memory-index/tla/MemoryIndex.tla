---------------------------- MODULE MemoryIndex ----------------------------
(* The memory title index of one Pi session that Picky runs, and what the model reading its requests believes the
   memory titles are. Not product code: it checks the rule in agentd/src/features/memory/memory-index.ts.

   A request is the system prompt (which ends in a list of memory titles) and the entries of the session branch that
   are still in context. Memories change at any time, from this session or another one.

   MODE picks the implementation:
     "old"      the list is rebuilt from the store at every turn (before 2026-11-15)
     "memory"   the list is frozen in the process, which also remembers what it announced last
     "proposed" the list is frozen in the session file and frozen again after a compaction; a turn announces what
                changed since, counting only the announcements written after the frozen list
     "fixed"    as "proposed", but a turn counts every announcement the context still holds *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS MODE, N_TITLES, MAX_LOG, MAX_CHANGES

Titles == 1..N_TITLES

VARIABLES
  store,        \* the memory titles on disk
  branch,       \* the entries of the session branch, oldest first
  owner,        \* the Pi session id; a fork gets a new one
  prompt,       \* the title list of the last request's system prompt (no titles: no list at all)
  mem,          \* what the process remembers ("memory" only)
  changes,      \* how many times the store changed (bound)
  excuse,       \* a new list is owed: the session is new, or its context was rewritten (compaction, rewind, fork)
  promptBroke,  \* ghost: the system prompt changed with no such excuse
  beliefOK,     \* ghost: after every turn that read the store, the reader's belief was the store
  noiseFree     \* ghost: every announcement told the reader something it did not believe already

vars == <<store, branch, owner, prompt, mem, changes, excuse, promptBroke, beliefOK, noiseFree>>

Entry(k, o, s, a, r, kept) == [k |-> k, owner |-> o, set |-> s, add |-> a, rem |-> r, kept |-> kept]
Base(o, s) == Entry("base", o, s, {}, {}, 0)        \* the frozen list: a custom entry, never in context
Delta(a, r) == Entry("delta", 0, {}, a, r, 0)       \* an announcement: a custom message, in context
User == Entry("user", 0, {}, {}, {}, 0)             \* the user's message that starts a turn
Comp(i) == Entry("comp", 0, {}, {}, {}, i)          \* a compaction that kept the entries from index i on

Max(S) == CHOOSE x \in S : \A y \in S : y <= x
NoPrompt == [sent |-> TRUE, set |-> {}]      \* a request without the list: the same bytes as an empty list
Shown(s) == [sent |-> TRUE, set |-> s]

Comps(b) == {i \in 1..Len(b) : b[i].k = "comp"}
LastComp(b) == IF Comps(b) = {} THEN 0 ELSE Max(Comps(b))

(* Pi's buildContextEntries: with a compaction on the branch, the context is the entries it kept and the ones after it. *)
Visible(b) ==
  IF LastComp(b) = 0 THEN 1..Len(b)
  ELSE {i \in 1..Len(b) : (i >= b[LastComp(b)].kept /\ i < LastComp(b)) \/ i > LastComp(b)}

RECURSIVE Apply(_, _, _, _)
Apply(b, idx, i, s) ==
  IF i > Len(b) THEN s
  ELSE IF i \in idx /\ b[i].k = "delta" THEN Apply(b, idx, i + 1, (s \cup b[i].add) \ b[i].rem)
  ELSE Apply(b, idx, i + 1, s)

(* What a reader believes: the list in the system prompt, then every announcement in context, in order. *)
Belief(p, b) == Apply(b, Visible(b), 1, p)

OwnBases(b) == {i \in 1..Len(b) : b[i].k = "base" /\ b[i].owner = owner}
LastOwnBase(b) == IF OwnBases(b) = {} THEN 0 ELSE Max(OwnBases(b))
(* A frozen list stands while it is this session's and no compaction came after it. *)
ValidBase(b) == IF LastOwnBase(b) > LastComp(b) THEN LastOwnBase(b) ELSE 0

Init ==
  /\ store \in SUBSET Titles
  /\ branch = <<>>
  /\ owner = 1
  /\ prompt = [sent |-> FALSE, set |-> {}]
  /\ mem = [has |-> FALSE, base |-> {}, known |-> {}]
  /\ changes = 0
  /\ excuse = TRUE
  /\ promptBroke = FALSE
  /\ beliefOK = TRUE
  /\ noiseFree = TRUE

(* The end of every turn: p is the list sent, b the branch with the user's message, known what the code thinks
   the reader believes. *)
Finish(p, b, known, readStore) ==
  LET add == store \ known
      rem == known \ store
      said == readStore /\ (add \cup rem) # {}
      b2 == IF said THEN Append(b, Delta(add, rem)) ELSE b
      before == Belief(p.set, b)
  IN
  /\ branch' = b2
  /\ prompt' = p
  /\ promptBroke' = (promptBroke \/ (prompt.sent /\ p.set # prompt.set /\ ~excuse))
  /\ beliefOK' = (beliefOK /\ (readStore => Belief(p.set, b2) = store))
  /\ noiseFree' = (noiseFree /\ (said => (add \cap before = {} /\ rem \subseteq before)))
  \* A turn that could not read the store still owes the list it would have frozen.
  /\ excuse' = (excuse /\ ~readStore)
  /\ UNCHANGED <<store, owner, changes>>

TurnOld(readStore) ==
  /\ Finish(IF readStore THEN Shown(store) ELSE NoPrompt, Append(branch, User), store, readStore)
  /\ UNCHANGED mem

TurnMemory(readStore) ==
  LET base == IF mem.has THEN mem.base ELSE store
      p == IF mem.has \/ readStore THEN Shown(base) ELSE NoPrompt
  IN
  /\ Finish(p, Append(branch, User), IF mem.has THEN mem.known ELSE store, readStore)
  /\ mem' = IF readStore THEN [has |-> TRUE, base |-> base, known |-> store] ELSE mem

TurnFrozen(readStore) ==
  LET v == ValidBase(branch)
      freeze == v = 0 /\ readStore
      b1 == IF freeze THEN Append(branch, Base(owner, store)) ELSE branch
      at == IF freeze THEN Len(b1) ELSE IF v # 0 THEN v ELSE LastOwnBase(branch)
      p == IF at = 0 THEN NoPrompt ELSE Shown(b1[at].set)
      b2 == Append(b1, User)
      counted == IF MODE = "fixed" THEN Visible(b2) ELSE {i \in 1..Len(b2) : i > at}
  IN
  /\ Finish(p, b2, Apply(b2, counted, 1, p.set), readStore)
  /\ UNCHANGED mem

Turn ==
  /\ Len(branch) + 3 <= MAX_LOG
  /\ \E readStore \in BOOLEAN :
       CASE MODE = "old" -> TurnOld(readStore)
         [] MODE = "memory" -> TurnMemory(readStore)
         [] OTHER -> TurnFrozen(readStore)

StoreChange ==
  /\ changes < MAX_CHANGES
  /\ \E s \in SUBSET Titles : s # store /\ store' = s
  /\ changes' = changes + 1
  /\ UNCHANGED <<branch, owner, prompt, mem, excuse, promptBroke, beliefOK, noiseFree>>

Compact ==
  /\ Len(branch) > 0 /\ Len(branch) < MAX_LOG
  /\ \E i \in 1..(Len(branch) + 1) : branch' = Append(branch, Comp(i))
  /\ excuse' = TRUE
  /\ UNCHANGED <<store, owner, prompt, mem, changes, promptBroke, beliefOK, noiseFree>>

(* The user goes back to one of their messages: the branch ends before it. *)
Rewind ==
  /\ \E n \in 1..Len(branch) : branch[n].k = "user" /\ branch' = SubSeq(branch, 1, n - 1)
  /\ excuse' = TRUE
  /\ UNCHANGED <<store, owner, prompt, mem, changes, promptBroke, beliefOK, noiseFree>>

(* A new session that starts with a copy of this branch, in a process of its own. *)
Fork ==
  /\ owner < 2
  /\ owner' = owner + 1
  /\ mem' = [has |-> FALSE, base |-> {}, known |-> {}]
  /\ excuse' = TRUE
  /\ UNCHANGED <<store, branch, prompt, changes, promptBroke, beliefOK, noiseFree>>

(* The daemon stops and the session is resumed from its file: a sleeping Pickle wakes, Picky starts again. *)
Restart ==
  /\ MODE = "memory" /\ mem.has
  /\ mem' = [has |-> FALSE, base |-> {}, known |-> {}]
  /\ UNCHANGED <<store, branch, owner, prompt, changes, excuse, promptBroke, beliefOK, noiseFree>>

Next == Turn \/ StoreChange \/ Compact \/ Rewind \/ Fork \/ Restart
Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ store \subseteq Titles
  /\ owner \in 1..2
  /\ Len(branch) <= MAX_LOG
  /\ \A i \in 1..Len(branch) : branch[i].k \in {"base", "delta", "user", "comp"}
  /\ prompt.sent \in BOOLEAN /\ prompt.set \subseteq Titles

(* Between two requests the list in the system prompt changes only when a new one was owed: never because a
   memory changed, the store could not be read, or the daemon restarted. *)
PromptStable == ~promptBroke
(* After a turn that read the store, the reader believes exactly the titles that exist. *)
BeliefMatches == beliefOK
(* Nothing is announced twice, and nothing the reader already believes. *)
NoNoise == noiseFree
=============================================================================
