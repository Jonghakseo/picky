/**
 * Private extension loaded into every Picky Task worker process: Google tools that only read (a document, a sheet's cells, the
 * calendar, the Drive files Picky can see), for the services the user connected in Hub (docs/connectors.md).
 *
 * A worker runs with nobody there to answer, so it gets no tool that changes the user's Google account and no Gmail tool: mail is
 * the one service the user can ask to confirm call by call. The worker holds no sign-in: like a Pickle's daemon it asks the primary
 * for a short-lived token over the Host's session endpoint, per call, and the primary answers only for what the user allowed.
 * Without a running Picky, or without a Google connection, no tool is registered and the worker runs as before.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { RemoteConnectorsAccess, type ConnectorsAccess } from "../../features/connectors/access.js";
import { isUnattendedGoogleTool } from "../../features/connectors/google-tools.js";
import { registerGoogleTools, type PickyConnectorsExtensionOptions } from "../picky-connectors-extension.js";
import { ENV_TASK_APP_SUPPORT_DIR } from "./protocol.js";

export function registerWorkerGoogleTools(pi: Pick<ExtensionAPI, "registerTool" | "on">, access: ConnectorsAccess, options: Pick<PickyConnectorsExtensionOptions, "fetch"> = {}): Promise<void> {
  return registerGoogleTools(pi, access, { ...options, allow: isUnattendedGoogleTool });
}

export default async function pickyTaskWorkerGoogle(pi: ExtensionAPI): Promise<void> {
  const appSupportDir = process.env[ENV_TASK_APP_SUPPORT_DIR]?.trim();
  await registerWorkerGoogleTools(pi, new RemoteConnectorsAccess(appSupportDir ? { appSupportDir } : {}));
}
