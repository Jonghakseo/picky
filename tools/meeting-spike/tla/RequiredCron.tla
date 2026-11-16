---------------------------- MODULE RequiredCron ----------------------------
(* Cron as a required package (2026-11-05). The primary daemon checks it a
   little after it starts and again every 30 minutes while the check fails
   (`RequiredPackageScheduler`, `PackageOperations.ensureRequiredCron`). The
   Hub can install or set it up at the same time (removing it or turning it
   off is refused before anything changes, so it is not modeled). Installing goes through the duplicate-tool check,
   then the package, then the LaunchAgent. A LaunchAgent that is already there
   (another build's, or one being drained by an update) must never be set up
   again by the check: `/cron install` boots the running daemon out.

   Fix = FALSE: the check reads the package and LaunchAgent state before it
   takes the package queue, then acts on what it read.
   Fix = TRUE: it reads and acts inside the queue, and leaves a configured
   LaunchAgent alone, also when the package itself is missing. The first
   version of the code had the queue but set up the LaunchAgent whenever it
   installed the package; TLC found the missing-package case.

   Not modeled (2026-11-16): the check does run `/cron install` over a
   configured LaunchAgent that starts the user's own Pi, to move it to Picky's
   wrapper, and only while jobs.json shows no job running
   (`CronPackageLifecycle.moveToBundledPi`). The read and the bootout are not
   atomic; a job that starts in between is cut short and runs at its next
   schedule. *)
EXTENDS Naturals, TLC

CONSTANTS Fix

VARIABLES
  pkg,        \* "absent" | "present"
  agent,      \* "none" | "configured"
  conflict,   \* another package provides Cron's tools
  net,        \* "ok" | "down"
  queue,      \* who holds the package queue: "free" | "check" | "hub"
  check,      \* the check's step: "idle" | "read" | "act" | "done" | "blocked"
  seen,       \* Fix = FALSE: what the check read outside the queue
  hubOp,      \* the Hub's step: "idle" | "installing"
  rewrote     \* history: the check ran `/cron install` over a configured LaunchAgent

vars == <<pkg, agent, conflict, net, queue, check, seen, hubOp, rewrote>>

Init ==
  /\ pkg \in {"absent", "present"}
  /\ agent \in {"none", "configured"}
  /\ conflict \in BOOLEAN
  /\ net \in {"ok", "down"}
  /\ queue = "free" /\ check = "idle" /\ seen = [pkg |-> "absent", agent |-> "none"]
  /\ hubOp = "idle" /\ rewrote = FALSE

\* The network comes and goes.
Network == /\ net' \in {"ok", "down"} /\ UNCHANGED <<pkg, agent, conflict, queue, check, seen, hubOp, rewrote>>

\* The scheduler fires: 15 s after start, then every 30 min for as long as the last check failed.
TickFixed ==
  /\ Fix /\ check \in {"idle", "failed"}
  /\ check' = "read"
  /\ UNCHANGED <<pkg, agent, conflict, net, queue, seen, hubOp, rewrote>>

TickPlan ==
  /\ ~Fix /\ check \in {"idle", "failed"}
  /\ check' = "act" /\ seen' = [pkg |-> pkg, agent |-> agent]
  /\ UNCHANGED <<pkg, agent, conflict, net, queue, hubOp, rewrote>>

\* The check takes the queue and decides from the state it reads now (Fix) or read earlier (plan).
CheckRun ==
  /\ check \in {"read", "act"} /\ queue = "free"
  /\ LET p == IF Fix THEN pkg ELSE seen.pkg
         a == IF Fix THEN agent ELSE seen.agent
     IN CASE p = "present" /\ a = "configured" ->
               /\ check' = "done" /\ UNCHANGED <<pkg, agent, rewrote>>
          [] p = "present" /\ a = "none" ->
               \* Setup: `/cron install` for a package without a LaunchAgent.
               IF net = "ok"
               THEN /\ rewrote' = (rewrote \/ agent = "configured")
                    /\ agent' = "configured" /\ check' = "done" /\ UNCHANGED pkg
               ELSE /\ check' = "failed" /\ UNCHANGED <<pkg, agent, rewrote>>
          [] OTHER ->
               IF conflict
               THEN /\ check' = "blocked" /\ UNCHANGED <<pkg, agent, rewrote>>
               ELSE IF net = "ok"
                    \* Fix: a LaunchAgent left from an earlier install (the package was removed without `/cron uninstall`, or
                    \* another build or a terminal `pi` set it up) is left alone: only the package is installed.
                    THEN IF Fix /\ agent = "configured"
                         THEN /\ pkg' = "present" /\ check' = "done" /\ UNCHANGED <<agent, rewrote>>
                         ELSE /\ rewrote' = (rewrote \/ agent = "configured")
                              /\ pkg' = "present" /\ agent' = "configured" /\ check' = "done"
                    ELSE /\ check' = "failed" /\ UNCHANGED <<pkg, agent, rewrote>>
  /\ UNCHANGED <<conflict, net, queue, seen, hubOp>>

\* The Hub installs (or sets up) through the same queue; it only does what is missing, like the check.
HubStart ==
  /\ hubOp = "idle" /\ queue = "free" /\ ~conflict
  /\ queue' = "hub" /\ hubOp' = "installing"
  /\ UNCHANGED <<pkg, agent, conflict, net, check, seen, rewrote>>

HubFinish ==
  /\ hubOp = "installing" /\ queue = "hub"
  /\ IF net = "ok"
     THEN /\ pkg' = "present"
          /\ agent' = "configured"
     ELSE UNCHANGED <<pkg, agent>>
  /\ queue' = "free" /\ hubOp' = "idle"
  /\ UNCHANGED <<conflict, net, check, seen, rewrote>>

\* Something outside Picky configures a LaunchAgent (a terminal `pi`, another build).
Outside ==
  /\ pkg = "present" /\ agent = "none"
  /\ agent' = "configured"
  /\ UNCHANGED <<pkg, conflict, net, queue, check, seen, hubOp, rewrote>>

Next == Network \/ TickFixed \/ TickPlan \/ CheckRun \/ HubStart \/ HubFinish \/ Outside

Spec == Init /\ [][Next]_vars /\ WF_vars(TickFixed) /\ WF_vars(TickPlan) /\ WF_vars(CheckRun) /\ WF_vars(HubFinish)

\* The check never sets up a LaunchAgent that is already configured.
NeverRewritesConfiguredAgent == ~rewrote

\* With no conflicting package and a network that comes back for good, Cron ends up installed with its LaunchAgent.
EventuallyInPlace == ((~conflict) /\ <>[](net = "ok")) => <>(pkg = "present" /\ agent = "configured")
=============================================================================
