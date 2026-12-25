import { plural } from "../components/counted";

/** A sentence with a number, in the form the language wants (the catalog's plural variations). */
export const counted = (one: string, other: string, count: number): string => plural(count, one, other);
