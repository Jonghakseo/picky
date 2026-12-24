/**
 * The state behind the dashboard's update card (`PickyDashboardUpdateState`). The updater of the shell feeds it; the page draws
 * `updateCard`.
 */
type PlainPhase = "none" | "checking" | "upToDate" | "available" | "ready" | "installing" | "failed";
export type UpdatePhase =
  | { [Kind in PlainPhase]: { kind: Kind } }[PlainPhase]
  /** 0 to 1; absent while the size is unknown. */
  | { kind: "downloading"; progress?: number };

export interface UpdateNotice {
  phase: UpdatePhase;
  version?: string;
  releaseNotesUrl?: string;
  /** There is only a page to open, nothing to download. */
  isInformationOnly: boolean;
  /** "Later" hides this version. Kept over restarts. */
  dismissedVersion?: string;
}

export type UpdateEvent =
  | { type: "checkStarted" }
  | { type: "found"; version: string; releaseNotesUrl?: string; isInformationOnly?: boolean }
  /** Only a check the user asked for reports that there is nothing. */
  | { type: "nothingFound"; wasAsked: boolean }
  | { type: "noticeEnded" }
  | { type: "downloadStarted"; version: string; releaseNotesUrl?: string }
  | { type: "progressed"; progress?: number }
  | { type: "downloaded"; version?: string }
  | { type: "installStarted" }
  | { type: "notRestarted" }
  | { type: "failed"; version?: string }
  | { type: "sessionEnded" }
  | { type: "later" };

export const NO_UPDATE: UpdateNotice = { phase: { kind: "none" }, isInformationOnly: false };

/** Nothing is downloaded or installed, so the answer of a new check may take the card's place. */
const IDLE = new Set<UpdatePhase["kind"]>(["none", "checking", "upToDate", "available", "failed"]);

function about(version: string | undefined, releaseNotesUrl: string | undefined): Pick<UpdateNotice, "version" | "releaseNotesUrl"> {
  return { ...(version === undefined ? {} : { version }), ...(releaseNotesUrl === undefined ? {} : { releaseNotesUrl }) };
}
const kept = ({ dismissedVersion }: UpdateNotice): Pick<UpdateNotice, "dismissedVersion"> => (dismissedVersion === undefined ? {} : { dismissedVersion });
const withPhase = (notice: UpdateNotice, phase: UpdatePhase): UpdateNotice => ({ ...notice, phase });

function dismissed(notice: UpdateNotice): UpdateNotice {
  const { phase, version } = notice;
  if (phase.kind === "upToDate") return withPhase(notice, { kind: "none" });
  return version !== undefined && ["available", "failed", "ready"].includes(phase.kind) ? { ...notice, dismissedVersion: version } : notice;
}

export function reduceUpdate(notice: UpdateNotice, event: UpdateEvent): UpdateNotice {
  const { kind } = notice.phase;
  switch (event.type) {
    case "checkStarted": {
      if (!IDLE.has(kind)) return notice;
      const { dismissedVersion: _, ...rest } = notice;
      return withPhase(rest, { kind: "checking" });
    }
    case "found": return IDLE.has(kind) ? { ...kept(notice), ...about(event.version, event.releaseNotesUrl), phase: { kind: "available" }, isInformationOnly: event.isInformationOnly ?? false } : notice;
    case "nothingFound": return IDLE.has(kind) ? { ...kept(notice), phase: { kind: event.wasAsked ? "upToDate" : "none" }, isInformationOnly: false } : notice;
    case "noticeEnded": return kind === "upToDate" ? withPhase(notice, { kind: "none" }) : notice;
    case "downloadStarted": return { ...about(event.version, event.releaseNotesUrl), phase: { kind: "downloading" }, isInformationOnly: false };
    case "progressed": return kind === "downloading" ? withPhase(notice, { kind, ...(event.progress === undefined ? {} : { progress: Math.min(Math.max(event.progress, 0), 1) }) }) : notice;
    case "downloaded": return kind === "installing" ? notice : { ...notice, ...about(event.version, undefined), phase: { kind: "ready" }, isInformationOnly: false };
    case "installStarted": return kind === "ready" ? withPhase(notice, { kind: "installing" }) : notice;
    // The user kept the app open; the download still waits.
    case "notRestarted": return kind === "installing" ? withPhase(notice, { kind: "ready" }) : notice;
    case "failed": return kind === "installing" ? notice : { ...kept(notice), ...about(event.version ?? notice.version, undefined), phase: { kind: "failed" }, isInformationOnly: false };
    case "sessionEnded": return ["checking", "downloading", "ready", "installing"].includes(kind) ? withPhase(notice, { kind: notice.version === undefined ? "none" : "available" }) : notice;
    case "later": return dismissed(notice);
  }
}

/** What the card shows; undefined hides it. */
export function updateCard({ phase, version, dismissedVersion }: UpdateNotice): Exclude<UpdatePhase, { kind: "none" }> | undefined {
  if (phase.kind === "none") return undefined;
  const canHide = phase.kind === "available" || phase.kind === "ready" || phase.kind === "failed";
  return canHide && version !== undefined && version === dismissedVersion ? undefined : phase;
}
