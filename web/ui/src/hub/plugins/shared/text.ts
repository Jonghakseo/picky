/** Words, numbers, dates and paths as the Mac writes them. */
import { currentLocale, t } from "../../../i18n";
import { plural } from "../../components/counted";

/** A catalog entry with plural forms. Both keys are written out, because the builds find keys by reading the sources. */
export const counted = (one: string, other: string, count: number, ...rest: (string | number)[]): string => plural(count, one, other, ...rest);
export const countText = (count: number): string => t("hub.plugins.count", count);
export const DOT = " \u00b7 ";

const collators = new Map<string, Intl.Collator>();
/** `localizedStandardCompare`: the order of the file manager, numbers by value. */
export function naturalOrder(one: string, other: string): number {
  const locale = currentLocale();
  const collator = collators.get(locale) ?? new Intl.Collator(locale, { numeric: true });
  collators.set(locale, collator);
  return collator.compare(one, other);
}

const formatted = (iso: string, options: Intl.DateTimeFormatOptions): string => {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? iso : new Intl.DateTimeFormat(currentLocale(), options).format(at);
};
export const dayText = (iso: string): string => formatted(iso, { year: "numeric", month: "short", day: "numeric" });
export const momentText = (iso: string): string => formatted(iso, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const SEPARATOR = /[\\/]/;
const withoutEnd = (path: string): string => path.replace(/(?<=.)[\\/]+$/, "");
export const lastComponent = (path: string): string => withoutEnd(path).split(SEPARATOR).at(-1) ?? "";
export const parentOf = (path: string): string => withoutEnd(path).slice(0, -lastComponent(path).length).replace(/(?<=.)[\\/]$/, "");
export const isInside = (path: string, folder: string): boolean => path.startsWith(withoutEnd(folder)) && SEPARATOR.test(path[withoutEnd(folder).length] ?? "");
/** `~` for the home folder. */
export const abbreviated = (path: string, home: string | undefined): string => (home && (path === home || isInside(path, home)) ? `~${path.slice(withoutEnd(home).length)}` : path);

export const normalizedQuery = (query: string): string => query.trim().toLowerCase();
