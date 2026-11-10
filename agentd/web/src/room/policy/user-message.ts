/**
 * What a user bubble draws: a slash command or skill chip above the body, where the
 * message came from, and the `picky://` reference lines split off the text.
 *
 * Ports of `PickyCommandInvocationPresentation`, `PickySkillInvocationPresentation` and the
 * body rules of `PickyUserBubbleView` (Picky/HUD/Conversation/Bubbles/PickyUserBubbleView.swift).
 */
import type { PickySessionMessage } from "../../../../src/protocol";
import { isTruncated, truncatedMarkdown } from "./message";
import type { ReferenceLink } from "./reference-link";
import { splitReferenceText } from "./reference-link";

export interface CommandInvocation {
  name: string;
  arguments: string;
  failed: boolean;
}

export interface SkillInvocation {
  name: string;
  instruction: string;
}

const COMMAND = /^\/(\S+)(?:\s+([\s\S]*))?$/;
const SKILL_COMMAND = /^\/skill:([\w.-]+)(?:\s+([\s\S]*))?$/;
const SKILL_OPENING_TAG = /^\s*<skill\b[^>]*\bname\s*=\s*["']([^"']+)["'][^>]*>/i;
const SKILL_CLOSING_TAG = /<\/skill\s*>/i;

/**
 * A recorded slash-command receipt (`/name OAuth bug`) split into the name for the chip and
 * the arguments for the body. A failed receipt keeps its chip with a failure mark.
 */
export function commandInvocation(message: PickySessionMessage): CommandInvocation | null {
  if (message.kind !== "command_receipt") return null;
  const raw = (message.commandReceipt?.command ?? message.text ?? "").trim();
  const match = COMMAND.exec(raw);
  if (!match) return null;
  return { name: match[1]!, arguments: (match[2] ?? "").trim(), failed: message.commandReceipt?.status === "failed" };
}

/**
 * Both skill shapes draw the chip: the raw `/skill:name instruction` the user typed, and the
 * expanded `<skill>` XML echo that a Pi extension can surface.
 */
export function skillInvocation(message: PickySessionMessage): SkillInvocation | null {
  if (message.kind !== "user_text" || message.text === undefined) return null;
  const text = message.text;
  if (message.originatedBy === "pi_extension") return skillFromTag(text);
  const trimmed = text.trim();
  const match = SKILL_COMMAND.exec(trimmed);
  if (!match) return null;
  return { name: match[1]!, instruction: (match[2] ?? "").trim() };
}

function skillFromTag(text: string): SkillInvocation | null {
  const opening = SKILL_OPENING_TAG.exec(text);
  if (!opening) return null;
  const name = opening[1]!.trim();
  if (name.length === 0) return null;
  const after = text.slice(opening[0].length);
  const closing = SKILL_CLOSING_TAG.exec(after);
  if (!closing) return null;
  return { name, instruction: after.slice(closing.index + closing[0].length).trim() };
}

export type UserBubbleHeaderKind = "skill" | "command" | "failedCommand";

export interface UserBubbleContent {
  headerKind?: UserBubbleHeaderKind;
  headerTitle?: string;
  /** The body while folded. */
  folded: string;
  /** The body once expanded. */
  expanded: string;
  /** The bubble offers "더 보기". */
  foldable: boolean;
  /** `picky://` lines that left the body, drawn under the bubble. */
  references: ReferenceLink[];
  /** The message was only pasted links: no bubble, just their lines. */
  onlyReferences: boolean;
  /** The main agent sent it on the user's behalf. */
  fromMainAgent: boolean;
  /** A Pi extension (the terminal) sent it. */
  fromPiExtension: boolean;
  /** The full text copy and edit use; `null` when blank. */
  actionText: string | null;
}

export function userBubbleContent(message: PickySessionMessage): UserBubbleContent {
  const text = message.text ?? "";
  const command = commandInvocation(message);
  const skill = skillInvocation(message);
  // Commands and skills keep their text whole.
  const split = command || skill ? { body: text, links: [] as ReferenceLink[] } : splitReferenceText(text);
  const chip = command
    ? { kind: (command.failed ? "failedCommand" : "command") as UserBubbleHeaderKind, title: command.name }
    : skill
      ? { kind: "skill" as UserBubbleHeaderKind, title: skill.name }
      : null;
  const folded = command
    ? truncatedMarkdown(command.arguments)
    : skill
      ? truncatedMarkdown(skill.instruction)
      : truncatedMarkdown(split.body);
  // A command's raw text only repeats the header, so expansion reveals the full arguments.
  const expanded = command ? command.arguments : split.body;
  const foldable = command ? isTruncated(command.arguments) : skill !== null || isTruncated(split.body);
  return {
    ...(chip ? { headerKind: chip.kind, headerTitle: chip.title } : {}),
    folded,
    expanded,
    foldable,
    references: split.links,
    onlyReferences: split.links.length > 0 && split.body.length === 0,
    fromMainAgent: message.originatedBy === "main_agent",
    fromPiExtension: message.originatedBy === "pi_extension",
    actionText: text.trim().length === 0 ? null : text,
  };
}
