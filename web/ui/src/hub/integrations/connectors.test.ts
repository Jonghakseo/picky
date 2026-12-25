/** The service and GitHub cards (`PickyHubConnectorsTests`, `PickyHubGithubCardPresentationTests`, `PickyHubGithubStylePresentationTests`). */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { gmailSetup } from "@src/host/plugins/gmail-setup";
import { hubStrings } from "../../../tools/hub-harness/strings.mjs";
import { setLocale, t } from "../../i18n";
import { DONE } from "../plugins/shared/result";
import { connectedCount, connectedServices, connectorCard, endingNotice, openingChoice, SERVICE_TOOLS, type ConnectorStatus, type GoogleService } from "./model/connectors";
import { createConnectors, type ConnectorsPort } from "./model/connector-store";
import { bytesText, devicePage, githubCard, githubFailureText, remainingText, type GithubUpdate } from "./model/github-card";
import { createGithub, type GithubPort } from "./model/github-store";
import { closing, deletionText, isShown, oneLine, styleFailureText, styleProblems } from "./model/github-styles";
import { manualSteps, readClientFile } from "./model/gmail-setup";

beforeAll(() => {
  (globalThis as any).__STRINGS__ = hubStrings();
  setLocale("en");
});

const status = (id: ConnectorStatus["id"], part: Partial<ConnectorStatus> = {}): ConnectorStatus => ({ id, state: "disconnected", ...part });
const card = (id: ConnectorStatus["id"], part: Partial<ConnectorStatus> = {}, activity = {}) => connectorCard(status(id, part), { isConnecting: false, ...activity });
const flush = async (): Promise<void> => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve(); };

describe("a service card", () => {
  // parity: P09-091
  it("offers what fits its state", () => {
    const actions = (id: ConnectorStatus["id"], state: ConnectorStatus["state"]) => card(id, { state }).actions;
    expect([actions("notion", "disconnected"), actions("notion", "connected"), actions("google", "connected"), actions("google", "partial"), actions("google", "needsReauth")]).toEqual([["connect"], ["viewTools", "disconnect"], ["viewTools", "changeServices", "disconnect"], ["requestAgain", "disconnect"], ["reconnect", "disconnect"]]);
    expect(card("google", { state: "connecting" })).toMatchObject({ actions: ["connect", "cancel"], isConnecting: true });
    expect(card("google", { state: "unavailable", unavailableReason: "clientNotConfigured" })).toMatchObject({ actions: ["connect"], isUsable: false, line: { text: t("hub.connectors.status.unavailable.client") } });
    expect(card("notion", { state: "connected" }, { isBusy: true }).isUsable).toBe(false);
  });

  // parity: P09-092
  it("says its state with a sign and words, and in full to a screen reader", () => {
    expect(card("google", { state: "connected", account: "me@x.com" }).label).toEqual({ icon: "checkmark.circle.fill", tone: "success", text: "me@x.com", spoken: "Connected \u00b7 me@x.com" });
    expect(card("notion", { state: "connected", toolCount: 14 }).label?.text).toBe("Connected \u00b7 14 tools");
    expect([card("notion", { state: "needsReauth" }).label?.text, card("notion", {}, { isConnecting: true }).label?.text]).toEqual(["Reconnect needed", "Connecting"]);
  });

  // parity: P09-093, P09-105
  it("names the Google items that were not allowed and shows the allowed ones, never Gmail", () => {
    const partial = card("google", { state: "partial", grantedServices: ["calendar", "gmail"], requestedServices: ["calendar", "docs", "drive"] });
    expect(partial.line?.text).toBe(t("hub.connectors.status.partial", "Docs and Sheets, Drive"));
    expect(partial.services).toEqual(["calendar"]);
  });

  // parity: P09-104, P22-232
  it("tells a sign-in that expired from one that ended to change items", () => {
    const reasons = (["clientNotConfigured", "secretStoreUnavailable", undefined] as const).map((unavailableReason) => card("google", { state: "unavailable", ...(unavailableReason ? { unavailableReason } : {}) }).line?.text);
    expect(reasons).toEqual([t("hub.connectors.status.unavailable.client"), t("hub.connectors.status.unavailable.secretStore"), t("hub.connectors.status.unavailable.generic")]);
    expect(new Set(reasons).size).toBe(3);
    expect([card("google", { state: "needsReauth" }), card("google", { state: "needsReauth", needsReauthReason: "servicesChanged" })].map(({ line }) => line?.text)).toEqual([t("hub.connectors.status.needsReauth", "Google Workspace"), t("hub.connectors.status.needsReauth.servicesChanged")]);
  });

  // parity: P09-107, P09-109
  it("suggests two requests that the allowed items can serve, for use only while it works", () => {
    const examples = (part: Partial<ConnectorStatus>) => card("google", part).examples;
    expect(examples({})?.when).toBe("afterConnecting");
    expect(examples({ state: "needsReauth" })?.when).toBe("afterReconnecting");
    expect(examples({ state: "connected", grantedServices: ["drive"] })).toEqual({ when: "now", texts: ["Save this as a file in Drive"] });
    expect(examples({ state: "connected", grantedServices: ["calendar", "docs", "drive"] })?.texts).toHaveLength(2);
    expect(examples({ state: "connected", grantedServices: [] })).toBeUndefined();
    expect(examples({ state: "unavailable" })).toBeUndefined();
  });

  // parity: P09-111, P11-259
  it("counts as connected while it works, GitHub included", () => {
    expect(connectedCount([status("notion", { state: "connected" }), status("google", { state: "partial" }), status("gmail", { state: "needsReauth" })], true)).toBe(3);
  });

  // parity: P09-106
  it("lists the tools the daemon really has", () => {
    const source = readFileSync(path.join(process.cwd(), "src/features/connectors/google-tools.ts"), "utf8");
    for (const tool of Object.values(SERVICE_TOOLS).flat()) expect(source).toContain(`"${tool}"`);
  });
});

