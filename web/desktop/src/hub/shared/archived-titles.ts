/** The titles of archived Pickles, for text that still names them. The dock has no rows of those; `archive.list` has them page by page. */
import { computed, effect, signal, type ReadonlySignal } from "@preact/signals";
import type { DockState } from "../../../../client-core/src/page/protocol";
import type { PageSource } from "../../page/source";

/** The titles of those of `ids` that are archived. Read when one is wanted that the dock does not show, and again when the archive changes. */
export function archivedTitles(source: PageSource, dock: ReadonlySignal<DockState | undefined>, ids: ReadonlySignal<readonly string[]>): ReadonlySignal<Readonly<Record<string, string>>> {
  const titles = signal<Readonly<Record<string, string>>>({});
  // Text, so that a new row of the dock does not read the archive again.
  const wanted = computed(() => JSON.stringify(dock.value ? [...new Set(ids.value)].filter((id) => !dock.value!.rows[id]).sort() : []));
  const version = computed(() => dock.value?.archived.version);
  let reads = 0;
  effect(() => {
    const missing = new Set(JSON.parse(wanted.value) as string[]);
    void version.value;
    const read = (reads += 1);
    if (missing.size > 0) void find(missing, () => read === reads);
  });

  async function find(missing: Set<string>, isCurrent: () => boolean): Promise<void> {
    for (let after: string | null | undefined; after !== null && missing.size > 0;) {
      const page = await source.command("archive.list", { limit: 200, ...(after === undefined ? {} : { after }) });
      if (!page.ok || !isCurrent()) return;
      const found = page.value.rows.filter(({ id }) => missing.delete(id));
      if (found.length > 0) titles.value = { ...titles.peek(), ...Object.fromEntries(found.map(({ id, title }) => [id, title])) };
      after = page.value.next;
    }
  }
  return titles;
}
