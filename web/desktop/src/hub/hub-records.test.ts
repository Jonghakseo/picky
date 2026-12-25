/** What the Statistics, Vault and Dashboard modules make of client-core's topics and answers. */
import { signal } from "@preact/signals";
import { describe, expect, it, vi } from "vitest";
import type { CommandFailure, CommandName, CommandOutcome, HostFailure } from "../../../client-core/src/page/protocol";
import { RecordedSource, type Recording } from "../page/source";
import { serviceHealth } from "../page/service-health";
import { dockRow, dockState } from "../testing/recordings";
import type { HubHost } from "./host";
import { dashboardActivity, dashboardSessions, expiredServices, jobsRead, memoryReview, remoteSummary } from "./shared/dashboard";
import { identityOf } from "./shared/identity";
import { limits } from "./shared/limits";
import { statistics } from "./shared/statistics";
import { createVault, vaultFailure } from "./shared/vault";

const AT = "2026-12-01T00:00:00.000Z";
const failure = (code: string, message = "no"): { ok: false; error: CommandFailure } => ({ ok: false, error: { code, message, uncertain: false } });
const done = (value: unknown = null) => ({ ok: true, value }) as CommandOutcome;

function hostOn(topics: Recording, answer: (name: CommandName, args: unknown) => CommandOutcome | undefined, shell: Partial<HubHost["shell"]> = {}) {
  const source = new RecordedSource(topics);
  source.answer = answer;
  const say = vi.fn<(text: string) => void>();
  const isConnected = signal(true);
  return { source, say, isConnected, host: { source, say, isConnected, shell } as unknown as HubHost };
}

describe("the statistics", () => {
  const snapshot = { generatedAt: AT, records: [], usageSamples: [], pendingClassificationCount: 0, classificationEnabled: false };

  // parity: P12-010
  it("ask client-core, and tell a lost connection from the daemon's own refusal", async () => {
    let next: CommandOutcome = done(snapshot);
    const { source, host } = hostOn({}, () => next);
    const loader = statistics(host);
    await loader.refresh();
    expect(loader.state.value.load).toMatchObject({ kind: "loaded", snapshot: { classificationEnabled: false } });
    await loader.setClassification(true);
    await loader.resetClassifications();
    expect(source.sent).toEqual([{ name: "statistics.read", args: {} }, { name: "statistics.configure", args: { classificationEnabled: true } }, { name: "statistics.reset", args: {} }]);
    const messageOf = async (outcome: CommandOutcome) => {
      next = outcome;
      await loader.refresh();
      const { load } = loader.state.value;
      return load.kind === "failed" ? load.message : load.kind;
    };
    expect(await messageOf(failure("statisticsFailed", "the history cannot be read"))).toBe("the history cannot be read");
    expect([await messageOf(failure("notConnected")), await messageOf(failure("internal", "a stack"))]).toEqual(["hub.stats.error.disconnected", "hub.stats.error.generic"]);
  });
});

describe("the plan limits", () => {
  it("show the daemon's own refusal, and none of client-core's", async () => {
    let next: CommandOutcome = failure("limitsFailed", "Usage limits unavailable on this daemon");
    const loader = limits(hostOn({}, () => next).host);
    const errorOf = async (outcome: CommandOutcome) => {
      next = outcome;
      await loader.refresh();
      return loader.state.value.error;
    };
    expect([await errorOf(next), await errorOf(failure("notConnected")), await errorOf(failure("noAnswer")), await errorOf(failure("internal", "a stack"))])
      .toEqual(["Usage limits unavailable on this daemon", "hub.stats.error.disconnected", "hub.stats.error.disconnected", "hub.stats.error.generic"]);
    const snapshot = { checkedAt: AT, providers: [] };
    expect(await errorOf(done(snapshot))).toBeUndefined();
    expect(loader.state.value.snapshot).toEqual(snapshot);
  });
});

