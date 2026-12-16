# Launch video

For the current 30 s home page film, install the pnpm dependencies here and in `picky-day/`. Run `studio/desk.sh proof` for contact sheets or `studio/web.sh film` for both languages (append `ko` or `en` for one). This entry uses `src/desk/`, the web desk's art and cursor spring, and `audio/desk.py` (FFmpeg and Python with NumPy; set `PYTHON` to the interpreter). It is an animation, not footage or a measure of response time. Check the first encode in `build/launch-video/desk/` and the compressed MP4 and poster in `picky-day/public/film/`; keep the two hand-timed `film-<lang>.vtt` files in sync. No shooting VM or private assets are needed.

The original Picky launch film (60 s and a 20 s cut, Korean and English) was built in code with [Remotion](https://www.remotion.dev). It is not a screen recording. Real 4K shots of Picky running in a macOS VM are joined by a camera, a drawn pointer, type, music and sound effects. The concept, look, and shot-by-shot plan are in [docs/brief.md](docs/brief.md); read it before changing a scene. Four narrated feature films, one feature each, are made on the same project and look, in Korean and English ([Feature films](#feature-films) below): their scripts and what is real, rendered, or drawn in each are in [docs/feature-films.md](docs/feature-films.md).

This is a separate pnpm root, like `picky-day/`. Nothing here ships in the app.

| Path | Role |
|---|---|
| `studio/vm.sh` | The shooting VM: a clone of the UI gate's golden VM (`scripts/vm-ui-gate/`), 1920x1080 @2x, headless. |
| `studio/vnc.py` | Takes shots and sends clicks and keys through the VM's framebuffer. |
| `studio/master.sh` | Renders the four masters at 60 fps and brings their sound to -14 LUFS. |
| `studio/web.sh` | Runs `studio/desk.sh web` for the home page, or with `features` makes each narrated film, its card picture, and its captions. |
| `studio/fonts.sh` | Fetches the film's typeface, Paperlogy (SIL OFL 1.1), into `public/fonts/` from a pinned commit, with checksums. |
| `src/lib/design.ts` | The film's colors, frame, and type family. |
| `src/lib/motion.ts` | Easing curves, keyframe tracks. |
| `src/components/` | `Stage` (the dark room and grain), `Type` (display type, keycaps), `Mascot`. |
| `src/film/` | The film. `Film.tsx` holds the two timelines (the 60 second film and the 20 second cut) and their sound cues, `Cases.tsx` the use cases as data (shots, camera, words), `Opening.tsx` and `Closing.tsx` the scenes without a screen, `kit.tsx` the shared moves, `copy.ts` every word on screen. |
| `studio/assets/` | The fictional material the cases run on: pages, quotes, a memo, a meeting script, the shop repository, and `portal/`, the company portal of feature film A (below). |
| `audio/sfx.py` | Synthesises the sound effects. |
| `public/shots/` | Shots from the VM. Git-ignored: they are large and show a real account's answers. |
| `audio/cut.py`, `audio/cuts.json` | Cuts the music beds out of the chosen track on bar lines and checks the splices. The map of which bars play when is the JSON. |
| `public/audio/` | Music candidates and the chosen track. Git-ignored; the licence and measurements are in the brief. |
| `public/fonts/` | Paperlogy, fetched by `studio/fonts.sh`. Git-ignored. |
| `src/features/script.json` | The feature films' words: what the narrator says, what the user says or presses, the title cards, and the bar each line starts on. |
| `audio/narrate.py` | Records the feature films' narration with ElevenLabs, one file per line, into `public/audio/narration/` (git-ignored). Reads the key from `ELEVENLABS_API_KEY`. |
| `audio/cuts-close-up.json` | The feature films' music: the bar map of the chosen track and its 24-bar edit, cut with `audio/cut.py --map cuts-close-up.json`. |
| `audio/preview.py` | Lays a voice's takes on the music's bars: a sound-only preview of each feature film and each line's start time, under `build/launch-video/review/feature-films/`. |
| `audio/captions.py` | Writes a feature film's narration as WebVTT from its cue sheet, one caption a sentence, for the site's player. |

Everything generated goes to `build/launch-video/` (git-ignored): `music/` for the cut beds, `out/` for renders, `review/` for contact sheets, `studio/` for the VM's state and logs.

## What is real and what is drawn

- **Real:** every screen in a shot. Picky is the released build from `dl.picky.day`, installed in the VM, and the answers come from a real model account. A shot is one frame of the VM's display, lossless.
- **Drawn by the video:** the pointer (shots carry none), camera moves, the change from one shot to the next, the screenshot marquee and the unnamed chat box of the opening, type, keycaps, light, the end card, and anything that only exists in motion (a spinner, a voice level, streaming text). The film must not present a drawn element as a measurement: no response times, no success rates.
- The only stand-in screen is the phone: the real PWA with sample data, inside a drawn phone. What each case really did, and where a shot differs from what the film implies, is in section 11 of the brief.
- On-screen words use the approved copy in `assets/screenshots/copy.json` and `design/UX_WRITING.md`. A new claim goes there first.

## Shoot

Needs Tart and the golden VM (`scripts/vm-ui-gate/provision-golden.sh`), and `uv`.

```bash
tools/launch-video/studio/vm.sh up        # clone once, boot, start the VNC session
tools/launch-video/studio/vm.sh install   # the released Picky.dmg into the guest
tools/launch-video/studio/vm.sh ssh 'open -a /Applications/Picky.app'

cd tools/launch-video
studio/vnc.py shot public/shots/ko/first-run.png   # ko and en are shot separately, in VMs of their own (below)
studio/vnc.py move 1019 422 wait 0.4 click wait 1.5 shot public/shots/ko/first-run-allowed.png
studio/vnc.py drag 360 56 480 100        # move a window by its toolbar

studio/vm.sh clip "거래처별 매출 합계를 보려면 어디 눌러?"   # guest clipboard
studio/vm.sh ssh 'LC_ALL=en_US.UTF-8 ~/Studio/picky submit "$(cat /tmp/picky-clip.txt)" --wait' &
for i in $(seq -w 1 30); do studio/vnc.py wait 0.3 snap public/shots/ko/takes/ask/t-$i.png; done

tools/launch-video/studio/vm.sh stop      # keeps the disk: settings and sign-ins stay
```

For the launch film each language had its own VM, so a reshoot of one never disturbed the other's windows, Pickles, and sign-ins. `picky-video-studio` was the Korean one; it was deleted on 2026-11-30 after all films were approved, and `vm.sh up` builds a fresh one from the golden VM (its sign-ins, Chrome, portal, and Vault setup are redone by hand from this README). The English one was a clone of it with the system language switched and Picky's data cleared (it no longer exists; every command takes a VM through `PICKY_VIDEO_VM`):

```bash
tart clone picky-video-studio picky-video-studio-en      # with the Korean VM stopped
export PICKY_VIDEO_VM=picky-video-studio-en
studio/vm.sh up && studio/vm.sh push
studio/vm.sh ssh 'defaults write -g AppleLanguages -array en-US ko-KR; defaults write -g AppleLocale en_US'
studio/vm.sh stop && studio/vm.sh up                      # a full restart, see the limits below
```

Only one of the two runs at a time: they share `build/launch-video/studio/state.env`. English shots keep the Korean ones' window frames, so the camera positions in `Cases.tsx` serve both. Give a Pickle, a dock group, and a meeting a name of about 14 letters or fewer, or the dock cuts it short.

The feature films' English versions were shot in the Korean VM itself, its language switched in place and switched back afterwards. A clone that keeps Picky's data carries the same model sign-in into two VMs, and a token refreshed in one can end the sign-in in the other; a clone with the data cleared needs a new sign-in, a Vault login with its one-time code, and Chrome set up again. Switching in place costs a list of what to put back, kept while shooting (language and locale, time zone, the Vault item's name and note, Chrome's `intl.accept_languages`, the notes and the quotes folder, settings): write each change down with its old value as it is made, and restore from that list, then restart and look at the screen.

`~/Studio/picky` in the guest wraps the CLI inside Picky.app (`Contents/Resources/agentd/dist/cli.js` run by the bundled Node). `submit` sends a request with the live screen as context, the way a spoken or typed one does; `alarm-add`, `inbox-add`, `meeting-import`, and `pickle-create` stage the other cases. `shot` waits for a still screen; `snap` does not, so a loop of snaps catches an answer arriving. Keep the frames that tell the story as named shots and delete the rest of the take.

Coordinates are guest points. A shot waits until the screen has been still for half a second.

Limits found on 2026-11-10 (Tart 2.41.1, macOS 27.0 guest):

- The guest cannot capture its own screen over SSH: SIP is on and `screencapture` has no Screen Recording grant. Shots therefore come from Virtualization's VNC server (`tart run --vnc-experimental`).
- That server is experimental. It answers one full-frame request per connection and then reports only changes, and a quickly repeated connection crashed tart, taking the VM down (`_VZVNCServer`, assertion in `addAccessorObserver`). `vnc.py serve` holds one connection for the whole session. Do not connect another VNC client to the port.
- `tart set --display` only offers a mode; the guest keeps its last one. `vm.sh up` selects 1920x1080 @2x from inside the guest.
- After the guest restarts on its own (`shutdown -r`), the VNC session keeps the old picture wherever the new one did not change: a shot then mixes both. Stop the VM and start it again (`vm.sh stop`, `vm.sh up`) instead of restarting from inside.
- Restarting the VNC session while the VM runs is not safe: it worked twice after a 12 second wait and crashed tart the third time. A change to `vnc.py` takes effect at the next VM boot.
- The guest has no microphone and no Korean on-device transcription. Push-to-Talk's listening state opens with `picky ptt press`; a meeting's notes come from an imported transcript.
- The VM runs with `--no-audio`. With audio on, the guest plays through this Mac's speakers and listens to its microphone.
- Open a page with `open -a Safari http://...` and close the old tab; typed addresses with an unknown TLD become a search. Swipe the login notification away once only: a second swipe drags the window under it.
- Key combinations with Command sent as `super-` or `meta-` did nothing in Safari; use the menus.
- Anything that needs the GUI session from SSH (setting the wallpaper with `NSWorkspace`) has to run under `sudo launchctl asuser $(id -u) sudo -u admin`. AppleScript still times out there.
- A screen is language-matched to its film: set `AppleLanguages` and `AppleLocale`, then restart the guest.
- Key names: `meta` is Option and `alt` is Command. Holding `ctrl` and `meta` starts Push-to-Talk. The guest hears nothing, so a spoken request cannot be shot; send the same sentence with the bundled CLI instead.
- A double Control press also opens macOS Dictation's prompt and Quick Input opened only once; turn the Dictation shortcut off before shooting Quick Input.
- A click on a control that has just gone lands on whatever is under it. Stopping a guide by its pill focused Safari's address bar and opened its favorites over the page. Shoot, then look, before the next click.

## The company portal (feature film A)

`studio/assets/portal/` is 하늘상점 그룹웨어, a fictional company portal: a sign-in, a one-time code, a certificate form, and a PDF, served in the guest at `https://gw.haneulshop.example`. Film A's request is carried out on it for real. The account, its password, and its OTP key are made up and sit in `server.mjs`. So are the people: names in the films are invented ones no real person carries (김도키, 박모키, 이피코, 한루키), and the bank is 구름은행. The resident registration number and the business registration number on the certificate are obvious placeholders (`940412-2000000`, `000-00-00000`), not numbers anyone holds, and the home and office addresses are on made-up streets (예시로, 샘플로).

```bash
studio/assets/portal/check.sh     # makes the private CA and certificate under build/launch-video/studio/portal-tls/ (git-ignored), then walks the portal with curl
studio/vm.sh push                 # studio/assets -> ~/Studio/assets
# Copy ca.pem, gw.pem, and gw-key.pem to ~/Studio/portal-tls in the guest. Then trust the CA from inside the login session;
# the guest shows a password window, answered over VNC:
studio/vm.sh ssh "echo admin | sudo -S -p '' launchctl asuser \$(id -u) security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain /Users/admin/Studio/portal-tls/ca.pem" &
studio/vm.sh ssh "grep -q haneulshop /etc/hosts || echo '127.0.0.1 gw.haneulshop.example' | sudo tee -a /etc/hosts"
studio/vm.sh ssh '~/Studio/assets/portal/start.sh ko --think 900'     # again after every vm.sh up, and after vm.sh clock
```

`--think <ms>` holds the answer to the sign-in, one-time code, and issue requests that long, so the filled-in page stays on screen for a shot. Start the portal after `vm.sh clock`: Node keeps the time zone it started with, and the portal's dates would be a day off.

Chrome goes into the guest from Google's stable disk image, starts with `--no-first-run --no-default-browser-check`, and gets remote debugging turned on at `chrome://inspect/#remote-debugging` over VNC. The login goes into Picky's Vault with `picky vault-add "하늘상점 그룹웨어" --kind login --host gw.haneulshop.example --username doki.kim --note ...` (the password on standard input), and its one-time code is added on the Hub's Vault page from the setup key. Before each take: `curl -sS https://gw.haneulshop.example/__reset`, empty `~/Downloads`, `picky main-new`, close the extra tabs.

Found on 2026-11-26 and 27 (Picky 0.23.6, Chrome 158):

- How the request is sent decides what the screen shows, so pick the way by the shot:

  | Sent with | The Vault | The answer |
  |---|---|---|
  | Quick Input (typed) | countdown notice, 5 s | bubble beside the pointer |
  | The debug CLI inside the app (`Contents/Resources/agentd/dist/debug-cli.js text '<sentence>' --execute`, run with the bundled Node) | countdown notice | no bubble: text injected this way is not shown beside the pointer |
  | `picky submit` | a question card to answer: a turn started from the CLI counts as text from outside (`docs/vault-implementation.md` 5.1) | bubble beside the pointer |

- Quick Input (two Control presses, 0.06 s each, 0.15 s apart) and Push-to-Talk open from VNC only while Picky is the active app. With another app in front, nothing happens; whether a real keyboard behaves the same was not checked. To open Quick Input over another app, make Picky active without opening a window and press the keys right after. The other app's window is then drawn inactive in those frames. `open -a Picky` would bring the Hub up instead.

  ```swift
  // swiftc -O act.swift -o /tmp/act, then: studio/vm.sh gui /tmp/act
  import AppKit
  if let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.jonghakseo.picky").first {
    print(app.activate(options: [.activateAllWindows]))
  }
  ```

- `picky ptt press` shows the listening state (amber pointer, the "this screen goes with the next request" pill) although the guest has no microphone and the voice input fails at once.
- What Picky fills in from the screen comes from the request's screenshot. Keep other windows off the memo. Of eleven runs, one read the bank's name wrong (모아은행, its name then, as 보아은행) and one stopped to ask which bank: look at the issued page before keeping a take.
- The Vault's card comes 10 to 16 seconds after the request, not at a fixed time. Paste the memo's next line when the card shows, or the line lands before the card.
- On 0.23.6 the operating border and its tag were drawn 11 points below a window right under the menu bar, which is where the portal's Chrome window sits (`docs/device-control-design.md` 8.11, fixed in 72535e549). The Korean VM therefore runs 0.23.6 plus that fix and, since film C's third shoot, the fix of a934ae992 (below), signed like the release. The release it replaced is in the guest's home (`~/Picky-0.23.6-release.app`). Both fixes shipped in 0.23.7, so `vm.sh install` now puts in a release that has them.
- Chrome offers to save the password once the Vault has typed it. In the Korean VM the offer is turned off in Chrome's password manager settings (a user setting, not a policy).
- Chrome's download list keeps earlier takes' files. Clear it at `chrome://downloads` before each take and look at the empty page: with the automation banner showing, **Clear all** sits 46 points lower (1865, 202).
- After Chrome restarts, its first connection shows the remote debugging prompt and brings Chrome in front of the app in use.
- A click by Picky leaves the link's address in Chrome's status bar at the bottom left. It is real and stays in the shots after the download.
- macOS tips notifications arrived mid-take. They are turned off in the Korean VM (System Settings, Notifications, Tips).
- Two VNC clicks less than 0.6 s apart are a double click and select a word. Click an inactive window's title bar first, then its content once.
- `vnc.py` could not scroll while the films were shot, so no shot shows the lower part of a long page (the Hub's settings). `vnc.py scroll` came on 2026-11-29: it turns the wheel under the pointer, about 10 points a notch.
- The guest's Chrome has `DefaultBrowserSettingEnabled = 0` in its preferences, so `chrome://` pages say the browser is managed. The portal's pages and the download bubble do not show it.
- AppleScript from SSH opens a permission window in the guest and hangs for a minute. Do not use it.
- A VNC click on a Pickle's card sometimes goes through it to the desktop: Finder becomes the active app, the card closes, and a paste then leaves a text clipping file on the desktop. It happened on the question field of a card that had just opened and on a composer that already had focus. A card opened by clicking its dock row already has the text cursor in its composer, so paste without clicking; for a question field, click the composer first and then the field. Check after every paste that the words are in the card (`ls ~/Desktop | grep -c textClipping` finds a miss; the file's Korean name is in NFD and a typed pattern does not match it).
- What is on screen at the request decides what the main agent hands a Pickle. With only the memo showing, the Pickle of film B asked where the quotes were in three runs out of three; with the quotes folder's Finder window beside the memo (path bar on), the hand-over named the folder and the three files and the Pickle did not ask, in the one run tried.
- A message sent to a working Pickle is queued until its next step: sent 28 s in, film B's added condition was taken 20 s later, when the first answer was finished, and the bubble showed **Edit** and **Cancel send** under it until then.
- `vm.sh ssh` does not pass standard input. Write a file in the guest with a heredoc inside the command string; a pipe leaves it empty.
- The two Control presses of Quick Input can fail while a loop of `vnc.py snap` runs on the same session. Start the loop after the panel is open.
- A meeting records in the guest although it has no audio device: the dock row counts up and the system track grows, the microphone track stays empty. Ending it fails at once (no Korean on-device transcription), so notes come from `picky meeting-import` of a transcript under the same title, time, event, and attendees; a recorded meeting cannot be given a transcript.
- `picky meeting-plan` puts an upcoming meeting in the dock without a Google account: on 0.23.6 it needs `--event google:<id>` and the Host does not check the id against a calendar.
- The second line of a finished meeting's dock row ("5 to do · Ready") shows only at dock size L (`hud.dockSizePreset`).
- How an action item is worded decides what its Pickle does. "Send the draft" made it look for Gmail and report a Gmail error; "write the draft" made it write a file and name only the file in its answer; "show me the three lines, no need for a separate file" made it answer with the lines.
- On 0.23.6 a handed-off action item does not turn from **In Progress** to **Done** by itself with the default settings (docs/feature-films.md, section 6; fixed in a934ae992). On the build the Korean VM runs now it does, within half a second of the Pickle finishing, in a card left open and in the Hub. Do not shoot that chip by forcing it on a build without the fix.
- Closing a meeting's card after its notes were read takes the meeting's row out of the dock, and nothing in the dock brings the card back (the Hub's meeting page still shows it). A shot that needs the card again needs another meeting.
- Pressing a Pickle's dock row while a meeting's card is open shows both cards: the meeting's moves left, over the window beside it.
- The guest's disk is nearly full (3.1 GiB free on 2026-11-28, after one of the kept app bundles was removed). macOS raised its low disk space notification once at 2.9 GiB. Make room before a shoot that installs another build.
- A tab whose title runs past about 50 characters loses its operating border: the title reaches Picky cut short and matches no Chrome window, so the front tab is marked as a background tab (a product defect, found on the portal's English form page; fixed in 5113981b0, after the build the VM runs). The portal's English tab titles are 47 characters or fewer for that reason.
- Quick Input shows one line on the build the VM runs: an English sentence of 39 characters went in with its first letters hidden under the panel's icon. The English films keep the panel empty until Return. A long draft wraps since b9ecc06de and b9000ee9b.
- The Vault CLI cannot rename an item. The name is changed on the Hub's Vault page (item, then Edit; the detail window was scrolled with a drag of its scroll bar, before `vnc.py scroll`).
- English on-device transcription is not supported in the guest either, so an English recording ends the way a Korean one does.
- The guest's meeting-notes model (`meetingNotes.model`, `gpt-6-luna`) wrote the notes of an English transcript in Spanish nine times out of ten. The English film was shot with `gpt-6.2-sol` set for the shoot. A product matter, fixed in 3e098ba62, after the build the VM runs.
- With no card open the dock folds to a narrow bar of icons. Pin it open with its ribbon to keep a Pickle's name readable in a shot, and unpin it after.
- A Pickle that waits on a question raises a macOS notification at the top right for a few seconds.

## Render

```bash
cd tools/launch-video
pnpm install
studio/fonts.sh                                   # the typeface, once
pnpm run studio                                   # preview in the browser
audio/sfx.py && audio/cut.py                      # sound effects and beds, then copy the beds:
cp ../../build/launch-video/music/ramp-it-up-60s.wav public/audio/bed-60s.wav
cp ../../build/launch-video/music/ramp-it-up-20s.wav public/audio/bed-20s.wav
pnpm run render Draft-ko ../../build/launch-video/out/picky-launch-ko-draft.mp4 --image-format=jpeg --crf=18   # 30 fps
studio/master.sh                                  # all four films at 60 fps, -14 LUFS
pnpm run render Film-ko ../../build/launch-video/out/picky-launch-ko-4k.mp4 --scale=2                        # 3840x2160
```

If every render times out at "Waiting for root component to load", Remotion's headless shell has stopped drawing frames: on 2026-11-28 `requestAnimationFrame` never fired in it on this Mac (Chrome logged `CVDisplayLinkCreateWithCGDisplay failed`), from one render to the next, cause not found. `export PICKY_FILM_CHROME_MODE=chrome-for-testing` renders with Chrome for Testing in its new headless mode instead (`remotion.config.ts`), one frame at a time: with more tabs it dropped boxes that have a backdrop filter for a few frames at a time. The same frame differs by 51 to 57 dB PSNR between the two browsers. To look at a page of the site or the bundle in a headless browser by hand, the system Chrome with `--headless=new` and a temporary profile worked; Chrome for Testing started that way did not navigate.

Compositions are `Film-<lang>` and `Cut-<lang>` (60 fps: the 60 second film and the 20 second cut) with `Draft-<lang>` and `CutDraft-<lang>` (30 fps) as their drafts, the same timelines. `Backdrop-<lang>` (30 fps) is every case's screen with no words and no sound at three-quarter speed, a loop for the site's first screen; `studio/web.sh` renders it and writes the web files after `studio/master.sh`. A shot is 3840x2160 and the stage is 1920x1080, so a camera zoom up to 2 stays sharp at 1080p output.

## Feature films

Four narrated films of 50.5 seconds, one feature each, on the launch film's stage, type, and camera. Their plan is [docs/feature-films.md](docs/feature-films.md); the code is `src/features/`.

```bash
cd tools/launch-video
audio/cut.py --map cuts-close-up.json                 # the music bed, once, and again after its tempo changes
audio/narrate.py --voice <voice id> --name han        # the narration, with ELEVENLABS_API_KEY set; records only changed lines
audio/preview.py --name han                           # sound-only previews, and the cue sheet src/features/cues.ko.json
studio/feature.sh --draft a b c d                     # 30 fps drafts into build/launch-video/out/feature-<film>-ko-draft.mp4
studio/feature.sh                                     # the four masters at 60 fps, -14 LUFS: picky-feature-<film>-ko.mp4
studio/web.sh features                                # each film for picky.day, with its card picture and captions
```

English is the same with `--lang en` on `narrate.py`, `preview.py` (voice `jessica`, cue sheet `cues.en.json`), and `feature.sh` (`--lang en` first, then `--draft`).

- Compositions are `Feature-<film>-<lang>` (60 fps) and `FeatureDraft-<film>-<lang>` (30 fps), film being `a`, `b`, `c`, or `d` and lang `ko` or `en`.
- A film's file takes the language: where an English screen or line differs from the Korean one (a longer card, a phrase said earlier), it holds a value for each. Words longer than the Korean ones are fitted by `scenes.tsx` (line breaks in `script.json`'s English titles and answers, type sized by measured letter widths). After a change to a shared file, render Korean stills before and after and compare them: the Korean films are approved.
- A line's time comes only from the cue sheet, which `audio/preview.py` writes when its `--name` is the voice named in `script.json`. Do not edit it by hand: change the words in `script.json`, record, and run the preview again.
- The films' tempo is `tempo` in `audio/cuts-close-up.json`: 120 BPM, a bar of 2 seconds, where the track was recorded at 105. `audio/cut.py` cuts the edit at the track's tempo and then plays it faster with its pitch kept, which needs Rubber Band 4.0 (`brew install rubberband`). `audio/preview.py` places the lines on those bars and plays the takes faster by the same rate, as the films do; the cue sheet carries the tempo, the length, and that rate, and the film code reads them from it. To change the tempo, change that one number, then run `cut.py`, `preview.py`, and the render again.
- Lines start on the bar `script.json` gives them, cuts sit on bar lines, shots change on beats, and the answer card arrives on the frame the music stops (bar 25, 48 s). A film is 50.5 seconds.
- A film's shots are `public/shots/<lang>/features/<film>/<name>.png`, and the film's own file `src/features/film-<film>.ts` names them with their camera and cues (`spec-kit.ts` holds what the four share, `spec.ts` picks the film). A reshoot replaces files under the same names; the film needs no edit unless a window moved.
- A stretch of a film that is not a screen (B's phone) is a `scene` of its segment, and something drawn over a screen is its `over`: components the film's file names, given the seconds since the segment began.
- A shoot delivers into `features/<film>-shoot/` first. Look at the shots, then copy them into `features/<film>/`.
- A shot changes on its frame here, not over the launch film's tenth of a second: when a page changes, the overlap showed two pages at once.
- Film D is not shot: a pull request's reviews and CI cannot be staged in the VM. `render/render.sh` draws it the way the `github-pr` Hub guide is drawn (`tools/hub-guides`): the production conversation card, PR badge, popover content, and dock, fed what the Host would send for a fictional pull request, composed into one 1920x1080-point desktop at 2x per named state in `public/shots/ko/features/d-render/`. It links the Debug build in the shared DerivedData (or a frozen copy: `PICKY_DERIVED_DATA_PATH` with `FILM_ALLOW_STALE=1`) and runs no `xcodebuild`, app, or daemon; `FILM_ONLY=card,review` renders some states. A state is one entry of `render/Sources/FilmStates.swift`, and every invented word is in `FilmCopy.swift`. The popover's surface, the response-style menu, the editor window, the menu bar, and the wallpaper are drawn by the renderer, since a popover and a menu cannot open offscreen.
- Film B's phone is the real phone web app with sample data, as the launch film's was. `node studio/phone/capture.mjs` builds `agentd/web` in its demo mode with the data module replaced by one Pickle that waits on a two-choice question (`studio/phone/copy.ko.json` holds its words), clicks the page through a throwaway headless Chrome, and writes `public/shots/ko/features/b-render/phone-*.png` at 1206x2334: the room list, the question, each choice picked, and each choice answered. The demo mode does not record an answer on the question the way the daemon does, so the two answered screens are builds of their own carrying the answered data. Nothing is drawn or edited in the page. The phone's frame and the lock-screen notification are drawn by the film; the notification's words are the product's (`agentd/src/gateway/push/push-copy.ts`).

## Rules for scenes

- Every value is a function of time in seconds (`frame / fps`): no CSS transitions, no `Math.random`, no `Date`. A 30 fps draft and a 60 fps final then share one timeline.
- No linear motion. Use the curves in `motion.ts`: `out` for entrances, `inOut` for the camera and pointer, `in` for exits.
- Type is left-aligned and large; nothing sits centered under a picture like a subtitle. A screen is never shown flat and whole: tilt it or cut into it.
- No crossfades, sparkles, or bouncy springs. A camera never fully stops during a hold.
- Review rendered frames, not code: a contact sheet at 2 fps (`ffmpeg -i out.mp4 -vf "fps=2,scale=640:-1,tile=4x5" -frames:v 1 sheet.png`) and the frames around every cut.

Remotion is free for individuals and for teams of up to three people; a larger company needs a company licence ([License FAQ](https://www.remotion.dev/docs/license/faq)).
