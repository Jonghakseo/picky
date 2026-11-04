--------------------------- MODULE MeetingLifecycle ---------------------------
(* Recording lifecycle (docs/meeting-mode-plan.md 3, 4.5, 4.6, 5): the app owns
   ScreenCaptureKit capture and Apple Speech, the Host owns picky.db, the meeting
   folder, and Groq. The app can crash; buttons and the CLI send the same Host
   commands. m2 is a meeting right after m1 with "start recording right away" on.
   Fix = FALSE is the plan as written, Fix = TRUE the proposed changes. *)
EXTENDS Naturals, TLC

CONSTANTS Fix, Engine

M == {"m1", "m2"}
Origins == {"mac", "phone"}
Live == {"recording", "paused"}

VARIABLES status, appUp, capture, files, lease, inflight, segs, origin, m2Due, crashes
vars == <<status, appUp, capture, files, lease, inflight, segs, origin, m2Due, crashes>>

TypeOK ==
  /\ status \in [M -> {"planned", "recording", "paused", "transcribing", "waitingApp", "summarizing", "ready", "deleted"}]
  /\ appUp \in BOOLEAN
  /\ capture \in M \cup {"none"}
  /\ files \in [M -> {"none", "adts", "m4a"}]
  /\ lease \in [M -> BOOLEAN]
  /\ inflight \in [M -> BOOLEAN]
  /\ segs \in [M -> BOOLEAN]
  /\ origin \in [M -> Origins \cup {"none"}]
  /\ m2Due \in BOOLEAN
  /\ crashes \in 0..2

Init ==
  /\ status = [m \in M |-> "planned"]
  /\ appUp = TRUE
  /\ capture = "none"
  /\ files = [m \in M |-> "none"]
  /\ lease = [m \in M |-> FALSE]
  /\ inflight = [m \in M |-> FALSE]
  /\ segs = [m \in M |-> FALSE]
  /\ origin = [m \in M |-> "none"]
  /\ m2Due = FALSE
  /\ crashes = 0

\* A recording starts from a button, the CLI, a detected call, or auto-record. The Host lends the folder (lease).
\* Fix: a turn that came from the phone cannot start it, and a running recording is finished first.
StartRecord(m, o) ==
  /\ status[m] = "planned"
  /\ appUp
  /\ m = "m2" => m2Due
  /\ Fix => o = "mac"
  /\ IF Fix /\ capture # "none"
       THEN LET p == capture IN
            /\ status' = [status EXCEPT ![p] = "transcribing", ![m] = "recording"]
            /\ files' = [files EXCEPT ![p] = "m4a", ![m] = "adts"]
            /\ lease' = [lease EXCEPT ![p] = FALSE, ![m] = TRUE]
       ELSE /\ status' = [status EXCEPT ![m] = "recording"]
            /\ files' = [files EXCEPT ![m] = "adts"]
            /\ lease' = [lease EXCEPT ![m] = TRUE]
  /\ capture' = m
  /\ origin' = [origin EXCEPT ![m] = o]
  /\ UNCHANGED <<appUp, inflight, segs, m2Due, crashes>>

Pause(m) ==
  /\ status[m] = "recording" /\ appUp /\ capture = m
  /\ status' = [status EXCEPT ![m] = "paused"]
  /\ UNCHANGED <<appUp, capture, files, lease, inflight, segs, origin, m2Due, crashes>>

Resume(m) ==
  /\ status[m] = "paused" /\ appUp /\ capture = m
  /\ status' = [status EXCEPT ![m] = "recording"]
  /\ UNCHANGED <<appUp, capture, files, lease, inflight, segs, origin, m2Due, crashes>>

\* The app closes the ADTS track, converts it to m4a, and returns the folder.
Stop(m) ==
  /\ status[m] \in Live /\ appUp /\ capture = m
  /\ status' = [status EXCEPT ![m] = "transcribing"]
  /\ files' = [files EXCEPT ![m] = "m4a"]
  /\ lease' = [lease EXCEPT ![m] = FALSE]
  /\ capture' = "none"
  /\ UNCHANGED <<appUp, inflight, segs, origin, m2Due, crashes>>

\* Apple Speech runs in the app, so its job dies with the app.
Crash ==
  /\ appUp /\ crashes < 2
  /\ appUp' = FALSE
  /\ capture' = "none"
  /\ crashes' = crashes + 1
  /\ inflight' = IF Engine = "apple" THEN [m \in M |-> FALSE] ELSE inflight
  /\ UNCHANGED <<status, files, lease, segs, origin, m2Due>>