describe("the Vault", () => {
  const item = (id: string, more: object = {}) => ({ id, kind: "login", name: id, enabled: false, subject: "both", approval: "ask", notifySeconds: 5, createdAt: AT, updatedAt: AT, target: { hosts: ["example.com"], username: "me" }, ...more }) as never;

  // parity: P25-004, P25-005
  it("tells an empty list from one that has not come, and shows none without a connection", () => {
    const { source, host, isConnected } = hostOn({ vaultItems: { loaded: false, items: [], grants: [] } }, () => undefined);
    const { data, follow } = createVault(host);
    follow();
    expect(data.value).toMatchObject({ isConnected: true, importing: { kind: "choose" } });
    expect(data.value.items).toBeUndefined();
    source.set("vaultItems", { loaded: true, items: [], grants: [] });
    expect(data.value.items).toEqual([]);
    isConnected.value = false;
    expect(data.value.items).toBeUndefined();
  });

  it("gives each refusal the sentence the page has for it", () => {
    expect(["vaultNameTaken", "emptyValue", "notConnected", "noAnswer", "vaultAppUnavailable", "vaultKeychainFailed", "userNotVerified", "vaultHostValuesNotRegistered", "internal"].map((code) => vaultFailure({ code }))).toEqual(["vaultNameTaken", "emptyValue", "disconnected", "timedOut", "keyStore", "keyStore", "keyStore", "keyStore", "other"]);
  });

  it("warns of what the Host misses, and of nothing while it has not looked", () => {
    const { source, host } = hostOn({ vaultItems: { loaded: true, items: [item("a")], grants: [] } }, () => undefined);
    const { data, follow } = createVault(host);
    follow();
    expect([data.value.withoutValue, data.value.withoutOtp]).toEqual([[], []]);
    source.set("vaultItems", { loaded: true, items: [item("a")], grants: [], withoutValue: ["a"], withoutOtp: ["b"] });
    expect([data.value.withoutValue, data.value.withoutOtp]).toEqual([["a"], ["b"]]);
  });

  it("keeps a setup key from its reading until it was added or dropped, and no longer", async () => {
    let isTaken = false;
    const { source, host } = hostOn({}, (name) => (name === "vaultItems.readOtpKey" ? done({ digits: 6, period: 30 }) : isTaken ? done() : failure("vaultKeychainFailed")));
    const { otp } = createVault(host).actions;
    expect(await otp.typed("JBSW Y3DP")).toEqual({ from: "key", key: { digits: 6, period: 30 } });
    expect(await otp.add("a")).toBe("keyStore");
    isTaken = true;
    expect([await otp.add("a"), await otp.add("a")]).toEqual([undefined, "other"]);
    await otp.typed("JBSW Y3DP");
    otp.discard();
    expect(await otp.add("a")).toBe("other");
    expect(source.sent.filter(({ name }) => name === "vaultItems.registerOtp").map(({ args }) => args)).toEqual([{ itemId: "a", key: "JBSW Y3DP" }, { itemId: "a", key: "JBSW Y3DP" }]);
  });

  // parity: P25-022
  it("counts what a lost connection left undone", async () => {
    const source = { kind: "file" } as const;
    const { host } = hostOn({ vaultItems: { loaded: true, items: [item("a", { source }), item("b", { source, enabled: true }), item("c")], grants: [] } }, () => failure("notConnected"));
    const { actions, follow } = createVault(host);
    follow();
    expect([await actions.updateMany(["a", "b"], { enabled: true }), await actions.removeDisabled(source)]).toEqual([{ done: 0, failed: 2 }, { done: 0, failed: 1 }]);
    expect(await actions.listUses("a", 5)).toBeUndefined();
  });

  it("names a dropped file to the Host only where the shell knows its path", async () => {
    const file = {} as File;
    const inApp = hostOn({}, () => done(), { pathOf: () => "C:\\logins.csv" });
    createVault(inApp.host).actions.imports.dropped(file);
    expect(inApp.source.sent).toEqual([{ name: "vaultImport.read", args: { path: "C:\\logins.csv" } }]);
    const inTab = hostOn({}, () => done());
    createVault(inTab.host).actions.imports.dropped(file);
    expect([inTab.source.sent, inTab.say.mock.calls]).toEqual([[], [["desktop.hub.needsApp"]]]);
  });

  it("says that the passwords cannot be kept when nobody keeps values", async () => {
    const { host, say } = hostOn({}, () => failure("vaultImportNotReady"));
    createVault(host).actions.imports.start({ trashesFile: true });
    await vi.waitFor(() => expect(say.mock.calls).toEqual([["vault.error.keychain"]]));
  });
});

