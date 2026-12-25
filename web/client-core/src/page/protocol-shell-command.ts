/** The `picky` command for the user's own terminals (`ShellCommandInstaller`, `ShellCommandMenuController`). */
export type ShellCommandState =
  /** This Picky puts no command anywhere: not on this system, or not from this kind of start. */
  | { status: "unavailable" }
  | { status: "notInstalled"; path: string }
  | { status: "current"; path: string }
  /** It starts another Picky, the one in `app`. */
  | { status: "stale"; path: string; app: string }
  /** A file that Picky did not write has the name. It is never touched. */
  | { status: "foreign"; path: string };

export interface ShellCommandTopicStates {
  shellCommand: ShellCommandState;
}

/**
 * The state is there again before either answers. Refused with `shellCommandMissing` (`message` is the file that this Picky lacks),
 * `shellCommandWrite` or `shellCommandRemove` (the system's reason), and `shellCommandForeign`.
 */
export interface ShellCommandCommands {
  /** Also makes a command of another Picky this one's, and lets the next start install it again by itself. */
  "shellCommand.install": { args: Record<string, never>; result: { path: string } };
  /** Quiet when there is none. No later start brings it back by itself. */
  "shellCommand.uninstall": { args: Record<string, never>; result: { path: string } };
}