describe("Gmail's card", () => {
  // parity: P09-112, P09-121
  it("explains itself until a client is saved, then connects or changes it", () => {
    expect(card("gmail")).toMatchObject({ actions: ["setUp"], note: t("hub.connectors.gmail.note") });
    const saved = card("gmail", { clientConfigured: true, clientProjectId: "mine" });
    expect([saved.actions, saved.note, saved.meta]).toEqual([["connect", "changeClient"], undefined, t("hub.connectors.gmail.meta.project", "mine")]);
  });

  // parity: P09-115
  it("points to the Pickle that sets it up until it connects", () => {
    expect(card("gmail", {}, { isPickleWorking: true })).toMatchObject({ actions: ["openSetupPickle"], label: { text: t("hub.connectors.gmail.state.pickle") } });
    expect(card("gmail", { state: "connected" }, { isPickleWorking: true }).actions).toEqual(["viewTools", "disconnect"]);
    expect(card("gmail", {}, { isPickleWorking: true, error: "No" }).line).toEqual({ tone: "error", text: "No" });
  });

  // parity: P09-120
  it("warns of Google's page about unverified apps with the project's name", () => {
    expect(card("gmail", { clientProjectId: "mine" }, { isConnecting: true }).line?.text).toBe(t("hub.connectors.gmail.status.connecting.project", "mine"));
  });

  // parity: P09-122, P09-123, P22-232
  it("says why it stopped and offers the way back", () => {
    const again = (needsReauthReason: "clientRejected" | "connectionMoved") => { const { actions, line } = card("gmail", { state: "needsReauth", needsReauthReason }); return [actions, line?.text]; };
    expect(again("clientRejected")).toEqual([["setUp", "disconnect"], t("hub.connectors.gmail.status.clientRejected")]);
    expect(again("connectionMoved")).toEqual([["setUp"], t("hub.connectors.gmail.status.moved")]);
    expect(card("gmail", { state: "needsReauth" }).actions).toEqual(["reconnect", "disconnect"]);
    expect(card("gmail", { state: "partial", account: "me@x.com" })).toMatchObject({ actions: ["requestAgain", "disconnect"], line: { text: t("hub.connectors.gmail.status.partial") }, examples: { when: "afterReconnecting" } });
  });

  // parity: P09-124, P22-236
  it("shows the question before each use as on when the daemon does not say", () => {
    expect([card("gmail", { state: "connected" }).confirmsGmail, card("gmail", { state: "connected", confirmGmail: false }).confirmsGmail, card("google", { state: "connected" }).confirmsGmail]).toEqual([true, false, undefined]);
  });
});

