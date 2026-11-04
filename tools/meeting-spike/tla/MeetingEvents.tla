---------------------------- MODULE MeetingEvents -----------------------------
(* A meeting's linked event (5.2 meeting_events) and its briefing post (4.1).
   A Google refresh reads the event, then writes it back later; the user can
   unlink in between. The briefing is a scheduled mailbox post keyed by event. *)
EXTENDS Naturals, TLC

CONSTANTS Fix

VARIABLES link, intent, version, snap, snapVer, canceled, briefing, stale
vars == <<link, intent, version, snap, snapVer, canceled, briefing, stale>>

Init ==
  /\ link = "none" /\ intent = "none" /\ version = 0
  /\ snap = "idle" /\ snapVer = 0
  /\ canceled = FALSE /\ briefing = "none" /\ stale = FALSE

UserLink ==
  /\ link = "none" /\ ~canceled /\ version < 3
  /\ link' = "google" /\ intent' = "google" /\ version' = version + 1
  /\ UNCHANGED <<snap, snapVer, canceled, briefing, stale>>

\* meeting-unlink. Fix: a briefing that has not arrived is withdrawn by the Host.
UserUnlink ==
  /\ link = "google" /\ version < 3
  /\ link' = "none" /\ intent' = "none" /\ version' = version + 1
  /\ briefing' = IF Fix /\ briefing = "scheduled" THEN "withdrawn" ELSE briefing
  /\ UNCHANGED <<snap, snapVer, canceled, stale>>

RefreshRead ==
  /\ snap = "idle" /\ link = "google"
  /\ snap' = "google" /\ snapVer' = version
  /\ UNCHANGED <<link, intent, version, canceled, briefing, stale>>

\* Fix: the write only applies if the link has not changed since the read.
RefreshWrite ==
  /\ snap = "google"
  /\ snap' = "idle"
  /\ link' = IF Fix /\ version # snapVer THEN link ELSE "google"
  /\ UNCHANGED <<intent, version, snapVer, canceled, briefing, stale>>

ScheduleBriefing ==
  /\ briefing \in {"none", "withdrawn"} /\ link = "google" /\ ~canceled
  /\ briefing' = "scheduled"
  /\ UNCHANGED <<link, intent, version, snap, snapVer, canceled, stale>>

\* The organizer cancels the event. Fix: the Host withdraws the scheduled briefing.
EventCanceled ==
  /\ ~canceled /\ link = "google"
  /\ canceled' = TRUE
  /\ briefing' = IF Fix /\ briefing = "scheduled" THEN "withdrawn" ELSE briefing
  /\ UNCHANGED <<link, intent, version, snap, snapVer, stale>>

Deliver ==
  /\ briefing = "scheduled"
  /\ briefing' = "delivered"
  /\ stale' = (canceled \/ link = "none")
  /\ UNCHANGED <<link, intent, version, snap, snapVer, canceled>>

Next == UserLink \/ UserUnlink \/ RefreshRead \/ RefreshWrite \/ ScheduleBriefing \/ EventCanceled \/ Deliver
Spec == Init /\ [][Next]_vars

\* Once no refresh is in flight, the link is what the user last chose.
LinkFollowsUser == snap = "idle" => link = intent
\* No briefing arrives for a canceled or unlinked event.
NoStaleBriefing == ~stale
==============================================================================
