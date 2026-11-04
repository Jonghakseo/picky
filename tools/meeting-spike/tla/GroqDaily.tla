------------------------------ MODULE GroqDaily -------------------------------
(* Groq's daily audio limit, 28,800 s = 96 units of 5 minutes. Meetings may take
   their hourly share (16) every hour; dictation should keep 2 hours (24) a day. *)
EXTENDS Naturals, TLC

CONSTANTS Fix

DayLimit == 96
HourMeetingCap == 16
DictationDayReserve == 24
Hours == 10

VARIABLES h, dayMeeting, dayDict, rejected
vars == <<h, dayMeeting, dayDict, rejected>>

Init == h = 0 /\ dayMeeting = 0 /\ dayDict = 0 /\ rejected = FALSE

\* One hour: meetings send x within the hourly share (and, with Fix, a daily share); the user dictates d.
Hour ==
  /\ h < Hours
  /\ \E x \in 0..HourMeetingCap, d \in 0..3 :
       /\ dayMeeting + dayDict + x <= DayLimit
       /\ Fix => dayMeeting + x <= DayLimit - DictationDayReserve
       /\ dayMeeting' = dayMeeting + x
       /\ d <= DictationDayReserve - dayDict
       /\ IF dayMeeting' + dayDict + d > DayLimit
            THEN rejected' = TRUE /\ dayDict' = dayDict
            ELSE rejected' = rejected /\ dayDict' = dayDict + d
  /\ h' = h + 1

Spec == Init /\ [][Hour]_vars

\* Dictation within its daily share is never refused.
DictationNeverRejected == ~rejected
==============================================================================