describe("the Google dialog", () => {
  // parity: P09-102, P22-233
  it("opens with the defaults, the last request, or what is allowed now", () => {
    const google = status("google", { state: "partial", grantedServices: ["calendar"], requestedServices: ["calendar", "docs"] });
    expect([openingChoice("connect", google), openingChoice("requestAgain", google), openingChoice("changeServices", google), openingChoice("reconnect", status("google"))]).toEqual([["calendar", "docs", "drive"], ["calendar", "docs"], ["calendar"], ["calendar", "docs", "drive"]]);
  });

  // parity: P09-103
  it("says when connecting ends the connection first", () => {
    const connected = connectedServices(status("google", { state: "connected", grantedServices: ["calendar", "docs"], legacyGmailGrant: true }));
    expect(connected).toEqual(["calendar", "docs", "gmail"]);
    const notice = (...chosen: GoogleService[]) => endingNotice(connected, new Set(chosen));
    expect([notice("calendar"), notice("calendar", "docs", "drive"), endingNotice(["calendar"], new Set(["calendar", "drive"] as const))]).toEqual([t("hub.connectors.google.dialog.narrowNotice"), t("hub.connectors.google.dialog.legacyGmailNotice"), undefined]);
    expect(connectedServices(status("google", { state: "needsReauth", grantedServices: ["calendar"] }))).toEqual([]);
  });
});

