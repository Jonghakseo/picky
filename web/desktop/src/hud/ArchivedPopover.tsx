/** The archived Pickles, a page at a time, behind the dock's archive button. The list itself is the shared panels'. */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { ArchivedList } from "@ui/hud-panels/components/Lists";
import { t } from "@ui/i18n";
import type { ArchivedRow, CommandOutcome } from "../../../client-core/src/page/protocol";
import type { Anchor } from "../dock/model";
import { pickleName } from "../dock/text";
import type { PageSource } from "../page/source";
import type { DockSide } from "../tokens";
import { Layer } from "./Popups";

const PAGE = 50;

export function ArchivedPopover({ at, side, source, home, count, version, onClose }: { at: Anchor; side: DockSide; source: PageSource; home: string | undefined; count: number; version: number; onClose: () => void }): JSX.Element {
  const [rows, setRows] = useState<ArchivedRow[] | undefined>(undefined);
  const [next, setNext] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const newest = useRef(0);
  /** From the top again it reads as many rows as are there: a list that shrank by one stays where it was scrolled to. */
  const load = async (after?: string): Promise<void> => {
    const request = (newest.current += 1);
    const outcome = await source.command("archive.list", { ...(after ? { after } : {}), limit: after ? PAGE : Math.max(PAGE, rows?.length ?? 0) });
    // A list that changed meanwhile was asked for again.
    if (request !== newest.current) return;
    if (!outcome.ok) return setFailure(outcome.error.message);
    setFailure(undefined);
    setRows((held) => (after ? [...(held ?? []), ...outcome.value.rows] : outcome.value.rows));
    setNext(outcome.value.next);
  };
  useEffect(() => { void load(); }, [version]);
  const reason = async (outcome: Promise<CommandOutcome>): Promise<string | undefined> => { const result = await outcome; return result.ok ? undefined : result.error.message; };
  return (
    <Layer at={at} side={side} role="dialog" label={t("hud.archivedList.title")} width={380} class="hud-archived-layer" onClose={onClose}>
      {failure ? <p class="hud-archived-failure" role="alert">{failure}</p> : null}
      <ArchivedList
        rows={rows?.map((row) => ({ id: row.id, title: pickleName(row), ...(row.cwd ? { cwd: row.cwd } : {}) }))} count={count} place={{ home }}
        onMore={next === null ? undefined : () => { setNext(null); void load(next); }}
        onRestore={(sessionId) => reason(source.command("session.restore", { sessionId }))}
        onDelete={(sessionId) => reason(source.command("session.delete", { sessionId }))}
        onDeleteAll={async () => {
          const outcome = await source.command("archive.deleteAll", {});
          return outcome.ok ? outcome.value.failed[0]?.error.message : outcome.error.message;
        }}
      />
    </Layer>
  );
}
