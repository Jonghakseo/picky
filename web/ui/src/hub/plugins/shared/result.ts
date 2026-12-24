/** What a request to the Host came to. The three pages word a lost answer the same way. */
import { t } from "../../../i18n";

export type Failure<Code extends string = string> =
  /** The daemon refused. `detail` is its own English message: some rows show it, most only log it. */
  | { kind: "rejected"; code?: Code; detail: string }
  | { kind: "timedOut" }
  /** The connection went away before the answer. The daemon may still finish the work. */
  | { kind: "disconnected" }
  | { kind: "failed"; detail: string };

export type Result<Value = void, Code extends string = string> = { ok: true; value: Value } | { ok: false; failure: Failure<Code> };

export const DONE: { ok: true; value: void } = { ok: true, value: undefined };

export function failureText(failure: Failure): string {
  switch (failure.kind) {
    case "timedOut": return t("hub.plugins.error.timeout");
    case "disconnected": return t("hub.plugins.error.disconnected");
    default: return failure.detail;
  }
}

/** A promise that breaks is a request that failed, never an unhandled error on the page. */
export async function settled<Value, Code extends string>(request: Promise<Result<Value, Code>>): Promise<Result<Value, Code>> {
  try {
    return await request;
  } catch (cause) {
    return { ok: false, failure: { kind: "failed", detail: cause instanceof Error ? cause.message : String(cause) } };
  }
}
