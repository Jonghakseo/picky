/**
 * What a `picky://` link names, as a chip in the composer and as a line under a message (Picky/HUD/Conversation/PickyComposerReference.swift):
 * a page or a setting by its own name, a meeting or an inbox item by the title the Host has for it.
 */
import { signal } from "@preact/signals";
import type { SymbolName } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import { referenceForLink, referenceLabel } from "@ui/room/policy/reference-link";
import { followWhole } from "../hub/shared/home";
import type { PageSource } from "../page/source";

export interface ReferenceTitles {
  /** Titles by id; undefined until the Host sent its list. Whoever draws with it draws again when it changes. */
  of(kind: "meeting" | "inboxItem"): ReadonlyMap<string, string> | undefined;
}

/** A list is followed once somebody asks for a title in it. */
export function referenceTitles(source: PageSource): ReferenceTitles & { dispose(): void } {
  const lists = { meeting: signal<ReadonlyMap<string, string> | undefined>(undefined), inboxItem: signal<ReadonlyMap<string, string> | undefined>(undefined) };
  const stops = new Map<string, () => void>();
  let isOver = false;
  return {
    of: (kind) => {
      // Not while something is being drawn.
      if (!stops.has(kind)) {
        stops.set(kind, () => {});
        queueMicrotask(() => { if (!isOver) stops.set(kind, followWhole(source, kind === "meeting" ? "meetings" : "mailbox", (state, items) => { if (state.loaded) lists[kind].value = new Map(items.map(({ id, title }) => [id, title])); })); });
      }
      return lists[kind].value;
    },
    dispose: () => { isOver = true; for (const stop of stops.values()) stop(); },
  };
}

export interface ShownReference {
  symbol: SymbolName;
  prefix?: string;
  title: string;
  detail?: string;
  status: "resolved" | "loading" | "notFound";
  /** On one line. */
  label: string;
  explanation?: string;
}

/** Undefined for what Picky does not open. `known`: a title that came with the message. */
export function referenceShown(link: string, titles: ReferenceTitles, known?: string): ShownReference | undefined {
  const reference = referenceForLink(link);
  if (!reference) return undefined;
  const { kind, prefix, detail } = reference;
  if (kind === "hubPage" || kind === "settings") return { symbol: kind === "settings" ? "gearshape" : "list.bullet", ...(prefix === undefined ? {} : { prefix }), title: reference.title, status: "resolved", label: referenceLabel(reference) };
  const held = known === undefined ? titles.of(kind) : undefined;
  const id = decodeURIComponent(new URL(link.trim()).pathname.split("/").filter(Boolean)[0] ?? "");
  const found = known ?? held?.get(id);
  const status = found !== undefined ? "resolved" : held ? "notFound" : "loading";
  const title = found !== undefined ? found || reference.title : status === "loading" ? t("hud.reference.loading") : kind === "meeting" ? t("hud.reference.meetingMissing") : t("hud.reference.inboxMissing");
  const shown = { title, ...(detail !== undefined && status === "resolved" ? { detail } : {}) };
  return { symbol: status === "notFound" ? "questionmark.circle" : kind === "meeting" ? "waveform" : "envelope", ...shown, status, label: referenceLabel(shown), ...(status === "notFound" ? { explanation: t("hud.reference.missing.help") } : {}) };
}

/** The link to keep as a chip, or undefined to paste as text: a `!` command and a `/` command take their arguments from the text. */
export function chipLink(pasted: string, draft: string): string | undefined {
  return /^\s*[!/]/.test(draft) || !referenceForLink(pasted) ? undefined : pasted.trim();
}
