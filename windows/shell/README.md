# Picky for Windows: the shell

Electron with as little in it as possible: windows, the tray icon, notifications, starts and links. What Picky knows and decides is in client-core (`web/client-core`), what a page looks like in `web/desktop`. Why Electron, and the rules that came out of the prototype: `docs/multi-platform-plan.md` 10.3 and 10.8.

```
Picky.exe (this) -> node client-core\main.mjs -> node agentd\dist\host\index.js -> the primary daemon and one per Pickle
```

- `core-process.ts`, `core-session.ts`: client-core as a child, spoken to over stdio, started again when it dies. The end of its stdin stops it, so a shell that is killed leaves nothing behind.
- `page-windows.ts`: the only place that makes a window. No Node in a page, a sandbox, no other address, no permission, no request to anything but client-core. `preload/` gives a page its bridge (`HudBridge` and `HubBridge` in `web/desktop/src/page/shell.ts`) and checks what comes back; the shell checks it again.
- `hud-windows.ts`: one transparent window per display over its work area. `keyboard-lease.ts` borrows the keyboard for an open card and gives it back.
- `pointer.ts`: who takes a click. `native/pointer-standin.ts` is a mouse hook in a thread of this process, used until the native helper has run on Windows; `native/pointer-helper.ts` asks the helper over a pipe (`PICKY_SHELL_POINTER=helper`). The foreground window still needs `native/win32.ts` in both cases.
- `permissions.ts`: what Windows asks the user to allow, which is the microphone alone, and the page of Settings for it.
- `app-windows.ts`: the Hub, and a window per document. A document whose page is not built yet is refused.
- `web/desktop/src/page/window-colors.ts`: the color of a window before its page is there and of its title bar, and the theme's icon in the notification area.
- `core-page.ts`: the shell as one more page, for the settings it follows. It never sees the Host's token.

Next to come: the overlay windows (drawings, ink, companion, Quick Input) and voice. They are more classes beside `HudWindows` that use `PageWindow`, `PageMessages` and `PointerHook`.

## Build and check

```
pnpm --dir windows/shell run test                    rules, on any computer
node windows/shell/package.mjs --arch arm64 --dir    dist/win-arm64, a folder that runs
node windows/shell/package.mjs --arch all            both architectures with their installers
windows/shell/tools/vm/run.sh arm64 <results>        real input on the Windows VM; it uses the whole desktop
```

The installed app keeps everything of the user in `%LOCALAPPDATA%\Picky` (`PICKY_APP_SUPPORT_DIR`): logs in `Logs\` (`shell.log` has client-core's too), crash dumps in `Logs\Crashes`, what the shell remembers in `Client\shell.json`, Chromium's files in `Shell\`. Dumps stay there: nothing is uploaded. A folder of its own is a Picky of its own, with its own single instance.
