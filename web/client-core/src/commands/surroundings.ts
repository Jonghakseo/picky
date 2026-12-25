/** What is around the Pickles: files a conversation names, alarms, the mailbox, the Vault, pull requests, displays, and the shell. */
import { isAbsolute } from "node:path";
import { z } from "zod";
import { ALARM_SNOOZE_MAX_MINUTES } from "@src/features/alarms/schema";
import { GithubActionKindSchema, GithubMergeMethodSchema, GithubNumberSchema, GithubRepoSchema, GITHUB_NOTE_MAX, GITHUB_STYLE_INSTRUCTION_MAX } from "@src/host/github/protocol";
import { DOCUMENT_WINDOWS, isDocument } from "../documents/windows";
import type { HostFrame } from "../host/host-client";
import type { CommandName } from "../page/protocol";
import type { ShellPort } from "../shell/port";
import { jsonBytes } from "../topics/budget";
import { showLogs } from "../desktop/show-logs";
import { CommandRefusal, Folder, Id, MAX_TEXT_CHARS, Nothing, OnSession, sendToHost, type CommandContext, type HostService, type Rows } from "./context";
import { DisplayId } from "./voice";

/** `gh` runs on the network behind these. */
const GITHUB_TIMEOUT_MS = 120_000;
/** What npm and an installer make of Pi on Windows. */
const PROGRAMS = ["exe", "cmd", "bat"];
const MAX_DISPLAY_BYTES = 64 * 1024;

const FilePath = z.string().min(1).max(4_096);
const PullRequest = OnSession.extend({ repo: GithubRepoSchema, number: GithubNumberSchema });
const StyleId = z.string().min(1).max(100);
const Window = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("hub"), page: Id.optional(), itemId: Id.optional(), section: Id.optional(), atMs: z.number().int().nonnegative().optional(), dialog: z.literal("feedback").optional() }),
  ...DOCUMENT_WINDOWS,
  z.object({ kind: z.literal("quickInput"), at: z.object({ x: z.number(), y: z.number() }).optional() }),
]);
const WebUrl = z.string().max(8_192).refine((value) => URL.canParse(value) && ["http:", "https:"].includes(new URL(value).protocol), "only a web address can be opened");

