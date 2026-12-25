/** What a job is told to do, how one run of it ended, and why it cannot run (`PickyHubCronOccurrenceDetail`, `PickyHubCronRecoveryViews`). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, HubGlyphButton, Spinner } from "../../components/buttons";
import { HubDisclosureRow } from "../../components/cards";
import { useHub } from "../../components/environment";
import { HubInlineStatus } from "../../components/states";
import { clock, monthDayWeekday } from "../model/clock";
import { blockerSummary, blockerText, jobTitle, OUTCOME_ICON, OUTCOME_TONE, outcomeText, runOutcome, scheduleText } from "../model/jobs";
import type { Occurrence } from "../model/projection";
import { canCreateFolder, shownRecovery } from "../model/recovery";
import type { CronJob, Instructions, JobBlocker, RecoveryState } from "../model/types";
import { useWrapMark } from "../../components/fit";

export interface JobRecovery {
  states: Readonly<Record<string, RecoveryState>>;
  ask(job: CronJob): void;
  createFolder(job: CronJob): void;
  remove(job: CronJob): void;
}

const Fact = ({ title, value, badge }: { title: string; value: string; badge?: string }): JSX.Element => <div class="hc-fact"><span>{title}</span><code class="hb-selectable">{value}</code>{badge && <em>{badge}</em>}</div>;

function Blocker({ job, blocker, recovery }: { job: CronJob; blocker: JobBlocker; recovery: JobRecovery }): JSX.Element {
  const { mainAgentName } = useHub();
  const buttons = useWrapMark<HTMLDivElement>();
  const state = shownRecovery(recovery.states[job.id], job);
  const isWorking = state?.kind === "working";
  const summary = blockerSummary(job);
  const { reason, cwd, lastError, guardCommand } = blocker;
  return (
    <section class="hc-blocker">
      <h4><Icon name="exclamationmark.triangle.fill" size={14} />{blockerText(blocker)}</h4>
      {summary && <p>{summary}</p>}
      {reason === "missingFolder" ? (
        <>{cwd !== undefined && <Fact title={t("hub.calendar.blocked.folder")} value={cwd} badge={t("hub.calendar.blocked.missingBadge")} />}<p class="hc-hint">{t("hub.calendar.blocked.folderHint")}</p></>
      ) : (
        <>{lastError !== undefined && <Fact title={t("hub.calendar.blocked.error")} value={lastError} />}{guardCommand !== undefined && <Fact title={t("hub.calendar.blocked.command")} value={guardCommand} />}<p class="hc-hint">{t("hub.calendar.blocked.guardHint")}</p></>
      )}
      <div ref={buttons} class="hc-buttons hc-buttons-stack">
        <HubButton title={t("hub.calendar.blocked.ask", mainAgentName)} role="secondary" icon="bubble.left.and.text.bubble.right" isEnabled={!isWorking} onPress={() => recovery.ask(job)} />
        {canCreateFolder(job) && state?.kind !== "folderCreated" && <HubButton title={t("hub.calendar.blocked.createFolder")} role="secondary" icon="folder.badge.plus" isEnabled={!isWorking} onPress={() => recovery.createFolder(job)} />}
        <HubButton title={t("hub.calendar.blocked.delete")} role="danger" icon="trash" isBusy={isWorking} onPress={() => recovery.remove(job)} />
      </div>
      {state?.kind === "folderCreated" && <HubInlineStatus tone="success" message={t("hub.calendar.blocked.folderCreated")} />}
      {state?.kind === "failed" && <HubInlineStatus tone="error" message={state.message} />}
      <p class="hc-hint">{t("hub.calendar.blocked.askHint", mainAgentName)}</p>
    </section>
  );
}

function instructionsProblem(kind: Exclude<Instructions["kind"], "loaded" | "loading">): string {
  switch (kind) {
    case "missing": return t("hub.calendar.promptMissing");
    case "tooLarge": return t("hub.calendar.promptTooLarge");
    case "unsafePath": return t("hub.calendar.promptUnsafe");
    case "unreadable": return t("hub.calendar.promptUnreadable");
  }
}

export function JobDetail({ run, instructions, recovery, onCopy }: { run: Occurrence; instructions: Instructions; recovery: JobRecovery; onCopy: (text: string) => void }): JSX.Element {
  const [showsRule, setShowsRule] = useState(false);
  const { job } = run;
  const [title, outcome] = [jobTitle(job), runOutcome(run)];
  return (
    <div class="hc-detail hc-detail-job">
      <header>
        {outcome && <span class={`hc-outcome hb-tone-${OUTCOME_TONE[outcome]}`}><Icon name={OUTCOME_ICON[outcome]} size={13} />{outcomeText(outcome)}</span>}
        <h3 class="hb-selectable">{title}</h3>
        {title !== job.name && <span class="hc-job-name hb-selectable">{job.name}</span>}
      </header>
      <div class="hc-job-when">
        <div class="hc-meta"><Icon name="calendar" size={14} /><span>{monthDayWeekday(run.at)} {clock(run.at)}</span></div>
        <div class="hc-meta"><Icon name="repeat" size={14} /><span>{scheduleText(job)}</span></div>
      </div>
      {job.blocker && <Blocker job={job} blocker={job.blocker} recovery={recovery} />}
      <hr />
      <div class="hc-instructions-head">
        <h4>{t(instructions.kind === "loaded" && instructions.isHistorical ? "hub.calendar.historicalInstructions" : "hub.calendar.instructions")}</h4>
        {instructions.kind === "loaded" && <HubGlyphButton icon="doc.on.doc" size={14} label={t("hub.calendar.copyInstructions")} onPress={() => onCopy(instructions.text)} />}
      </div>
      {instructions.kind === "loaded" ? <div class="hc-instructions hb-selectable" key={run.id}>{instructions.text}</div> : instructions.kind === "loading" ? <Spinner size={14} /> : <div class="hc-meta hc-problem"><Icon name="exclamationmark.triangle" size={13} /><span>{instructionsProblem(instructions.kind)}</span></div>}
      {job.schedule !== undefined && <div class="hc-rule"><HubDisclosureRow title={t("hub.calendar.rawRule")} isJoined isExpanded={showsRule} onToggle={setShowsRule}><code class="hb-selectable">{job.schedule}</code></HubDisclosureRow></div>}
    </div>
  );
}
