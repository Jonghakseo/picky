/** The Remote access page. The Host does the work; `remote` and `remoteActivity` show what came of it. */
import { z } from "zod";
import type { CommandArgs, CommandName } from "../page/protocol";
import { Id, Nothing, sendToHost, type Rows } from "./context";

/** Tailscale's own program may take its time, and turning Serve on asks its service. */
const REMOTE_TIMEOUT_MS = 60_000;

type RemoteCommand = Extract<CommandName, `remote.${string}`>;
type PlainCommand = { [N in RemoteCommand]: Record<string, never> extends CommandArgs<N> ? (CommandArgs<N> extends Record<string, never> ? N : never) : never }[RemoteCommand];

const PLAIN: Record<PlainCommand, string> = {
  "remote.restartGateway": "restartRemoteGateway",
  "remote.openInBrowser": "openRemoteInBrowser",
  "remote.recheckTools": "recheckRemoteTools",
  "remote.tailscale.recheck": "recheckTailscale",
  "remote.tailscale.openApp": "openTailscaleApp",
  "remote.tailscale.openDownload": "openTailscaleDownload",
  "remote.quickTunnel.restart": "restartQuickTunnel",
  "remote.quickTunnel.recheck": "recheckQuickTunnel",
  "remote.quickTunnel.dismissChange": "dismissQuickTunnelChange",
  "remote.releaseLock": "releaseRemoteLock",
  "remote.pairing.start": "startRemotePairing",
  "remote.pairing.close": "closeRemotePairing",
  "remote.telegram.removeToken": "removeTelegramToken",
  "remote.telegram.requestLink": "requestTelegramOwnerLink",
  "remote.telegram.openLink": "openTelegramOwnerLink",
  "remote.telegram.dismissApproval": "dismissTelegramApproval",
  "remote.telegram.disconnectOwner": "disconnectTelegramOwner",
  "remote.activity.reload": "reloadRemoteActivity",
  "remote.activity.loadMore": "loadMoreRemoteActivity",
};

/** A command whose arguments are the Host's. */
function row<A extends object>(type: string, args: z.ZodType<A>) {
  return { args, run: (values: A, context: Parameters<typeof sendToHost>[0]) => sendToHost(context, { type, ...values }, REMOTE_TIMEOUT_MS) };
}

const plainRows: Rows<PlainCommand> = Object.fromEntries(Object.entries(PLAIN).map(([name, type]) => [name, row(type, Nothing)])) as Record<PlainCommand, ReturnType<typeof row<Record<string, never>>>>;

export const REMOTE_ROWS: Rows<RemoteCommand> = {
  ...plainRows,
  "remote.tailscale.serve": row("setTailscaleServe", z.object({ enabled: z.boolean() })),
  "remote.revokeDevice": row("revokeRemoteDevice", z.object({ deviceId: Id })),
  "remote.renameDevice": row("renameRemoteDevice", z.object({ deviceId: Id, name: z.string().max(200) })),
  "remote.pairing.decide": row("decideRemotePairing", z.object({ requestId: Id, approve: z.boolean() })),
  "remote.telegram.saveToken": row("saveTelegramToken", z.object({ token: z.string().max(512) })),
  "remote.telegram.approve": row("approveTelegramOwner", z.object({ code: z.string().max(10_000) })),
  "remote.telegram.answerConfirmation": row("answerTelegramConfirmation", z.object({ confirmationId: z.number().int(), isConfirmed: z.boolean() })),
  "remote.activity.filter": row("filterRemoteActivity", z.object({ deviceId: Id.optional() })),
};
