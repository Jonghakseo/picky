/**
 * How a Pickle's daemon reaches the primary's naming service. The primary asks its own service; a child asks the primary over the
 * Host's session endpoint (a command without a `sessionId` goes to the primary), the way Google tools get their token.
 */
import { loadCliConnection, type PickyCliConnection } from "../../cli/connection-loader.js";
import { sendCommand } from "../../cli/ws-client.js";
import type { PickleTitleSource, PickleTitleSuggestion } from "../../domain/pickle-title.js";
import { PICKLE_TITLE_TIMEOUT_MS } from "./handlers.js";

export interface RemotePickleTitlesOptions {
  appSupportDir?: string;
  loadConnection?: (appSupportDir?: string) => Promise<PickyCliConnection>;
  send?: typeof sendCommand;
}

export class RemotePickleTitles implements PickleTitleSource {
  private readonly loadConnection: (appSupportDir?: string) => Promise<PickyCliConnection>;
  private readonly send: typeof sendCommand;

  constructor(private readonly options: RemotePickleTitlesOptions = {}) {
    this.loadConnection = options.loadConnection ?? loadCliConnection;
    this.send = options.send ?? sendCommand;
  }

  async suggest(message: string, _signal?: AbortSignal, earlier: readonly string[] = []): Promise<PickleTitleSuggestion> {
    const connection = await this.loadConnection(this.options.appSupportDir);
    const event = await this.send(connection, { type: "generatePickleTitle", message, ...(earlier.length > 0 ? { earlier: [...earlier] } : {}) }, {
      matchEvent: (candidate, commandId) => (candidate.type === "pickleTitleResult" && candidate.commandId === commandId ? candidate : null),
      // The primary gives up first and says why.
      timeoutMs: PICKLE_TITLE_TIMEOUT_MS + 5_000,
    });
    if (event.type !== "pickleTitleResult") throw new Error("Unexpected reply to generatePickleTitle");
    if (!event.ok) throw new Error(event.error || "The primary could not name the Pickle.");
    if (event.skipped) return { skipped: event.skipped };
    if (!event.title) throw new Error("The primary answered without a name.");
    return { title: event.title };
  }
}

/** Waits for the primary's service, which is composed after the Pickle runtime. */
export class LazyPickleTitles implements PickleTitleSource {
  constructor(private readonly current: () => PickleTitleSource | undefined) {}

  suggest(message: string, signal?: AbortSignal, earlier?: readonly string[]): Promise<PickleTitleSuggestion> {
    const source = this.current();
    if (!source) return Promise.reject(new Error("Pickle names are not ready yet."));
    return source.suggest(message, signal, earlier);
  }
}
