/**
 * How a Pickle's daemon reaches the primary's deciding service. The primary asks its own service; a child asks the primary over
 * the Host's session endpoint (a command without a `sessionId` goes to the primary), the way a Pickle asks for its name.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadCliConnection, type PickyCliConnection } from "../../cli/connection-loader.js";
import { sendCommand } from "../../cli/ws-client.js";
import { PICKLE_INPUT_ROUTE_TIMEOUT_MS, type PickleInputRouteSource, type PickleInputRouteSuggestion } from "../../domain/pickle-input-route.js";

export interface RemotePickleInputRoutesOptions {
  appSupportDir?: string;
  loadConnection?: (appSupportDir?: string) => Promise<PickyCliConnection>;
  send?: typeof sendCommand;
}

export class RemotePickleInputRoutes implements PickleInputRouteSource {
  private readonly loadConnection: (appSupportDir?: string) => Promise<PickyCliConnection>;
  private readonly send: typeof sendCommand;

  constructor(private readonly options: RemotePickleInputRoutesOptions = {}) {
    this.loadConnection = options.loadConnection ?? loadCliConnection;
    this.send = options.send ?? sendCommand;
  }

  async suggest(message: string, activity: string): Promise<PickleInputRouteSuggestion> {
    const connection = await this.loadConnection(this.options.appSupportDir);
    const event = await this.send(connection, { type: "classifyPickleInput", message, activity }, {
      matchEvent: (candidate, commandId) => (candidate.type === "pickleInputRouteResult" && candidate.commandId === commandId ? candidate : null),
      // The primary gives up first and says why.
      timeoutMs: PICKLE_INPUT_ROUTE_TIMEOUT_MS + 2_000,
    });
    if (event.type !== "pickleInputRouteResult") throw new Error("Unexpected reply to classifyPickleInput");
    if (!event.ok) throw new Error(event.error || "The primary could not decide how to deliver the message.");
    if (event.skipped) return { skipped: event.skipped };
    if (!event.route) throw new Error("The primary answered without a delivery.");
    return { route: event.route };
  }
}

/** Waits for the primary's service, which is composed after the Pickle runtime. */
export class LazyPickleInputRoutes implements PickleInputRouteSource {
  constructor(private readonly current: () => PickleInputRouteSource | undefined) {}

  suggest(message: string, activity: string, signal?: AbortSignal): Promise<PickleInputRouteSuggestion> {
    const source = this.current();
    if (!source) return Promise.reject(new Error("Auto delivery is not ready yet."));
    return source.suggest(message, activity, signal);
  }
}

/**
 * Whether the plugin is on, read from the primary's core settings file (`<app support>/Core/settings.json`, which holds only the
 * keys a client set; the default is off). A Pickle's daemon reads it before every send, so with the plugin off a send never
 * waits for the primary.
 */
export async function pickleAutoRouteEnabled(appSupportDir: string): Promise<boolean> {
  try {
    const file = JSON.parse(await readFile(join(appSupportDir, "Core", "settings.json"), "utf8")) as { settings?: Record<string, unknown> };
    return file.settings?.["pickleAgent.autoRoute"] === true;
  } catch {
    return false;
  }
}

/** Asks `inner` only while the plugin is on. */
export class GatedPickleInputRoutes implements PickleInputRouteSource {
  constructor(private readonly enabled: () => Promise<boolean>, private readonly inner: PickleInputRouteSource) {}

  async suggest(message: string, activity: string, signal?: AbortSignal): Promise<PickleInputRouteSuggestion> {
    if (!(await this.enabled())) return { skipped: "disabled" };
    return this.inner.suggest(message, activity, signal);
  }
}
