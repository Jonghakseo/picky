/**
 * Pairing. The Mac shows a QR (`<publicUrl>/#pair=<code>`) and the same code as
 * `XXXX-XXXX`; this screen takes either. A right code then waits for Connect on
 * the Mac (unless the gateway or the user's trusted network skips it): the screen
 * shows the number the Mac shows and waits in place. Approved, the gateway sets
 * the device cookie and the app connects; declined, not answered, or cancelled,
 * the form comes back with the reason and an empty code field for the Mac's new
 * code. The wait's ticket is never stored, so a reload starts over.
 */
import { useSignal } from "@preact/signals";
import { useEffect, useMemo, useRef } from "preact/hooks";
import type { JSX } from "preact";
import { t } from "../app/i18n";
import { formatPairingCode, isCompletePairingCode, lockMinutesLeft, lockedUntilMs, normalizePairingCode } from "../app/pairing";
import type { PlatformFacts } from "../app/platform";
import type { ScannerHandle } from "../app/qr-scanner";
import type { PairApprovalClient, PendingPairing, Transport } from "../app/transport";
import { httpPairApproval, PAIR_WAIT_GRACE_MS, pairWaitRetryMs } from "../app/pair-approval";
import { CameraIcon, PickyMark, Spinner } from "../ui/icons";
import "./pair-approval-strings";

/** Written out so the build's key scanner sees every string the screen can show. */
const PAIR_ERROR_KEY = {
  invalid: "pair.error.invalid",
  expired: "pair.error.expired",
  exhausted: "pair.error.exhausted",
  macOffline: "pair.error.macOffline",
  failed: "pair.error.failed",
  taken: "pairApproval.codeTaken",
} as const;

/** Why a wait for the Mac ended without a device, written out like `PAIR_ERROR_KEY`. */
const APPROVAL_END_KEY = {
  rejected: "pairApproval.rejected",
  timedOut: "pairApproval.timedOut",
  cancelled: "pairApproval.cancelled",
  withdrawn: "pairApproval.withdrawn",
  unclaimed: "pairApproval.unclaimed",
  lapsed: "pairApproval.lapsed",
  unknown: "pairApproval.cancelled",
} as const;

/** How often the lockout notice recounts its minutes. */
const LOCK_TICK_MS = 15_000;

export interface PairScreenProps {
  transport: Transport;
  platform: PlatformFacts;
  /** Code from `#pair=…`, already normalized. */
  initialCode?: string;
  /**
   * When the gateway's lockout lifts (epoch ms), while one is known. The screen
   * still lets a code be sent: a new code on the Mac lifts the block early.
   */
  lockedUntil?: number;
  /** The gateway revoked this phone because nobody used it (plan decision 28): the screen says why it has to pair again. */
  revokedForInactivity?: boolean;
  onLockChange(untilMs: number | undefined): void;
  onPaired(): void;
}

