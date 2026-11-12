---------------------------- MODULE PrAutoPolicy ----------------------------
(***************************************************************************)
(* GitHub PR 자동 관리 정책 (agentd/src/host/github/pr-activity-policy.ts)  *)
(* 한 PR의 기록 r 과 GitHub 의 실제 상태를 추상화한다.                       *)
(*                                                                         *)
(* 읽기(observe), 넘기기(decideAutoHandOff + afterAutoHandOff),            *)
(* 정리(afterPickleSettled), 사용자 동작(켜기/끄기/GitHub에서 열기/맡기기)  *)
(* 을 각각 원자적 한 스텝으로 둔다. await 사이 경쟁은 PrAutoRaces 가 본다.  *)
(*                                                                         *)
(* 시간은 2분 묶음 창 하나만 남긴다: fresh = 아직 창이 안 끝남.             *)
(* 지켜보기 스위치는 항상 켜짐, PR 은 항상 열림으로 둔다.                    *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS MODE, MAX_EV, MAX_HEAD, MAX_RERUN, STUCK, LIMIT, MAX_ENABLE
\* MODE = "old"      : 2026-11-12 이전 코드
\*        "standing" : 켤 때 서 있는 것을 넘기는 것만 고친 중간 단계 (나머지 규칙이 왜 필요한지 보여 준다)
\*        "fixed"    : 지금 코드. 켤 때 서 있는 것을 넘김, 지난 CI 주장 정리, 깨어났을 때 본 CI 기억, 창 재시작 기준
Fixed == MODE = "fixed"

VARIABLES
  log,        \* GitHub: 다른 사람의 이벤트 순서 ("rev" 리뷰·코멘트, "apr" 승인)
  head,       \* GitHub: head 커밋 번호
  ci,         \* GitHub: head 의 CI ("run" | "pass" | "fail")
  reruns,     \* GitHub: 같은 head 재실행 횟수 (상한용)
  approved,   \* GitHub: 사람의 승인이 서 있는가
  r,          \* Host: FollowedPrRecord
  obs,        \* Host: 마지막으로 읽은 상태 (statuses 캐시)
  unseenEv,   \* 기록: 마지막으로 Pickle 이 깨어난 뒤에 생긴 이벤트 종류
  told,       \* 기록: Pickle 이 마지막으로 깨어났을 때 Host 가 알던 <<head, ci>> (그 사이 Host 가 못 본 재실행은 알 수 없다)
  badMsg,     \* 기록: 넘긴 메시지의 CI 주장이 서로 모순이거나 마지막 읽기와 어긋났는가
  noWindow,   \* 기록: 보낼 것이 없던 상태에서 리뷰가 왔는데 묶음 창이 새로 열리지 않았는가
  enables     \* 켠 횟수 (상한용)

vars == <<log, head, ci, reruns, approved, r, obs, unseenEv, told, badMsg, noWindow, enables>>

Zero == [rev |-> 0, apr |-> 0, cif |-> 0, cip |-> 0]
Sub(a, b) == [k \in DOMAIN a |-> a[k] - b[k]]
Add(a, b) == [k \in DOMAIN a |-> a[k] + b[k]]
Total(a) == a.rev + a.apr + a.cif + a.cip

Stuck(x) == x.att >= STUCK
\* unsentCounts
Unsent(x) == LET d == Sub(x.c, x.s) IN IF Stuck(x) THEN [d EXCEPT !.cif = 0] ELSE d
\* isFullySent: old 는 멈춘 CI 실패도 "아직 안 보냄"으로 본다
FullySent(x) == IF Fixed THEN Total(Unsent(x)) = 0 ELSE x.c = x.s
NoAct(x) == [x EXCEPT !.act = FALSE, !.c = Zero, !.s = Zero, !.fresh = FALSE, !.handling = FALSE, !.att = 0]
\* autoManaging (PR 은 항상 열림, 지켜보기는 항상 켜짐)
AutoRunning(x) == x.auto /\ ~x.paused

\* 새 활동을 더한다. 보낼 것이 없던 상태였으면 묶음 창이 새로 열린다.
Bump(x, key, k) ==
  LET started == ~x.act \/ FullySent(x)
  IN [x EXCEPT !.act = TRUE, !.c[key] = @ + k, !.fresh = IF started THEN TRUE ELSE @]
\* 켤 때 이미 서 있던 사실: 창을 기다리지 않는다
BumpNow(x, key) ==
  LET started == ~x.act \/ FullySent(x)
  IN [x EXCEPT !.act = TRUE, !.c[key] = @ + 1, !.fresh = IF started THEN FALSE ELSE @]

DropIfEmpty(x) == IF x.act /\ ~x.handling /\ Total(Sub(x.c, x.s)) = 0 THEN NoAct(x) ELSE x

\* raiseCiFailure
RaiseFail(x, h) ==
  IF x.handedHead = h THEN x
  ELSE LET attempts == x.sameFail + 1
           \* fixed: 실패는 이 head 의 통과를 끝낸다. 통과 기억을 지워서 다시 통과하면 알린다.
           x0 == IF Fixed THEN [x EXCEPT !.passedHead = IF @ = h THEN 0 ELSE @] ELSE x
           y  == Bump(x0, "cif", 1)
       IN [y EXCEPT !.handedHead = h, !.sameFail = attempts, !.att = IF attempts > 1 THEN attempts ELSE 0]

\* restartCiCount
Restart(x) ==
  IF Fixed
    THEN IF x.sameFail = 0 /\ x.att = 0 /\ x.c.cif = x.s.cif THEN x
         \* fixed: 통과하면 아직 안 보낸 실패는 모두 끝난 일이다
         ELSE DropIfEmpty([x EXCEPT !.sameFail = 0, !.att = 0, !.c.cif = x.s.cif])
    ELSE IF x.sameFail = 0 /\ x.att = 0 THEN x
         ELSE LET x1 == [x EXCEPT !.sameFail = 0]
              IN IF ~x.act \/ x.att = 0 THEN x1
                 ELSE DropIfEmpty([x1 EXCEPT !.att = 0, !.c.cif = IF x.att >= STUCK THEN x.s.cif ELSE @])

\* raiseCiPass
RaisePass(x, h) ==
  IF x.passedHead = h THEN x
  ELSE LET \* fixed: 통과를 봤으면 이 head 의 실패 기억을 지워서, 같은 head 가 다시 실패하면 알린다
           x0 == IF Fixed THEN [x EXCEPT !.handedHead = IF @ = h THEN 0 ELSE @] ELSE x
       IN IF ~AutoRunning(x0) THEN [x0 EXCEPT !.passedHead = h]
          ELSE [Bump(x0, "cip", 1) EXCEPT !.passedHead = h]

CountOf(kind, from, to) == Cardinality({i \in (from + 1)..to : log[i] = kind})

\* observe
Observe(x, n, h, cistate) ==
  LET revs == CountOf("rev", x.cursor, n)
      aprs == CountOf("apr", x.cursor, n)
      x1 == [x EXCEPT !.cursor = IF n > @ THEN n ELSE @]
      x2 == IF revs > 0 THEN Bump(x1, "rev", revs) ELSE x1
      x3 == IF aprs > 0 /\ AutoRunning(x2) THEN Bump(x2, "apr", aprs) ELSE x2
      \* fixed: 아직 안 보낸 "통과"는 head 의 CI 가 더는 전부 통과가 아니면 (새 커밋, 재실행, 실패) 지난 얘기다.
      \* 통과 기억도 지워서, 다시 통과하면 알린다.
      x3b == IF Fixed /\ cistate # "pass" /\ x3.c.cip > x3.s.cip
               THEN DropIfEmpty([x3 EXCEPT !.c.cip = x3.s.cip, !.passedHead = IF @ = h THEN 0 ELSE @])
               ELSE x3
      x4 == IF cistate = "fail" THEN RaiseFail(x3b, h) ELSE x3b
  IN IF cistate = "pass" THEN RaisePass(Restart(x4), h) ELSE x4

\* fixed: 넘기면 Pickle 이 깨어나 PR 을 직접 읽는다. 그때 Host 가 알던 CI 가 Pickle 이 본 것이므로,
\* head 별 "통과 알림"·"실패 알림" 기억을 거기에 맞춘다. 실행 중에 깨어났으면 끝난 결과는 다시 소식이다.
Seen(x) ==
  IF ~Fixed THEN x
  ELSE IF ~obs.valid THEN [x EXCEPT !.passedHead = 0, !.handedHead = 0]
  ELSE [x EXCEPT !.passedHead = IF obs.ci # "pass" /\ @ = obs.head THEN 0 ELSE @,
                 !.handedHead = IF obs.ci # "fail" /\ @ = obs.head THEN 0 ELSE @]

\* fixed: 자동 관리를 켜는 순간, 마지막으로 읽은 상태에 서 있는 것을 한 번 올린다.
\* CI 가 아직 도는 중이거나 읽은 것이 없으면 head 별 기억을 지워서, 끝난 결과가 소식이 되게 한다.
Standing(x) ==
  IF ~obs.valid THEN Seen(x)
  ELSE LET a == IF obs.approved /\ Unsent(x).apr = 0 THEN BumpNow(x, "apr") ELSE x
       IN CASE obs.ci = "pass" ->
                 IF Unsent(a).cip = 0
                   THEN [BumpNow(a, "cip") EXCEPT !.passedHead = obs.head, !.handedHead = IF @ = obs.head THEN 0 ELSE @]
                   ELSE a
            [] obs.ci = "fail" ->
                 \* 5번 멈춤은 그대로 지킨다
                 IF a.c.cif = a.s.cif /\ a.sameFail < STUCK
                   THEN [BumpNow(a, "cif") EXCEPT !.handedHead = obs.head, !.passedHead = IF @ = obs.head THEN 0 ELSE @]
                   ELSE a
            [] OTHER -> Seen(a)

\* 메시지의 CI 주장이 서로 모순이거나, Host 가 마지막으로 읽은 CI 와 어긋난다
Bad(counts) ==
  \/ counts.cif > 0 /\ counts.cip > 0
  \/ counts.cif > 0 /\ obs.valid /\ obs.ci = "pass"
  \/ counts.cip > 0 /\ obs.valid /\ obs.ci # "pass"

Init ==
  /\ log = <<>> /\ head = 1 /\ ci = "run" /\ reruns = 0 /\ approved = FALSE
  /\ r = [auto |-> FALSE, paused |-> FALSE, cursor |-> 0, handedHead |-> 0, passedHead |-> 0, sameFail |-> 0,
          act |-> FALSE, c |-> Zero, s |-> Zero, fresh |-> FALSE, handling |-> FALSE, att |-> 0, handoffs |-> 0]
  /\ obs = [valid |-> FALSE, head |-> 0, ci |-> "run", approved |-> FALSE]
  /\ unseenEv = {} /\ told = <<0, "run">> /\ badMsg = FALSE /\ noWindow = FALSE /\ enables = 0

\* ---- GitHub ----
Review ==
  /\ Len(log) < MAX_EV /\ log' = Append(log, "rev") /\ unseenEv' = unseenEv \cup {"rev"}
  /\ UNCHANGED <<head, ci, reruns, approved, r, obs, told, badMsg, noWindow>>
Approve ==
  /\ Len(log) < MAX_EV /\ log' = Append(log, "apr") /\ approved' = TRUE /\ unseenEv' = unseenEv \cup {"apr"}
  /\ UNCHANGED <<head, ci, reruns, r, obs, told, badMsg, noWindow>>
Push ==
  /\ head < MAX_HEAD /\ head' = head + 1 /\ ci' = "run"
  /\ UNCHANGED <<log, reruns, approved, r, obs, unseenEv, told, badMsg, noWindow>>
CiPass == ci = "run" /\ ci' = "pass" /\ UNCHANGED <<log, head, reruns, approved, r, obs, unseenEv, told, badMsg, noWindow>>
CiFail == ci = "run" /\ ci' = "fail" /\ UNCHANGED <<log, head, reruns, approved, r, obs, unseenEv, told, badMsg, noWindow>>
\* 재실행, 또는 통과 뒤에 늦게 시작하는 워크플로 (리뷰에 걸린 Action 등)
Rerun ==
  /\ ci \in {"pass", "fail"} /\ reruns < MAX_RERUN /\ ci' = "run" /\ reruns' = reruns + 1
  /\ UNCHANGED <<log, head, approved, r, obs, unseenEv, told, badMsg, noWindow>>

\* ---- Host ----
Read ==
  LET next == Observe(r, Len(log), head, ci)
      revs == CountOf("rev", r.cursor, Len(log))
  IN /\ r' = next
     /\ obs' = [valid |-> TRUE, head |-> head, ci |-> ci, approved |-> approved]
     /\ noWindow' = (noWindow \/ (revs > 0 /\ (~r.act \/ Total(Unsent(r)) = 0) /\ ~next.fresh))
     /\ UNCHANGED <<log, head, ci, reruns, approved, unseenEv, told, badMsg>>

Tick == r.act /\ r.fresh /\ r' = [r EXCEPT !.fresh = FALSE]
        /\ UNCHANGED <<log, head, ci, reruns, approved, obs, unseenEv, told, badMsg, noWindow>>

SendDue(x) == AutoRunning(x) /\ x.act /\ Total(Unsent(x)) > 0 /\ ~x.fresh

AutoHandOff ==
  /\ SendDue(r)
  /\ IF r.handoffs >= LIMIT
       THEN r' = [r EXCEPT !.paused = TRUE] /\ UNCHANGED <<unseenEv, told, badMsg>>
       ELSE /\ r' = Seen([r EXCEPT !.s = Add(r.s, Unsent(r)), !.handling = TRUE, !.handoffs = @ + 1])
            /\ unseenEv' = {} /\ told' = <<obs.head, obs.ci>>
            /\ badMsg' = (badMsg \/ Bad(Unsent(r)))
  /\ UNCHANGED <<log, head, ci, reruns, approved, obs, noWindow>>

\* afterPickleSettled
Settle ==
  /\ r.act /\ r.handling
  /\ LET rem == Sub(r.c, r.s)
     IN r' = IF Total(rem) = 0 THEN NoAct(r) ELSE [r EXCEPT !.c = rem, !.s = Zero, !.handling = FALSE]
  /\ UNCHANGED <<log, head, ci, reruns, approved, obs, unseenEv, told, badMsg, noWindow>>

\* ---- 사용자 ----
Enable ==
  /\ ~AutoRunning(r) /\ enables < MAX_ENABLE /\ enables' = enables + 1
  /\ LET on == [r EXCEPT !.auto = TRUE, !.paused = FALSE, !.handoffs = 0]
     IN r' = IF MODE # "old" THEN Standing(on) ELSE on
  /\ UNCHANGED <<log, head, ci, reruns, approved, obs, unseenEv, told, badMsg, noWindow>>
Disable ==
  /\ r.auto /\ r' = [r EXCEPT !.auto = FALSE]
  /\ UNCHANGED <<log, head, ci, reruns, approved, obs, unseenEv, told, badMsg, noWindow>>
\* afterOpenedOnGitHub. 자동 관리가 안 돌 때는 사용자가 직접 본 것이다.
Dismiss ==
  /\ r.act
  /\ IF AutoRunning(r) /\ Total(Unsent(r)) > 0
       THEN UNCHANGED <<r, unseenEv>>
       ELSE r' = NoAct(r) /\ unseenEv' = IF AutoRunning(r) THEN unseenEv ELSE unseenEv \ {"rev"}
  /\ UNCHANGED <<log, head, ci, reruns, approved, obs, told, badMsg, noWindow>>
\* "Pickle에게 맡기기": 온 것 전부
UserHandOff ==
  /\ r.act /\ Total(r.c) > 0
  /\ r' = Seen(NoAct(r)) /\ unseenEv' = {} /\ told' = <<obs.head, obs.ci>>
  /\ badMsg' = (badMsg \/ (r.s = Zero /\ Bad(r.c)))
  /\ UNCHANGED <<log, head, ci, reruns, approved, obs, noWindow>>

Next == \/ Enable
        \/ /\ UNCHANGED enables
           /\ (Review \/ Approve \/ Push \/ CiPass \/ CiFail \/ Rerun \/ Read \/ Tick \/ AutoHandOff \/ Settle
               \/ Disable \/ Dismiss \/ UserHandOff)
Spec == Init /\ [][Next]_vars

\* ---- 불변식 ----
TypeOK ==
  /\ head \in 1..MAX_HEAD /\ ci \in {"run", "pass", "fail"}
  /\ r.cursor \in 0..MAX_EV
  /\ \A k \in DOMAIN r.c : r.s[k] <= r.c[k]

\* Host 가 최신 상태를 읽었고, 창도 끝났고, 보낼 것도 없다
Quiet ==
  /\ obs.valid /\ r.cursor = Len(log) /\ obs.head = head /\ obs.ci = ci /\ obs.approved = approved
  /\ ~(r.act /\ r.fresh) /\ ~SendDue(r)

CiKnown == ci = "run" \/ told = <<head, ci>> \/ (ci = "fail" /\ r.sameFail >= STUCK)

\* 자동 관리가 도는데 더 일어날 일이 없으면, Pickle 은 사람의 이벤트와 끝난 CI 결과를 모두 본 상태다
InvNoStall == (AutoRunning(r) /\ Quiet) => (unseenEv = {} /\ CiKnown)
\* 그중 사람의 이벤트만
InvNoStallEvents == (AutoRunning(r) /\ Quiet) => unseenEv = {}
\* 넘긴 메시지는 "CI 실패"와 "CI 통과"를 함께 말하지 않고, 마지막으로 읽은 CI 와 어긋나지 않는다
InvNoBadMsg == ~badMsg
\* 보낼 것이 없던 상태에서 온 리뷰는 2분 묶음 창을 새로 연다
InvBatchWindow == ~noWindow
=============================================================================
