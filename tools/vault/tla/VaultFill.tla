------------------------------ MODULE VaultFill ------------------------------
(***************************************************************************)
(* Picky Vault round 2: one login item, the uses that type it into a tab   *)
(* (browser) or register its one-time code from the tab's QR (otpEnroll),  *)
(* the user's edits, and the world around them.                            *)
(* Source: agentd/src/host/vault-service.ts and vault-policy.ts            *)
(* (docs/vault-implementation.md 10.4, 10.5). VaultUse.tla covers the      *)
(* HTTP route and what the two share one secret at a time; this model has  *)
(* what round 2 adds: a use that types a set of secrets, grants per        *)
(* secret, a tab that can move, and several awaits inside one use.         *)
(*                                                                         *)
(*   new -> reading -> ticket | notice | fill1 | (refused)     begin()     *)
(*   ticket -> resolving -> fill1 | elook | (denied, refused)  resolve()   *)
(*   notice -> fill1 | (cancelled, refused)                    fireNotice  *)
(*   fill1 -> fill2 | done    the password arrived, the tab was read,      *)
(*                            the user name and password were typed        *)
(*   fill2 -> done            the code arrived, the tab was read again,    *)
(*                            the code was typed                           *)
(*   elook -> enrolling -> done   the tab was read and photographed,       *)
(*                                the app read the QR and kept the key     *)
(*                                                                         *)
(* Every state but ticket and notice is an await in the service. A value   *)
(* arriving and the tab being read right after it are one state: every     *)
(* check comes after the tab was read, so nothing is lost by merging them. *)
(* The tab moving between that read and the typing is not modeled (a       *)
(* known limit, 10.2).                                                     *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  MODE,     \* "r2": 607aa2a0e, where an enrollment the app answered is attached whatever happened meanwhile. "fixed": the code now.
  WATCH,    \* the one violation this run records
  MAX_REQ

Sessions == {"main", "p1"}
Sites == {"A", "B"}
Secrets == {"pw", "otp"}
Reqs == 1..MAX_REQ
Kind(s) == IF s = "main" THEN "main" ELSE "pickle"

VARIABLES
  item,    \* [exists, enabled, subject, approval, otp, site]; otp is "none" or the code's own approval setting
  tab,     \* the site the one tab is on
  grants,  \* <<session, secret>> pairs the user allowed for as long as the session lives
  req, live, conn, app, viol
vars == <<item, tab, grants, req, live, conn, app, viol>>

\* route: "fill" | "enroll". pw, otp: the fill types the password / the code (neither: the user name only).
\* basis: "free" (direct or a grant) | "notified" | "asked". d: the answer being applied. ab: the turn was stopped.
NewReq == [st |-> "new", s |-> "main", route |-> "fill", pw |-> FALSE, otp |-> FALSE, ext |-> FALSE, ui |-> TRUE,
           basis |-> "free", d |-> "once", ab |-> FALSE]

Init ==
  /\ item = [exists |-> TRUE, enabled |-> TRUE, subject |-> "both", approval |-> "ask", otp |-> "ask", site |-> "A"]
  /\ tab = "A" /\ grants = {} /\ req = [r \in Reqs |-> NewReq]
  /\ live = Sessions /\ conn = Sessions /\ app = TRUE /\ viol = FALSE

\* ---- vault-policy.ts ----
SecretsOf(q) == (IF q.pw THEN {"pw"} ELSE {}) \cup (IF q.otp THEN {"otp"} ELSE {})
SubjOK(s) == item.subject = "both" \/ item.subject = Kind(s)
Usable(s) == item.exists /\ item.enabled /\ SubjOK(s)
\* lookAtVaultUse: the item still fits the use.
Fits(q) == Usable(q.s) /\ (IF q.route = "enroll" THEN item.otp = "none" ELSE (q.otp => item.otp # "none"))
OnSite == tab = item.site                                   \* checkVaultLoginPage, on the address just read
Setting(x) == IF x = "pw" THEN item.approval ELSE item.otp
\* applicationForSecret, as a rank: 0 at once, 1 after a countdown, 2 after an answer.
SecretRank(q, x) == IF q.ext \/ Setting(x) = "none" THEN 2 ELSE IF Setting(x) = "direct" THEN 0 ELSE IF Setting(x) = "notify" THEN 1
                    ELSE IF <<q.s, x>> \in grants THEN 0 ELSE 2
Max(S) == IF 2 \in S THEN 2 ELSE IF 1 \in S THEN 1 ELSE 0
\* decideVaultSecretsApplication: the strictest of the secrets'; a user name alone goes at once, except in a turn from outside.
NowRank(q) == IF SecretsOf(q) = {} THEN (IF q.ext THEN 2 ELSE 0) ELSE Max({SecretRank(q, x) : x \in SecretsOf(q)})
DoneRank(q) == IF q.basis = "asked" THEN 2 ELSE IF q.basis = "notified" THEN 1 ELSE 0
RankHolds(q) == NowRank(q) <= DoneRank(q)
ScopesFor(q) == IF q.route = "enroll" \/ q.ext THEN {"once"} ELSE IF q.s = "main" THEN {"once", "always"} ELSE {"once", "session", "always"}

Set(r, q) == req' = [req EXCEPT ![r] = q]
End(r) == req' = [req EXCEPT ![r] = NewReq]
EndWhere(states, cond(_)) == [r \in Reqs |-> IF req[r].st \in states /\ cond(req[r]) THEN NewReq ELSE req[r]]
Note(bad) == viol' = (viol \/ WATCH \in bad \/ (WATCH = "any" /\ bad # {}))   \* "any": every violation at once, for a mode that should have none
Awaits == {"reading", "resolving", "fill1", "fill2", "elook", "enrolling"}

\* ---- begin() ----
Begin(r, s, route, pw, otp, ext, ui) ==
  /\ req[r].st = "new" /\ s \in live /\ s \in conn /\ (ext => s = "main") /\ (route = "enroll" => ~pw /\ ~otp)
  /\ LET q == [NewReq EXCEPT !.s = s, !.route = route, !.pw = pw, !.otp = otp, !.ext = ext, !.ui = ui]
     IN IF Fits(q) THEN Set(r, [q EXCEPT !.st = "reading"]) ELSE UNCHANGED req
  /\ UNCHANGED <<item, tab, grants, live, conn, app, viol>>

ReadDone(r) ==      \* the tab's address came back: the item is read again, then dispatch()
  LET q == req[r] IN
  /\ q.st = "reading"
  /\ IF ~(Fits(q) /\ OnSite) THEN End(r)
     ELSE IF q.route = "enroll" THEN (IF q.ui THEN Set(r, [q EXCEPT !.st = "ticket"]) ELSE End(r))
     ELSE IF NowRank(q) = 0 THEN Set(r, [q EXCEPT !.st = "fill1", !.basis = "free"])
     ELSE IF NowRank(q) = 1 THEN (IF q.ui /\ app THEN Set(r, [q EXCEPT !.st = "notice", !.basis = "notified"]) ELSE End(r))
     ELSE (IF q.ui THEN Set(r, [q EXCEPT !.st = "ticket"]) ELSE End(r))
  /\ UNCHANGED <<item, tab, grants, live, conn, app, viol>>

\* ---- resolve() ----
Resolve(r, d) ==
  LET q == req[r] IN
  /\ q.st = "ticket" /\ q.s \in conn
  /\ IF d \in {"deny", "dismissed"} \/ d \notin ScopesFor(q) THEN End(r) ELSE Set(r, [q EXCEPT !.st = "resolving", !.d = d])
  /\ UNCHANGED <<item, tab, grants, live, conn, app, viol>>

ResolveDone(r) ==   \* the tab was read once more; then the grant or the setting, then execute()
  LET q == req[r]
      S == SecretsOf(q)
  IN /\ q.st = "resolving"
     /\ IF ~(Fits(q) /\ OnSite) THEN End(r) /\ UNCHANGED <<item, grants, viol>>
        ELSE /\ Set(r, [q EXCEPT !.st = IF q.route = "enroll" THEN "elook" ELSE "fill1", !.basis = "asked"])
             /\ item' = IF q.d = "always" THEN [item EXCEPT !.approval = IF "pw" \in S THEN "direct" ELSE @, !.otp = IF "otp" \in S THEN "direct" ELSE @] ELSE item
             /\ grants' = IF q.d = "session" THEN grants \cup {<<q.s, x>> : x \in S}
                          ELSE IF q.d = "always" THEN {g \in grants : g[2] \notin S} ELSE grants
             /\ Note(IF q.ext /\ q.d # "once" THEN {"externalEscalated"} ELSE {})
     /\ UNCHANGED <<tab, live, conn, app>>

\* ---- notices ----
NoticeFires(r) ==
  LET q == req[r] IN
  /\ q.st = "notice"
  /\ IF Fits(q) /\ NowRank(q) <= 1 /\ app THEN Set(r, [q EXCEPT !.st = "fill1"]) ELSE End(r)
  /\ UNCHANGED <<item, tab, grants, live, conn, app, viol>>
NoticeCancelled(r) ==
  /\ req[r].st = "notice" /\ app /\ End(r)
  /\ UNCHANGED <<item, tab, grants, live, conn, app, viol>>

\* ---- executeBrowser() ----
\* What must not be true when a secret (or the user name) is typed.
TypedBad(q, typesOtp) ==
  (IF ~(item.exists /\ item.enabled) THEN {"offOrGone"} ELSE {})
  \cup (IF item.exists /\ ~SubjOK(q.s) THEN {"subject"} ELSE {})
  \cup (IF item.exists /\ ~OnSite THEN {"wrongSite"} ELSE {})
  \cup (IF item.exists /\ ~RankHolds(q) THEN {"silent"} ELSE {})
  \cup (IF q.ext /\ q.basis # "asked" THEN {"external"} ELSE {})
  \cup (IF typesOtp /\ item.otp = "none" THEN {"otpGone"} ELSE {})
  \cup (IF q.s \notin live THEN {"sessionGone"} ELSE {})
  \cup (IF q.s \in live /\ q.s \notin conn THEN {"nobodyWaiting"} ELSE {})
  \cup (IF q.ab THEN {"stoppedButTyped"} ELSE {})
Spurious(q) == IF Fits(q) /\ OnSite /\ RankHolds(q) /\ q.s \in live /\ q.s \in conn /\ ~q.ab THEN {"spurious"} ELSE {}

Fill1Done(r) ==     \* lookBeforeFilling, then the user name and the password go in
  LET q == req[r]
      ok == Fits(q) /\ OnSite /\ RankHolds(q)
  IN /\ q.st = "fill1" /\ (q.pw => app)
     /\ IF ok THEN (IF q.otp THEN Set(r, [q EXCEPT !.st = "fill2"]) ELSE End(r)) /\ Note(TypedBad(q, FALSE))
        ELSE End(r) /\ Note(Spurious(q))
     /\ UNCHANGED <<item, tab, grants, live, conn, app>>

Fill2Done(r) ==     \* nextOtpCode, lookBeforeFilling again, then the code goes in
  LET q == req[r]
      ok == Fits(q) /\ OnSite /\ RankHolds(q)
  IN /\ q.st = "fill2" /\ app
     /\ End(r)
     /\ IF ok THEN Note(TypedBad(q, TRUE)) ELSE Note(Spurious(q))
     /\ UNCHANGED <<item, tab, grants, live, conn, app>>

\* ---- executeEnroll() ----
ELookDone(r) ==     \* lookBeforeFilling, then the picture
  LET q == req[r] IN
  /\ q.st = "elook"
  /\ IF Fits(q) /\ OnSite THEN Set(r, [q EXCEPT !.st = "enrolling"]) ELSE End(r)
  /\ UNCHANGED <<item, tab, grants, live, conn, app, viol>>

EnrollDone(r) ==    \* the app read the QR and kept the key: the item takes the code's settings
  LET q == req[r]
      attach == item.exists /\ item.otp = "none" /\ (MODE = "r2" \/ Usable(q.s))
      bad == (IF q.ab THEN {"enrolledAfterStop"} ELSE {})
             \cup (IF q.s \notin live THEN {"enrolledForRemovedSession"} ELSE {})
             \cup (IF q.s \in live /\ q.s \notin conn THEN {"enrolledNobodyWaiting"} ELSE {})
             \cup (IF ~Usable(q.s) THEN {"enrolledUnusable"} ELSE {})
  IN /\ q.st = "enrolling" /\ app
     /\ End(r)
     /\ IF attach THEN item' = [item EXCEPT !.otp = "ask"] /\ Note(bad) ELSE UNCHANGED <<item, viol>>
     /\ UNCHANGED <<tab, grants, live, conn, app>>

ValueFails(r) ==    \* the app is not there to give the value, the code, or to read the QR
  /\ ~app /\ (req[r].st \in {"fill2", "enrolling"} \/ (req[r].st = "fill1" /\ req[r].pw)) /\ End(r)
  /\ UNCHANGED <<item, tab, grants, live, conn, app, viol>>

\* ---- the user, in the Hub: vaultItemChangeEffects ----
Any(q) == TRUE
Edit(newItem, dropped, endNotices(_)) ==
  /\ item.exists /\ newItem # item /\ item' = newItem
  /\ grants' = {g \in grants : g[2] \notin dropped}
  /\ req' = EndWhere({"notice"}, endNotices)
  /\ UNCHANGED <<tab, live, conn, app, viol>>
None(q) == FALSE
SetSubject(x) == Edit([item EXCEPT !.subject = x], Secrets, None)
SetSite(x) == Edit([item EXCEPT !.site = x], Secrets, None)
SetApproval(m) == Edit([item EXCEPT !.approval = m], {"pw"}, None)
TypesOtp(q) == q.otp
SetOtp(m) ==                    \* register by hand, change the code's setting, or remove it (its waiting notices end)
  \/ m = "none" /\ Edit([item EXCEPT !.otp = m], {"otp"}, TypesOtp)
  \/ m # "none" /\ Edit([item EXCEPT !.otp = m], {"otp"}, None)
Enable == item.exists /\ ~item.enabled /\ item' = [item EXCEPT !.enabled = TRUE] /\ UNCHANGED <<tab, grants, req, live, conn, app, viol>>
Disable == item.enabled /\ Edit([item EXCEPT !.enabled = FALSE], Secrets, Any)
Delete ==
  /\ item.exists /\ item' = [item EXCEPT !.exists = FALSE]
  /\ grants' = {} /\ req' = EndWhere({"notice", "ticket"}, Any)
  /\ UNCHANGED <<tab, live, conn, app, viol>>
RevokeGrant(g) == g \in grants /\ grants' = grants \ {g} /\ UNCHANGED <<item, tab, req, live, conn, app, viol>>

\* ---- the world ----
TabMoves == tab' = (IF tab = "A" THEN "B" ELSE "A") /\ UNCHANGED <<item, grants, req, live, conn, app, viol>>

\* A stop reaches an await as a mark the service reads at its next look. Every look ends the use, except the one after the
\* app answered an enrollment in "r2".
StopsAt(q) == ~(MODE = "r2" /\ q.st = "enrolling")
Stopped(cond(_)) ==
  [r \in Reqs |-> IF ~cond(req[r]) \/ req[r].st = "new" THEN req[r]
                  ELSE IF StopsAt(req[r]) THEN NewReq ELSE [req[r] EXCEPT !.ab = TRUE]]

RemoveSession(s) ==
  /\ s \in live /\ s # "main"
  /\ live' = live \ {s} /\ conn' = conn \ {s} /\ grants' = {g \in grants : g[1] # s}
  /\ req' = Stopped(LAMBDA q : q.s = s)
  /\ UNCHANGED <<item, tab, app, viol>>
DaemonDrops(s) ==               \* linkClosed: tickets stay, everything else of the link ends
  /\ s \in conn /\ conn' = conn \ {s}
  /\ req' = Stopped(LAMBDA q : q.s = s /\ q.st # "ticket")
  /\ UNCHANGED <<item, tab, grants, live, app, viol>>
DaemonReturns(s) == s \in live /\ s \notin conn /\ conn' = conn \cup {s} /\ UNCHANGED <<item, tab, grants, req, live, app, viol>>
TurnStopped(r) ==               \* cancel(callId)
  /\ req[r].st # "new" /\ req[r].s \in conn /\ ~req[r].ab
  /\ req' = Stopped(LAMBDA q : q = req[r])
  /\ UNCHANGED <<item, tab, grants, live, conn, app, viol>>
AppFlips == app' = ~app /\ UNCHANGED <<item, tab, grants, req, live, conn, viol>>

Next ==
  \/ \E r \in Reqs, s \in Sessions, route \in {"fill", "enroll"}, pw \in BOOLEAN, otp \in BOOLEAN, ext \in BOOLEAN, ui \in BOOLEAN : Begin(r, s, route, pw, otp, ext, ui)
  \/ \E r \in Reqs, d \in {"once", "session", "always", "deny"} : Resolve(r, d)
  \/ \E r \in Reqs : ReadDone(r) \/ ResolveDone(r) \/ NoticeFires(r) \/ NoticeCancelled(r) \/ Fill1Done(r) \/ Fill2Done(r)
                     \/ ELookDone(r) \/ EnrollDone(r) \/ ValueFails(r) \/ TurnStopped(r)
  \/ \E x \in {"main", "pickle", "both"} : SetSubject(x)
  \/ \E x \in Sites : SetSite(x)
  \/ \E m \in {"ask", "notify", "direct"} : SetApproval(m)
  \/ \E m \in {"none", "ask", "notify", "direct"} : SetOtp(m)
  \/ Enable \/ Disable \/ Delete \/ TabMoves \/ AppFlips
  \/ \E g \in Sessions \X Secrets : RevokeGrant(g)
  \/ \E s \in Sessions : RemoveSession(s) \/ DaemonDrops(s) \/ DaemonReturns(s)

Spec == Init /\ [][Next]_vars

\* ---- invariants ----
TypeOK ==
  /\ item.approval \in {"ask", "notify", "direct"} /\ item.otp \in {"none", "ask", "notify", "direct"}
  /\ grants \subseteq Sessions \X Secrets /\ live \subseteq Sessions /\ conn \subseteq live
  /\ \A r \in Reqs : req[r].st \in {"new", "ticket", "notice"} \cup Awaits

\* WATCH names. When a value is typed into the tab, none of these is true:
\*   offOrGone, subject    the item is off or deleted; its subject excludes the requester
\*   wrongSite             the tab is not on the login's site
\*   silent                the settings of the secrets the use types now ask for more than it went through
\*   external              a Picky turn that began from outside text was not asked
\*   otpGone               (the code) the login has no one-time code any more
\*   sessionGone, nobodyWaiting, stoppedButTyped    the session was removed, its daemon is gone, the turn was stopped
\* And: externalEscalated (an outside turn's answer widened a setting), spurious (a use was refused although nothing stood
\* against it), enrolledAfterStop / enrolledForRemovedSession / enrolledNobodyWaiting / enrolledUnusable (a one-time code was
\* attached to the login for a use that had been stopped, whose session or daemon was gone, or that may not use the item).
NoViolation == ~viol

\* A remembered allowance never outlives the item being on, its session, or (for the code) the code itself.
GrantsClean ==
  /\ (grants # {} => item.exists /\ item.enabled)
  /\ \A g \in grants : g[1] \in live /\ (g[2] = "otp" => item.otp # "none")
\* Everything that waits, but an approval, has its session and that session's daemon behind it, and was not stopped.
WaitingHasOwner == \A r \in Reqs : req[r].st \in (Awaits \cup {"notice"}) /\ ~(MODE = "r2" /\ req[r].st = "enrolling")
                                     => req[r].s \in live /\ req[r].s \in conn /\ ~req[r].ab
TicketHasSession == \A r \in Reqs : req[r].st = "ticket" => req[r].s \in live /\ item.exists
=============================================================================