\* Next start: leftover ADTS becomes m4a and the meeting goes on as "interrupted".
Launch ==
  /\ ~appUp
  /\ appUp' = TRUE
  /\ status' = [m \in M |-> IF status[m] \in Live \/ status[m] = "waitingApp" THEN "transcribing" ELSE status[m]]
  /\ files' = [m \in M |-> IF files[m] = "adts" THEN "m4a" ELSE files[m]]
  /\ lease' = [m \in M |-> FALSE]
  /\ UNCHANGED <<capture, inflight, segs, origin, m2Due, crashes>>

TranscribeStart(m) ==
  /\ status[m] = "transcribing" /\ ~inflight[m]
  /\ Engine = "apple" => appUp
  /\ inflight' = [inflight EXCEPT ![m] = TRUE]
  /\ UNCHANGED <<status, appUp, capture, files, lease, segs, origin, m2Due, crashes>>

\* Fix: with Apple chosen and no app, say so instead of waiting silently.
NeedApp(m) ==
  /\ Fix /\ status[m] = "transcribing" /\ Engine = "apple" /\ ~appUp
  /\ status' = [status EXCEPT ![m] = "waitingApp"]
  /\ UNCHANGED <<appUp, capture, files, lease, inflight, segs, origin, m2Due, crashes>>

\* A finished job writes its segments. Fix: results for a deleted meeting are dropped.
TranscribeDone(m) ==
  /\ inflight[m]
  /\ inflight' = [inflight EXCEPT ![m] = FALSE]
  /\ segs' = IF Fix /\ status[m] = "deleted" THEN segs ELSE [segs EXCEPT ![m] = TRUE]
  /\ status' = IF status[m] = "transcribing" THEN [status EXCEPT ![m] = "summarizing"] ELSE status
  /\ UNCHANGED <<appUp, capture, files, lease, origin, m2Due, crashes>>

Summarize(m) ==
  /\ status[m] = "summarizing"
  /\ status' = [status EXCEPT ![m] = "ready"]
  /\ UNCHANGED <<appUp, capture, files, lease, inflight, segs, origin, m2Due, crashes>>

\* meeting-delete --yes or the trash button. The Host never deletes a lent folder.
Delete(m) ==
  /\ status[m] # "deleted" /\ ~lease[m]
  /\ status' = [status EXCEPT ![m] = "deleted"]
  /\ files' = [files EXCEPT ![m] = "none"]
  /\ segs' = [segs EXCEPT ![m] = FALSE]
  /\ UNCHANGED <<appUp, capture, lease, inflight, origin, m2Due, crashes>>

M2Starts ==
  /\ ~m2Due /\ m2Due' = TRUE
  /\ UNCHANGED <<status, appUp, capture, files, lease, inflight, segs, origin, crashes>>

Next ==
  \/ \E m \in M, o \in Origins : StartRecord(m, o)
  \/ \E m \in M : Pause(m) \/ Resume(m) \/ Stop(m) \/ TranscribeStart(m) \/ NeedApp(m)
                  \/ TranscribeDone(m) \/ Summarize(m) \/ Delete(m)
  \/ Crash \/ Launch \/ M2Starts

\* Host and app background work is fair; users, crashes, and relaunching the app are not.
Spec == Init /\ [][Next]_vars
        /\ \A m \in M : WF_vars(TranscribeStart(m)) /\ WF_vars(NeedApp(m))
                        /\ WF_vars(TranscribeDone(m)) /\ WF_vars(Summarize(m))

\* A meeting shown as recording is really being captured.
RecordingIsCaptured == appUp => \A m \in M : status[m] \in Live => capture = m
\* Remote access never turns on Mac screen capture (AGENTS.md).
NoPhoneCapture == \A m \in M : origin[m] # "phone"
\* A deleted meeting leaves no audio and no transcript behind.
NothingAfterDelete == \A m \in M : status[m] = "deleted" => ~segs[m] /\ files[m] = "none"
\* Transcription finishes, or the meeting tells the user why it waits.
TranscriptionProgresses == \A m \in M : status[m] = "transcribing" ~> status[m] \in {"ready", "deleted", "waitingApp"}
==============================================================================
