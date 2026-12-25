/** What the windows of single Pickles ask for: their requests, the review's unsent work, and files of the reviewed repository. */
import { join } from "node:path";
import { z } from "zod";
import { errorMessage } from "../log";
import { REPORT_FILE_NAME, reportsFolder, writeReport } from "../documents/report-files";
import { SavedReviewSchema } from "../documents/reviews";
import { closestExisting, fileInside, isThere } from "../documents/local-file";
import { DOCUMENT_WINDOWS } from "../documents/windows";
import { sessionList } from "../fold/session-view";
import type { DocumentCommands, ReportCopy } from "../page/protocol-documents";
import { CommandRefusal, Folder, Id, MAX_TEXT_CHARS, Nothing, OnSession, sessionOrRefuse, type CommandContext, type Rows } from "./context";
import { question } from "./repository";
import { shellOf } from "./surroundings";

const FilePath = z.string().min(1).max(4_096);

/** Only names: a line of the log holds no path and nothing that was read. */
const Name = z.enum(["probe", "diff", "commits", "commitHashes", "branches", "workingTreeSummary", "files", "file", "diff.fingerprint", "files.fingerprint", "file.fingerprint"]);
const Milliseconds = z.number().nonnegative();
const Timing = z.object({ name: Name, ms: Milliseconds, bytes: Milliseconds, failure: z.string().regex(/^\w{1,60}$/).optional() });

const ReportFile = z.union([
  z.object({ fileName: z.string().regex(REPORT_FILE_NAME), sessionId: Id, messageId: Id }),
  z.object({ fileName: z.string().regex(REPORT_FILE_NAME), sessionId: Id, run: z.object({ invocationId: Id, runId: z.number().int() }) }),
  // How long it may be is said below, where a refusal is logged.
  z.object({ fileName: z.string().regex(REPORT_FILE_NAME), markdown: z.string() }),
]);

export const DOCUMENT_ROWS: Rows<keyof DocumentCommands> = {
  "window.done": {
    args: OnSession.extend({ kind: z.enum(["review", "report", "toolHistory"]), through: z.number().int().nonnegative(), window: z.discriminatedUnion("kind", [...DOCUMENT_WINDOWS]).optional() }),
    run: async ({ kind, sessionId, through, window }, context) => {
      context.documents.windows.done(kind, sessionId, through, window);
      return null;
    },
  },
  "review.load": { args: OnSession, run: async ({ sessionId }, context) => context.documents.reviews.load(sessionId) },
  "review.save": {
    args: OnSession.extend(SavedReviewSchema.shape),
    run: async ({ sessionId, ...review }, context) => {
      context.documents.reviews.save(sessionId, review);
      return null;
    },
  },
  "review.keep": {
    args: OnSession.extend({ view: z.record(z.string(), z.unknown()) }),
    run: async ({ sessionId, view }, context) => {
      context.documents.reviews.keep(sessionId, view);
      return null;
    },
  },
  "review.pins": { args: z.object({ root: Folder }), run: async ({ root }, context) => ({ branches: context.documents.reviews.pins(root) }) },
  "review.setPins": {
    args: z.object({ root: Folder, branches: z.array(z.string().min(1).max(1_000)).max(500) }),
    run: async ({ root, branches }, context) => {
      context.documents.reviews.setPins(root, branches);
      return null;
    },
  },
  "review.file": {
    args: OnSession.extend({ path: FilePath, action: z.enum(["open", "reveal", "resolve"]) }),
    run: async ({ sessionId, path, action }, context, signal) => {
      const root = await reviewedRoot(context, sessionId, signal);
      const file = root === undefined ? undefined : fileInside(root, path);
      if (root === undefined || file === undefined) return { path: null, outside: true };
      if (action === "resolve") return { path: file };
      const found = action === "open" ? (await isThere(file) ? file : undefined) : await closestExisting(file, root);
      if (found === undefined) return { path: null };
      const shell = shellOf(context);
      // A folder that is left stands for a file that is gone, so it opens and is not shown in its own parent.
      if (action === "reveal" && found === file) await shell.revealFile(file);
      else await shell.openFile(found);
      return { path: found };
    },
  },
  "review.log": {
    args: OnSession.extend({ sequence: z.enum(["load", "check"]), totalMs: Milliseconds, queries: z.array(Timing).max(200), changed: z.boolean().optional() }),
    run: async ({ sessionId, sequence, totalMs, queries, changed }, context) => {
      const parts = queries.map(({ name, ms, bytes, failure }) => (failure ? `${name}=failed(${failure})` : `${name}=${Math.round(ms)}ms/${bytes}B`));
      context.log(`review ${sequence}`, { folder: context.documents.folderName(sessionId), totalMs: Math.round(totalMs), queries: parts.join(" "), ...(changed === undefined ? {} : { result: changed ? "changed" : "same" }) });
      return null;
    },
  },
  "report.keep": {
    args: ReportFile,
    run: async (copy, context) => {
      await writeCopy(copy, context);
      return null;
    },
  },
  "report.reveal": {
    args: ReportFile,
    run: async (copy, context) => {
      const shell = shellOf(context);
      // The file is there whatever became of the message, a rewind for example.
      const saved = join(reportsFolder(context.documents.supportDir), copy.fileName);
      await shell.revealFile(await writeCopy(copy, context).catch(async (error: unknown) => {
        if (await isThere(saved)) return saved;
        throw error;
      }));
      return null;
    },
  },
  "shell.beep": {
    args: Nothing,
    run: async (_args, context) => {
      shellOf(context).beep?.();
      return null;
    },
  },
};

async function writeCopy(copy: ReportCopy, context: CommandContext): Promise<string> {
  try {
    return await writeReport(context.documents.supportDir, copy.fileName, markdownOf(copy, context));
  } catch (error) {
    context.log("a report has no Markdown copy", { fileName: copy.fileName, error: errorMessage(error) });
    throw error;
  }
}

function markdownOf(copy: ReportCopy, context: CommandContext): string {
  if ("markdown" in copy) {
    if (copy.markdown.length > MAX_TEXT_CHARS) throw new CommandRefusal("tooLarge", "This report is too long for a file.");
    return copy.markdown;
  }
  const session = sessionOrRefuse(context, copy.sessionId);
  const held = "messageId" in copy ? (sessionList(session, "messages") ?? []).find(({ id }) => id === copy.messageId)?.text : undefined;
  const run = "run" in copy ? (sessionList(session, "subagentRuns") ?? []).find(({ runId, invocationId }) => runId === copy.run.runId && invocationId === copy.run.invocationId) : undefined;
  const markdown = held?.trim() || (run?.resultText ?? run?.resultPreview);
  if (!markdown) throw new CommandRefusal("notFound", "What this report shows is not there any more.");
  return markdown;
}

/** What the window's own probe found, or an own one after client-core started again. */
async function reviewedRoot(context: CommandContext, sessionId: string, signal: AbortSignal): Promise<string | undefined> {
  sessionOrRefuse(context, sessionId);
  const cwd = context.documents.folderOf(sessionId);
  if (cwd === undefined) return undefined;
  const known = context.documents.rootOf(cwd);
  if (known !== undefined) return known;
  const { text } = await question(context, { cwd, query: { kind: "probe" } }, signal);
  context.documents.probed(cwd, JSON.parse(text) as unknown);
  return context.documents.rootOf(cwd);
}
