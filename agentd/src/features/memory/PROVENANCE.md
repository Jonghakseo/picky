# Memory: port of the Memory Layer extension

Picky's memory is a port of `@ryan_nookpi/pi-extension-memory-layer` 0.7.0 (MIT, same author). The extension still exists for the Pi CLI, and both write the same files under `~/.pi/memory`, so the file format is a contract between them.

| Here | Ported from | What |
|---|---|---|
| `memory-store.ts` | `storage.ts` | Directory rules, topic slugs, the 0.3.3 `@entry` topic format, the version-1 tier sidecar, the version-1 save-time sidecar (`approx` for entries older than save times), `MEMORY.md` rebuilding, the per-scope `MEMORY.md.lock` protocol, atomic writes, and the 12-character entry ID |
| `memory-tools.ts` | `main.ts`, `inject.ts`, the search half of `storage.ts` | What the four tools answer, the search ranking, the age note, and the lines of the `[Memory Layer]` index |
| `../../runtime/picky-memory-extension.ts` | `index.ts`, `types.ts`, `agent-store.ts` | Tool registration and parameters, the `before_agent_start` hook, and session (`agent`) memories in `memory-layer-agent` / `memory-layer-agent-delete` session entries |
| `../memory-dreaming/project-of-cwd.ts` | `project-id.ts` | The project ID of a working folder |

Nothing imports the extension. `../../runtime/replaced-extensions.ts` leaves an installed copy out of the main agent's and Pickles' sessions. A Task worker is a separate Pi CLI process that cannot leave a package out, so `../../runtime/task/worker-memory.ts` runs beside an installed copy: it answers the tools and lets the copy append the index (`docs/memory-dreaming.md`, "내장 메모리").

Not ported: the `/remember` and `/memory` commands and their terminal UI (`ui.ts`, `tool-render.ts`), and the one-time `user.json` migration of releases before 0.3.

Picky's own additions, which the extension does not know:

- `memory-layer-access.json` in each scope folder: how each entry is used. The extension lists only `*.md`, so it ignores the file.
- `cleanup-policy.ts`: when an entry counts as unread for a long time, which memory cleanup passes to its model. See `docs/memory-dreaming.md`.
- The Hub edits by ID: adding a memory with a title that already exists in the topic is rejected instead of replacing it (`save`), and a change made elsewhere since the list was read fails with `notFound`. The `memory_remember` tool keeps the extension's rule and replaces by title (`remember`).
- Tool descriptions and error messages are English only.
- `memory-index.ts`: a session keeps the index it was given (the `memory_layer` section of its prompt) and later changes are told in a hidden message, where the extension rebuilds the block from the files at every turn and returns a replaced prompt. The block's text is the extension's; when it is sent is Picky's. See `docs/memory-dreaming.md`, "세션마다 고정하는 인덱스".

`memory-store.test.ts` pins files and IDs produced by the real writer. When a later release of the extension changes the format, regenerate those fixtures from its `storage.ts` and update this port in the same change, so a Pi CLI on the new release and Picky keep reading each other's files. The Hub still refuses to install a release older than 0.6.0 (`agentd/src/domain/curated-package-safety.ts`).
