/** What the GitHub card shows for the Host's state (`PickyGithubCardPresentation`): one line and one main action per state. */
import type { GithubConnectorSnapshot, GithubErrorCode } from "@src/host/github/protocol";
import type { SymbolName } from "../../../icon/Icon";
import { currentLocale, t } from "../../../i18n";
import type { CardLabel, CardLine } from "./connectors";

export type GithubUpdate = GithubConnectorSnapshot;
type LoginSession = NonNullable<GithubUpdate["loginSession"]>;
type GithubFailure = NonNullable<GithubUpdate["failure"]>;

export type GithubAction = "prepare" | "cancelInstall" | "retryInstall" | "login" | "cancelLogin" | "copyCodeAndOpen" | "addScopes" | "recheck";
export function githubActionTitle(action: GithubAction): string {
  return {
    prepare: t("hub.github.action.prepare"), retryInstall: t("hub.plugins.feedback.retry"), cancelInstall: t("common.cancel"), cancelLogin: t("common.cancel"), login: t("hub.github.action.login"),
    copyCodeAndOpen: t("hub.github.action.copyAndOpen"), addScopes: t("hub.github.action.addScopes"), recheck: t("hub.github.action.recheck"),
  }[action];
}
export const isCancel = (action: GithubAction): boolean => action === "cancelInstall" || action === "cancelLogin";
export const githubActionIcon = (action: GithubAction): SymbolName | undefined => (action === "copyCodeAndOpen" ? "arrow.up.right" : undefined);

export interface GithubButton {
  action: GithubAction;
  isBusy?: boolean;
  isEnabled?: boolean;
}
export interface GithubCard {
  label?: CardLabel;
  line?: CardLine;
  /** Without a fraction the bar shows no value. */
  install?: { fraction?: number; text: string };
  panel?: Pick<LoginSession, "purpose" | "code" | "expiresAt">;
  /** The switch, while connected. */
  watching?: boolean;
  /** Which `gh` it runs. */
  tool?: string;
  buttons: GithubButton[];
}

/** Decimal units and one digit for megabytes, as the file manager counts. */
export function bytesText(bytes: number): string {
  const number = (value: number, digits: number): string => new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: digits }).format(value);
  return bytes < 1_000_000 ? `${number(bytes / 1_000, 0)} KB` : `${number(bytes / 1_000_000, 1)} MB`;
}

function installOf(progress: GithubUpdate["install"]): NonNullable<GithubCard["install"]> {
  if (!progress) return { text: t("hub.github.install.starting") };
  if (progress.phase === "verifying") return { text: t("hub.github.install.verifying") };
  if (progress.phase === "installing") return { text: t("hub.github.install.installing") };
  const { receivedBytes: received, totalBytes: total } = progress;
  return total ? { fraction: Math.min(1, received / total), text: t("hub.github.install.downloading", bytesText(received), bytesText(total)) } : { text: t("hub.github.install.downloading.noTotal", bytesText(received)) };
}

function toolText(tool: GithubUpdate["tool"]): string | undefined {
  if (!tool) return undefined;
  const source = { homebrew: t("hub.github.tool.source.homebrew"), path: t("hub.github.tool.source.path"), picky: t("hub.github.tool.source.picky") }[tool.source];
  return tool.version ? t("hub.github.tool.line", tool.version, source) : t("hub.github.tool.line.noVersion", source);
}

/** The Host's own message is English and for the log. */
export function githubFailureText(failure: GithubFailure | undefined, kind: GithubFailure["kind"]): string {
  switch (failure?.code) {
    case "unsupportedPlatform": return t("hub.github.failure.unsupportedPlatform");
    case "downloadFailed": return t("hub.github.failure.downloadFailed");
    // Either way it was not GitHub's build, and it is gone.
    case "checksumMismatch": case "signatureInvalid": return t("hub.github.failure.notVerified");
    case "extractFailed": return t("hub.github.failure.extractFailed");
    case "loginTimedOut": return t("hub.github.failure.loginTimedOut");
    case "toolTooOld": return t("hub.github.failure.toolTooOld");
    case "installFailed": return t("hub.github.failure.installFailed");
    case "loginFailed": return t("hub.github.failure.loginFailed");
    case "statusFailed": return t("hub.github.failure.statusFailed");
    default: return { install: t("hub.github.failure.installFailed"), login: t("hub.github.failure.loginFailed"), status: t("hub.github.failure.statusFailed") }[kind];
  }
}

