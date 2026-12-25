/** What a tab of the report window holds: a message, or the answer of a subagent's run (Picky/HUD/Artifacts/PickySessionReportRouter.swift). */
import type { PickySessionMessage, PickySubagentRun } from "@src/protocol";
import { documentId, reportFileName, subagentReportTitle, type ReportDocument } from "@ui/hud-panels/model/report";
import type { DocumentWindow, ReportCopy, SessionView } from "../../../client-core/src/page/protocol";
import { messageReport } from "../card/SidePanelHost";
import type { PageSource } from "../page/source";

export type ReportRequest = Extract<DocumentWindow, { kind: "report" }>;

export interface OpenReport {
  document: ReportDocument;
  request: ReportRequest;
  copy: ReportCopy;
}

/** The message a report of the HUD shows. Undefined for a report of anything else. */
export function reportedMessage({ id, sessionId }: ReportDocument): string | undefined {
  const prefix = documentId.message(sessionId, "");
  return id.startsWith(prefix) ? id.slice(prefix.length) : undefined;
}

/** Undefined when the Pickle does not have it any more, or it has no text to read. */
export async function readReport(source: PageSource, request: ReportRequest, locale: string): Promise<OpenReport | undefined> {
  const { sessionId, messageId, run } = request;
  if (run) {
    const found = await findRun(source, sessionId, run);
    const markdown = found?.resultText ?? found?.resultPreview;
    if (!found || !markdown?.trim()) return undefined;
    const id = documentId.subagentRun(sessionId, run.invocationId, run.runId);
    return { request, document: { id, sessionId, title: subagentReportTitle(found.agent, run.runId), markdown }, copy: { fileName: `subagent-run-${reportFileName({ kind: "system", id: run.invocationId }).replace(/^system-/, "").replace(/\.md$/, "")}-${run.runId}.md`, sessionId, run } };
  }
  if (messageId === undefined) return undefined;
  const outcome = await source.command("session.message", { sessionId, messageId });
  return outcome.ok ? messageTab(request, outcome.value, locale) : undefined;
}

export function messageTab(request: ReportRequest, message: PickySessionMessage, locale: string): OpenReport | undefined {
  const document = messageReport(request.sessionId, message, locale);
  if (!document) return undefined;
  const [fileName, { markdown }] = [reportFileName(message), document];
  const isItsText = markdown === (message.text ?? "").trim();
  // A little more than a file may have is refused, and noted in the log.
  return { document, request, copy: isItsText ? { fileName, sessionId: request.sessionId, messageId: message.id } : { fileName, markdown: markdown.slice(0, LONGEST_COPY + 1) } };
}

/** `MAX_TEXT_CHARS` of client-core. */
const LONGEST_COPY = 1_000_000;

const isRun = (run: PickySubagentRun, { invocationId, runId }: NonNullable<ReportRequest["run"]>): boolean => run.runId === runId && run.invocationId === invocationId;

/** The topic has the newest runs, and long answers cut; the rest is asked for. */
async function findRun(source: PageSource, sessionId: string, wanted: NonNullable<ReportRequest["run"]>): Promise<PickySubagentRun | undefined> {
  const session = await new Promise<SessionView | undefined>((resolve) => {
    let stop: (() => void) | undefined;
    let isDone = false;
    stop = source.subscribe(`session/${sessionId}`, (state) => {
      if (isDone || state.availability === "loading") return;
      isDone = true;
      resolve(state.availability === "ready" ? state.session : undefined);
      stop?.();
    });
    if (isDone) stop();
  });
  const held = session?.subagentRuns;
  for (let [items, older] = [held?.items ?? [], held?.older ?? 0]; ; ) {
    const found = items.find((run) => isRun(run, wanted));
    if (found?.cut && found.fullHash) {
      const whole = await source.command("session.item", { sessionId, list: "subagentRuns", fullHash: found.fullHash });
      return whole.ok ? whole.value.item as PickySubagentRun : undefined;
    }
    if (found || older === 0) return found;
    const page = await source.command("session.items", { sessionId, list: "subagentRuns", before: older });
    if (!page.ok || page.value.items.length === 0) return undefined;
    [items, older] = [page.value.items as typeof items, page.value.older];
  }
}
