---------------------------- MODULE PrAutoRaces ----------------------------
(***************************************************************************)
(* follow-service.ts 의 await 사이 경쟁.                                    *)
(*                                                                         *)
(* 기록 저장은 전부 "행 전체 교체"(saveFollowed)다. 그래서 await 전에 읽은   *)
(* 기록으로 await 뒤에 저장하면, 그 사이의 변경이 통째로 되돌아간다.          *)
(*                                                                         *)
(*  - 읽기:        readGroup 이 GitHub 응답을 기다림 -> applyStatus         *)
(*                 (store.getFollowed(read) ?? read)                       *)
(*  - 자동 넘기기: handOffPass 가 listFollowed() 를 한 번 읽고, 앞 PR 의     *)
(*                 전달을 기다린 뒤 그 목록의 기록으로 판단 -> deliver 를    *)
(*                 기다림 -> afterAutoHandOff(getFollowed(record) ?? record)*)
(*  - 직접 맡기기: handOff() 가 deliver 를 기다린 뒤                         *)
(*                 afterUserLooked(기다리기 전 기록) 저장                   *)
(*  - 정리:        settlePass 가 목록의 기록으로 readRun 을 기다린 뒤        *)
(*                 afterPickleSettled(목록의 기록) 저장                     *)
(*                                                                         *)
(* 켜기/끄기, 연결 끊기는 동기 명령이라 한 스텝이다.                         *)
(* 활동은 사람 이벤트 개수 하나로 줄인다 (c = 온 것, s = 넘긴 것).           *)
(* Pickle 은 전달이 끝난 뒤에 gh 로 PR 을 읽으므로, 전달이 끝난 시점까지     *)
(* GitHub 에 있던 이벤트는 모두 본다.                                       *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS MODE, MAX_EV, MAX_TOGGLE
Fixed == MODE = "fixed"

VARIABLES
  n,           \* GitHub: 사람 이벤트 수
  r,           \* 저장된 기록
  linked,      \* github_followed_pr 에 행이 있는가
  toggles,
  rd, rrec, rn,        \* 읽기
  hp, hrec, hcount,    \* 자동 넘기기
  up, urec,            \* 직접 맡기기
  sp, srec,            \* 정리
  saw,                 \* 기록: Pickle 이 마지막으로 깨어났을 때 본 이벤트 수
  resurrected,         \* 기록: 연결을 끊은 PR 의 행이 되살아났는가
  lostToggle,          \* 기록: 사용자가 바꾼 자동 관리 스위치가 되돌아갔는가
  sentAfterOff,        \* 기록: 끄거나 연결을 끊은 뒤에 자동으로 넘겼는가
  resent,              \* 기록: 넘길 것이 없는데 자동으로 또 넘겼는가
  cursorBack           \* 기록: 읽은 위치가 뒤로 갔는가 (같은 이벤트가 새 활동으로 다시 뜸)

vars == <<n, r, linked, toggles, rd, rrec, rn, hp, hrec, hcount, up, urec, sp, srec,
          saw, resurrected, lostToggle, sentAfterOff, resent, cursorBack>>

Flags == <<resurrected, lostToggle, sentAfterOff, resent, cursorBack>>
ReadVars == <<rd, rrec, rn>>
HandVars == <<hp, hrec, hcount>>
UserVars == <<up, urec>>
SettleVars == <<sp, srec>>

Init ==
  /\ n = 0 /\ linked = TRUE /\ toggles = 0
  /\ r = [auto |-> FALSE, cursor |-> 0, c |-> 0, s |-> 0, handling |-> FALSE]
  /\ rd = "idle" /\ rrec = r /\ rn = 0
  /\ hp = "idle" /\ hrec = r /\ hcount = 0
  /\ up = "idle" /\ urec = r
  /\ sp = "idle" /\ srec = r
  /\ saw = 0
  /\ resurrected = FALSE /\ lostToggle = FALSE /\ sentAfterOff = FALSE /\ resent = FALSE /\ cursorBack = FALSE

\* 기다리기 전 기록 x 로 저장한다 (행 전체 교체)
StaleSave(x) ==
  /\ r' = x /\ linked' = TRUE
  /\ resurrected' = (resurrected \/ ~linked)
  /\ lostToggle' = (lostToggle \/ (linked /\ x.auto # r.auto))
  /\ cursorBack' = (cursorBack \/ (linked /\ x.cursor < r.cursor))

\* ---- GitHub, 사용자 ----
Event == n < MAX_EV /\ n' = n + 1
         /\ UNCHANGED <<r, linked, toggles, ReadVars, HandVars, UserVars, SettleVars, saw, Flags>>
Toggle == linked /\ toggles < MAX_TOGGLE /\ r' = [r EXCEPT !.auto = ~@] /\ toggles' = toggles + 1
          /\ UNCHANGED <<n, linked, ReadVars, HandVars, UserVars, SettleVars, saw, Flags>>
Unlink == linked /\ linked' = FALSE
          /\ UNCHANGED <<n, r, toggles, ReadVars, HandVars, UserVars, SettleVars, saw, Flags>>

\* ---- 읽기 ----
ReadStart == rd = "idle" /\ linked /\ rd' = "reading" /\ rrec' = r /\ rn' = n
             /\ UNCHANGED <<n, r, linked, toggles, HandVars, UserVars, SettleVars, saw, Flags>>
ObserveOn(x) == IF rn > x.cursor THEN [x EXCEPT !.cursor = rn, !.c = @ + (rn - x.cursor)] ELSE x
ReadApply ==
  /\ rd = "reading" /\ rd' = "idle"
  /\ IF linked
       \* 행이 있으면 지금 행에 겹친다: 안전
       THEN r' = ObserveOn(r) /\ UNCHANGED <<linked, Flags>>
       ELSE IF Fixed \/ ObserveOn(rrec) = rrec
              THEN UNCHANGED <<r, linked, Flags>>
              ELSE StaleSave(ObserveOn(rrec)) /\ UNCHANGED <<sentAfterOff, resent>>
  /\ UNCHANGED <<n, toggles, rrec, rn, HandVars, UserVars, SettleVars, saw>>

\* ---- 자동 넘기기 ----
HandList == hp = "idle" /\ linked /\ hp' = "listed" /\ hrec' = r
            /\ UNCHANGED <<n, r, linked, toggles, ReadVars, hcount, UserVars, SettleVars, saw, Flags>>
Due(x) == x.auto /\ x.c > x.s
HandStart ==
  /\ hp = "listed"
  /\ LET x == IF Fixed THEN r ELSE hrec
         go == Due(x) /\ (Fixed => linked)
     IN IF go
          THEN /\ hp' = "sending" /\ hcount' = x.c - x.s
               /\ sentAfterOff' = (sentAfterOff \/ ~linked \/ ~r.auto)
               /\ resent' = (resent \/ (linked /\ r.auto /\ r.c = r.s))
          ELSE hp' = "idle" /\ UNCHANGED <<hcount, sentAfterOff, resent>>
  /\ UNCHANGED <<n, r, linked, toggles, ReadVars, hrec, UserVars, SettleVars, saw, resurrected, lostToggle, cursorBack>>
AfterAuto(x) == IF x.c > 0 \/ x.handling THEN [x EXCEPT !.s = x.c, !.handling = TRUE] ELSE x
HandDone ==
  /\ hp = "sending" /\ hp' = "idle" /\ saw' = n
  /\ IF linked
       THEN r' = AfterAuto(r) /\ UNCHANGED <<linked, Flags>>
       ELSE IF Fixed THEN UNCHANGED <<r, linked, Flags>>
            ELSE StaleSave(AfterAuto(hrec)) /\ UNCHANGED <<sentAfterOff, resent>>
  /\ UNCHANGED <<n, toggles, ReadVars, hrec, hcount, UserVars, SettleVars>>
HandFail == hp = "sending" /\ hp' = "idle"
            /\ UNCHANGED <<n, r, linked, toggles, ReadVars, hrec, hcount, UserVars, SettleVars, saw, Flags>>

\* ---- 직접 맡기기 ----
UserStart == up = "idle" /\ linked /\ r.c > 0 /\ up' = "sending" /\ urec' = r
             /\ UNCHANGED <<n, r, linked, toggles, ReadVars, HandVars, SettleVars, saw, Flags>>
Looked(x) == [x EXCEPT !.c = 0, !.s = 0, !.handling = FALSE]
UserDone ==
  /\ up = "sending" /\ up' = "idle" /\ saw' = n
  /\ IF Fixed
       THEN IF linked THEN r' = Looked(r) /\ UNCHANGED <<linked, Flags>> ELSE UNCHANGED <<r, linked, Flags>>
       ELSE StaleSave(Looked(urec)) /\ UNCHANGED <<sentAfterOff, resent>>
  /\ UNCHANGED <<n, toggles, ReadVars, HandVars, urec, SettleVars>>
UserFail == up = "sending" /\ up' = "idle"
            /\ UNCHANGED <<n, r, linked, toggles, ReadVars, HandVars, urec, SettleVars, saw, Flags>>

\* ---- 정리 ----
SettleList == sp = "idle" /\ linked /\ r.handling /\ sp' = "waiting" /\ srec' = r
              /\ UNCHANGED <<n, r, linked, toggles, ReadVars, HandVars, UserVars, saw, Flags>>
Settled(x) == IF x.handling THEN [x EXCEPT !.c = x.c - x.s, !.s = 0, !.handling = FALSE] ELSE x
SettleDone ==
  /\ sp = "waiting" /\ sp' = "idle"
  /\ IF Fixed
       THEN IF linked THEN r' = Settled(r) /\ UNCHANGED <<linked, Flags>> ELSE UNCHANGED <<r, linked, Flags>>
       ELSE StaleSave(Settled(srec)) /\ UNCHANGED <<sentAfterOff, resent>>
  /\ UNCHANGED <<n, toggles, ReadVars, HandVars, UserVars, srec, saw>>

Next == Event \/ Toggle \/ Unlink \/ ReadStart \/ ReadApply \/ HandList \/ HandStart \/ HandDone \/ HandFail
        \/ UserStart \/ UserDone \/ UserFail \/ SettleList \/ SettleDone
Spec == Init /\ [][Next]_vars

\* ---- 불변식 ----
TypeOK == r.s <= r.c /\ r.cursor <= n /\ r.c <= MAX_EV + MAX_EV

InvNoResurrect == ~resurrected
InvNoLostToggle == ~lostToggle
InvNoSendAfterOff == ~sentAfterOff
InvNoResend == ~resent
InvCursorForward == ~cursorBack
\* 자동 관리가 켜져 있고 더 일어날 일이 없으면, Pickle 은 모든 이벤트를 봤다
Idle == rd = "idle" /\ hp = "idle" /\ up = "idle" /\ sp = "idle"
InvNoLostEvent == (linked /\ r.auto /\ Idle /\ r.cursor = n /\ r.c = r.s) => saw = n
=============================================================================