export type GithubRefusal = Extract<GithubErrorCode, "githubBusy" | "githubToolMissing" | "githubNotSignedIn"> | "other";
export function refusalText(refusal: GithubRefusal): string {
  switch (refusal) {
    case "githubBusy": return t("hub.github.commandError.busy");
    case "githubToolMissing": return t("hub.github.commandError.toolMissing");
    case "githubNotSignedIn": return t("hub.github.commandError.notSignedIn");
    default: return t("hub.github.commandError.other");
  }
}

function connectedLine({ throttledUntil, throttleMode, accountChanged }: GithubUpdate, now: number): CardLine | undefined {
  const until = throttledUntil === undefined ? NaN : Date.parse(throttledUntil);
  const time = until > now ? new Intl.DateTimeFormat(currentLocale(), { hour: "numeric", minute: "2-digit" }).format(until) : undefined;
  const isStopped = throttleMode === "stopped";
  // A stopped watch says more than a changed account; a slower one says less.
  if (time !== undefined && isStopped) return { tone: "neutral", text: t("hub.github.status.throttled.stopped", time) };
  if (accountChanged) return { tone: "neutral", text: t("hub.github.status.accountChanged", accountChanged.from, accountChanged.to) };
  return time === undefined ? undefined : { tone: "neutral", text: t("hub.github.status.throttled", time) };
}

/** `watching` is the position the user just chose, until the Host confirms it. */
export function githubCard(update: GithubUpdate | undefined, { refusal, watching, now }: { refusal?: GithubRefusal; watching?: boolean; now: number }): GithubCard {
  const waiting = (text: string): CardLabel => ({ icon: "arrow.triangle.2.circlepath", tone: "tertiary", text });
  if (!update || update.state === "checking") return { label: waiting(t("hub.github.state.checking")), line: { tone: "neutral", text: t("hub.github.status.checking") }, buttons: [] };
  const refused: CardLine | undefined = refusal && { tone: "error", text: refusalText(refusal) };
  const tool = toolText(update.tool);
  const { login, failure, loginSession: session } = update;
  const loginFailure: CardLine | undefined = failure?.kind === "login" ? { tone: "error", text: githubFailureText(failure, "login") } : undefined;
  switch (update.state) {
    case "notInstalled": return { line: refused ?? { tone: "neutral", text: t("hub.github.status.notInstalled") }, buttons: [{ action: "prepare" }] };
    case "installing": return { label: waiting(t("hub.github.state.connecting")), line: refused, install: installOf(update.install), buttons: [{ action: "prepare", isBusy: true }, { action: "cancelInstall" }] };
    case "installFailed": return { line: refused ?? { tone: "error", text: githubFailureText(failure, "install") }, buttons: [{ action: "retryInstall" }] };
    case "signedOut": return { line: refused ?? loginFailure ?? { tone: "neutral", text: t("hub.github.status.signedOut") }, tool, buttons: [{ action: "login" }] };
    case "signingIn": return {
      label: waiting(session?.purpose === "scopes" ? t("hub.github.state.addingScopes") : t("hub.github.state.connecting")), line: refused, panel: session, tool,
      buttons: [{ action: "copyCodeAndOpen", isEnabled: session?.code !== undefined && session.url !== undefined }, { action: "cancelLogin" }],
    };
    case "missingScopes": return {
      label: { icon: "person.badge.key", tone: "warning", text: t("hub.github.state.missingScopes") }, tool, buttons: [{ action: "addScopes" }],
      line: refused ?? loginFailure ?? { tone: "warning", text: login ? t("hub.github.status.missingScopes.account", login) : t("hub.github.status.missingScopes") },
    };
    case "connected": return {
      label: { icon: "checkmark.circle.fill", tone: "success", ...(login ? { text: `@${login}`, spoken: t("hub.github.state.connected.account", login) } : { text: t("hub.connectors.state.connected") }) },
      // No way to sign out: `gh` is the user's own, and Pickles use it too.
      line: refused ?? connectedLine(update, now), watching: watching ?? update.watching, tool, buttons: [],
    };
    case "statusFailed": return { label: { icon: "exclamationmark.triangle.fill", tone: "warning", text: t("hub.github.state.statusFailed") }, line: refused ?? { tone: "error", text: githubFailureText(failure, "status") }, tool, buttons: [{ action: "recheck" }] };
  }
}

/** "4:12", down to 0:00. */
export function remainingText(until: string, now: number): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(until) - now) / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The page to open for a code: GitHub's own, over https, or none. */
export function devicePage(session: Pick<LoginSession, "url"> | undefined): string | undefined {
  if (!session?.url || !URL.canParse(session.url)) return undefined;
  const { protocol, hostname, href } = new URL(session.url);
  return protocol === "https:" && hostname === "github.com" ? href : undefined;
}
