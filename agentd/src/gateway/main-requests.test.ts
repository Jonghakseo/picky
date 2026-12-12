import { describe, expect, it } from "vitest";
import { DaemonCommandError, type DaemonLink } from "./daemon-link.js";
import { HubRequestError } from "./hub-link.js";
import { mainRequestWithoutApp } from "./main-requests.js";

/** The one method the main requests use, recording what would reach the primary through the Host. */
function fakeHost(fail?: Error): { link: DaemonLink; sent: Array<Record<string, unknown>> } {
  const sent: Array<Record<string, unknown>> = [];
  const link = {
    send: async (command: Record<string, unknown>) => {
      sent.push(command);
      if (fail) throw fail;
    },
  } as unknown as DaemonLink;
  return { link, sent };
}

describe("the main conversation with Picky.app closed", () => {
  it("sends the app's own commands to the primary, with a context that carries nothing from the screen", async () => {
    const host = fakeHost();
    const now = new Date("2026-12-10T00:00:00.000Z");
    await mainRequestWithoutApp(host.link, { type: "main.send", text: "  오늘 일정 알려줘  ", contextId: "messenger-telegram-abc" }, now);
    await mainRequestWithoutApp(host.link, { type: "main.abort" });
    await mainRequestWithoutApp(host.link, { type: "main.answer", requestId: "question-1", value: { choice: "yes" } });
    await mainRequestWithoutApp(host.link, { type: "main.new" });
    expect(host.sent).toEqual([
      {
        type: "routeTask",
        context: {
          id: "messenger-telegram-abc",
          source: "text",
          capturedAt: "2026-12-10T00:00:00.000Z",
          transcript: "오늘 일정 알려줘",
          screenshots: [],
          inkMarks: [],
          warnings: ["remote=true"],
        },
      },
      { type: "abortMainAgent" },
      { type: "answerMainExtensionUi", requestId: "question-1", value: { choice: "yes" } },
      { type: "resetMainAgent" },
    ]);
  });

  it("marks a messenger's message with its channel, which the main agent's prompt names", async () => {
    const host = fakeHost();
    await mainRequestWithoutApp(host.link, { type: "main.send", text: "hi", contextId: "context-3f2b8c1e-9d4a", channel: "telegram" });
    expect(host.sent[0]).toMatchObject({ type: "routeTask", context: { id: "context-3f2b8c1e-9d4a", warnings: ["remote=true", "channel=telegram"] } });
  });

  it("leaves dictation to the app and says why", async () => {
    const host = fakeHost();
    await expect(mainRequestWithoutApp(host.link, { type: "dictation.transcribe", filePath: "/tmp/a.ogg", mime: "audio/ogg" }))
      .rejects.toMatchObject({ code: "appClosed" });
    expect(host.sent).toEqual([]);
  });

  it("reports a primary the Host cannot reach as the Mac being away, and other refusals with their code", async () => {
    await expect(mainRequestWithoutApp(fakeHost(new DaemonCommandError("no primary", "primaryUnavailable")).link, { type: "main.abort" }))
      .rejects.toEqual(new HubRequestError("macOffline", "no primary"));
    await expect(mainRequestWithoutApp(fakeHost(new DaemonCommandError("busy", "runtimeRestarting")).link, { type: "main.new" }))
      .rejects.toMatchObject({ code: "runtimeRestarting" });
    await expect(mainRequestWithoutApp(fakeHost(new Error("daemon host timed out on routeTask")).link, { type: "main.send", text: "hi" }))
      .rejects.toMatchObject({ code: "timeout" });
  });
});
