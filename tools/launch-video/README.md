# Launch video

The Picky launch film (60 s and a 20 s cut, Korean and English), built in code with [Remotion](https://www.remotion.dev). It is not a screen recording. Real 4K shots of Picky running in a macOS VM are joined by a camera, a drawn pointer, captions, music and sound effects. The plan, script, and shot list are in [docs/brief.md](docs/brief.md).

This is a separate pnpm root, like `picky-day/`. Nothing here ships in the app.

| Path | Role |
|---|---|
| `studio/vm.sh` | The shooting VM: a clone of the UI gate's golden VM (`scripts/vm-ui-gate/`), 1920x1080 @2x, headless. |
| `studio/vnc.py` | Takes shots and sends clicks and keys through the VM's framebuffer. |
| `src/lib/motion.ts` | Easing curves, keyframe tracks, beats to seconds. |
| `src/components/` | `Screen` (shots behind a camera), `Pointer`, `Caption`, `Backdrop`. |
| `src/scenes/` | One file per scene. `Sample.tsx` is a ten-second look test, not part of the film. |
| `public/shots/` | Shots from the VM. Git-ignored: they are large and show a real account's answers. |

Everything generated goes to `build/launch-video/` (git-ignored): `out/` for renders, `review/` for stills and contact sheets, `studio/` for the VM's state and logs.

## What is real and what is drawn

- **Real:** every screen in a shot. Picky is the released build from `dl.picky.day`, installed in the VM, and the answers come from a real model account. A shot is one frame of the VM's display, lossless.
- **Drawn by the video:** the pointer (shots carry none), camera moves, the change from one shot to the next, captions, the backdrop, the end card, and anything that only exists in motion (a spinner, a voice level, streaming text). The film must not present a drawn element as a measurement: no response times, no success rates.
- Captions use the approved copy in `assets/screenshots/copy.json` and `design/UX_WRITING.md`. A new claim goes there first.

## Shoot

Needs Tart and the golden VM (`scripts/vm-ui-gate/provision-golden.sh`), and `uv`.

```bash
tools/launch-video/studio/vm.sh up        # clone once, boot, start the VNC session
tools/launch-video/studio/vm.sh install   # the released Picky.dmg into the guest
tools/launch-video/studio/vm.sh ssh 'open -a /Applications/Picky.app'

cd tools/launch-video
studio/vnc.py shot public/shots/sample/01-launch.png
studio/vnc.py move 1019 422 wait 0.4 click wait 1.5 shot public/shots/sample/02-allowed.png

tools/launch-video/studio/vm.sh stop      # keeps the disk: settings and sign-ins stay
```

Coordinates are guest points. A shot waits until the screen has been still for half a second.

Limits found on 2026-11-10 (Tart 2.41.1, macOS 27.0 guest):

- The guest cannot capture its own screen over SSH: SIP is on and `screencapture` has no Screen Recording grant. Shots therefore come from Virtualization's VNC server (`tart run --vnc-experimental`).
- That server is experimental. It answers one full-frame request per connection and then reports only changes, and a quickly repeated connection crashed tart, taking the VM down (`_VZVNCServer`, assertion in `addAccessorObserver`). `vnc.py serve` holds one connection for the whole session. Do not connect another VNC client to the port.
- `tart set --display` only offers a mode; the guest keeps its last one. `vm.sh up` selects 1920x1080 @2x from inside the guest.
- Not checked yet: whether a held modifier sent through VNC reaches Picky's Push-to-Talk tap, and whether the host microphone is usable in the guest.

## Render

```bash
cd tools/launch-video
pnpm install
pnpm run studio                                   # preview in the browser
pnpm exec remotion still src/index.ts Sample-ko ../../build/launch-video/review/ko-148.png --frame=148
pnpm run render Sample-ko ../../build/launch-video/out/sample-ko.mp4 --crf=16
pnpm run render Sample-ko ../../build/launch-video/out/sample-ko-4k.mp4 --scale=2   # 3840x2160
```

Compositions are registered per language (`<Scene>-ko`, `<Scene>-en`). A shot is 3840x2160 and the stage is 1920x1080, so a camera zoom up to 2 stays sharp at 1080p output.

## Rules for scenes

- Every value is a function of time in seconds (`frame / fps`): no CSS transitions, no `Math.random`, no `Date`. A 30 fps draft and a 60 fps final then share one timeline.
- Cues sit on beats (`beats(bpm)`), so re-timing to the chosen track is one number.
- No linear motion. Use the curves in `motion.ts`: `out` for entrances, `inOut` for the camera and pointer, `in` for exits.
- An element arrives on three properties at once (opacity, position, blur). A camera never fully stops during a hold.
- Review rendered frames, not code: a contact sheet at 2 fps (`ffmpeg -i out.mp4 -vf "fps=2,scale=640:-1,tile=4x5" -frames:v 1 sheet.png`) and the frames around every cut.

Remotion is free for individuals and for teams of up to three people; a larger company needs a company licence ([License FAQ](https://www.remotion.dev/docs/license/faq)).
