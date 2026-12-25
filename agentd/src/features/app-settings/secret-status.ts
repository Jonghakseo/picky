import { createSecretStore, type SecretStore } from "../../platform/keychain.js";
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

/**
 * The keys a desktop client may read and write through the Host: those of the speech services it calls itself. A fixed list, so an account
 * added to the store later is not handed out by itself. Not here on purpose: `TELEGRAM_BOT_TOKEN`, which only the Host's remote access uses.
 */
export const SPEECH_SECRET_ACCOUNTS = [
  "GROQ_STT_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_TTS_API_KEY",
  "OPENAI_TTS_API_KEY",
  "OPENAI_STT_API_KEY",
  "ELEVENLABS_TTS_API_KEY",
  "ELEVENLABS_STT_API_KEY",
] as const satisfies readonly SecretAccount[];
export type SpeechSecretAccount = (typeof SPEECH_SECRET_ACCOUNTS)[number];

/** The store of one key. `write` replaces, and `delete` succeeds when there was none. */
export type OpenAppSecret = (account: SpeechSecretAccount) => SecretStore;

/** The key's value as it is used, without the blanks a paste brings along. Undefined when there is none. */
export async function readAppSecret(open: OpenAppSecret, account: SpeechSecretAccount): Promise<string | undefined> {
  return (await open(account).read())?.trim() || undefined;
}

/** `PickyKeychainSecretStore.setSecret`: stores the trimmed value, or deletes the key when nothing is left, and is done only when a read says so. */
export async function writeAppSecret(open: OpenAppSecret, account: SpeechSecretAccount, value: string): Promise<SecretStatus> {
  const store = open(account);
  const trimmed = value.trim();
  if (trimmed === "") await store.delete();
  else await store.write(trimmed);
  if (((await readAppSecret(open, account)) ?? "") !== trimmed) throw new Error("The secret store does not hold what was written.");
  return trimmed === "" ? "notSet" : "set";
}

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

/** The account in this system's store. On macOS the items are the Mac app's own. */
export function openStoredSecret(account: SecretAccount): SecretStore {
  if (macAppOwnsSecrets()) throw new Error("The Mac app keeps these secrets.");
  return createSecretStore({ service: APP_SECRET_SERVICE, account });
}

async function readStoredSecret(account: SecretAccount): Promise<string | undefined> {
  return openStoredSecret(account).read();
}
