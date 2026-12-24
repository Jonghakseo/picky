export type LogFields = Record<string, string | number | boolean | undefined>;
/** Scalars only: never message text, file contents, or the token. */
export type Log = (event: string, fields?: LogFields) => void;

export const silentLog: Log = () => {};

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
