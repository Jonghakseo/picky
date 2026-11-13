------------------------------ MODULE VaultUse ------------------------------
(***************************************************************************)
(* Picky Vault round 1: one item name, the use requests on it, the user's  *)
(* edits, and the world around them.                                       *)
(* Source: agentd/src/host/vault-service.ts and vault-policy.ts            *)
(* (docs/vault-implementation.md 5 and 9).                                 *)
(*                                                                         *)
(*   new -> ticket | notice | fetch | (refused)        begin()             *)
(*   ticket -> fetch | (denied, refused)               resolve()           *)
(*   notice -> fetch | (cancelled, refused)            fireNotice()        *)
(*   fetch  -> sent  | (refused)                       execute()           *)
(*                                                                         *)
(* "fetch" is its own state because execute() awaits the app's answer to   *)
(* vaultValueRequested there; everything else in a public method runs in   *)
(* one synchronous stretch, so it is one step here.                        *)
(* A request that ends frees its slot: MAX_REQ bounds requests in flight.  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  MODE,       \* "draft" | "old" | "fixed", see below
  WATCH,      \* the one violation this run records (one ghost flag keeps the state space small)
  MAX_REQ, MAX_GEN

\* "draft": docs/vault-implementation.md 5.4 as first written. After the value arrives only "is the item on, is the
\*          target allowed" is looked at again.
\* "old":   the first implementation (489d6d468). The look after the value also covers the setting, by a table per
\*          basis; a stopped turn closes only its dialog; a closed daemon link changes nothing in the Host.
\* "fixed": the code now. One rank rule for every later look; a stopped turn cancels what its call waits on; a
\*          closed link ends that link's countdowns and its executions not yet sent.
RECHECK == IF MODE = "draft" THEN "usable" ELSE IF MODE = "old" THEN "table" ELSE "rank"
CancelsOnStop == MODE = "fixed"
EndsOnLinkClose == MODE = "fixed"

Sessions == {"main", "p1"}
Hosts == {"A", "B"}
Reqs == 1..MAX_REQ
Kind(s) == IF s = "main" THEN "main" ELSE "pickle"

VARIABLES item, grants, req, live, conn, app, viol
vars == <<item, grants, req, live, conn, app, viol>>

\* exp: "never" | "armed" (the ticket has a deadline) | "past". ab: the turn that asked was stopped.
NewReq == [st |-> "new", s |-> "main", h |-> "A", ext |-> FALSE, basis |-> "none", gen |-> 1, exp |-> "never", ab |-> FALSE]

Init ==
  /\ item = [gen |-> 1, exists |-> TRUE, enabled |-> TRUE, subject |-> "both", approval |-> "ask", hosts |-> {"A"}]
  /\ grants = {} /\ req = [r \in Reqs |-> NewReq]
  /\ live = Sessions /\ conn = Sessions /\ app = TRUE /\ viol = FALSE

\* ---- vault-policy.ts ----
SubjOK(s) == item.subject = "both" \/ item.subject = Kind(s)                 \* itemUsableBy
Usable(s) == item.exists /\ item.enabled /\ SubjOK(s)
Found(q) == item.exists /\ item.gen = q.gen                                   \* store.get(itemId): by id, never by name
Checks(q) == Found(q) /\ Usable(q.s) /\ q.h \in item.hosts                   \* checkVaultUse on the item as it is now
ScopesFor(s, ext) == IF ext THEN {"once"} ELSE IF s = "main" THEN {"once", "always"} ELSE {"once", "session", "always"}
\* decideVaultApplication, as a rank: 0 goes at once, 1 after a countdown, 2 only after the user answered.
NowRank(q) == IF q.ext THEN 2 ELSE IF item.approval = "direct" THEN 0 ELSE IF item.approval = "notify" THEN 1
              ELSE IF q.s \in grants THEN 0 ELSE 2
DoneRank(q) == IF q.basis = "asked" THEN 2 ELSE IF q.basis = "notified" THEN 1 ELSE 0
\* What the user's settings ask for now is no more than what this request went through.
RankHolds(q) == NowRank(q) <= DoneRank(q)
\* "old": permitsUnasked + grantStillHeld, a table per basis.
TableHolds(q) ==
  \/ q.basis = "asked"
  \/ q.basis = "notified" /\ item.approval # "ask"
  \/ q.basis = "direct" /\ item.approval = "direct"
  \/ q.basis = "grant" /\ item.approval = "ask" /\ q.s \in grants
FireOK(q) == IF RECHECK = "rank" THEN NowRank(q) <= 1 ELSE item.approval # "ask"   \* checkNoticeFire

Set(r, q) == req' = [req EXCEPT ![r] = q]
End(r) == req' = [req EXCEPT ![r] = NewReq]
EndWhere(states, cond(_)) == [r \in Reqs |-> IF req[r].st \in states /\ cond(req[r]) THEN NewReq ELSE req[r]]
Note(bad) == viol' = (viol \/ WATCH \in bad \/ (WATCH = "any" /\ bad # {}))   \* "any": every violation at once, for a mode that should have none

\* ---- begin(): `ui` = the session has a dialog surface, `deadline` = the item's "refuse after N seconds" is set ----
Begin(r, s, h, ext, ui, deadline) ==
  /\ req[r].st = "new" /\ s \in live /\ s \in conn /\ (ext => s = "main")
  /\ LET q == [NewReq EXCEPT !.s = s, !.h = h, !.ext = ext, !.gen = item.gen]
         mode == IF ext THEN "ask" ELSE IF item.approval = "ask" /\ s \in grants THEN "grant" ELSE item.approval
     IN IF ~Usable(s) \/ h \notin item.hosts THEN UNCHANGED req
        ELSE IF mode \in {"direct", "grant"} THEN Set(r, [q EXCEPT !.st = "fetch", !.basis = mode])
        ELSE IF mode = "notify" THEN
          (IF ui /\ app THEN Set(r, [q EXCEPT !.st = "notice", !.basis = "notified"]) ELSE UNCHANGED req)
        ELSE (IF ui THEN Set(r, [q EXCEPT !.st = "ticket", !.exp = IF deadline THEN "armed" ELSE "never"]) ELSE UNCHANGED req)
  /\ UNCHANGED <<item, grants, live, conn, app, viol>>

\* ---- resolve() ----
Resolve(r, d) ==
  LET q == req[r] IN
  /\ q.st = "ticket" /\ q.s \in conn
  /\ IF q.exp = "past" \/ d \in {"deny", "dismissed"} \/ d \notin ScopesFor(q.s, q.ext) \/ ~Checks(q)
     THEN End(r) /\ UNCHANGED <<item, grants, viol>>
     ELSE /\ Set(r, [q EXCEPT !.st = "fetch", !.basis = "asked", !.exp = "never"])
          /\ grants' = IF d = "session" THEN grants \cup {q.s} ELSE IF d = "always" THEN {} ELSE grants   \* updateItem drops grants
          /\ item' = IF d = "always" THEN [item EXCEPT !.approval = "direct"] ELSE item
          /\ Note(IF q.ext /\ d # "once" THEN {"externalEscalated"} ELSE {})
  /\ UNCHANGED <<live, conn, app>>

TicketExpires(r) ==
  /\ req[r].st = "ticket" /\ req[r].exp = "armed" /\ Set(r, [req[r] EXCEPT !.exp = "past"])
  /\ UNCHANGED <<item, grants, live, conn, app, viol>>

Sweep(r) ==
  /\ req[r].st = "ticket" /\ req[r].exp = "past" /\ End(r)
  /\ UNCHANGED <<item, grants, live, conn, app, viol>>

\* ---- notices ----
NoticeFires(r) ==   \* the timer, or "use now"
  LET q == req[r] IN
  /\ q.st = "notice"
  /\ IF Checks(q) /\ FireOK(q) /\ app THEN Set(r, [q EXCEPT !.st = "fetch"]) ELSE End(r)
  /\ UNCHANGED <<item, grants, live, conn, app, viol>>

NoticeCancelled(r) ==
  /\ req[r].st = "notice" /\ app /\ End(r)
  /\ UNCHANGED <<item, grants, live, conn, app, viol>>

\* ---- execute(): the value arrived ----
Send(r) ==
  LET q == req[r]
      ok == CASE RECHECK = "usable" -> Checks(q)
               [] RECHECK = "table" -> Checks(q) /\ TableHolds(q)
               [] OTHER -> Checks(q) /\ RankHolds(q)
      same == item.exists /\ item.gen = q.gen
      bad == (IF ~(same /\ item.enabled) THEN {"offOrGone"} ELSE {})
             \cup (IF same /\ ~SubjOK(q.s) THEN {"subject"} ELSE {})
             \cup (IF same /\ q.h \notin item.hosts THEN {"target"} ELSE {})
             \cup (IF same /\ ~RankHolds(q) THEN {"silent"} ELSE {})
             \cup (IF q.ext /\ q.basis # "asked" THEN {"external"} ELSE {})
             \cup (IF q.s \notin live THEN {"sessionGone"} ELSE {})
             \cup (IF q.s \in live /\ q.s \notin conn THEN {"nobodyWaiting"} ELSE {})
             \cup (IF q.ab THEN {"stoppedButSent"} ELSE {})
      \* Refused although nothing the user set stands against it.
      spurious == IF Checks(q) /\ same /\ RankHolds(q) /\ q.s \in live /\ q.s \in conn /\ ~q.ab THEN {"spurious"} ELSE {}
  IN /\ q.st = "fetch" /\ app
     /\ End(r)
     /\ IF ok THEN Note(bad) ELSE Note(spurious)
     /\ UNCHANGED <<item, grants, live, conn, app>>

ValueFails(r) ==
  /\ req[r].st = "fetch" /\ ~app /\ End(r)
  /\ UNCHANGED <<item, grants, live, conn, app, viol>>

\* ---- the user, in the Hub (updateItem / removeItem / revokeGrant) ----
Any(q) == TRUE
PolicyEdit(newItem) ==          \* applyItemChange: target, subject, approval, time settings drop the item's grants
  /\ item.exists /\ newItem # item
  /\ item' = newItem /\ grants' = {}
  /\ UNCHANGED <<req, live, conn, app, viol>>
SetSubject(x) == PolicyEdit([item EXCEPT !.subject = x])
SetApproval(m) == PolicyEdit([item EXCEPT !.approval = m])
SetHosts(H) == PolicyEdit([item EXCEPT !.hosts = H])
EditTimes == item.exists /\ grants # {} /\ grants' = {} /\ UNCHANGED <<item, req, live, conn, app, viol>>

Enable ==
  /\ item.exists /\ ~item.enabled /\ item' = [item EXCEPT !.enabled = TRUE]
  /\ UNCHANGED <<grants, req, live, conn, app, viol>>
Disable ==
  /\ item.exists /\ item.enabled /\ item' = [item EXCEPT !.enabled = FALSE]
  /\ grants' = {} /\ req' = EndWhere({"notice"}, Any)
  /\ UNCHANGED <<live, conn, app, viol>>
Delete ==
  /\ item.exists /\ item' = [item EXCEPT !.exists = FALSE]
  /\ grants' = {} /\ req' = EndWhere({"notice", "ticket"}, Any)
  /\ UNCHANGED <<live, conn, app, viol>>
Create ==                       \* a new item under the same name
  /\ ~item.exists /\ item.gen < MAX_GEN
  /\ item' = [gen |-> item.gen + 1, exists |-> TRUE, enabled |-> TRUE, subject |-> "both", approval |-> "ask", hosts |-> {"A"}]
  /\ UNCHANGED <<grants, req, live, conn, app, viol>>
RevokeGrant(s) ==
  /\ s \in grants /\ grants' = grants \ {s}
  /\ UNCHANGED <<item, req, live, conn, app, viol>>

\* ---- the world ----
RemoveSession(s) ==             \* sessionRemoved
  /\ s \in live /\ s # "main"
  /\ live' = live \ {s} /\ conn' = conn \ {s} /\ grants' = grants \ {s}
  /\ req' = EndWhere({"ticket", "notice", "fetch"}, LAMBDA q : q.s = s)
  /\ UNCHANGED <<item, app, viol>>

DaemonDrops(s) ==               \* the Host's link to the session's daemon closed (crash, restart, idle sleep)
  /\ s \in conn /\ conn' = conn \ {s}
  /\ req' = IF EndsOnLinkClose THEN EndWhere({"notice", "fetch"}, LAMBDA q : q.s = s) ELSE req
  /\ UNCHANGED <<item, grants, live, app, viol>>
DaemonReturns(s) ==
  /\ s \in live /\ s \notin conn /\ conn' = conn \cup {s}
  /\ UNCHANGED <<item, grants, req, live, app, viol>>

TurnStopped(r) ==               \* the user stopped the turn whose tool call waits
  LET q == req[r] IN
  /\ q.st \in {"ticket", "notice", "fetch"} /\ q.s \in conn /\ ~q.ab
  /\ IF q.st = "ticket" \/ CancelsOnStop THEN End(r) ELSE Set(r, [q EXCEPT !.ab = TRUE])
  /\ UNCHANGED <<item, grants, live, conn, app, viol>>

AppFlips == app' = ~app /\ UNCHANGED <<item, grants, req, live, conn, viol>>

Next ==
  \/ \E r \in Reqs, s \in Sessions, h \in Hosts, ext \in BOOLEAN, ui \in BOOLEAN, dl \in BOOLEAN : Begin(r, s, h, ext, ui, dl)
  \/ \E r \in Reqs, d \in {"once", "session", "always", "deny", "dismissed"} : Resolve(r, d)
  \/ \E r \in Reqs : TicketExpires(r) \/ Sweep(r) \/ NoticeFires(r) \/ NoticeCancelled(r) \/ Send(r) \/ ValueFails(r) \/ TurnStopped(r)
  \/ \E x \in {"main", "pickle", "both"} : SetSubject(x)
  \/ \E m \in {"ask", "notify", "direct"} : SetApproval(m)
  \/ \E H \in {{"A"}, {"B"}} : SetHosts(H)
  \/ EditTimes \/ Enable \/ Disable \/ Delete \/ Create
  \/ \E s \in Sessions : RevokeGrant(s) \/ RemoveSession(s) \/ DaemonDrops(s) \/ DaemonReturns(s)
  \/ AppFlips

Spec == Init /\ [][Next]_vars

\* ---- invariants ----
TypeOK ==
  /\ item.gen \in 1..MAX_GEN /\ item.approval \in {"ask", "notify", "direct"}
  /\ grants \subseteq Sessions /\ live \subseteq Sessions /\ conn \subseteq live
  /\ \A r \in Reqs : req[r].st \in {"new", "ticket", "notice", "fetch"}

\* WATCH names (each is "this never happens when a credential is sent"):
\*   offOrGone         the item is off, deleted, or another item took its name
\*   subject           the item's subject excludes the requester
\*   target            the item does not allow that host any more
\*   silent            the settings now ask for more (a countdown, an answer) than the request went through
\*   external          a Picky turn that began from outside text was not asked
\*   externalEscalated ... or its answer widened a setting
\*   sessionGone       the session was removed
\*   nobodyWaiting     the daemon that asked is gone
\*   stoppedButSent    the user stopped the turn that asked
\*   spurious          (not a send) a request was refused although no setting stood against it
NoViolation == ~viol

\* A remembered allowance never outlives the item being on, nor its session.
GrantsClean == (grants # {} => item.exists /\ item.enabled) /\ grants \subseteq live
\* A waiting countdown always has its session and that session's daemon behind it.
NoticeHasOwner == \A r \in Reqs : req[r].st = "notice" => req[r].s \in live /\ req[r].s \in conn
\* A waiting approval always has its session; it may outlive the daemon's link (nothing comes of it without a new answer).
TicketHasSession == \A r \in Reqs : req[r].st = "ticket" => req[r].s \in live
\* A waiting approval always points at an item that still exists.
TicketHasItem == \A r \in Reqs : req[r].st = "ticket" => item.exists /\ item.gen = req[r].gen
=============================================================================
