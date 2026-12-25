/** The guides and update notes that ship with the pages (`web/desktop/build.mjs` puts them beside them), for `host.shared`. */
import { signal, type ReadonlySignal } from "@preact/signals";
import { readGuides, type Guide } from "@ui/hub/guides/catalog";

const FOLDER = "guides/";
export const guideMediaUrl = (name: string): string => `${FOLDER}media/${encodeURIComponent(name)}`;

/** Undefined until they are read. What cannot be read is an empty list, as on the Mac. */
export function guides(): ReadonlySignal<readonly Guide[] | undefined> {
  const list = signal<readonly Guide[] | undefined>(undefined);
  fetch(`${FOLDER}hub-guides.json`).then((response) => (response.ok ? response.text() : "[]")).then((json) => { list.value = readGuides(json); }, () => { list.value = []; });
  return list;
}
