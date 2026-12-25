/**
 * The words for the computer this app came from. Its gateway marks the page of a PC (`agentd/src/gateway/http/static-files.ts`), and then every
 * sentence that names the Mac names the PC. What the user or an agent wrote is put into a sentence later and stays as it is.
 */
import { pcWords } from "@src/remote/computer-words";
import { setWording } from "@ui/i18n";

export function nameComputer(page: { dataset: DOMStringMap }): void {
  if (page.dataset.computer === "pc") setWording(pcWords);
}
