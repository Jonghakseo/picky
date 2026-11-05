--------------------------- MODULE CalendarListing ---------------------------
(* The Hub calendar's Google events (docs/meeting-mode-plan.md 4.5, 2026-11-05).
   The page asks the Host for the shown range when it opens, when the range
   changes, every 30 seconds, and on "Try again". The Host shares one read per
   range for a minute (`MeetingPlanner.listEvents`); Google answers each read
   later, with events or a failure, in any order.

   Fix = FALSE is the first implementation:
   - a failed read deletes the cache entry of its range, even when a newer read
     already replaced it;
   - the page applies every answer for the range it shows, so an older answer
     that arrives after a newer one overwrites it.
   Fix = TRUE: the Host deletes the entry only while it is still the failed
   read's, and the page applies an answer only if no newer request's answer was
   applied already. *)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Fix, Ranges, MaxRequests

None == "none"

VARIABLES
  visible,     \* the range the page shows
  shownFor,    \* the range the shown events were read for, or None
  appliedSeq,  \* the newest request whose answer the page applied (0 = none)
  appliedRange,\* the range of that answer
  failed,      \* the page says "could not read"
  requests,    \* page requests: seq -> [range, read, done]
  nextSeq,
  cache,       \* Host: range -> read id, or 0 for none
  fresh,       \* Host: range -> the entry is less than a minute old
  reads,       \* Google reads: id -> [range, state: "pending"|"ok"|"failed"]
  nextRead,
  evicted,     \* history: a fresh, successful entry was deleted by another read's failure
  regressed    \* history: an older answer replaced a newer one on the page

vars == <<visible, shownFor, appliedSeq, appliedRange, failed, requests, nextSeq, cache, fresh, reads, nextRead, evicted, regressed>>

Seqs == 1..MaxRequests
ReadIds == 1..MaxRequests

Init ==
  /\ visible \in Ranges
  /\ shownFor = None /\ appliedSeq = 0 /\ appliedRange = None /\ failed = FALSE
  /\ requests = [s \in {} |-> 0] /\ nextSeq = 1
  /\ cache = [r \in Ranges |-> 0] /\ fresh = [r \in Ranges |-> FALSE]
  /\ reads = [i \in {} |-> 0] /\ nextRead = 1
  /\ evicted = FALSE /\ regressed = FALSE

Navigate ==
  /\ \E r \in Ranges \ {visible}: visible' = r
  /\ UNCHANGED <<shownFor, appliedSeq, appliedRange, failed, requests, nextSeq, cache, fresh, reads, nextRead, evicted, regressed>>

\* The page asks for the shown range; the Host answers from a fresh entry or starts a new read.
Ask ==
  /\ nextSeq <= MaxRequests
  /\ LET r == visible IN
     IF cache[r] # 0 /\ fresh[r]
     THEN /\ requests' = requests @@ (nextSeq :> [range |-> r, read |-> cache[r], done |-> FALSE])
          /\ UNCHANGED <<cache, fresh, reads, nextRead>>
     ELSE /\ nextRead <= MaxRequests
          /\ reads' = reads @@ (nextRead :> [range |-> r, state |-> "pending"])
          /\ cache' = [cache EXCEPT ![r] = nextRead]
          /\ fresh' = [fresh EXCEPT ![r] = TRUE]
          /\ requests' = requests @@ (nextSeq :> [range |-> r, read |-> nextRead, done |-> FALSE])
          /\ nextRead' = nextRead + 1
  /\ nextSeq' = nextSeq + 1
  /\ UNCHANGED <<visible, shownFor, appliedSeq, appliedRange, failed, evicted, regressed>>

\* A minute passes for one entry.
Expire ==
  /\ \E r \in Ranges: fresh[r] /\ fresh' = [fresh EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<visible, shownFor, appliedSeq, appliedRange, failed, requests, nextSeq, cache, reads, nextRead, evicted, regressed>>

\* Google answers a read. A failure takes the entry out of the cache.
Answer ==
  \E i \in DOMAIN reads:
    /\ reads[i].state = "pending"
    /\ \E outcome \in {"ok", "failed"}:
         /\ reads' = [reads EXCEPT ![i].state = outcome]
         /\ LET r == reads[i].range
                drop == outcome = "failed" /\ cache[r] # 0 /\ (~Fix \/ cache[r] = i)
            IN /\ cache' = IF drop THEN [cache EXCEPT ![r] = 0] ELSE cache
               /\ evicted' = (evicted \/ (drop /\ cache[r] # i /\ fresh[r] /\ reads[cache[r]].state = "ok"))
    /\ UNCHANGED <<visible, shownFor, appliedSeq, appliedRange, failed, requests, nextSeq, fresh, nextRead, regressed>>

\* The page gets the answer of one request whose read finished. It drops answers for a range it no longer shows.
\* Fix: it also drops an answer older than one it applied (a request counter, `appliedSeq`).
Apply ==
  \E s \in DOMAIN requests:
    /\ ~requests[s].done
    /\ reads[requests[s].read].state # "pending"
    /\ requests' = [requests EXCEPT ![s].done = TRUE]
    /\ LET r == requests[s].range
           ok == reads[requests[s].read].state = "ok"
           older == s < appliedSeq
       IN IF r # visible \/ (Fix /\ older)
          THEN UNCHANGED <<shownFor, appliedSeq, appliedRange, failed, regressed>>
          ELSE /\ regressed' = (regressed \/ (older /\ appliedRange = r))
               /\ appliedSeq' = IF s > appliedSeq THEN s ELSE appliedSeq
               /\ appliedRange' = r
               /\ IF ok
                  THEN /\ shownFor' = r /\ failed' = FALSE
                  \* A failure keeps events already shown for this range and says it could not read.
                  ELSE /\ failed' = TRUE
                       /\ shownFor' = IF shownFor = r THEN shownFor ELSE None
    /\ UNCHANGED <<visible, nextSeq, cache, fresh, reads, nextRead, evicted>>

Next == Navigate \/ Ask \/ Expire \/ Answer \/ Apply

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ visible \in Ranges
  /\ shownFor \in Ranges \cup {None}
  /\ failed \in BOOLEAN

\* A read that succeeded and is still fresh is never thrown away by another read's failure.
NoFreshAnswerEvicted == ~evicted

\* The page never goes back from a newer answer to an older one of the same range.
NoOlderAnswerOverNewer == ~regressed

\* When the newest applied answer for the shown range succeeded, the page does not say it failed.
FailureIsCurrent ==
  (appliedRange = visible /\ appliedSeq > 0 /\ reads[requests[appliedSeq].read].state = "ok") => ~failed
=============================================================================