describe("connecting", () => {
  const world = (remembered?: ConnectorStatus[]) => {
    const port = {
      list: vi.fn(async (): Promise<any> => ({ ok: true, value: [status("notion", { state: "connected" })] })), connect: vi.fn(async (): Promise<any> => DONE), cancel: vi.fn(), disconnect: vi.fn(async (): Promise<any> => DONE), setGmailClient: vi.fn(async (): Promise<any> => ({ ok: true, value: {} })), confirmGmail: vi.fn(async (): Promise<any> => DONE),
      listMcpServers: vi.fn(async (): Promise<any> => ({ ok: true, value: [] })), gmailSetup: async () => ({ pages: [] }), startGmailPickle: vi.fn(async () => "p1"), isPickleWorking: () => true, openPickle: vi.fn(), openUrl: vi.fn(),
    } satisfies ConnectorsPort;
    return { port, model: createConnectors(port, remembered) };
  };

  // parity: P09-088
  it("starts from the last list and asks once per visit", async () => {
    const { model, port } = world([status("google", { state: "connected" })]);
    expect([model.state.value.hasLoaded, model.status("google").state]).toEqual([true, "connected"]);
    model.open();
    model.open();
    await flush();
    expect([port.list.mock.calls.length, model.status("notion").state, model.status("google").state]).toEqual([1, "connected", "disconnected"]);
    expect(world().model.state.value.hasLoaded).toBe(false);
  });

  // parity: P09-090
  it("leaves out what a newer daemon knows and this page does not", async () => {
    const { model, port } = world();
    port.list.mockResolvedValue({ ok: true, value: [{ id: "slack", state: "connected" }, { id: "google", state: "sleeping" }, status("notion", { state: "connected" })] });
    await model.refresh();
    expect(model.state.value.connectors.map(({ id }) => id)).toEqual(["notion"]);
  });

  // parity: P09-099
  it("follows changes made elsewhere once it has asked", async () => {
    const { model, port } = world();
    model.changed();
    expect(port.list).not.toHaveBeenCalled();
    await model.refresh();
    model.changed();
    expect(port.list).toHaveBeenCalledTimes(2);
  });

  // parity: P09-096, P09-097
  it("ends without a word when cancelled, and else says what happened in its own words", async () => {
    const { model, port } = world();
    const after = async (failure: object) => { port.connect.mockResolvedValue({ ok: false, failure }); await model.connect("notion"); return model.state.value.errors.notion; };
    const rejected = (code?: string) => ({ kind: "rejected", code, detail: "English detail" });
    expect(await after(rejected("cancelled"))).toBeUndefined();
    expect([await after(rejected("timeout")), await after(rejected("denied")), await after(rejected("alreadyConnecting")), await after(rejected("clientNotConfigured")), await after(rejected("secretStoreUnavailable")), await after(rejected("failed"))]).toEqual(
      ["hub.connectors.error.timeout", "hub.connectors.error.denied", "hub.connectors.error.alreadyConnecting", "hub.connectors.status.unavailable.client", "hub.connectors.status.unavailable.secretStore", "hub.connectors.error.connect"].map((key) => t(key)));
    expect([await after({ kind: "timedOut" }), await after({ kind: "disconnected" })]).toEqual([t("hub.connectors.error.connect.reason", t("hub.plugins.error.timeout")), t("hub.connectors.error.connect.reason", t("hub.plugins.error.disconnected"))]);
  });

  // parity: P09-098
  it("disconnects with its buttons off, and keeps a failure on the card", async () => {
    const { model, port } = world([status("notion", { state: "connected" })]);
    port.disconnect.mockResolvedValue({ ok: false, failure: { kind: "disconnected" } });
    const ending = model.disconnect("notion");
    expect(model.card("notion").isUsable).toBe(false);
    await ending;
    expect(model.card("notion")).toMatchObject({ isUsable: true, line: { tone: "error", text: t("hub.connectors.error.disconnect", t("hub.plugins.error.disconnected")) } });
  });

  // parity: P09-124
  it("moves Gmail's switch at once and back when it was not saved", async () => {
    const { model, port } = world([status("gmail", { state: "connected", confirmGmail: false })]);
    port.confirmGmail.mockResolvedValue({ ok: false, failure: { kind: "timedOut" } });
    const saving = model.confirmGmail(true);
    expect(model.card("gmail").confirmsGmail).toBe(true);
    await saving;
    expect([model.card("gmail").confirmsGmail, model.card("gmail").line?.tone]).toEqual([false, "error"]);
  });

  // parity: P09-119
  it("words the check of the client's file", async () => {
    const { model, port } = world();
    port.setGmailClient.mockResolvedValueOnce({ ok: true, value: { project: "mine" } });
    expect(await model.setGmailClient("{}")).toEqual({ kind: "saved", project: "mine" });
    const refusal = async (code: string) => { port.setGmailClient.mockResolvedValueOnce({ ok: false, failure: { kind: "rejected", code, detail: "x" } }); return model.setGmailClient("{}"); };
    expect([await refusal("wrongClientType"), await refusal("invalidClientFile")]).toEqual([{ kind: "rejected", text: t("hub.connectors.gmail.file.wrongType") }, { kind: "rejected", text: t("hub.connectors.gmail.file.invalid") }]);
  });

  // parity: P09-115
  it("forgets the Pickle once Gmail is connected, and says when it could not start", async () => {
    const { model, port } = world();
    await model.startGmailPickle();
    expect(model.card("gmail").actions).toEqual(["openSetupPickle"]);
    port.list.mockResolvedValue({ ok: true, value: [status("gmail", { state: "connected" })] });
    await model.refresh();
    expect(model.state.value.setupPickle).toBeUndefined();
    port.startGmailPickle.mockRejectedValue(new Error("No folder."));
    await model.startGmailPickle();
    expect(model.state.value.errors.gmail).toBe(t("hub.connectors.gmail.error.pickle", "No folder."));
  });

  // parity: P09-106
  it("finds Notion's server by its address, whatever its name", async () => {
    const { model, port } = world();
    port.listMcpServers.mockResolvedValueOnce({ ok: true, value: [{ name: "my-notes", transport: "HTTPS://mcp.notion.com/mcp/ " }] });
    expect((await model.notionServer())?.name).toBe("my-notes");
    expect([await model.notionServer(), model.state.value.errors.notion]).toEqual([undefined, t("hub.connectors.error.tools")]);
  });
});

