/** When a screen was captured, as `DateFormatter` words it with `doesRelativeDateFormatting` (PickyScreenContextDetailsPresentation.capturedText). */
export function capturedText(value: string, now: number, locale: "ko" | "en"): string | undefined {
  const at = Date.parse(value);
  if (Number.isNaN(at)) return undefined;
  const noon = (time: number): number => new Date(time).setHours(12, 0, 0, 0);
  const parts = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).formatToParts(Math.round((noon(at) - noon(now)) / 86_400_000), "day");
  // Days with a name of their own: "yesterday", and in Korean the one before it too.
  const named = parts.some(({ type }) => type === "integer") ? undefined : parts.map(({ value: words }) => words).join("");
  const day = named === undefined ? new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(at) : named.charAt(0).toUpperCase() + named.slice(1);
  return `${day}${locale === "en" ? " at " : " "}${new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(at)}`;
}
