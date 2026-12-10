import type { PickleCompletionNotice } from "./completion-router.js";
import type { HostTextLanguage } from "./app-language.js";
import type { InboxPostRequest } from "./inbox-service.js";
import { INBOX_LIMITS } from "./inbox-policy.js";

/**
 * A finished Pickle's banner that had no desktop client to go to, kept as an inbox item instead (docs/host-background-mode.md,
 * "앱이 없는 동안"). Only a background Host does this: with the app quit, a Pickle can finish hours before the user opens Picky
 * again, and the held banner would be long gone. The item says the same thing the banner would have, and opens the Pickle.
 */
export const COMPLETION_INBOX_KEY_PREFIX = "pickle-completion:";


/** The text in the app's language (`hostTextLanguage`); stored as written, so it stays in the language it arrived in. */
const TEXT: Record<HostTextLanguage, { titleSuffix: string; untitled: string; body: string }> = {
  ko: { titleSuffix: " 끝났어요", untitled: "피클", body: "Picky 앱이 꺼져 있는 동안 끝났어요." },
  en: { titleSuffix: " finished", untitled: "Pickle", body: "Finished while the Picky app was closed." },
};

export function completionInboxKey(completionId: string): string {
  return `${COMPLETION_INBOX_KEY_PREFIX}${completionId}`;
}

/** The item for one completion. Its key is the completion id, so the same completion reported again (even after a Host restart) adds nothing. */
export function completionInboxPost(notice: PickleCompletionNotice, language: HostTextLanguage = "en"): InboxPostRequest & { key: string } {
  const text = TEXT[language];
  const pickleTitle = notice.title.replace(/\s+/g, " ").trim() || text.untitled;
  const room = INBOX_LIMITS.titleMaxChars - [...text.titleSuffix].length;
  const characters = [...pickleTitle];
  const head = characters.length > room ? `${characters.slice(0, room - 1).join("")}…` : pickleTitle;
  const summary = notice.summary?.trim();
  return {
    title: `${head}${text.titleSuffix}`,
    body: [text.body, ...(summary ? [summary] : [])].join("\n\n"),
    key: completionInboxKey(notice.completionId),
    source: { kind: "pickle", label: pickleTitle, sessionId: notice.sessionId },
  };
}
