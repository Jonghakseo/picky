/** What the Remote access page is given and asks for (`PickyRemoteAccessController`). Times are milliseconds since 1970. */
import type { AppSettings } from "@src/features/app-settings/catalog.generated";

export type RemoteSettings = AppSettings["remoteAccess"];
export type Entrance = RemoteSettings["entrance"];
export type Ingress = "local" | "tailscale" | "cloudflare";
export type GatewayState = { kind: "stopped" | "starting" | "running" } | { kind: "failed"; reason: string };

export interface RemoteDevice {
  id: string;
  name: string;
  isLocal: boolean;
  isOnline: boolean;
  pushEnabled: boolean;
  lastSeenAt?: number;
  lastOrigin?: string;
  /** When a quiet device is removed by itself. */
  autoRevokeAt?: number;
}

export interface TailscaleState {
  setup: "connected" | "notConnected" | "notInstalled";
  /** The computer's MagicDNS name. */
  name?: string;
  isServing: boolean;
  isBusy: boolean;
  /** Without an app the user signs in from a terminal. */
  canOpenApp: boolean;
  /** The command's own words: they carry the link that turns certificates on. */
  error?: string;
}

export interface QuickTunnel {
  state: { kind: "notInstalled" | "starting" | "stopped" } | { kind: "running"; url: string } | { kind: "failed"; reason: string };
  /** The HTTP status of an answer at the address that was not Picky's. Absent while it reaches Picky or could not be checked. */
  strangerStatus?: number;
  isRechecking: boolean;
  /** Phones were paired at another address. */
  addressChanged: boolean;
}

export type PairingEnd = "paired" | "expired" | "exhausted" | "cancelled" | "rejected" | "approvalExpired" | "withdrawn" | "unclaimed";
export interface PairingSession {
  code: string;
  expiresAt: number;
  /** The gateway's own address with the code in it. */
  url?: string;
}
export interface ApprovalRequest {
  requestId: string;
  deviceName: string;
  browser: string;
  ingress?: Ingress;
  ip: string;
  /** The phone shows the same number. */
  confirmCode: string;
  /** The code was entered a second time while this request waited. */
  isContested: boolean;
}
export type Pairing =
  | { kind: "idle" }
  | { kind: "waiting"; session: PairingSession }
  | { kind: "approval"; request: ApprovalRequest }
  | { kind: "connecting" }
  | { kind: "ended"; reason: PairingEnd; deviceName?: string };

export interface RemoteLock {
  isLocked: boolean;
  lockedAt?: number;
  by?: { kind: "device"; name: string; ingress?: Ingress; ip: string } | { kind: "messenger" };
  isUnreadable: boolean;
  /** The lock is not on disk yet, so a restart could undo it. */
  isUnsaved: boolean;
}

export interface Person {
  name: string;
  username?: string;
}
export type MessengerFailure = "unauthorized" | "conflict" | "rateLimited" | "network" | "invalidCredential" | "failed";
export interface MessengerStatus {
  state: "off" | "tokenRequired" | "connecting" | "awaitingOwner" | "connected" | "reconnecting" | "failed";
  account?: Person;
  owner?: Person;
  failure?: MessengerFailure;
  /** Accounts that got a connection code. */
  candidates: readonly Person[];
}
export type ApprovalResult = "approved" | "wrongCode" | "expired" | "exhausted" | "noCandidate" | "unavailable";
export type ConfirmationKind = "turnOn" | "replaceBot" | "replaceBotAndTurnOn";

export interface TelegramState {
  hasToken: boolean;
  /** The gateway's last report; absent while none is connected. */
  status?: MessengerStatus;
  ownerLink?: { url: string; expiresAt: number };
  isRequestingLink: boolean;
  linkUnavailable?: "hasOwner" | "notConnected";
  isApproving: boolean;
  approval?: ApprovalResult;
  /** `picky telegram-connect` waits for an answer. A new request has a new id. */
  confirmation?: { id: number; kind: ConfirmationKind };
}

/** One line of the gateway's audit log. */
export interface ActivityEntry {
  id: string;
  at: number;
  action: string;
  fields: Readonly<Record<string, unknown>>;
}

export interface RemoteData {
  gateway: GatewayState;
  isHubConnected: boolean;
  /** The Host outlives the app and keeps the gateway open. */
  isRunByBackgroundHost: boolean;
  /** What a phone opens; absent while the entrance has no address. */
  publicUrl?: string;
  localUrl: string;
  isOpeningBrowser: boolean;
  /** Phone dictation needs the system's leave: `ask` while the question is open, `blocked` after a no. */
  speechPermission?: "ask" | "blocked";
  isRequestingSpeech: boolean;
  tailscale: TailscaleState;
  quickTunnel: QuickTunnel;
  devices: readonly RemoteDevice[];
  lock?: RemoteLock;
  /** Lifting the lock was not written down. */
  releaseUnsaved: boolean;
  isReleasing: boolean;
  pairing: Pairing;
  /** Why a new code took a request's place. */
  pairingNotice?: PairingEnd;
  telegram: TelegramState;
  activity: { entries: readonly ActivityEntry[]; hasMore: boolean; isLoading: boolean; deviceFilter?: string };
  /** This computer's title for a Pickle. */
  roomTitles: Readonly<Record<string, string>>;
}

export interface RemoteActions {
  /** Narrow edits of `remoteAccess`. Resolves to words about a refusal, or undefined. */
  change(changes: { path: string[]; value: string | boolean }[]): Promise<string | undefined>;
  restartGateway(): void;
  openInBrowser(): void;
  requestSpeech(): void;
  openSpeechSettings(): void;
  /** Looks for Tailscale and cloudflared again: the page was opened, or the window came to the front. */
  recheckTools(): void;
  tailscale: { recheck(): void; openApp(): void; openDownload(): void; serve(isOn: boolean): void };
  quickTunnel: { restart(): void; recheck(): void; dismissChange(): void };
  releaseLock(): void;
  revokeDevice(id: string): void;
  pairing: {
    start(): void;
    /** `requestId` of the request the user saw. */
    decide(requestId: string, connects: boolean): void;
    /** The sheet has closed: a live code or request ends. After Connect the device still comes in. */
    close(): void;
  };
  telegram: {
    /** `invalid`: not the shape of a bot token. `notSaved`: the system's key store refused. */
    saveToken(token: string): Promise<"saved" | "invalid" | "notSaved">;
    removeToken(): void;
    requestLink(): void;
    openLink(): void;
    /** True when the code was sent. */
    approve(code: string): Promise<boolean>;
    dismissApproval(): void;
    disconnectOwner(): void;
    answerConfirmation(id: number, isConfirmed: boolean): void;
  };
  activity: { reload(): void; loadMore(): void; filter(deviceId: string | undefined): void };
}