describe("Gmail's setup", () => {
  // parity: P09-118
  it("refuses a link, a large file and one that cannot be read, without sending it", async () => {
    const text = vi.fn(async () => "{}");
    expect(await readClientFile({ size: 20_000, text })).toEqual({ text: "{}" });
    text.mockClear();
    expect([await readClientFile(undefined), await readClientFile({ size: 20_001, text })]).toEqual([{ refusal: t("hub.connectors.gmail.file.invalid") }, { refusal: t("hub.connectors.gmail.file.invalid") }]);
    expect(text).not.toHaveBeenCalled();
    expect(await readClientFile({ size: 1, text: async () => { throw new Error("gone"); } })).toEqual({ refusal: t("hub.connectors.gmail.file.unreadable") });
  });

  // parity: P09-116
  it("shows the steps before their console pages are known, and then links each to its own", () => {
    expect(manualSteps(undefined).map(({ page }) => page)).toEqual([undefined, undefined, undefined, undefined]);
    const { pages } = gmailSetup("en");
    const steps = manualSteps({ pages: [...pages].reverse() });
    expect(steps.map(({ page }) => page)).toEqual(pages.map(({ url }) => url));
    expect(steps[0]!.title).toBe(t("hub.connectors.gmail.manual.step1.title"));
  });
});

