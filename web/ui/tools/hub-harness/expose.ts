/**
 * Puts a scene file's fixture controls on the page, where the checks reach them by name.
 * Every scene file loads into the one harness page, so two files asking for the same name is an error here, not a silent
 * overwrite that fails another package's checks.
 */
export function expose(controls: Record<string, unknown>): void {
  const page = globalThis as Record<string, unknown>;
  for (const [name, value] of Object.entries(controls)) {
    if (name in page) throw new Error(`hub harness: "${name}" is already on the page; a scene file must pick a name of its own`);
    page[name] = value;
  }
}
