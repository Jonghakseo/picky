/**
 * The user's own OAuth client for Gmail (docs/connectors.md "Gmail").
 *
 * Gmail's scopes are restricted: a client shared by many users needs a yearly security assessment (CASA) before Google
 * verifies it. A client the user creates in their own Google Cloud project serves only them, so Picky connects Gmail
 * through that client and keeps it here. Google does not treat a desktop app's client secret as confidential (RFC 8252
 * public client), but it is the user's, so it lives in the OS secret store next to the tokens, not in a plain file.
 */
import type { SecretStore } from "../../platform/keychain.js";
import type { GoogleOAuthClient } from "./google-client-config.js";

export interface GmailClientRecord {
  version: 1;
  clientId: string;
  clientSecret?: string;
  /** The Google Cloud project named in the client file, shown on the card. */
  projectId?: string;
}

export type GmailClientFileError = "invalidClientFile" | "wrongClientType";

export class GmailClientFileRejected extends Error {
  constructor(readonly code: GmailClientFileError, message: string) {
    super(message);
    this.name = "GmailClientFileRejected";
  }
}

const CLIENT_ID_PATTERN = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;

/**
 * Reads the `client_secret_….json` Google Cloud gives for an OAuth client. Only a desktop app client (`installed`) works
 * with Picky's loopback sign-in; a web application client (`web`) is refused with `wrongClientType`.
 */
export function parseGmailClientFile(text: string): GmailClientRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GmailClientFileRejected("invalidClientFile", "The file is not JSON.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new GmailClientFileRejected("invalidClientFile", "The file is not a Google OAuth client file.");
  }
  const file = parsed as { installed?: unknown; web?: unknown };
  const installed = file.installed;
  if (typeof installed !== "object" || installed === null) {
    if (typeof file.web === "object" && file.web !== null) {
      throw new GmailClientFileRejected("wrongClientType", "This is a web application client. Create a desktop app client instead.");
    }
    throw new GmailClientFileRejected("invalidClientFile", "The file is not a Google OAuth client file.");
  }
  const fields = installed as { client_id?: unknown; client_secret?: unknown; project_id?: unknown };
  const clientId = typeof fields.client_id === "string" ? fields.client_id.trim() : "";
  if (!CLIENT_ID_PATTERN.test(clientId)) {
    throw new GmailClientFileRejected("invalidClientFile", "The file has no valid Google OAuth client id.");
  }
  const clientSecret = typeof fields.client_secret === "string" && fields.client_secret.trim() !== "" ? fields.client_secret.trim() : undefined;
  const projectId = typeof fields.project_id === "string" && fields.project_id.trim() !== "" ? fields.project_id.trim() : undefined;
  return { version: 1, clientId, ...(clientSecret ? { clientSecret } : {}), ...(projectId ? { projectId } : {}) };
}

export class GmailClientStore {
  constructor(private readonly secrets: () => SecretStore) {}

  async load(): Promise<GmailClientRecord | undefined> {
    const raw = await this.secrets().read();
    if (raw === undefined) return undefined;
    try {
      const parsed = JSON.parse(raw) as GmailClientRecord;
      return parsed.version === 1 && typeof parsed.clientId === "string" ? parsed : undefined;
    } catch {
      return undefined;
    }
  }

  /** The client for sign-in and refresh. Undefined when none is saved or the store cannot be read. */
  async client(): Promise<GoogleOAuthClient | undefined> {
    const record = await this.load().catch(() => undefined);
    if (!record) return undefined;
    return record.clientSecret ? { clientId: record.clientId, clientSecret: record.clientSecret } : { clientId: record.clientId };
  }

  async save(record: GmailClientRecord): Promise<void> {
    await this.secrets().write(JSON.stringify(record));
  }
}
