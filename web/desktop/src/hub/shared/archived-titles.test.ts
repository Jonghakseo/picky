import { signal } from "@preact/signals";
import { expect, it, vi } from "vitest";
import type { DockState } from "../../../../client-core/src/page/protocol";
import { RecordedSource } from "../../page/source";
import { dockRow, dockState } from "../../testing/recordings";
import type { HubHost } from "../host";
import { remote } from "./remote";

const entry = (sessionId: string, at: number) => ({ id: `${at}`, at, action: "command", fields: { sessionId } });

// parity: P11-263
it("the activity of remote devices names a Pickle also after it was archived", async () => {
  const dock = (version: number): DockState => dockState(["live"], [dockRow("live", "running", { title: "Live" })], { archived: { count: 2, version } });
  const activity = (...ids: string[]) => ({ activity: { entries: ids.map(entry), hasMore: false, isLoading: false } });
  const access = { gateway: { kind: "off" }, devices: [], tailscale: {}, quickTunnel: { state: { kind: "off" } } };
  const source = new RecordedSource({ dock: dock(1), remote: { access }, remoteActivity: activity("live") });
  let archive = [{ id: "x", title: "Other" }, { id: "old", title: "Old work" }];
  source.answer = (name, args) => {
    if (name !== "archive.list") return undefined;
    const from = archive.findIndex(({ id }) => id === (args as { after?: string }).after) + 1;
    return { ok: true, value: { rows: archive.slice(from, from + 1), version: 1, next: from + 1 < archive.length ? archive[from]!.id : null } } as never;
  };
  const { data } = remote({ source, settings: signal(undefined) } as unknown as HubHost);
  const reads = () => source.sent.filter(({ name }) => name === "archive.list").length;
  expect([data.value?.roomTitles, reads()]).toEqual([{ live: "Live" }, 0]);

  source.set("remoteActivity", activity("live", "old", "deleted") as never);
  await vi.waitFor(() => expect(data.value?.roomTitles).toEqual({ live: "Live", old: "Old work" }));
  expect(reads()).toBe(2);
  // Only a change of the archive can bring the one that was not there.
  source.set("dock", dock(1));
  expect(reads()).toBe(2);
  archive = [{ id: "deleted", title: "Archived now" }, ...archive];
  source.set("dock", dock(2));
  await vi.waitFor(() => expect(data.value?.roomTitles.deleted).toBe("Archived now"));
});
