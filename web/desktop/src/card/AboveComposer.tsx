/**
 * What the Mac's card puts between the conversation and the composer and the shared room has no place for: a folder that is gone, a
 * prompt cache that ran out, and the way to a question.
 */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { homeRelative, fileName, type PathPlace } from "@ui/hud-panels/model/paths";
import { MiddleText } from "@ui/hud-panels/components/parts";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import { compactionState } from "@ui/room/policy/compaction";
import { abbreviatedTokenCount } from "@ui/room/policy/system-message";
import type { PickleFolders, SessionView } from "../../../client-core/src/page/protocol";
import type { Anchor } from "../dock/model";
import { Menu, type MenuItem } from "../hud/Popups";
import { folderSections } from "../hud/NewPickle";
import type { PageSource } from "../page/source";

/** How a reader gets to the question the Pickle waits with. */
export const InputNeeded = ({ onGo }: { onGo: () => void }): JSX.Element => (
  <div class="ab-input" role="status">
    <Icon name="questionmark.circle.fill" size={12} /><span>{t("hud.liveStep.inputNeeded")}</span>
    <button type="button" title={t("hud.liveStep.goToQuestion.help")} aria-description={t("hud.liveStep.goToQuestion.accessibilityHint")} onClick={onGo}>{t("hud.liveStep.goToQuestion")}</button>
  </div>
);

/** The next words said or typed elsewhere come here (`hud.composer.steerTarget`). */
export const ArmedNotice = ({ onCancel }: { onCancel: () => void }): JSX.Element => (
  <div class="ab-armed" role="status"><Icon name="camera.viewfinder" size={11} /><span>{t("hud.composer.steerTarget")}</span><button type="button" title={t("common.cancel")} aria-label={t("common.cancel")} onClick={onCancel}><Icon name="xmark" size={9} /></button></div>
);

/* The prompt cache ------------------------------------------------------------------------------------------------------------- */

/** `PickyPromptCacheExpiryPresentation`: below this reading everything again is cheap. */
const WORTH_PERCENT = 60;

export interface CacheChoices { /** The cache entries, by when they were used, that the user closed or had compacted from here. */ dismissed?: string; compacted?: string }

export function promptCacheNotice(meta: SessionView["meta"], choices: CacheChoices, now: number): { phase: "offer" | "compacting"; tokens: number } | undefined {
  const { promptCache, contextUsage, status, lastSummary } = meta;
  if (!promptCache?.freeCompaction || !contextUsage?.tokens || contextUsage.contextWindow <= 0) return undefined;
  const { tokens } = contextUsage;
  if ((contextUsage.percent ?? (tokens * 100) / contextUsage.contextWindow) < WORTH_PERCENT) return undefined;
  const state = compactionState(status, lastSummary);
  if (state === "compacting") return choices.compacted === promptCache.usedAt ? { phase: "compacting", tokens } : undefined;
  const isAnswered = choices.dismissed === promptCache.usedAt || choices.compacted === promptCache.usedAt;
  return state === "available" && now >= Date.parse(promptCache.expiresAt) && !isAnswered ? { phase: "offer", tokens } : undefined;
}

