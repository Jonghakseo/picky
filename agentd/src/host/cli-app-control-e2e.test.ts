/**
 * `picky open | stop | main-new` through the Host with real processes (mock runtime, Node only). The CLI's connection never
 * registers; the desktop app's does, with `appControl`, and the primary asks it. Both reach the primary through the Host's
 * session endpoint, and with no app the primary stops or resets the main agent itself. The messenger actions (`picky telegram-*`)
 * need the app, and its answer carries the channel's snapshot back to the CLI.
 */
import { afterEach, describe, expect, it } from "vitest";
import { startRealHost, type RealHost } from "./__tests__/real-host.js";

let host: RealHost | undefined;
afterEach(async () => {
  await host?.stop();
  host = undefined;
});

describe("the CLI's app control through the Host", () => {
  it("asks the app that registered appControl, and without one opens nothing but still stops and resets the main agent", async () => {
    host = await startRealHost();
    const cli = await host.open();

    // No desktop app yet: a window cannot be opened, and the main agent is stopped and reset by the daemon.
    await expect(cli.request({ type: "runAppControl", action: "open", target: "picky://hub/meetings" })).rejects.toThrow("Picky app is not connected");
    await expect(cli.request({ type: "runAppControl", action: "messengerStatus", messenger: { channel: "telegram" } })).rejects.toThrow("Picky app is not connected");
    expect(await cli.request({ type: "runAppControl", action: "stopMain" })).toMatchObject({ type: "appControlResult", action: "stopMain", handledBy: "daemon" });
    expect(await cli.request({ type: "runAppControl", action: "newMainConversation" })).toMatchObject({ type: "appControlResult", handledBy: "daemon" });

    const app = await host.open();
    await app.request({ type: "registerAppCapabilities", capabilities: ["appControl"], profile: "desktop" }, 60_000);

    const from = app.frames.length;
    const opening = cli.requestRaw({ type: "runAppControl", action: "open", target: "picky://pickle/session-1" });
    const asked = await app.waitFor((frame) => frame.type === "appControlRequested", from, 30_000);
    expect(asked).toMatchObject({ action: "open", target: "picky://pickle/session-1" });
    app.fire({ type: "completeAppControl", requestId: asked.requestId });
    expect(await opening).toMatchObject({ type: "appControlResult", action: "open", handledBy: "app" });

    // The app's refusal comes back as the CLI's error, with the app's words.
    const refusedFrom = app.frames.length;
    const refused = cli.requestRaw({ type: "runAppControl", action: "open", target: "picky://pickle/gone" });
    const askedAgain = await app.waitFor((frame) => frame.type === "appControlRequested", refusedFrom, 30_000);
    app.fire({ type: "completeAppControl", requestId: askedAgain.requestId, errorCode: "APP_CONTROL_TARGET_NOT_FOUND", errorMessage: "No Pickle with that id is on this Mac." });
    expect(await refused).toMatchObject({ type: "error", code: "APP_CONTROL_TARGET_NOT_FOUND", message: "No Pickle with that id is on this Mac." });

    // A messenger action: the app is asked with the channel and the token source, and its snapshot comes back to the CLI.
    const messengerFrom = app.frames.length;
    const connecting = cli.requestRaw({ type: "runAppControl", action: "messengerConnect", messenger: { channel: "telegram", tokenFromClipboard: true } });
    const askedConnect = await app.waitFor((frame) => frame.type === "appControlRequested", messengerFrom, 30_000);
    expect(askedConnect).toMatchObject({ action: "messengerConnect", messenger: { channel: "telegram", tokenFromClipboard: true } });
    const snapshot = { channel: "telegram", enabled: true, tokenSaved: true, state: "awaitingOwner", ownerLink: { url: "https://t.me/my_picky_bot?start=pk_x", expiresAt: "2026-12-10T09:32:00.000Z" } };
    app.fire({ type: "completeAppControl", requestId: askedConnect.requestId, messenger: snapshot });
    expect(await connecting).toMatchObject({ type: "appControlResult", action: "messengerConnect", handledBy: "app", messenger: snapshot });
  }, 300_000);
});
