/** What "System default" stands for: the first language of the user's list that Picky speaks, whatever its region. */
export function systemLanguage(preferred: readonly string[] = navigator.languages): string {
  return preferred.find((language) => /^(?:ko|en)(?:[-_]|$)/i.test(language)) ?? "en";
}
