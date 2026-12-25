/** Sentences with a number in them. Korean has one form; English has two. */
import { currentLocale, t, type FormatArg } from "../../i18n";
import forms from "./counted-forms.json";

/** The catalog's plural forms, as the pages name them: `<key>.one` and `<key>.other`. The count is the first argument. */
export const plural = (count: number, one: string, other: string, ...rest: FormatArg[]): string => t(count === 1 && currentLocale() === "en" ? one : other, count, ...rest);

type Form = { argument: number; one: string; other: string };
/** A sentence whose counted parts stand in it by name (`%#@pickles@ on %#@days@`), each with a number of its own. */
export function counted(key: Exclude<keyof typeof forms, "$comment">, ...args: FormatArg[]): string {
  return t(key, ...args).replace(/%#@(\w+)@/g, (_, name: string) => {
    const form = (forms[key] as Record<string, Form>)[name]!;
    const value = args[form.argument - 1]!;
    return (value === 1 ? form.one : form.other).replace("%arg", String(value));
  });
}
