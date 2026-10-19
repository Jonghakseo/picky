# Memory Layer file contract

`memory-store.ts` ports the on-disk contract of `@ryan_nookpi/pi-extension-memory-layer` 0.6.0 (`storage.ts`, MIT, same author): directory rules, topic slugs, the 0.3.3 `@entry` topic format, the version-1 tier sidecar, `MEMORY.md` rebuilding, the per-scope `MEMORY.md.lock` protocol, atomic writes, and the 12-character entry ID that `memory_recall` reports.

It does not import the extension. The installed copy is a TypeScript file inside a user package directory, and its module layout is not a public API. The file format is: the extension keeps it readable by 0.3.3 writers and versions the sidecar.

`memory-store.test.ts` pins files and IDs produced by the real 0.6.0 writer. When the curated version moves past a release that changes the format, regenerate those fixtures from the new `storage.ts` and update this port in the same change. The Hub keeps editing disabled for installs older than 0.6.0 (`agentd/src/domain/curated-package-safety.ts`).

Differences from the extension's own tools: adding a memory with a title that already exists in the topic is rejected instead of replacing it, and edits address entries by ID so a change made elsewhere since the list was read fails with `notFound` instead of touching another entry.
