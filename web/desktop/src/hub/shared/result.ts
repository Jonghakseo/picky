/** What a command came to, as the models of `web/ui` word it (`Failure`). */
import { t } from "@ui/i18n";
import type { Result } from "@ui/hub/plugins/shared/result";
import type { CommandArgs, CommandFailure, CommandName, CommandValue } from "../../../../client-core/src/page/protocol";
import type { HubHost } from "../host";

type Refused<Code extends string> = Extract<Result<never, Code>, { ok: false }>;

/** A code the daemon gave none for is `failed`, which says no more than its words. */
export function refusal<Code extends string>({ code, message, noAnswer }: CommandFailure): Refused<Code> {
  if (code === "noAnswer" || code === "notConnected") return { ok: false, failure: { kind: noAnswer === "timeout" ? "timedOut" : "disconnected" } };
  return { ok: false, failure: { kind: "rejected", detail: message, ...(code === "failed" || code === "internal" ? {} : { code: code as Code }) } };
}

export async function ask<N extends CommandName, Code extends string = string>({ source }: HubHost, name: N, args: CommandArgs<N>): Promise<Result<CommandValue<N>, Code>> {
  const outcome = await source.command(name, args);
  return outcome.ok ? { ok: true, value: outcome.value } : refusal<Code>(outcome.error);
}

/** For a request whose answer carries nothing. */
export async function done<N extends CommandName, Code extends string = string>(host: HubHost, name: N, args: CommandArgs<N>): Promise<Result<void, Code>> {
  const result = await ask<N, Code>(host, name, args);
  return result.ok ? { ok: true, value: undefined } : result;
}

/** For a button that has no place for a refusal: the window says it. */
export async function tell<N extends CommandName>({ source, say }: HubHost, name: N, args: CommandArgs<N>): Promise<boolean> {
  const outcome = await source.command(name, args);
  if (!outcome.ok) say(outcome.error.uncertain ? t("desktop.action.uncertain") : outcome.error.code === "noShell" ? t("desktop.hub.needsApp") : t("desktop.action.failed", outcome.error.message));
  return outcome.ok;
}
