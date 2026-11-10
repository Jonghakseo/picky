# Launch video

The Picky launch film (60 s and a 20 s cut, Korean and English), built in code with [Remotion](https://www.remotion.dev). It is not a screen recording. Real 4K shots of Picky running in a macOS VM are joined by a camera, a drawn pointer, type, music and sound effects. The concept, look, and shot-by-shot plan are in [docs/brief.md](docs/brief.md); read it before changing a scene.

This is a separate pnpm root, like `picky-day/`. Nothing here ships in the app.

| Path | Role |
|---|---|
| `studio/vm.sh` | The shooting VM: a clone of the UI gate's golden VM (`scripts/vm-ui-gate/`), 1920x1080 @2x, headless. |
| `studio/vnc.py` | Takes shots and sends clicks and keys through the VM's framebuffer. |
| `src/lib/design.ts` | The film's colors, frame, and type family. |
| `src/lib/motion.ts` | Easing curves, keyframe tracks, beats to seconds. |
| `src/components/` | `Stage` (the dark room and grain), `Plate` (a shot behind a camera), `Type` (display type, labels, keycaps), `Mascot`. |
| `src/styleframes/` | Six still key frames that fix the look before anything moves. |
| `public/shots/` | Shots from the VM. Git-ignored: they are large and show a real account's answers. |
| `audio/cut.py`, `audio/cuts.json` | Cuts the music beds out of the chosen track on bar lines and checks the splices. The map of which bars play when is the JSON. |
| `public/audio/` | Music candidates and the chosen track. Git-ignored; the licence and measurements are in the brief. |

Everything generated goes to `build/launch-video/` (git-ignored): `styleframes/` for the key frames, `out/` for renders, `review/` for contact sheets, `studio/` for the VM's state and logs.

## What is real and what is drawn

- **Real:** every screen in a shot. Picky is the released build from `dl.picky.day`, installed in the VM, and the answers come from a real model account. A shot is one frame of the VM's display, lossless.
- **Drawn by the video:** the pointer (shots carry none), camera moves, the change from one shot to the next, the screenshot marquee and the unnamed chat box of the opening, type, keycaps, light, the end card, and anything that only exists in motion (a spinner, a voice level, streaming text). The film must not present a drawn element as a measurement: no response times, no success rates.
- The styleframes lay stand-in Picky bubbles over a real plate; the film replaces them with shots of a real answer.
- On-screen words use the approved copy in `assets/screenshots/copy.json` and `design/UX_WRITING.md`. A new claim goes there first.

## Shoot

Needs Tart and the golden VM (`scripts/vm-ui-gate/provision-golden.sh`), and `uv`.

```bash
tools/launch-video/studio/vm.sh up        # clone once, boot, start the VNC session
tools/launch-video/studio/vm.sh install   # the released Picky.dmg into the guest
tools/launch-video/studio/vm.sh ssh 'open -a /Applications/Picky.app'

cd tools/launch-video
studio/vnc.py shot public/shots/ko/first-run.png
studio/vnc.py move 1019 422 wait 0.4 click wait 1.5 shot public/shots/ko/first-run-allowed.png
studio/vnc.py drag 360 56 480 100        # move a window by its toolbar

studio/vm.sh clip "거래처별 매출 합계를 보려면 어디 눌러?"   # guest clipboard
studio/vm.sh ssh 'LC_ALL=en_US.UTF-8 ~/Studio/picky submit "$(cat /tmp/picky-clip.txt)" --wait' &
for i in $(seq -w 1 30); do studio/vnc.py wait 0.3 snap public/shots/ko/takes/ask/t-$i.png; done

tools/launch-video/studio/vm.sh stop      # keeps the disk: settings and sign-ins stay
```

`~/Studio/picky` in the guest wraps the CLI inside Picky.app (`Contents/Resources/agentd/dist/cli.js` run by the bundled Node). `submit` sends a request with the live screen as context, the way a spoken or typed one does; `alarm-add`, `inbox-add`, `meeting-import`, and `pickle-create` stage the other cases. `shot` waits for a still screen; `snap` does not, so a loop of snaps catches an answer arriving. Keep the frames that tell the story as named shots and delete the rest of the take.

Coordinates are guest points. A shot waits until the screen has been still for half a second.

Limits found on 2026-11-10 (Tart 2.41.1, macOS 27.0 guest):

- The guest cannot capture its own screen over SSH: SIP is on and `screencapture` has no Screen Recording grant. Shots therefore come from Virtualization's VNC server (`tart run --vnc-experimental`).
- That server is experimental. It answers one full-frame request per connection and then reports only changes, and a quickly repeated connection crashed tart, taking the VM down (`_VZVNCServer`, assertion in `addAccessorObserver`). `vnc.py serve` holds one connection for the whole session. Do not connect another VNC client to the port.
- `tart set --display` only offers a mode; the guest keeps its last one. `vm.sh up` selects 1920x1080 @2x from inside the guest.
- A VNC session restarted 12 seconds after the last one closed did not crash.
- Key combinations with Command sent as `super-` or `meta-` did nothing in Safari; use the menus.
- Anything that needs the GUI session from SSH (setting the wallpaper with `NSWorkspace`) has to run under `sudo launchctl asuser $(id -u) sudo -u admin`. AppleScript still times out there.
- A screen is language-matched to its film: set `AppleLanguages` and `AppleLocale`, then restart the guest.
- Key names: `meta` is Option and `alt` is Command. Holding `ctrl` and `meta` starts Push-to-Talk. The guest hears nothing, so a spoken request cannot be shot; send the same sentence with the bundled CLI instead.
- A double Control press also opens macOS Dictation's prompt and Quick Input opened only once; turn the Dictation shortcut off before shooting Quick Input.
- A click on a control that has just gone lands on whatever is under it. Stopping a guide by its pill focused Safari's address bar and opened its favorites over the page. Shoot, then look, before the next click.

## Render

```bash
cd tools/launch-video
pnpm install
pnpm run studio                                   # preview in the browser
for f in 0 1 2 3 4 5; do                          # the six styleframes
  pnpm exec remotion still src/index.ts Styleframes-ko ../../build/launch-video/styleframes/ko-$f.png --frame=$f
done
pnpm run render <Scene>-ko ../../build/launch-video/out/<scene>-ko.mp4 --crf=16
pnpm run render <Scene>-ko ../../build/launch-video/out/<scene>-ko-4k.mp4 --scale=2   # 3840x2160
```

Compositions are registered per language (`<Scene>-ko`, `<Scene>-en`). A shot is 3840x2160 and the stage is 1920x1080, so a camera zoom up to 2 stays sharp at 1080p output.

## Rules for scenes

- Every value is a function of time in seconds (`frame / fps`): no CSS transitions, no `Math.random`, no `Date`. A 30 fps draft and a 60 fps final then share one timeline.
- Cues sit on beats (`beats(bpm)`), so re-timing to the chosen track is one number.
- No linear motion. Use the curves in `motion.ts`: `out` for entrances, `inOut` for the camera and pointer, `in` for exits.
- Type is left-aligned and large; nothing sits centered under a picture like a subtitle. A screen is never shown flat and whole: tilt it or cut into it.
- No crossfades, sparkles, or bouncy springs. A camera never fully stops during a hold.
- Review rendered frames, not code: a contact sheet at 2 fps (`ffmpeg -i out.mp4 -vf "fps=2,scale=640:-1,tile=4x5" -frames:v 1 sheet.png`) and the frames around every cut.

Remotion is free for individuals and for teams of up to three people; a larger company needs a company licence ([License FAQ](https://www.remotion.dev/docs/license/faq)).
