/** What the HUD's card and the dashboard's say about the local service, in the words of the catalog (`PickyDaemonHealthPresentation`). */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { addStrings, setLocale } from "@ui/i18n";
import { serviceButtons, visibleServiceNotice, type ServiceNotice } from "@ui/hud-panels/model/notices";
import type { HostFailure } from "../../../client-core/src/page/protocol";
import { serviceNotice } from "../hud/notices";
import { serviceHealth } from "./service-health";

const json = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as Record<string, never>;

beforeAll(() => {
  // First: it starts from the page's own tables.
  setLocale("en");
  const catalog = json("../../../../Picky/Resources/Localizable.xcstrings") as unknown as { strings: Record<string, { localizations: Record<"ko" | "en", { stringUnit?: { value: string } }> }> };
  const words = Object.entries(catalog.strings).filter(([key]) => key.startsWith("daemonHealth.")).map(([key, { localizations: { ko, en } }]) => [key, { ko: ko.stringUnit!.value, en: en.stringUnit!.value }]);
  addStrings(Object.fromEntries(words) as Parameters<typeof addStrings>[0]);
  addStrings(json("../../i18n/desktop-strings.json"));
  addStrings(json("../../../ui/i18n/windows/strings.json"));
});

const failed = (part: Partial<HostFailure>) => serviceHealth({ status: "failed", failure: { cause: "launchFailed", message: "raw", restartAttempts: 0, ...part } })!;
const actionsOf = ({ primary, secondary }: ReturnType<typeof failed>) => [primary, ...secondary];

describe("the notice about the local service", () => {
  // parity: P19-001, P19-002, P19-019
  it("comes with the second restart in a row, has nothing to press, and goes when the service runs", () => {
    expect([undefined, { status: "stopped" }, { status: "starting" }, { status: "running", pid: 1, port: 2 }, { status: "restarting", attempt: 1, delayMs: 1 }].map((state) => serviceHealth(state as never))).toEqual([undefined, undefined, undefined, undefined, undefined]);
    const restarting = { status: "restarting", attempt: 2, delayMs: 1 } as const;
    expect(serviceHealth(restarting)).toEqual({ kind: "restarting", title: "Restarting the local Picky service", detail: "It quit unexpectedly and is restarting automatically.", secondary: [] });
    expect(serviceButtons(serviceNotice(restarting)!)).toEqual([]);
  });

  // parity: P19-003, P19-004, P19-016
  it("names the port, and the program to quit once it is known", () => {
    const taken = { cause: "portInUse", port: 17631, restartAttempts: 5 } as const;
    expect(failed(taken)).toMatchObject({ kind: "failed", title: "Another app is using Picky's port (17631)", detail: "The local Picky service couldn't start. Quit that app, then try again.", technicalDetail: "Port 17631 \u00b7 Restart attempts: 5" });
    expect(actionsOf(failed(taken))).toEqual(["retry", "viewLogs"]);
    expect(failed({ ...taken, portOwner: { pid: 41234, name: "Fiddler" } }).detail).toBe("The local Picky service couldn't start. Quit Fiddler (PID 41234), then try again.");
  });

  // parity: P19-007, P19-015, P19-016
  it("offers a report where trying again may not help", () => {
    const crashed = failed({ cause: "repeatedCrash", restartAttempts: 5, lastExitCode: 3221225477 });
    expect(crashed).toMatchObject({ title: "The local Picky service keeps quitting", technicalDetail: "Last exit code: 3221225477 \u00b7 Restart attempts: 5" });
    expect(crashed.detail).toContain("Picky restarted it 5 times and it quit each time, so Picky stopped trying.");
    expect(actionsOf(crashed)).toEqual(["retry", "reportProblem", "viewLogs"]);
    expect(failed({})).toEqual({ kind: "failed", title: "Couldn't launch the local Picky service", detail: "If trying again doesn't help, report the problem.", primary: "retry", secondary: ["reportProblem", "viewLogs"] });
    expect(failed({ restartAttempts: 2 }).technicalDetail).toBe("Restart attempts: 2");
  });

  // parity: P19-008, P19-009, P19-010
  it("sends the user of an install to the download page, and a developer to their own setup", () => {
    for (const cause of ["filesMissing", "nodeUnsupported"] as const) {
      expect(failed({ cause })).toEqual({ kind: "failed", title: "Some Picky files are missing", detail: "Files the local service needs weren't found. Download the latest version and reinstall Picky.", primary: "openDownloadPage", secondary: ["viewLogs"] });
      expect(failed({ cause, isDevelopment: true, message: "Node 20 is too old." })).toEqual({ kind: "failed", title: "The development Node setup can't be used", detail: "Check the Node path or version, then relaunch Picky.", technicalDetail: "Node 20 is too old.", secondary: ["viewLogs"] });
    }
  });

  // parity: P19-011, P19-013, P19-014
  it("stops another Picky only when its work runs in the background", () => {
    const background = failed({ cause: "otherHostRunning", holder: { pid: 42, buildId: "1.4 (99)", lifetime: "background" } });
    expect(background).toMatchObject({ title: "Another Picky is running background work", technicalDetail: "Build 1.4 (99) \u00b7 PID 42" });
    expect(actionsOf(background)).toEqual(["stopOtherHostAndStart", "viewLogs"]);
    const app = failed({ cause: "otherHostRunning", holder: { pid: 42, lifetime: "app" } });
    expect([app.title, actionsOf(app)]).toEqual(["Another Picky is running", ["retry", "viewLogs"]]);
    expect(app.detail).toContain("Quit that Picky, then try again.");
    const stopped = failed({ cause: "hostStopped" });
    expect([stopped.title, actionsOf(stopped)]).toEqual(["The local Picky service was stopped", ["retry", "viewLogs"]]);
  });

  it("shows the launcher's own words to nobody but a developer", () => {
    for (const cause of ["filesMissing", "nodeUnsupported", "portInUse", "portReserved", "launchFailed", "repeatedCrash", "hostStopped", "otherHostRunning"] as const) expect(JSON.stringify(failed({ cause })), cause).not.toContain("raw");
  });

  // parity: P19-019, P05-193
  it("is the same on the HUD, which has room for the first action", () => {
    const state = { status: "failed", failure: { cause: "repeatedCrash", message: "m", restartAttempts: 5 } } as const;
    const { title, detail } = serviceHealth(state)!;
    expect(serviceNotice(state)).toEqual({ kind: "failed", title, detail, actions: ["retry", "reportProblem", "viewLogs"] });
    expect(serviceButtons(serviceNotice(state)!).map(({ title: label }) => label)).toEqual(["Details", "Try again"]);
  });

  // parity: P19-018
  it("stays closed while only the count of work left changes, and shows the next step", () => {
    const step = (title: string, detail: string): ServiceNotice => ({ kind: "switchingVersion", title, detail, actions: ["switchNow"] });
    const closed = step("Switching to the updated Picky", "3 tasks left");
    expect(visibleServiceNotice(step("Switching to the updated Picky", "2 tasks left"), closed)).toBeUndefined();
    expect(visibleServiceNotice(step("Starting the updated Picky", ""), closed)?.title).toBe("Starting the updated Picky");
  });
});
