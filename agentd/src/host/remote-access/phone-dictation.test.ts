/** `PickyRemoteDictationReadiness` and `PickyRemoteDictationTranscriber` (PickyRemoteProtocolTests, PickyRemoteHubTests), with the speech service in the desktop client. */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { ControlHarness, FakeWindow, settled } from "./__tests__/control-harness.js";
import type { RemoteDictationOutcome } from "../remote-access-protocol.js";

const made: ControlHarness[] = [];
afterEach(() => { for (const harness of made.splice(0)) harness.dispose(); });

async function connected(): Promise<ControlHarness> {
  const harness = new ControlHarness({ enabled: true, entrance: "localOnly" });
  made.push(harness);
  await harness.connect();
  return harness;
}
const offered = (harness: ControlHarness) => harness.hub.last("hub.config")?.dictation;
const report = (harness: ControlHarness, readiness: string, window?: FakeWindow) => harness.run("reportRemoteDictation", { readiness }, window);

/** A phone sends a recording: its file, and what the phone gets back. */
async function record(harness: ControlHarness, name = "a.m4a"): Promise<{ filePath: string; answer: () => unknown }> {
  const filePath = join(harness.directory, name);
  writeFileSync(filePath, "sound");
  harness.say({ type: "gateway.request", requestId: name, request: { type: "dictation.transcribe", filePath, mime: "audio/mp4" } });
  await settled();
  return { filePath, answer: () => harness.hub.sent.find((message) => message.type === "hub.response" && message.requestId === name) };
}

// parity: P24-045, P24-046
it("tells the phone whether the desktop could write a recording down, and every change of that once", async () => {
  const harness = await connected();
  expect(offered(harness)).toEqual({ available: false, reason: "macUnavailable" });
  for (const reason of ["macPermission", "macService"]) {
    await report(harness, reason);
    expect(offered(harness)).toEqual({ available: false, reason });
  }
  await report(harness, "ready");
  expect(offered(harness)).toEqual({ available: true });
  const configs = () => harness.hub.types().filter((type) => type === "hub.config").length;
  const before = configs();
  await report(harness, "ready");
  expect(configs()).toBe(before);
  harness.control.detach(harness.window);
  expect(offered(harness)).toEqual({ available: false, reason: "macUnavailable" });
});

// parity: P24-044
it("has a window that is ready write it down, returns the words, and deletes the file", async () => {
  const harness = await connected();
  const other = new FakeWindow();
  harness.control.attach(other);
  await report(harness, "macService");
  await report(harness, "ready", other);
  const { filePath, answer } = await record(harness);
  const { requestId } = other.recordings[0]!;
  expect([harness.window.recordings, other.recordings]).toEqual([[], [{ requestId, filePath, mime: "audio/mp4" }]]);
  expect(existsSync(filePath)).toBe(true);
  // Only the window that was asked may answer.
  await harness.run("answerRemoteDictation", { requestId, outcome: { ok: true, text: "wrong" } });
  expect(answer()).toBeUndefined();
  await harness.run("answerRemoteDictation", { requestId, outcome: { ok: true, text: " Ship it on Friday \n" } }, other);
  await expect.poll(answer).toEqual({ type: "hub.response", requestId: "a.m4a", ok: true, data: { text: "Ship it on Friday" } });
  expect(existsSync(filePath)).toBe(false);
});

// parity: P24-044, P24-046
it.each<[string, RemoteDictationOutcome | "leaves" | "notAsked", string]>([
  ["nothing was said", { ok: true, text: "  " }, "noSpeech"],
  ["the service refused", { ok: false, code: "macService", message: "no key" }, "macService"],
  ["the window closed meanwhile", "leaves", "macUnavailable"],
  ["nobody allowed the recognizer yet, and nobody is asked", "notAsked", "macPermission"],
])("deletes the file and says why when %s", async (_case, outcome, code) => {
  const harness = await connected();
  await report(harness, outcome === "notAsked" ? "macPermission" : "ready");
  const { filePath, answer } = await record(harness);
  if (outcome === "notAsked") expect(harness.window.recordings).toEqual([]);
  else if (outcome === "leaves") harness.control.detach(harness.window);
  else await harness.run("answerRemoteDictation", { requestId: harness.window.recordings[0]!.requestId, outcome });
  await expect.poll(answer).toMatchObject({ ok: false, error: { code } });
  expect(existsSync(filePath)).toBe(false);
});
