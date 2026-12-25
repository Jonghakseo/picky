/** `PickyRemotePairingAttention`: what the user is told while the Remote access page is not in front. */
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { fakeHost, listed, run, settled, startCore } from "../testing/core-page";
import { until } from "../testing/fake-host";
import { FakeShell } from "../testing/fake-shell";
import { REMOTE_BANNER_TEXTS } from "./remote-banners";

async function desktop(language = "en") {
  const host = await fakeHost();
  const shell = new FakeShell();
  const page = startCore(host, { shell, presenter: { onUnacknowledged: () => {} }, systemLanguages: () => [language] });
  await listed(page);
  const tell = async (attention: object): Promise<void> => {
    host.broadcast({ type: "remoteAccessAttention", attention });
    await settled(page);
  };
  return { host, shell, page, tell };
}
const REQUEST = { kind: "pairingRequested", deviceName: "Galaxy Z Fold", confirmCode: "47" };

// parity: P24-077
// Not as on the Mac (contracts/windows-parity/differences.jsonl): P24-076
it("names the device and its number, moves no window, opens the page on a click, and goes once the request is over", async () => {
  const { shell, page, tell } = await desktop();
  await tell(REQUEST);
  expect(shell.notices).toEqual([{ id: "remote-pairing-approval", title: "A device wants to connect", body: "Galaxy Z Fold \u00b7 number 47. Connect or decline it in Picky Hub > Remote access.", about: { kind: "remote" } }]);
  // With a sound, and nothing else happens by itself.
  expect([shell.notices[0]!.silent, shell.calls, shell.attention]).toEqual([undefined, [], [true]]);
  page.core.shellEvents.noticeClicked("remote-pairing-approval");
  expect(shell.calls).toEqual([["openWindow", { kind: "hub", page: "remote" }]]);
  await tell({ kind: "pairingSettled" });
  await tell({ kind: "pairingSettled" });
  expect([shell.withdrawn, shell.attention]).toEqual([["remote-pairing-approval"], [true, false]]);
});

// Not as on the Mac (contracts/windows-parity/differences.jsonl): P24-076, P24-084
it("says nothing while the Hub is the window the user works in", async () => {
  const { shell, page, tell } = await desktop();
  await run(page, "hub.noteFront", { isFront: true });
  await tell(REQUEST);
  await tell({ kind: "locked" });
  expect([shell.notices, shell.attention]).toEqual([[], []]);
  await run(page, "hub.noteFront", { isFront: false });
  await tell({ kind: "locked" });
  expect([shell.notices.length, shell.attention]).toEqual([1, [true]]);
});

// Not as on the Mac (contracts/windows-parity/differences.jsonl): P24-084
it("says who locked remote access, and stops saying it when it is on again", async () => {
  const { shell, tell } = await desktop();
  for (const by of [{ kind: "device", name: "iPad", ip: "1.2.3.4" }, { kind: "messenger" }, undefined]) await tell({ kind: "locked", ...(by ? { by } : {}) });
  expect(new Set(shell.notices.map(({ title }) => title))).toEqual(new Set(["Remote access was locked"]));
  expect(shell.notices.map(({ body }) => body)).toEqual([
    "Locked from iPad. You can turn it back on in Picky Hub > Remote access.", "Locked by the Telegram owner. You can turn it back on in Picky Hub > Remote access.", "You can turn it back on in Picky Hub > Remote access.",
  ]);
  expect(shell.attention).toEqual([true, true, true]);
  await tell({ kind: "unlocked" });
  expect([shell.withdrawn, shell.attention]).toEqual([["remote-access-locked"], [true, true, true, false]]);
});

it("takes a request's notice down when the Host is gone", async () => {
  const { host, shell, tell } = await desktop();
  await tell(REQUEST);
  host.dropClients();
  await until("it is gone", () => shell.withdrawn.length === 1);
});

it("speaks the words of the app's catalog", async () => {
  const catalog = JSON.parse(await readFile(new URL("../../../../Picky/Resources/Localizable.xcstrings", import.meta.url), "utf8")) as { strings: Record<string, { localizations: Record<string, { stringUnit: { value: string } }> }> };
  for (const [key, text] of Object.entries(REMOTE_BANNER_TEXTS)) expect({ en: catalog.strings[key]?.localizations.en?.stringUnit.value, ko: catalog.strings[key]?.localizations.ko?.stringUnit.value }, key).toEqual(text);
  const { shell, tell } = await desktop("ko");
  await tell(REQUEST);
  expect(shell.notices[0]!.body).toContain("확인 숫자 47");
});