describe("GitHub's card", () => {
  const NOW = Date.parse("2026-11-09T09:00:00Z");
  const update = (state: GithubUpdate["state"], part: Partial<GithubUpdate> = {}): GithubUpdate => ({ revision: 1, state, watching: true, ...part });
  const draw = (state: GithubUpdate["state"], part: Partial<GithubUpdate> = {}, more = {}) => githubCard(update(state, part), { now: NOW, ...more });
  const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

  // parity: P09-125, P09-130, P09-131, P23-209, P23-212
  it("has one line and one main action per state", () => {
    const main = (state: GithubUpdate["state"]) => draw(state).buttons.map(({ action }) => action);
    expect((["checking", "notInstalled", "installing", "installFailed", "signedOut", "signingIn", "missingScopes", "connected", "statusFailed"] as const).map(main)).toEqual([[], ["prepare"], ["prepare", "cancelInstall"], ["retryInstall"], ["login"], ["copyCodeAndOpen", "cancelLogin"], ["addScopes"], [], ["recheck"]]);
    expect(githubCard(undefined, { now: NOW })).toEqual(draw("checking"));
    expect(draw("connected", { login: "me" }).label).toMatchObject({ text: "@me", spoken: "Connected \u00b7 @me" });
    expect(draw("missingScopes", { login: "me" }).line?.text).toBe(t("hub.github.status.missingScopes.account", "me"));
  });

  // parity: P09-127
  it("shows how far the download is, and no value where there is none", () => {
    const install = (part: object) => draw("installing", { install: { phase: "downloading", receivedBytes: 3_500_000, ...part } as any }).install;
    expect(install({ totalBytes: 14_000_000 })).toEqual({ fraction: 0.25, text: "Downloading the GitHub tool \u00b7 3.5 MB of 14 MB" });
    expect(install({})).toEqual({ text: "Downloading the GitHub tool \u00b7 3.5 MB" });
    expect(install({ phase: "verifying" })).toEqual({ text: t("hub.github.install.verifying") });
    expect([bytesText(512_000), draw("installing").install]).toEqual(["512 KB", { text: t("hub.github.install.starting") }]);
  });

  // parity: P09-128, P23-212
  it("counts a code down to zero", () => {
    expect([remainingText(at(4.2), NOW), remainingText(at(0), NOW), remainingText(at(-3), NOW)]).toEqual(["4:12", "0:00", "0:00"]);
    expect(draw("signingIn", { loginSession: { purpose: "login", expiresAt: at(5) } })).toMatchObject({ panel: { expiresAt: at(5) }, buttons: [{ isEnabled: false }, { action: "cancelLogin" }] });
  });

  // parity: P09-129, P22-186
  it("opens only GitHub's own page over https", () => {
    expect(["https://github.com/login/device", "http://github.com/login", "https://github.com.evil.io/", "nonsense", undefined].map((url) => devicePage({ url }))).toEqual(["https://github.com/login/device", undefined, undefined, undefined, undefined]);
  });

  // parity: P09-133, P23-214, P23-215
  it("puts a stopped watch before a changed account, and that before a slower watch", () => {
    const line = (part: Partial<GithubUpdate>) => draw("connected", part).line?.text;
    const accountChanged = { from: "a", to: "b" };
    const nine = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" }).format(Date.parse(at(10)));
    expect(line({ throttledUntil: at(10), throttleMode: "stopped", accountChanged })).toBe(t("hub.github.status.throttled.stopped", nine));
    expect(line({ throttledUntil: at(10), throttleMode: "slow", accountChanged })).toBe(t("hub.github.status.accountChanged", "a", "b"));
    expect(line({ throttledUntil: at(10), throttleMode: "slow" })).toBe(t("hub.github.status.throttled", nine));
    expect([t("hub.github.status.throttled.stopped", nine), t("hub.github.status.throttled", nine)].map((words) => [words.startsWith("GitHub's request limit is used up") || words.startsWith("Close to GitHub's request limit"), words.includes(nine)])).toEqual([[true, true], [true, true]]);
    expect(line({ throttledUntil: at(-1), throttleMode: "stopped" })).toBeUndefined();
  });

  // parity: P09-134
  it("names the gh it runs", () => {
    const tool = (part: GithubUpdate["tool"]) => draw("connected", { tool: part }).tool;
    expect([tool({ source: "homebrew", version: "2.99.0" }), tool({ source: "path" }), tool({ source: "picky", version: "2.1.0" })]).toEqual(["gh 2.99.0 \u00b7 Homebrew", "gh \u00b7 gh you installed", "gh 2.1.0 \u00b7 Downloaded by Picky"]);
  });

  // parity: P09-135, P23-213
  it("has a sentence of its own for each failure, and a refusal takes the line's place", () => {
    const codes = ["unsupportedPlatform", "downloadFailed", "checksumMismatch", "extractFailed", "installFailed", "loginFailed", "loginTimedOut", "toolTooOld", "statusFailed"] as const;
    expect(new Set(codes.map((code) => githubFailureText({ kind: "install", code, message: "English" }, "install"))).size).toBe(codes.length);
    expect(githubFailureText({ kind: "install", code: "signatureInvalid", message: "" }, "install")).toBe(githubFailureText({ kind: "install", code: "checksumMismatch", message: "" }, "install"));
    // Of a newer Host: the sentence of what failed.
    const unknown = (["install", "login", "status"] as const).map((kind) => githubFailureText({ kind, code: "solarFlare" as never, message: "English" }, kind));
    expect(unknown).toEqual([t("hub.github.failure.installFailed"), t("hub.github.failure.loginFailed"), t("hub.github.failure.statusFailed")]);
    expect(draw("signedOut", {}, { refusal: "githubBusy" }).line).toEqual({ tone: "error", text: t("hub.github.commandError.busy") });
  });

  const world = () => {
    const port = Object.fromEntries(["refresh", "install", "cancelInstall", "login", "cancelLogin", "addScopes", "setWatching", "saveStyle", "deleteStyle", "resetStyle", "previewStyle", "copy", "openUrl"].map((name) => [name, vi.fn(async (): Promise<any> => DONE)])) as unknown as { [Name in keyof GithubPort]: ReturnType<typeof vi.fn> };
    const clock = { now: 0 };
    return { port, clock, model: createGithub(port as unknown as GithubPort, () => clock.now) };
  };

  // parity: P09-126, P22-188
  it("looks again at most every five seconds, never during a download or a login", () => {
    const { model, port, clock } = world();
    model.refresh();
    clock.now = 4_999;
    model.refresh();
    expect(port.refresh).toHaveBeenCalledTimes(1);
    model.refresh(true);
    clock.now = 10_000;
    model.refresh();
    expect(port.refresh).toHaveBeenCalledTimes(3);
    model.receive(update("installing"));
    model.refresh(true);
    model.receive(update("signingIn", { revision: 2 }));
    clock.now = 20_000;
    model.refresh();
    model.refresh(true);
    expect(port.refresh).toHaveBeenCalledTimes(3);
    model.receive(update("signedOut", { revision: 3 }));
    model.refresh();
    expect(port.refresh).toHaveBeenCalledTimes(4);
  });

  // parity: P09-132, P22-187
  it("moves the switch at once, holds it through an older state, and gives it back when refused", async () => {
    const { model, port } = world();
    model.receive(update("connected", { watching: false }));
    model.setWatching(true);
    model.receive(update("connected", { watching: false, revision: 2 }));
    expect(model.state.value.watching).toBe(true);
    model.receive(update("connected", { watching: true, revision: 3 }));
    expect(model.state.value.watching).toBeUndefined();
    port.setWatching!.mockResolvedValue({ ok: false, failure: { kind: "rejected", code: "githubNotSignedIn", detail: "" } });
    model.setWatching(false);
    await flush();
    expect(model.state.value).toMatchObject({ watching: undefined, refusal: "githubNotSignedIn" });
    model.receive(update("connected", { revision: 1 }));
    expect(model.state.value.refusal).toBe("githubNotSignedIn");
  });

  // parity: P09-129, P22-186, P23-212
  it("copies the code with opening the page", () => {
    const { model, port } = world();
    model.copyCodeAndOpen();
    // Before the code is there, and for a page that is not GitHub's.
    for (const loginSession of [{ purpose: "login", url: "https://github.com/login/device" }, { purpose: "login", code: "AB-CD" }, { purpose: "login", code: "AB-CD", url: "https://github.com.evil.io/login/device" }] as const) {
      model.receive(update("signingIn", { loginSession: loginSession as never }));
      model.copyCodeAndOpen();
    }
    expect([port.copy!.mock.calls, port.openUrl!.mock.calls]).toEqual([[], []]);
    model.receive(update("signingIn", { loginSession: { purpose: "login", code: "AB-CD", url: "https://github.com/login/device", expiresAt: at(5) } }));
    model.copyCodeAndOpen();
    expect([port.copy!.mock.calls, port.openUrl!.mock.calls]).toEqual([[["AB-CD"]], [["https://github.com/login/device"]]]);
  });

  // parity: P22-189
  it("knows nothing of GitHub after a lost connection until the Host speaks again", () => {
    const { model } = world();
    model.receive(update("connected", { login: "me", revision: 9 }));
    model.setWatching(false);
    model.connectionChanged();
    expect(model.state.value).toMatchObject({ update: undefined, watching: undefined, refusal: undefined });
    expect(githubCard(model.state.value.update, { now: NOW })).toEqual(draw("checking"));
    // Another run of the Host counts from its own start.
    model.receive(update("signedOut", { revision: 1 }));
    expect(model.state.value.update?.state).toBe("signedOut");
  });

  // parity: P22-187
  it("says why a change of its switch did not leave", async () => {
    const { model, port } = world();
    model.receive(update("connected"));
    port.setWatching!.mockResolvedValue({ ok: false, failure: { kind: "disconnected" } });
    model.setWatching(false);
    await flush();
    expect(model.state.value.watching).toBeUndefined();
    expect(githubCard(model.state.value.update, { refusal: model.state.value.refusal, now: NOW }).line?.tone).toBe("error");
  });

  // parity: P09-137
  it("opens an editor that was asked for once", () => {
    const { model } = world();
    model.requestEditor("ask");
    expect([model.takeEditorRequest(), model.takeEditorRequest()]).toEqual([{ style: "ask" }, undefined]);
  });
});

