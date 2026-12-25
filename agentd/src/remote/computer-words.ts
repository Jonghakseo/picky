/**
 * The words for a PC. Every sentence of the remote channels is written for a Mac; where this Picky runs on a PC, it names the PC: on the phone's
 * pages (`web/phone/src/app/computer-words.ts`), in its pushes and in the messenger. Only for Picky's own sentences, before anything of the user goes in.
 */
const PARTICLES: Record<string, string> = { "\uc774": "\uac00", "\uc744": "\ub97c", "\uc740": "\ub294", "\uacfc": "\uc640" };

export const pcWords = (text: string): string => text
  .replace(/in this Mac's Keychain/, "on this PC").replace(/Mac\uc758 \ud0a4\uccb4\uc778/, "PC")
  .replace(/macOS/g, "Windows")
  .replace(/\bMac\uc774\ub098/g, "PC\ub098")
  .replace(/\bMac([\uc774\uc744\uc740\uacfc])(?![\uac00-\ud7a3])/g, (_, particle: string) => `PC${PARTICLES[particle]}`)
  .replace(/\bMac\b/g, "PC");