export function PairScreen({ transport, platform, initialCode, lockedUntil, revokedForInactivity, onLockChange, onPaired }: PairScreenProps): JSX.Element {
  const code = useSignal(initialCode ?? "");
  const deviceName = useSignal(platform.deviceName);
  const error = useSignal<string | undefined>(undefined);
  const busy = useSignal(false);
  const scanning = useSignal(false);
  const video = useRef<HTMLVideoElement>(null);
  const handle = useRef<ScannerHandle | undefined>(undefined);
  /** The pairing the Mac is asked about, while the screen waits for it. */
  const pending = useSignal<PendingPairing | undefined>(undefined);
  const codeField = useRef<HTMLInputElement>(null);
  const waitTitle = useRef<HTMLHeadingElement>(null);
  const approvals: PairApprovalClient = transport.pairApproval ?? httpPairApproval;

  useEffect(() => () => handle.current?.stop(), []);

  // Leaving the page (or this screen) while the Mac is asked gives the request up, so the Mac does not keep asking about
  // a phone that is gone. The ticket was only in memory, so a reload starts over either way.
  useEffect(() => {
    const leave = (): void => {
      const waiting = pending.peek();
      if (waiting) approvals.cancel(waiting.ticket, true);
    };
    addEventListener("pagehide", leave);
    return () => {
      removeEventListener("pagehide", leave);
      leave();
    };
  }, []);

  async function follow(approval: PendingPairing): Promise<void> {
    pending.value = approval;
    // The control that sent the code is gone; the title is where a screen reader picks up.
    requestAnimationFrame(() => waitTitle.current?.focus());
    let failures = 0;
    for (;;) {
      const answer = await approvals.wait(approval.ticket);
      if (pending.peek()?.ticket !== approval.ticket) return;
      if (answer.state === "pending") {
        failures = 0;
        continue;
      }
      if (answer.state === "failed") {
        // A dropped network is not an answer: keep asking until well past the Mac's own deadline.
        if (Date.now() > Date.parse(approval.expiresAt) + PAIR_WAIT_GRACE_MS) return endWait("timedOut");
        failures += 1;
        await new Promise((resolve) => setTimeout(resolve, pairWaitRetryMs(failures)));
        continue;
      }
      if (answer.state === "approved") {
        pending.value = undefined;
        onLockChange(undefined);
        onPaired();
        return;
      }
      return endWait(answer.state);
    }
  }

  /** Back to the form, empty, for the new code the Mac shows next. */
  function endWait(reason: keyof typeof APPROVAL_END_KEY): void {
    pending.value = undefined;
    code.value = "";
    error.value = t(APPROVAL_END_KEY[reason]);
    requestAnimationFrame(() => codeField.current?.focus());
  }

  function cancelWait(): void {
    const waiting = pending.peek();
    if (!waiting) return;
    approvals.cancel(waiting.ticket);
    endWait("withdrawn");
  }

  // Recount the lockout's minutes while it lasts; the notice goes away by itself once it lifts.
  const now = useSignal(Date.now());
  useEffect(() => {
    if (lockedUntil === undefined) return;
    now.value = Date.now();
    const timer = setInterval(() => {
      now.value = Date.now();
      if (now.value >= lockedUntil) clearInterval(timer);
    }, LOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [lockedUntil]);
  const lockMinutes = lockedUntil === undefined ? 0 : lockMinutesLeft(lockedUntil, now.value);
  const locked = lockMinutes > 0;
  // Fixed per lockout: what a screen reader hears once when the notice appears.
  const lockAnnouncement = useMemo(
    () => (lockedUntil === undefined ? "" : t("pair.error.locked", lockMinutesLeft(lockedUntil, Date.now()))),
    [lockedUntil],
  );

  async function submit(value: string): Promise<void> {
    if (busy.value || !isCompletePairingCode(value)) return;
    busy.value = true;
    error.value = undefined;
    const result = await transport.pair(normalizePairingCode(value), deviceName.value.trim() || platform.deviceName);
    busy.value = false;
    if (result.ok) {
      onLockChange(undefined);
      onPaired();
      return;
    }
    if (result.reason === "locked") {
      onLockChange(lockedUntilMs(result.retryAfterSeconds, Date.now()));
      return;
    }
    if (result.reason === "pending") {
      onLockChange(undefined);
      handle.current?.stop();
      scanning.value = false;
      void follow(result.approval);
      return;
    }
    // The gateway looked at the code, so whatever block the phone knew of is gone.
    onLockChange(undefined);
    error.value = t(PAIR_ERROR_KEY[result.reason]);
  }

  async function toggleScanner(): Promise<void> {
    if (scanning.value) {
      handle.current?.stop();
      handle.current = undefined;
      scanning.value = false;
      return;
    }
    scanning.value = true;
    error.value = undefined;
    const element = video.current;
    if (!element) return;
    // jsQR is about two thirds of the bundle and only pairing needs it, so the
    // decoder arrives in its own chunk the first time someone opens the camera.
    const { startScanner } = await import("../app/qr-scanner");
    if (!scanning.value) return;
    handle.current = await startScanner(element, {
      onCode: (scanned) => {
        scanning.value = false;
        code.value = scanned;
        void submit(scanned);
      },
      onFailure: (failure) => {
        scanning.value = false;
        error.value = t(failure === "denied" ? "pair.camera.denied" : "pair.camera.unavailable");
      },
    });
  }

  const waiting = pending.value;
  if (waiting) {
    return (
      <div class="app-shell">
        <div class="app-topbar app-side-inset" />
        <div class="app-scroll app-side-inset">
          <div class="page">
            <span class="page-brand">
              <PickyMark class="avatar-glyph" />
            </span>
            <h1 class="page-title" ref={waitTitle} tabIndex={-1}>
              {t("pairApproval.title")}
            </h1>
            <p class="page-body">{t("pairApproval.body")}</p>
            <div class="field-group pair-number" role="group" aria-label={`${t("pairApproval.number")} ${waiting.confirmCode}`}>
              <span class="field-label" aria-hidden="true">{t("pairApproval.number")}</span>
              <span class="code-field" aria-hidden="true">{waiting.confirmCode}</span>
            </div>
            <div class="loading-row" role="status">
              <Spinner />
              <span>{t("pairApproval.waiting")}</span>
            </div>
            <button class="secondary-button" type="button" onClick={cancelWait}>
              {t("pairApproval.cancel")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div class="app-shell">
      <div class="app-topbar app-side-inset" />
      <div class="app-scroll app-side-inset">
        <div class="page">
          <span class="page-brand">
            <PickyMark class="avatar-glyph" />
          </span>
          <h1 class="page-title">{t("pair.title")}</h1>
          {revokedForInactivity && (
            <div class="notice info pair-revoked" role="status">
              <span class="notice-text">
                <span class="notice-title">{t("pair.inactiveRevoked.title")}</span>
                <span class="notice-body">{t("pair.inactiveRevoked.body")}</span>
              </span>
            </div>
          )}
          <p class="page-body">{t("pair.body")}</p>

          {/* Mounted but hidden while idle: the scanner needs the <video> element
              the moment the button is pressed, before the next render. */}
          <div class="scanner" hidden={!scanning.value}>
            <video ref={video} playsInline muted />
            <div class="scanner-frame" />
          </div>

          <div class="field-group">
            <label class="field-label" for="pair-code">
              {t("pair.code.label")}
            </label>
            <input
              ref={codeField}
              id="pair-code"
              class="text-field code-field"
              type="text"
              inputMode="text"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              autoCorrect="off"
              spellcheck={false}
              placeholder="XXXX-XXXX"
              value={formatPairingCode(code.value)}
              onInput={(event) => {
                code.value = normalizePairingCode((event.target as HTMLInputElement).value);
              }}
            />
          </div>

          <div class="field-group">
            <label class="field-label" for="pair-name">
              {t("pair.deviceName.label")}
            </label>
            <input
              id="pair-name"
              class="text-field"
              type="text"
              maxLength={60}
              value={deviceName.value}
              onInput={(event) => {
                deviceName.value = (event.target as HTMLInputElement).value;
              }}
            />
          </div>

          {/* The minutes recount every minute; only the first wording is announced, so a
              screen reader does not read the notice again each time the number changes. */}
          {locked && (
            <div class="notice error">
              <span class="sr-only" role="alert">{lockAnnouncement}</span>
              <span aria-hidden="true">{t("pair.error.locked", lockMinutes)}</span>
            </div>
          )}
          {error.value && <div class="notice error" role="alert">{error.value}</div>}

          <button class="primary-button" type="button" disabled={busy.value || !isCompletePairingCode(code.value)} onClick={() => void submit(code.value)}>
            {t(busy.value ? "pair.connecting" : "pair.submit")}
          </button>

          {/* Secondary on purpose: most people type the code. A Home Screen app
              on iOS keeps its own login, so scanning the Mac's QR with the system
              camera opens Safari instead; scanning in here pairs this app. */}
          <button class="secondary-button" type="button" onClick={() => void toggleScanner()}>
            <CameraIcon size={16} />
            {t(scanning.value ? "pair.scan.stop" : "pair.scan.start")}
          </button>
        </div>
      </div>
    </div>
  );
}
