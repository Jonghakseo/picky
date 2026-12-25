/**
 * The words for the computer this app came from. Its gateway marks the page of a PC (`agentd/src/gateway/http/static-files.ts`), and then every
 * sentence that names the Mac names the PC. What the user or an agent wrote is put into a sentence later and stays as it is.
 */
import { setWording } from "@ui/i18n";

const PARTICLES: Record<string, string> = { "\uc774": "\uac00", "\uc744": "\ub97c", "\uc740": "\ub294", "\uacfc": "\uc640" };

export const pcWords = (text: string): string => text
  .replace(/in this Mac's Keychain/, "on this PC").replace(/Mac\uc758 \ud0a4\uccb4\uc778/, "PC")
  .replace(/macOS/g, "Windows")
  .replace(/\bMac([\uc774\uc744\uc740\uacfc])(?![\uac00-\ud7a3])/g, (_, particle: string) => `PC${PARTICLES[particle]}`)
  .replace(/\bMac\b/g, "PC");

export function nameComputer(page: { dataset: DOMStringMap }): void {
  if (page.dataset.computer === "pc") setWording(pcWords);
}
