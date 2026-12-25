/**
 * What the main agent's standing rules (`domain/picky-runtime-contract.ts`) say differently by operating system: the names of things, and
 * what Picky can do there. The macOS words are what the rules always said; every other system but Windows gets them too.
 */
export interface MainAgentWords {
  /** The computer Picky runs on, inside a sentence. */
  computer: string;
  /** What the `macos` channel of `picky pickle-notify` shows. */
  systemNotification: string;
  /** Who writes the rest of a transcript that Groq's limit stopped (`picky meeting-finish-apple`). */
  localTranscriber: string;
  /** Where a Vault value is kept, after "has Picky keep it". */
  secretStore: string;
  /** Prints the clipboard in the shell of the agent's `bash` tool: on Windows that is Git Bash, which has it as a file. */
  printClipboard: string;
  /**
   * Whether `picky device` and `picky chrome` work. Both ask a client that registered `deviceControl` first, and no client does on Windows
   * (`web/client-core/src/host/registration.ts`), so every run is refused there with `app_unavailable`.
   */
  operatesApps: boolean;
}

const MAC: MainAgentWords = {
  computer: "the Mac",
  systemNotification: "macOS notification",
  localTranscriber: "Apple",
  secretStore: "in the Keychain",
  printClipboard: "pbpaste",
  operatesApps: true,
};

const WINDOWS: MainAgentWords = {
  computer: "the PC",
  systemNotification: "Windows notification",
  localTranscriber: "the PC itself",
  secretStore: "encrypted on the PC",
  printClipboard: "cat /dev/clipboard",
  operatesApps: false,
};

export function mainAgentWords(platform: NodeJS.Platform = process.platform): MainAgentWords {
  return platform === "win32" ? WINDOWS : MAC;
}
