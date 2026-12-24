/** Gmail through the user's own Google Cloud project (`PickyGmailSetup`): the manual steps, their file, and the Pickle that does them. */
import { t } from "../../../i18n";

const CONSOLE = "https://console.cloud.google.com";
/** The console page of each manual step. */
export const manualSteps = (): { title: string; detail: string; page: string }[] => [
  { title: t("hub.connectors.gmail.manual.step1.title"), detail: t("hub.connectors.gmail.manual.step1.detail"), page: `${CONSOLE}/projectcreate` },
  { title: t("hub.connectors.gmail.manual.step2.title"), detail: t("hub.connectors.gmail.manual.step2.detail"), page: `${CONSOLE}/apis/library/gmail.googleapis.com` },
  { title: t("hub.connectors.gmail.manual.step3.title"), detail: t("hub.connectors.gmail.manual.step3.detail"), page: `${CONSOLE}/auth/overview` },
  { title: t("hub.connectors.gmail.manual.step4.title"), detail: t("hub.connectors.gmail.manual.step4.detail"), page: `${CONSOLE}/auth/clients/create` },
];

/** A file as the browser or the shell hands it over. */
export interface ClientFile {
  size: number;
  text(): Promise<string>;
}
/** Google's client files are under 1 KB. A larger one is not read at all. */
const MOST_BYTES = 20_000;
/** Nothing came: a link was dropped, say. */
export async function readClientFile(file: ClientFile | undefined): Promise<{ text: string } | { refusal: string }> {
  if (!file || file.size > MOST_BYTES) return { refusal: t("hub.connectors.gmail.file.invalid") };
  try {
    return { text: await file.text() };
  } catch {
    return { refusal: t("hub.connectors.gmail.file.unreadable") };
  }
}

/** The Pickle's first message. English like Picky's other instructions, with the language of the replies named. */
export const setupInstruction = (language: "Korean" | "English"): string => `Set up Gmail for Picky on this Mac, then connect it.

Why: Gmail's Google API scopes are restricted, so Picky's shared Google client cannot request them. Picky connects Gmail through an OAuth client in the user's own Google Cloud project instead. Only the user uses that client, and mail still goes only to this Mac.

Work in the user's Google Chrome with the picky-chrome skill (\`picky chrome\`). Open new background tabs; do not touch the user's other tabs. Close the tabs you opened when you finish.

1. Open https://console.cloud.google.com/ and find which Google accounts are signed in. If there is more than one, ask the user which account should own the Gmail connection (the account whose Gmail Picky should read) before going on.
2. Create a new project named "picky-gmail" (add a short suffix if the id is taken). Do not reuse or change any existing project. Never enable billing.
3. In that project, enable the Gmail API: https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=<project-id>
4. Set up Google Auth Platform: https://console.cloud.google.com/auth/overview?project=<project-id>. App name "Picky Gmail", user support email and contact email: the chosen account. Audience: External. Accept the user data policy and create.
5. On the Audience page, press "Publish app" and confirm, so the status is "In production". In "Testing", Google signs the user out every 7 days. Do not submit the app for verification; it is for this user only.
6. Create an OAuth client: https://console.cloud.google.com/auth/clients/create?project=<project-id>. Application type "Desktop app", name "Picky Mac". Download its JSON file.
7. Run \`picky gmail-client <path to the downloaded JSON>\`. If it says the file is the wrong type, create a Desktop app client again.
8. Run \`picky gmail-connect > /tmp/picky-gmail-connect.log 2>&1 &\`, wait a few seconds, and read the sign-in URL from the log. Open it in a new Chrome tab and choose the account from step 1. Google shows "Google hasn't verified this app": that is expected for the user's own client. Choose Advanced, then "Go to \u2026 (unsafe)". The consent page then lists two Gmail items (read and compose); both must be allowed, so check both boxes, then continue. Check the log says "Gmail connected". If it reports that Gmail was only partly allowed, run the command again and allow both items.
9. Delete the downloaded client JSON file. Picky keeps the client in the macOS Keychain.

If Google or the console says the action is blocked by the organization or an administrator, stop and tell the user Gmail cannot be set up with that account, and suggest a personal Google account.

Whenever the user has to act (a password, 2-Step Verification, choosing an account, first-time Google Cloud terms), stop, tell them exactly what to do in Chrome, and continue once they say it is done. If a console page looks different from these steps, read the page and find the equivalent control rather than guessing.

When finished, tell the user in two or three sentences that Gmail is connected and which account and project it uses.

Reply language: ${language}.`;

export interface SetupPickleSteps {
  /** An empty Pickle in the default folder; its id. */
  create(): Promise<string>;
  isListed(id: string): boolean;
  send(id: string, text: string): Promise<void>;
  /** Shows it in the dock. */
  open(id: string): void;
  wait(ms: number): Promise<void>;
}
const [LISTED_WITHIN_MS, LOOK_EVERY_MS] = [20_000, 120];

/** Starts the Pickle that sets Gmail up. Its id, or an error whose message is for the user. */
export async function startSetupPickle({ create, isListed, send, open, wait }: SetupPickleSteps, locale: string): Promise<string> {
  const id = await create();
  for (let waited = 0; !isListed(id); waited += LOOK_EVERY_MS) {
    if (waited >= LISTED_WITHIN_MS) throw new Error(t("hub.pickleLaunch.error.notProjected"));
    await wait(LOOK_EVERY_MS);
  }
  await send(id, setupInstruction(locale === "ko" ? "Korean" : "English"));
  open(id);
  return id;
}