export function PromptCacheNotice({ meta, sentCount, onCompact }: { meta: SessionView["meta"]; /** Grows with every message sent: going on without compacting is an answer too. */ sentCount: number; onCompact: () => void }): JSX.Element | null {
  const [choices, setChoices] = useState<CacheChoices>({});
  const [, draw] = useState(0);
  const { usedAt, expiresAt } = meta.promptCache ?? {};
  const first = useRef(sentCount);
  useEffect(() => { if (sentCount !== first.current && usedAt) setChoices((held) => ({ ...held, dismissed: usedAt })); }, [sentCount]);
  useEffect(() => {
    const wait = expiresAt ? Date.parse(expiresAt) - Date.now() : 0;
    if (wait <= 0) return;
    const timer = setTimeout(() => draw((count) => count + 1), Math.min(wait + 50, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const notice = promptCacheNotice(meta, choices, Date.now());
  if (!notice) return null;
  return (
    <div class="ab-notice is-cache" role="group" aria-label={t("hud.promptCacheExpiry.title")}>
      <span class="ab-icon"><Icon name="clock.arrow.circlepath" size={12} /></span>
      <div>
        <strong>{t("hud.promptCacheExpiry.title")}</strong>
        <p>{t("hud.promptCacheExpiry.body", abbreviatedTokenCount(notice.tokens))}</p>
        {notice.phase === "compacting" ? <p class="ab-working"><span class="gh-spinner" />{t("hud.compact.running")}</p> : (
          <div class="ab-buttons">
            <button type="button" class="q-btn is-primary" onClick={() => { setChoices((held) => ({ ...held, compacted: usedAt! })); onCompact(); }}>{t("hud.contextCompaction.action")}</button>
            <button type="button" class="q-btn" onClick={() => setChoices((held) => ({ ...held, dismissed: usedAt! }))}>{t("hud.promptCacheExpiry.dismiss")}</button>
          </div>
        )}
      </div>
    </div>
  );
}

/* A folder that is gone -------------------------------------------------------------------------------------------------------- */

export function MissingFolderNotice({ source, sessionId, cwd, folders, place, onRecovered }: { source: PageSource; sessionId: string; cwd: string; folders: PickleFolders; place: PathPlace; onRecovered: () => void }): JSX.Element {
  const [isBusy, setBusy] = useState(false);
  const isGone = useRef(false);
  useEffect(() => () => { isGone.current = true; }, []);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const [at, setAt] = useState<Anchor | undefined>(undefined);
  const recover = async (folder?: string): Promise<void> => {
    if (isBusy) return;
    setBusy(true);
    setFailure(undefined);
    const outcome = await source.command("session.recoverFolder", { sessionId, ...(folder === undefined ? {} : { cwd: folder }) });
    setBusy(false);
    if (outcome.ok) onRecovered();
    else setFailure(t("hud.workingFolder.recoverFailed", outcome.error.message));
  };
  const choose = async (): Promise<void> => {
    if (isBusy) return;
    setBusy(true);
    const outcome = await source.command("shell.chooseFolder", { use: "continuePickle" });
    if (isGone.current) return;
    setBusy(false);
    if (!outcome.ok) setFailure(t("hud.workingFolder.recoverFailed", outcome.error.message));
    else if (outcome.value.path !== null) await recover(outcome.value.path);
  };
  const { pinned, recent } = folderSections({ ...folders, frequent: [] });
  const listed = [...pinned, ...recent].filter((folder) => folder !== cwd);
  /** Undefined until the answer: then every folder is offered, and the Host refuses one that is gone. */
  const [exist, setExist] = useState<Record<string, boolean> | undefined>(undefined);
  useEffect(() => {
    let isOver = false;
    void source.command("folders.exist", { cwds: listed }).then((outcome) => { if (!isOver && outcome.ok) setExist(outcome.value?.exist); });
    return () => { isOver = true; };
  }, [listed.join("\n")]);
  const items: MenuItem[] = [...listed.filter((folder) => exist?.[folder] !== false).map((folder) => ({ label: t("hud.workingFolder.picker.continueIn", fileName(folder, place)), onSelect: () => void recover(folder) })), "separator", { label: t("dock.recentFolders.chooseFolder"), onSelect: () => void choose() }];
  return (
    <div class="ab-notice is-folder" role="alert" aria-label={t("hud.workingFolder.missing.title")}>
      <span class="ab-icon is-warning"><Icon name="folder.badge.questionmark" size={13} /></span>
      <div>
        <strong>{t("hud.workingFolder.missing.title")}</strong>
        <MiddleText class="ab-path" text={homeRelative(cwd, place)} />
        <p>{t("hud.workingFolder.missing.message")}</p>
        {failure ? <p class="is-error">{failure}</p> : null}
        <div class="ab-buttons">
          <button type="button" class="q-btn is-primary" disabled={isBusy} aria-haspopup="menu" aria-expanded={at !== undefined} onClick={(event) => setAt(at ? undefined : event.currentTarget.getBoundingClientRect())}>{t("hud.workingFolder.chooseOther")}</button>
          <button type="button" class="q-btn" disabled={isBusy} onClick={() => void recover()}>{t("hud.workingFolder.recreate")}</button>
        </div>
      </div>
      {at ? <Menu items={items} at={at} side="bottom" label={t("hud.workingFolder.picker.title")} onClose={() => setAt(undefined)} /> : null}
    </div>
  );
}
