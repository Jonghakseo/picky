import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, InlineExtension, NormalizedBuildSystemPromptOptions } from "@earendil-works/pi-coding-agent";
import { routeGitShellKills } from "../platform/git-shell-kill-route.js";

export const PICKY_SYSTEM_PROMPT_EXTENSION_NAME = "picky-system-prompt";

/** The section Pi's default prompt uses to point the model at Pi's own documentation. */
export const PI_DOCS_SECTION_NAME = "docs";

/**
 * What Picky says in place of Pi's documentation section. Pi's version lists every Pi doc
 * (extensions, skills, pi packages, ...), and Anthropic bills a Claude subscription request
 * carrying that list as third-party usage: with extra usage off, every request fails with
 * 400 "Third-party apps now draw from your extra usage". Users who connect only through Picky
 * have no Pi to read about, so the section describes the app that runs the agent instead.
 * Every session Picky runs carries it, so it also holds the one rule for all of them about
 * mid-turn text: Pickles wrote English working notes beside tool calls (2026-12), which the
 * conversation shows as messages.
 */
export const PICKY_RUNTIME_SECTION_TEXT = [
  "This agent runs inside Picky, a macOS app. Picky installs, configures, and updates this runtime and its tools.",
  "When the user asks how Picky itself works, answer from what this session can observe and say when you are not sure.",
  "A `picky://meeting/<id>` link (it may end in `?t=mm:ss`) names a meeting Picky recorded. Read it with `picky meeting-show <link>`, and what was said with `picky meeting-transcript <link>`, which starts at the link's time.",
  "Any text you write next to a tool call, while you are still working, shows in the user's Picky conversation as a message of its own. Never write working notes there (\"Now click Send.\", \"Fill the other fields first.\"): keep your plan in your thinking and call the tool. Write text before a tool call only when the user has to know or do something now, such as approving a sign-in on their phone, and write it in the user's language.",
].join("\n");

/**
 * Replaces Pi's documentation section with Picky's. A prompt that replaces Pi's default
 * (`SYSTEM.md` or `--system-prompt`) has no such section, so it is left exactly as written.
 */
export function replacePiDocsSection(options: Pick<NormalizedBuildSystemPromptOptions, "customPrompt" | "sections">): void {
  if (options.customPrompt) return;
  options.sections[PI_DOCS_SECTION_NAME] = PICKY_RUNTIME_SECTION_TEXT;
}

/** Runs on every agent start, before any prompt is built for the provider. */
export function registerPickySystemPrompt(pi: ExtensionAPI): void {
  pi.on("before_agent_start", (event) => {
    replacePiDocsSection(event.systemPromptOptions);
    return undefined;
  });
}

/**
 * For sessions Picky creates in process, placed first among Picky's inline extensions. Picky's own
 * extensions only set sections (`picky-prompt-sections.ts`), so their order does not matter to this
 * one. Pi runs extensions found on disk before inline ones, so a user extension that replaces the
 * prompt with its own still wins: Pi ignores section edits made after that.
 */
export function createPickySystemPromptExtension(): InlineExtension {
  return { name: PICKY_SYSTEM_PROMPT_EXTENSION_NAME, hidden: true, factory: registerPickySystemPrompt };
}

/**
 * This file as a Pi CLI extension (`--extension`), for the Pi processes Picky starts outside its
 * own runtime: Cron jobs and subagents run through the bundled `picky-pi` wrapper, which loads it.
 * A packaged app ships the compiled `.js`; development runs the `.ts` source.
 */
export function pickySystemPromptExtensionPath(): string {
  for (const name of ["picky-system-prompt-extension.js", "picky-system-prompt-extension.ts"]) {
    const candidate = fileURLToPath(new URL(name, import.meta.url));
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("Picky's system prompt extension is missing from the agentd build.");
}

/** In the CLI alone: the daemon has its own way to end commands (`shell-commands.ts`). */
export default function pickySystemPromptOfCli(pi: Parameters<typeof registerPickySystemPrompt>[0]): void {
  routeGitShellKills();
  registerPickySystemPrompt(pi);
}
