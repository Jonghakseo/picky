import type { GmailSetup } from "../plugin-catalog-protocol.js";

/**
 * Gmail connects through an OAuth client in the user's own Google Cloud project (docs/connectors.md "Gmail"). The user makes that client by
 * hand on these pages, or a Pickle does it with this instruction (`PickyGmailSetup`).
 *
 * The instruction is the Mac's. Windows needs its own wording before a client there may use it: it names the Mac and the Keychain, and
 * step 8 is a POSIX command line with a file in `/tmp`.
 */
const PAGES: GmailSetup["pages"] = [
  { step: "createProject", url: "https://console.cloud.google.com/projectcreate" },
  { step: "enableGmailAPI", url: "https://console.cloud.google.com/apis/library/gmail.googleapis.com" },
  { step: "consentScreen", url: "https://console.cloud.google.com/auth/overview" },
  { step: "createClient", url: "https://console.cloud.google.com/auth/clients/create" },
];

/** English, as the other bundled guides, with the language of the replies named. */
export function gmailSetup(appLanguage: string): GmailSetup {
  const language = appLanguage.split("-", 1)[0] === "ko" ? "Korean" : "English";
  return { pages: PAGES, instruction: instruction(language) };
}

const instruction = (language: string): string => `Set up Gmail for Picky on this Mac, then connect it.

Why: Gmail's Google API scopes are restricted, so Picky's shared Google client cannot request them. Picky connects Gmail through an OAuth client in the user's own Google Cloud project instead. Only the user uses that client, and mail still goes only to this Mac.

Work in the user's Google Chrome with the picky-chrome skill (\`picky chrome\`). Open new background tabs; do not touch the user's other tabs. Close the tabs you opened when you finish.

1. Open https://console.cloud.google.com/ and find which Google accounts are signed in. If there is more than one, ask the user which account should own the Gmail connection (the account whose Gmail Picky should read) before going on.
2. Create a new project named "picky-gmail" (add a short suffix if the id is taken). Do not reuse or change any existing project. Never enable billing.
3. In that project, enable the Gmail API: https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=<project-id>
4. Set up Google Auth Platform: https://console.cloud.google.com/auth/overview?project=<project-id>. App name "Picky Gmail", user support email and contact email: the chosen account. Audience: External. Accept the user data policy and create.
5. On the Audience page, press "Publish app" and confirm, so the status is "In production". In "Testing", Google signs the user out every 7 days. Do not submit the app for verification; it is for this user only.
6. Create an OAuth client: https://console.cloud.google.com/auth/clients/create?project=<project-id>. Application type "Desktop app", name "Picky Mac". Download its JSON file.
7. Run \`picky gmail-client <path to the downloaded JSON>\`. If it says the file is the wrong type, create a Desktop app client again.
8. Run \`picky gmail-connect > /tmp/picky-gmail-connect.log 2>&1 &\`, wait a few seconds, and read the sign-in URL from the log. Open it in a new Chrome tab and choose the account from step 1. Google shows "Google hasn't verified this app": that is expected for the user's own client. Choose Advanced, then "Go to … (unsafe)". The consent page then lists two Gmail items (read and compose); both must be allowed, so check both boxes, then continue. Check the log says "Gmail connected". If it reports that Gmail was only partly allowed, run the command again and allow both items.
9. Delete the downloaded client JSON file. Picky keeps the client in the macOS Keychain.

If Google or the console says the action is blocked by the organization or an administrator, stop and tell the user Gmail cannot be set up with that account, and suggest a personal Google account.

Whenever the user has to act (a password, 2-Step Verification, choosing an account, first-time Google Cloud terms), stop, tell them exactly what to do in Chrome, and continue once they say it is done. If a console page looks different from these steps, read the page and find the equivalent control rather than guessing.

When finished, tell the user in two or three sentences that Gmail is connected and which account and project it uses.

Reply language: ${language}.`;