describe("the dashboard", () => {
  it("reads what waits for the user from the other pages' topics, and nothing from one that is not there", () => {
    const dock = dockState(["a"], [dockRow("a", "waiting_for_input", { title: "Release", pendingQuestion: true, updatedAt: AT })]);
    expect(dashboardSessions(dock)).toEqual([{ id: "a", title: "Release", status: "waiting_for_input", hasQuestion: true, updatedAt: Date.parse(AT) }]);
    expect([dashboardSessions(undefined), jobsRead(undefined), memoryReview(undefined), expiredServices(undefined), remoteSummary({ enabled: true }, undefined)]).toEqual([[], undefined, undefined, undefined, undefined]);
    expect(jobsRead({ snapshot: { state: "missing", jobs: [] } })).toEqual({ kind: "missing" });
    expect(memoryReview({ cleanup: { proposal: null } })).toEqual({ count: 0, summary: "" });
    expect(expiredServices({ connectors: [{ id: "google", state: "needsReauth" }, { id: "notion", state: "connected" }, { id: "newer", state: "needsReauth" }] })).toEqual([{ id: "google", title: "Google Workspace" }]);
    expect(remoteSummary({ enabled: true, telegram: { enabled: false } }, { access: { gateway: { kind: "running" }, devices: [{ isOnline: true }, { isOnline: false }] } })).toEqual({ isWebOn: true, isTelegramOn: false, gateway: "running", paired: 2, online: 1 });
  });

  // parity: P11-242
  it("shows the medal the Host wrote down lately, and else the next one", () => {
    const now = Date.parse("2026-12-20T12:00:00Z");
    const snapshot = { generatedAt: AT, records: [], usageSamples: [], pendingClassificationCount: 0, classificationEnabled: false };
    const medal = (earned: object) => {
      const activity = dashboardActivity({ kind: "loaded", snapshot }, { loaded: true, days: { mainMessage: { "2026-12-20": 1 } }, earned }, { now, week: { firstDay: 0, weekend: [6, 0] }, agent: "Picky" });
      return activity.kind === "loaded" ? activity.medal?.kind : activity.kind;
    };
    expect([medal({ "voice.1": now - 3_600_000 }), medal({ "voice.1": now - 30 * 86_400_000 })]).toEqual(["earned", "next"]);
  });

  it("asks for a name only once the settings are known, and never over a file that cannot be read", () => {
    const settings = (file: "saved" | "unreadable") => ({ core: { revision: 1, values: {}, unsetKeys: [] }, app: { revision: 1, file, values: { mainAgentNameSetupCompleted: false }, secrets: {} }, values: { "mainAgent.displayName": "Momo" } }) as never;
    expect(identityOf(undefined)).toMatchObject({ name: "Picky", canEdit: false, needsSetup: false });
    expect(identityOf(settings("saved"))).toMatchObject({ name: "Momo", canEdit: true, needsSetup: true });
    expect(identityOf(settings("unreadable"))).toMatchObject({ canEdit: false, loadFailed: true });
  });
});

describe("the local service's trouble", () => {
  const failed = (part: Partial<HostFailure>) => serviceHealth({ status: "failed", failure: { cause: "launchFailed", message: "raw", restartAttempts: 0, ...part } });

  it("is told from the second restart on, with the one thing the user can do about it", () => {
    expect([undefined, { status: "running", pid: 1, port: 2 } as const, { status: "restarting", attempt: 1, delayMs: 1 } as const].map(serviceHealth)).toEqual([undefined, undefined, undefined]);
    expect(serviceHealth({ status: "restarting", attempt: 2, delayMs: 1 })?.kind).toBe("restarting");
    const actions = ([{ cause: "portInUse" }, { cause: "filesMissing" }, { cause: "otherHostRunning", holder: { lifetime: "background" } }, { cause: "otherHostRunning", holder: { lifetime: "app" } }] as const).map((part) => failed(part)?.primary);
    expect(actions).toEqual(["retry", "openDownloadPage", "stopOtherHostAndStart", "retry"]);
  });

  it("never shows the launcher's own words", () => {
    for (const cause of ["filesMissing", "nodeUnsupported", "portInUse", "portReserved", "launchFailed", "repeatedCrash", "hostStopped", "otherHostRunning"] as const) expect(JSON.stringify(failed({ cause }))).not.toContain("raw");
  });
});