describe("a response style", () => {
  // parity: P09-139, P22-191
  it("is checked as the Host checks it, and an empty field is called out only after a visit", () => {
    const problems = (name: string, instruction = "x", others = ["Ask first"]) => styleProblems({ name, instruction }, others);
    expect([problems("Mine"), problems(" ask FIRST "), problems("n".repeat(41)), problems("n".repeat(40)), problems(" ", " "), problems("\u{1f600}".repeat(21)), problems("Mine", "x".repeat(2_001))]).toEqual([[], ["nameTaken"], ["nameTooLong"], [], ["emptyName", "emptyInstruction"], ["nameTooLong"], ["instructionTooLong"]]);
    const untouched = { name: false, instruction: false };
    expect([isShown("emptyName", untouched), isShown("emptyName", { ...untouched, name: true }), isShown("nameTaken", untouched)]).toEqual([false, true, true]);
    expect(styleFailureText({ kind: "rejected", code: "githubStyleNameTaken", detail: "" })).toBe(t("hub.github.styles.problem.nameTaken"));
  });

  // parity: P22-192
  it("has a sentence for a taken name, a style that is gone, and everything else", () => {
    const of = (code: "githubStyleNameTaken" | "githubStyleNotFound" | "githubStyleInvalid" | "githubBusy") => styleFailureText({ kind: "rejected", code: code as never, detail: "English" });
    expect(new Set([of("githubStyleNameTaken"), of("githubStyleNotFound"), of("githubStyleInvalid")]).size).toBe(3);
    expect([of("githubBusy"), styleFailureText({ kind: "timedOut" })]).toEqual([of("githubStyleInvalid"), of("githubStyleInvalid")]);
    expect(of("githubStyleInvalid")).not.toContain("English");
  });

  // parity: P09-141
  it("is not lost by closing: a question folds first, a request is waited for, unsaved text is asked about once", () => {
    const close = (part: object) => closing({ question: undefined, isBusy: false, isUnsaved: true, ...part });
    expect([close({}), close({ question: "discard" }), close({ question: "delete" }), close({ isBusy: true }), close({ isUnsaved: false })]).toEqual([{ closes: false, question: "discard" }, { closes: false, question: undefined }, { closes: false, question: undefined }, { closes: false, question: undefined }, { closes: true, question: undefined }]);
  });

  // parity: P09-142
  it("says what follows from deleting it", () => {
    const styles = [{ id: "ask", name: "Ask first", instruction: "", isDefault: false }, { id: "own", name: "Own", instruction: "", isDefault: true }];
    expect([deletionText(styles[1], styles), deletionText({ ...styles[1]!, isDefault: false }, styles)]).toEqual([t("hub.github.styles.delete.detail.default", "Ask first"), t("hub.github.styles.delete.detail")]);
  });

  // parity: P09-136
  it("reads in one line", () => expect(oneLine(" One.\n  Two.\r\nThree. ")).toBe("One. Two. Three."));
});
