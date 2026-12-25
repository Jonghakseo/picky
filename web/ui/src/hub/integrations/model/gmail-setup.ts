/** Gmail through the user's own Google Cloud project (`PickyGmailSetup`): the manual steps and their file. The Host has the pages, and the text for a Pickle that does it. */
import type { GmailSetup } from "@src/host/plugin-catalog-protocol";
import { t } from "../../../i18n";

type HostSetup = Pick<GmailSetup, "pages">;
type Step = HostSetup["pages"][number]["step"];
const STEP_TEXT = (): Record<Step, { title: string; detail: string }> => ({
  createProject: { title: t("hub.connectors.gmail.manual.step1.title"), detail: t("hub.connectors.gmail.manual.step1.detail") },
  enableGmailAPI: { title: t("hub.connectors.gmail.manual.step2.title"), detail: t("hub.connectors.gmail.manual.step2.detail") },
  consentScreen: { title: t("hub.connectors.gmail.manual.step3.title"), detail: t("hub.connectors.gmail.manual.step3.detail") },
  createClient: { title: t("hub.connectors.gmail.manual.step4.title"), detail: t("hub.connectors.gmail.manual.step4.detail") },
});
/** The manual steps in order, each with its console page once the Host named it. */
export const manualSteps = (setup: HostSetup | undefined): { title: string; detail: string; page?: string }[] =>
  (Object.entries(STEP_TEXT()) as [Step, { title: string; detail: string }][]).map(([step, text]) => { const page = setup?.pages.find((named) => named.step === step)?.url; return page === undefined ? text : { ...text, page }; });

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
