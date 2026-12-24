import { readFile } from "node:fs/promises";
import type { Command } from "commander";
import { resolvePathArgument } from "../platform/path-argument.js";

/**
 * `picky gmail-client` and `picky gmail-connect` (docs/connectors.md "Gmail"). A Pickle that set up the user's own Google Cloud
 * OAuth client for Gmail hands the downloaded client file to Picky, then runs the Gmail sign-in and opens the printed URL in the
 * user's browser. The Hub's Gmail card does the same by hand.
 */

/** The longest client file accepted; Google's are under 1 KB. Matches the wire schema's limit. */
const MAX_CLIENT_FILE_CHARS = 20_000;

export class GmailCliInputError extends Error {}

/** What `connectorOperationCompleted` carries back for the Gmail connector. */
export interface GmailOperationResult {
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
  connector?: { state?: string; account?: string; clientProjectId?: string };
}

export interface GmailCliDeps {
  /**
   * Sends one command through the Host's session endpoint. `matchEvent` sees every event for the command and resolves the
   * call with the first non-null value.
   */
  send<T>(command: { type: string; [key: string]: unknown }, matchEvent: (event: unknown, commandId: string) => T | null, timeoutMs: number): Promise<T>;
  run(action: () => Promise<void>): Promise<void>;
  fail(message: string, code: number): never;
}

export async function readGmailClientFile(file: string, cwd: string): Promise<string> {
  const resolved = resolvePathArgument(cwd, file);
  let text: string;
  try {
    text = await readFile(resolved, "utf8");
  } catch {
    throw new GmailCliInputError(`Cannot read ${resolved}.`);
  }
  if (text.trim() === "") throw new GmailCliInputError(`${resolved} is empty.`);
  if (text.length > MAX_CLIENT_FILE_CHARS) throw new GmailCliInputError(`${resolved} is too large to be a Google OAuth client file.`);
  return text;
}

/** Matches the operation result of one Gmail command, and reports the sign-in URL on the way. */
export function matchGmailOperation(operation: "setClient" | "connect", onAuthUrl?: (url: string) => void) {
  return (event: unknown, commandId: string): GmailOperationResult | null => {
    if (typeof event !== "object" || event === null) return null;
    const candidate = event as { type?: unknown; requestId?: unknown; operation?: unknown; url?: unknown };
    if (candidate.requestId !== commandId) return null;
    if (candidate.type === "connectorAuthUrlRequested" && typeof candidate.url === "string") {
      onAuthUrl?.(candidate.url);
      return null;
    }
    if (candidate.type !== "connectorOperationCompleted" || candidate.operation !== operation) return null;
    return event as GmailOperationResult;
  };
}

/** Sentences for the codes a Gmail command can end with. The Pickle reads them, so they say what to do next. */
export function gmailFailureMessage(result: GmailOperationResult): string {
  switch (result.errorCode) {
    case "wrongClientType": return "This is not a desktop app client. In Google Cloud, create an OAuth client of type \"Desktop app\" and use its JSON file.";
    case "invalidClientFile": return "This file is not a Google OAuth client file. Download the JSON of the desktop app client from Google Cloud.";
    case "clientNotConfigured": return "No Gmail client is saved yet. Run `picky gmail-client <client_secret.json>` first.";
    case "alreadyConnecting": return "A Gmail sign-in is already waiting. Finish or cancel it first.";
    case "cancelled": return "The Gmail sign-in was cancelled.";
    case "timeout": return "Nobody finished the Gmail sign-in in the browser within 5 minutes. Google may also have blocked it (for example, a work account whose administrator blocks unverified apps). Check the browser tab, tell the user what it shows, and run `picky gmail-connect` again only if the sign-in can still go ahead.";
    case "denied": return "Access was declined on Google's consent page.";
    case undefined: default: return result.errorMessage ?? "Gmail could not be set up.";
  }
}

/**
 * Why `gmail-connect` must not report success, or undefined when Gmail is connected. A sign-in that went through with one of
 * Google's two Gmail checkboxes left off is saved but leaves Gmail unusable, so it counts as a failure here.
 */
export function gmailConnectProblem(result: GmailOperationResult): string | undefined {
  if (!result.ok) return gmailFailureMessage(result);
  if (result.connector?.state === "partial") {
    return "Gmail was only partly allowed: Google's consent page shows two Gmail items and Gmail needs both. Run `picky gmail-connect` again and allow both Gmail items.";
  }
  return undefined;
}

export function registerGmailCommands(program: Command, deps: GmailCliDeps): void {
  program
    .command("gmail-client <client-file>")
    .description("Save the user's own Google Cloud OAuth client for Gmail: the client_secret_….json of a \"Desktop app\" client. Gmail then appears ready to connect on the Gmail card in Picky's Hub.")
    .option("--json", "Emit the raw result JSON to stdout")
    .addHelpText("after", `
Picky connects Gmail through an OAuth client the user owns, because Gmail's scopes are restricted.
The file must come from a client of type "Desktop app" in the user's own Google Cloud project,
with the Gmail API enabled and the consent screen published ("In production"; a "Testing"
app signs the user out every 7 days). After this, run \`picky gmail-connect\`.

Example:
  $ picky gmail-client ~/Downloads/client_secret_123-abc.apps.googleusercontent.com.json
`)
    .action(async (file: string, options: { json?: boolean }) => {
      await deps.run(async () => {
        let clientJson: string;
        try {
          clientJson = await readGmailClientFile(file, process.cwd());
        } catch (error) {
          if (error instanceof GmailCliInputError) deps.fail(error.message, 64);
          throw error;
        }
        const result = await deps.send({ type: "setGmailClient", clientJson }, matchGmailOperation("setClient"), 60_000);
        if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        if (!result.ok) deps.fail(gmailFailureMessage(result), result.errorCode === "invalidClientFile" || result.errorCode === "wrongClientType" ? 65 : 1);
        if (!options.json) {
          const project = result.connector?.clientProjectId;
          process.stdout.write(`Gmail client saved${project ? ` (project ${project})` : ""}. Next: picky gmail-connect\n`);
        }
      });
    });

  program
    .command("gmail-connect")
    .description("Start the Gmail sign-in with the saved client. Prints the Google sign-in URL to open in the user's browser, then waits up to 5 minutes for the user to allow access.")
    .option("--json", "Emit the raw result JSON to stdout")
    .addHelpText("after", `
The command keeps waiting while the user signs in, so an agent runs it in the background and
reads the URL from its output:
  $ picky gmail-connect > /tmp/picky-gmail-connect.log 2>&1 &
  $ sleep 3; cat /tmp/picky-gmail-connect.log

Google shows "Google hasn't verified this app" because the client is the user's own and unverified.
That is expected: choose Advanced, then "Go to <project> (unsafe)", then allow Gmail access.
`)
    .action(async (options: { json?: boolean }) => {
      await deps.run(async () => {
        const result = await deps.send(
          { type: "connectConnector", connectorId: "gmail" },
          matchGmailOperation("connect", (url) => { process.stdout.write(`Open this URL in the user's browser to sign in:\n${url}\n`); }),
          330_000,
        );
        if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        const problem = gmailConnectProblem(result);
        if (problem) deps.fail(problem, 1);
        if (!options.json) process.stdout.write(`Gmail connected${result.connector?.account ? ` as ${result.connector.account}` : ""}.\n`);
      });
    });
}
