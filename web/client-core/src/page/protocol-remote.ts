/**
 * The Remote access page's part of the page protocol. The Host runs remote access; the settings (`remoteAccess`) go through
 * `settings.change`. One-time links never reach a page: client-core has the shell open them.
 */
import type { RemoteAccessState, RemoteActivity } from "@src/host/remote-access-protocol";

export type { RemoteAccessState, RemoteActivity };

export interface RemoteTopicState {
  /** Null until the Host sent it, and for good with a Host that does not run remote access itself or for a client that is not the user's desktop. */
  access: RemoteAccessState | null;
}

export interface RemoteActivityState {
  /** Null until `remote.activity.reload`. Newest first. */
  activity: RemoteActivity | null;
}

type Plain = { args: Record<string, never>; result: null };

/** Each is done when the Host took it; what came of it is in the topic. Refused with the Host's code (`remoteAccessNotSent`, ...). */
export interface RemoteCommands {
  "remote.restartGateway": Plain;
  "remote.openInBrowser": Plain;
  /** The page opened, or its window came to the front. */
  "remote.recheckTools": Plain;
  "remote.tailscale.recheck": Plain;
  "remote.tailscale.openApp": Plain;
  "remote.tailscale.openDownload": Plain;
  "remote.tailscale.serve": { args: { enabled: boolean }; result: null };
  "remote.quickTunnel.restart": Plain;
  "remote.quickTunnel.recheck": Plain;
  "remote.quickTunnel.dismissChange": Plain;
  "remote.releaseLock": Plain;
  "remote.revokeDevice": { args: { deviceId: string }; result: null };
  "remote.renameDevice": { args: { deviceId: string; name: string }; result: null };
  "remote.pairing.start": Plain;
  /** `requestId` of the request the user saw. */
  "remote.pairing.decide": { args: { requestId: string; approve: boolean }; result: null };
  "remote.pairing.close": Plain;
  "remote.telegram.saveToken": { args: { token: string }; result: null };
  "remote.telegram.removeToken": Plain;
  "remote.telegram.requestLink": Plain;
  "remote.telegram.openLink": Plain;
  "remote.telegram.approve": { args: { code: string }; result: null };
  "remote.telegram.dismissApproval": Plain;
  "remote.telegram.disconnectOwner": Plain;
  "remote.telegram.answerConfirmation": { args: { confirmationId: number; isConfirmed: boolean }; result: null };
  "remote.activity.reload": Plain;
  "remote.activity.loadMore": Plain;
  "remote.activity.filter": { args: { deviceId?: string }; result: null };
}
