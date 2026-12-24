/** The archived Pickles, a page at a time (Picky/HUD/Conversation/PickyHUDArchivedSessionsListView.swift). */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "@ui/i18n";
import type { ArchivedRow, CommandOutcome } from "../../../client-core/src/page/protocol";
import type { Anchor } from "../dock/model";
import { pickleName } from "../dock/text";
import type { PageSource } from "../page/source";
import type { DockSide } from "../pending-tokens";
import { Layer } from "./Popups";

/** How long the second click deletes. */
const CONFIRM_MS = 4_000;

export function ArchivePopover({ at, side, source, count, version, onClose }: { at: Anchor; side: DockSide; source: PageSource; count: number; version: number; onClose: () => void }): JSX.Element {
  const [rows, setRows] = useState<ArchivedRow[] | undefined>(undefined);
  const [next, setNext] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const newest = useRef(0);
  const load = async (after?: string): Promise<void> => {
    const request = (newest.current += 1);
    const outcome = await source.command("archive.list", { ...(after ? { after } : {}), limit: 50 });
    // A list that changed meanwhile was asked for again.
    if (request !== newest.current) return;
    if (!outcome.ok) return setFailure(outcome.error.message);
    setRows((held) => (after ? [...(held ?? []), ...outcome.value.rows] : outcome.value.rows));
    setNext(outcome.value.next);
  };
  useEffect(() => { void load(); }, [version]);
  useEffect(() => {
    if (confirming === undefined) return;
    const timer = setTimeout(() => setConfirming(undefined), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirming]);
  const settle = async (outcome: Promise<CommandOutcome>, failed: (reason: string) => string): Promise<void> => {
    const result = await outcome;
    setFailure(result.ok ? undefined : failed(result.error.message));
  };
  return (
    <Layer at={at} side={side} role="dialog" label={t("hud.archivedList.title")} width={380} class="hud-popover" onClose={onClose}>
      <h2>{t("hud.archivedList.title")} <span class="hud-count">{count}</span></h2>
      {failure ? <p class="is-error" role="alert">{failure}</p> : null}
      {rows?.length === 0 ? <p>{t("hud.archivedList.empty")}</p> : null}
      <div class="hud-archive-list" onScroll={(event) => {
        const { scrollTop, clientHeight, scrollHeight } = event.currentTarget;
        if (next && scrollTop + clientHeight > scrollHeight - 80) { setNext(null); void load(next); }
      }}>
        {rows?.map((row) => (
          <div key={row.id} class="hud-archived">
            <span class="hud-archived-text"><span class="hud-folder-name">{pickleName(row)}</span><span class="hud-folder-parent">{row.cwd}</span></span>
            <button type="button" onClick={() => void settle(source.command("session.restore", { sessionId: row.id }), (reason) => reason)}>{t("hud.archivedList.restore")}</button>
            <button type="button" class={confirming === row.id ? "is-danger" : ""} onClick={() => {
              if (confirming !== row.id) return setConfirming(row.id);
              setConfirming(undefined);
              void settle(source.command("session.delete", { sessionId: row.id }), (reason) => t("hud.archivedList.deleteFailed", reason));
            }}>{t(confirming === row.id ? "hud.archivedList.confirmDelete" : "hud.archivedList.delete")}</button>
          </div>
        ))}
      </div>
    </Layer>
  );
}
