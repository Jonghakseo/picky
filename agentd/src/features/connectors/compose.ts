import { join } from "node:path";
import { createSecretStore, type SecretStore } from "../../platform/keychain.js";
import { FileConnectorMemory } from "./connector-state-file.js";
import { ConnectorsService, type NotionMcpAdminPort } from "./connectors-service.js";
import { GoogleAccount } from "./google-account.js";
import { resolveGoogleOAuthClient } from "./google-client-config.js";
import { GoogleOAuthBroker } from "./google-oauth.js";

/** Keychain item that holds the Google account's tokens. */
export const CONNECTORS_KEYCHAIN_SERVICE = "com.jonghakseo.picky.connectors";
export const GOOGLE_KEYCHAIN_ACCOUNT = "google";

/** The primary daemon's connectors: the real secret store, Google's real endpoints, and a small memory file under `Core/`. */
export function createConnectorsService(options: { appSupportDir: string; notion: NotionMcpAdminPort }): ConnectorsService {
  const broker = new GoogleOAuthBroker();
  let secrets: SecretStore | undefined;
  const account = new GoogleAccount({
    // Created on first use, so a platform without a secret store reports itself on the card instead of failing at startup.
    secrets: () => (secrets ??= createSecretStore({ service: CONNECTORS_KEYCHAIN_SERVICE, account: GOOGLE_KEYCHAIN_ACCOUNT })),
    broker,
    client: () => resolveGoogleOAuthClient(),
    onChange: () => service.notifyChanged("google"),
  });
  const service: ConnectorsService = new ConnectorsService({
    notion: options.notion,
    google: { account, broker },
    memory: new FileConnectorMemory(join(options.appSupportDir, "Core", "connectors.json")),
  });
  return service;
}
