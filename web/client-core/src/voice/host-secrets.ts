/**
 * The speech services' API keys, which stay in the system's secret store. Only the Host opens it: it answers a desktop client that asks
 * for one key, and tells everybody else no more than whether it is set (`secrets` of the settings).
 */
import { HostCommandError } from "../host/errors";
import type { HostClient } from "../host/host-client";
import type { Log } from "../log";
import type { SecretPort, VoiceSecretAccount } from "./voice-settings";

export class HostSecrets implements SecretPort {
  constructor(private readonly host: Pick<HostClient, "request">, private readonly log: Log) {}

  /** As the Mac reads a Keychain that refuses: such a key counts as not set. Without a connection it is unknown, and this throws. */
  async read(account: VoiceSecretAccount): Promise<string | undefined> {
    try {
      const { value } = await this.host.request({ type: "readAppSecret", account });
      return typeof value === "string" ? value : undefined;
    } catch (error) {
      if (!(error instanceof HostCommandError)) throw error;
      this.log("an API key could not be read", { account, code: error.code });
      return undefined;
    }
  }
}
