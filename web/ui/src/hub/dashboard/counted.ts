import { currentLocale, t } from "../../i18n";

/** A sentence with a number, in the form the language wants (the catalog's plural variations). */
export const counted = (one: string, other: string, count: number): string => t(count === 1 && currentLocale() === "en" ? one : other, count);
