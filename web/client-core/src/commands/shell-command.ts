import type { CommandName } from "../page/protocol";
import type { ShellCommand } from "../desktop/shell-command";
import { CommandRefusal, Nothing, type CommandContext, type Rows } from "./context";

export const SHELL_COMMAND_ROWS: Rows<Extract<CommandName, `shellCommand.${string}`>> = {
  "shellCommand.install": { args: Nothing, run: (_args, context) => commandOf(context).install() },
  "shellCommand.uninstall": { args: Nothing, run: (_args, context) => commandOf(context).uninstall() },
};

function commandOf({ shellCommand }: CommandContext): ShellCommand {
  if (!shellCommand) throw new CommandRefusal("noShell", "This needs the Picky app.");
  return shellCommand;
}
