import { createSecretStore } from "../../platform/keychain.js";
import { macAppOwnsSecrets } from "../../platform/mac-app-settings.js";
import { PickySecretAccount } from "./swift-enums.generated.js";

/**
 * API keys are not settings: clients keep them in the system's secret store, and the settings only say whether one is there.
 * `unavailable`: this system has no secret store for Picky, or it did not answer.
 */
export type SecretStatus = "set" | "notSet" | "unavailable";
export type SecretAccount = (typeof PickySecretAccount)[number];
export type SecretStatuses = Record<SecretAccount, SecretStatus>;

/** The Mac app's Keychain service, which names the same accounts everywhere. */
export const APP_SECRET_SERVICE = "com.jonghakseo.picky.secrets";

export async function readSecretStatuses(readSecret: (account: SecretAccount) => Promise<string | undefined> = readStoredSecret): Promise<SecretStatuses> {
  const statuses = await Promise.all(PickySecretAccount.map(async (account): Promise<[SecretAccount, SecretStatus]> => {
    try {
      return [account, (await readSecret(account))?.trim() ? "set" : "notSet"];
    } catch {
      return [account, "unavailable"];
    }
  }));
  return Object.fromEntries(statuses) as SecretStatuses;
}

async function readStoredSecret(account: SecretAccount): Promise<string | undefined> {
  if (macAppOwnsSecrets()) throw new Error("The Mac app keeps these secrets.");
  return createSecretStore({ service: APP_SECRET_SERVICE, account }).read();
}
