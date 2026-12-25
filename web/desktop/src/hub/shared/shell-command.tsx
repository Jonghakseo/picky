/** The dialogs about the `picky` command (`ShellCommandMenuController`): what is there now, what the user can do with it, and how it went. */
import type { JSX } from "preact";
import { t } from "@ui/i18n";
import { HubButton, type HubButtonProps } from "@ui/hub/components/buttons";
import { initialFocus } from "@ui/hub/components/modal";
import type { CommandFailure, ShellCommandState } from "../../../../client-core/src/page/protocol";
import { firstState, type HubHost } from "../host";

const NAME = "picky";
interface Choice { title: string; role?: HubButtonProps["role"]; run?: () => void }

/** The last choice is the one Return takes, as the first button of a Mac alert. */
function ask({ modals }: HubHost, title: string, message: string, choices: readonly Choice[]): void {
  const content = (): JSX.Element => (
    <div class="hb-confirm" id="hub-shell-command-dialog">
      <h2>{title}</h2>
      <p class="hb-selectable">{message}</p>
      <footer>
        {choices.map((choice, index) => <HubButton key={choice.title} title={choice.title} role={choice.role ?? "secondary"} {...(index === choices.length - 1 ? { buttonRef: initialFocus } : {})} onPress={() => { modals.dismiss(); choice.run?.(); }} />)}
      </footer>
    </div>
  );
  modals.present({ width: 420, label: title, content });
}

export async function manageShellCommand(host: HubHost): Promise<void> {
  const state = await firstState(host.source, "shellCommand");
  const question = questionOf(state);
  if (!question) return host.say(t("desktop.hub.needsApp"));
  const [install, uninstall] = [() => void installShellCommand(host), () => void removeShellCommand(host)];
  const installed = (close: string): Choice[] => [{ title: t("shellCommand.uninstall"), role: "danger", run: uninstall }, { title: close }, { title: t("shellCommand.reinstall"), role: "primary", run: install }];
  const choices: Record<Exclude<ShellCommandState["status"], "unavailable">, Choice[]> = {
    notInstalled: [{ title: t("common.cancel") }, { title: t("shellCommand.install"), role: "primary", run: install }],
    current: installed(t("shellCommand.done")),
    stale: installed(t("common.cancel")),
    foreign: [{ title: t("shellCommand.ok") }],
  };
  ask(host, t("shellCommand.install.title", NAME), question.message, choices[question.status]);
}

function questionOf(state: ShellCommandState): { status: Exclude<ShellCommandState["status"], "unavailable">; message: string } | undefined {
  switch (state.status) {
    case "unavailable": return undefined;
    case "notInstalled": return { status: state.status, message: t("shellCommand.install.body", NAME, state.path) };
    case "current": return { status: state.status, message: t("shellCommand.current.body", NAME, state.path) };
    case "stale": return { status: state.status, message: t("shellCommand.stale.body", NAME, state.path, state.app) };
    case "foreign": return { status: state.status, message: t("shellCommand.conflict.body", state.path) };
  }
}

/** Also "Reinstall" on the dashboard, for a command of another Picky. */
export async function installShellCommand(host: HubHost): Promise<void> {
  const outcome = await host.source.command("shellCommand.install", {});
  if (outcome.ok) return tell(host, "Picky CLI", t("shellCommand.installed.body", NAME, outcome.value.path));
  tell(host, t("shellCommand.installFailed"), reasonOf(outcome.error));
}

async function removeShellCommand(host: HubHost): Promise<void> {
  const outcome = await host.source.command("shellCommand.uninstall", {});
  if (outcome.ok) return tell(host, "Picky CLI", t("shellCommand.removed.body", NAME, outcome.value.path));
  tell(host, t("shellCommand.uninstallFailed"), reasonOf(outcome.error));
}

const tell = (host: HubHost, title: string, message: string): void => ask(host, title, message, [{ title: t("shellCommand.ok") }]);

function reasonOf({ code, message }: CommandFailure): string {
  switch (code) {
    case "shellCommandMissing": return t("shellCommand.error.missing", message);
    case "shellCommandWrite": return t("shellCommand.error.write", message);
    case "shellCommandRemove": return t("shellCommand.error.remove", message);
    case "shellCommandForeign": return t("shellCommand.conflict.body", message);
    default: return message;
  }
}
