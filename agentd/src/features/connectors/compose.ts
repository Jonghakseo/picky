import { join } from "node:path";
import { createSecretStore, type SecretStore } from "../../platform/keychain.js";
import { FileConnectorMemory } from "./connector-state-file.js";
import { GmailClientStore } from "./gmail-client.js";
import { ConnectorsService, type NotionMcpAdminPort } from "./connectors-service.js";
import { GoogleAccount } from "./google-account.js";
import { resolveGoogleOAuthClient } from "./google-client-config.js";
import { GMAIL_SERVICES, WORKSPACE_SERVICES } from "./google-services.js";
import { GoogleOAuthBroker } from "./google-oauth.js";

/** Keychain item that holds the Google account's tokens. */
export const CONNECTORS_KEYCHAIN_SERVICE = "com.jonghakseo.picky.connectors";
export const GOOGLE_KEYCHAIN_ACCOUNT = "google";
/** Gmail's tokens, from the user's own OAuth client. */
export const GMAIL_KEYCHAIN_ACCOUNT = "gmail";
/** The user's own Gmail OAuth client. */
export const GMAIL_CLIENT_KEYCHAIN_ACCOUNT = "gmail-client";

/** The primary daemon's connectors: the real secret store, Google's real endpoints, and a small memory file under `Core/`. */
export function createConnectorsService(options: { appSupportDir: string; notion: NotionMcpAdminPort }): ConnectorsService {
  const broker = new GoogleOAuthBroker();
  let secrets: SecretStore | undefined;
  let gmailSecrets: SecretStore | undefined;
  let gmailClientSecrets: SecretStore | undefined;
  const account = new GoogleAccount({
    id: "google",
    services: WORKSPACE_SERVICES,
    // Created on first use, so a platform without a secret store reports itself on the card instead of failing at startup.
    secrets: () => (secrets ??= createSecretStore({ service: CONNECTORS_KEYCHAIN_SERVICE, account: GOOGLE_KEYCHAIN_ACCOUNT })),
    broker,
    client: () => resolveGoogleOAuthClient(),
    onChange: () => service.notifyChanged("google"),
  });
  const gmailClients = new GmailClientStore(() => (gmailClientSecrets ??= createSecretStore({ service: CONNECTORS_KEYCHAIN_SERVICE, account: GMAIL_CLIENT_KEYCHAIN_ACCOUNT })));
  const gmailAccount = new GoogleAccount({
    id: "gmail",
    services: GMAIL_SERVICES,
    secrets: () => (gmailSecrets ??= createSecretStore({ service: CONNECTORS_KEYCHAIN_SERVICE, account: GMAIL_KEYCHAIN_ACCOUNT })),
    broker,
    client: () => gmailClients.client(),
    onChange: () => service.notifyChanged("gmail"),
  });
  const service: ConnectorsService = new ConnectorsService({
    notion: options.notion,
    google: { account, broker },
    gmail: { account: gmailAccount, clients: gmailClients },
    memory: new FileConnectorMemory(join(options.appSupportDir, "Core", "connectors.json")),
  });
  return service;
}
