# Overlay harness

What Picky draws on the screen (`src/overlay`, `src/quick-input`), without a shell.

- `pnpm --dir web/ui run overlay` serves every scene. `turn` and `drawings` play recorded turns of `contracts/voice/turn/`.
- `check:overlay` works them in headless Chrome; `check:overlay-speed` measures frames on a processor slowed four times.
- `compare:overlay --refs <render gallery> --out <folder>` lays the pieces over the Mac's reference pictures. `shots.mjs --out <folder>`
  takes pictures of what has none, and of the turns moment by moment.
- `swift/run.sh` records what the Mac's own geometry answers. Run it after a change of the Swift geometry.