export const SURROUNDINGS_ROWS: Rows<Exclude<Extract<CommandName, `file.${string}` | `alarm.${string}` | `inbox.${string}` | `vault.${string}` | `github.${string}` | `presentation.${string}` | `display.${string}` | `shell.${string}` | `host.${string}`>, "shell.beep">> = {
  "file.describe": { args: OnSession.extend({ path: FilePath }), run: ({ sessionId, path }, context) => context.files.describe(sessionId, path) },
  "file.exist": {
    args: OnSession.extend({ paths: z.array(FilePath).max(200) }),
    run: async ({ sessionId, paths }, context) => ({ exist: Object.fromEntries(await Promise.all(paths.map(async (path) => [path, await context.files.exists(sessionId, path)] as const))) }),
  },
  "file.read": { args: z.object({ fileId: Id, offset: z.number().int().nonnegative() }), run: ({ fileId, offset }, context) => context.files.read(fileId, offset) },

  "alarm.dismiss": { args: z.object({ alarmId: Id }), run: (args, context) => context.boards.actOnAlarm(args.alarmId, () => sendToHost(context, { type: "removeAlarm", ...args })) },
  "alarm.snooze": {
    args: z.object({ alarmId: Id, minutes: z.number().int().min(1).max(ALARM_SNOOZE_MAX_MINUTES) }),
    run: (args, context) => context.boards.actOnAlarm(args.alarmId, () => sendToHost(context, { type: "snoozeAlarm", ...args })),
  },
  "inbox.dismissArrival": {
    args: z.object({ itemId: Id }),
    // The row stands for all of them, whichever it named.
    run: async (_args, context) => {
      context.boards.arrivals.clear();
      return null;
    },
  },
  "inbox.markOpened": { args: z.object({ itemId: Id }), run: (args, context) => sendToHost(context, { type: "markInboxItemOpened", ...args }) },
  "vault.acknowledgeNotice": {
    args: z.object({ noticeId: Id }),
    run: async ({ noticeId }, context) => {
      context.boards.acknowledgeVaultNotice(noticeId);
      return null;
    },
  },
  "vault.resolveNotice": {
    args: z.object({ noticeId: Id, action: z.enum(["cancel", "useNow"]) }),
    run: (args, context) => {
      context.boards.acknowledgeVaultNotice(args.noticeId);
      return sendToHost(context, { type: "resolveVaultNotice", ...args });
    },
  },

  "github.refresh": {
    args: OnSession,
    run: ({ sessionId }, context) => sendToHost(context, context.boards.trackCommand(sessionId), GITHUB_TIMEOUT_MS),
  },
  "github.openDetail": {
    args: PullRequest,
    run: (args, context) => {
      context.boards.markActivitySeen(args.sessionId);
      return sendToHost(context, { type: "githubPullRequestDetail", ...args, open: true }, GITHUB_TIMEOUT_MS);
    },
  },
  "github.closeDetail": { args: PullRequest, run: (args, context) => sendToHost(context, { type: "githubPullRequestDetail", ...args, open: false }) },
  "github.setAutoManage": {
    args: PullRequest.extend({ on: z.boolean().optional(), styleId: StyleId.optional(), note: z.string().max(GITHUB_NOTE_MAX).optional() }),
    run: (args, context) => sendToHost(context, { type: "githubSetAutoManage", ...args }, GITHUB_TIMEOUT_MS),
  },
  "github.unlink": { args: PullRequest, run: (args, context) => sendToHost(context, { type: "githubUnlink", ...args }, GITHUB_TIMEOUT_MS) },
  "github.relink": { args: PullRequest, run: (args, context) => sendToHost(context, { type: "githubRelink", ...args }, GITHUB_TIMEOUT_MS) },
  "github.handOff": {
    args: PullRequest.extend({ styleId: StyleId.optional(), instruction: z.string().min(1).max(GITHUB_STYLE_INSTRUCTION_MAX).optional() })
      .refine(({ styleId, instruction }) => styleId === undefined || instruction === undefined, "a style or an instruction, not both"),
    run: (args, context) => sendToHost(context, { type: "githubHandOff", ...args }, GITHUB_TIMEOUT_MS),
  },
  "github.dismissActivity": { args: PullRequest, run: (args, context) => sendToHost(context, { type: "githubDismissActivity", ...args }) },
  "github.action": {
    args: PullRequest.extend({
      kind: GithubActionKindSchema,
      method: GithubMergeMethodSchema.optional(),
      headSha: z.string().min(7).max(64).optional(),
      deleteBranch: z.boolean().optional(),
      rebase: z.boolean().optional(),
      login: z.string().min(1).max(100).optional(),
    }),
    run: async (args, context) => {
      // Not `ask`: without an answer the merge may have happened.
      const { ok, message } = await context.host.request({ type: "githubAction", ...args }, { timeoutMs: GITHUB_TIMEOUT_MS }) as HostFrame & { ok: boolean; message?: string };
      return { ok, ...(message === undefined ? {} : { message }) };
    },
  },

  "presentation.acknowledge": {
    args: z.object({ through: z.number().int().nonnegative() }),
    run: async ({ through }, context) => {
      context.presentation.acknowledge(through);
      return null;
    },
  },
  "display.set": {
    args: z.object({ display: DisplayId, key: Id, value: z.unknown().optional() }),
    run: async ({ display, key, value }, context) => {
      if (value !== undefined && jsonBytes({ ...context.displays.get(display), [key]: value }) > MAX_DISPLAY_BYTES) throw new CommandRefusal("tooLarge", "This display keeps too much already.");
      context.displays.set(display, key, value);
      context.touch(`display/${display}`);
      return null;
    },
  },

  "host.retry": { args: Nothing, run: async (_args, context) => onService(context, (service) => service.retry()) },
  "host.stopOther": { args: Nothing, run: async (_args, context) => onService(context, (service) => service.stopOtherHostAndStart()) },
  "host.showLogs": { args: Nothing, run: (_args, context) => done(showLogs(shellOf(context), context.supportDir)) },

  "shell.openWindow": { args: z.object({ window: Window }), run: ({ window }, context) => done(isDocument(window) ? context.documents.open(window, shellOf(context)) : shellOf(context).openWindow(window)) },
  "shell.openLink": {
    args: z.object({ url: z.string().max(2_000) }),
    run: async ({ url }, context) => {
      if (!context.desktop) throw noShell();
      return await done(context.desktop.openLink(url));
    },
  },
  "shell.openUrl": { args: z.object({ url: WebUrl }), run: ({ url }, context) => done(shellOf(context).openUrl(url)) },
  "shell.openFile": {
    args: OnSession.extend({ path: FilePath, reveal: z.boolean().optional() }),
    run: async ({ sessionId, path, reveal }, context) => {
      const shell = shellOf(context);
      const file = await context.files.resolve(sessionId, path);
      return await done(reveal ? shell.revealFile(file) : shell.openFile(file));
    },
  },
  "shell.chooseFolder": {
    args: z.object({ startIn: Folder.refine(isAbsolute, "the folder must be an absolute path").optional(), use: z.enum(["newPickle", "continuePickle"]).optional() }),
    run: async (args, context) => ({ path: await shellOf(context).chooseFolder(args) }),
  },
  "shell.chooseProgram": {
    // What the field says: a folder that is none, or a `~`, only leaves the dialog where it was last.
    args: z.object({ startIn: z.string().max(4_096).optional() }),
    run: async ({ startIn }, context) => ({ path: await shellOf(context).chooseFile({ extensions: PROGRAMS, ...(startIn !== undefined && isAbsolute(startIn) ? { startIn } : {}) }) }),
  },
  "shell.readClipboard": { args: Nothing, run: async (_args, context) => ({ text: await shellOf(context).readClipboardText() }) },
  "shell.writeClipboard": { args: z.object({ text: z.string().max(MAX_TEXT_CHARS) }), run: ({ text }, context) => done(shellOf(context).writeClipboardText(text)) },
};

export function shellOf({ shell }: CommandContext): ShellPort {
  if (!shell) throw noShell();
  return shell;
}

function onService({ hostService }: CommandContext, act: (service: HostService) => void): null {
  if (!hostService) throw new CommandRefusal("noService", "This Picky did not start the service itself.");
  act(hostService);
  return null;
}

function noShell(): CommandRefusal {
  return new CommandRefusal("noShell", "This needs the Picky app.");
}

async function done(work: Promise<void>): Promise<null> {
  await work;
  return null;
}
