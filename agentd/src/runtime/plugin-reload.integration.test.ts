import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionServices, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { PickleInputRouter, pickleInputRouterPort } from "../application/pickle-input-router.js";
import { SessionStore } from "../session-store.js";
import { SessionSupervisor } from "../session-supervisor.js";
import { PiSdkRuntime } from "./pi-sdk-runtime.js";
import type { RuntimeEvent, RuntimeSessionHandle } from "./types.js";

// Real Pi SDK sessions: Pi drains queued follow-ups inside the running turn and expands
// `/skill:` when a message is queued, so these contracts cannot be proven with a fake session.

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
});

interface Fixture {
  agentDir: string;
  handle: RuntimeSessionHandle;
  events: RuntimeEvent[];
  requests: string[];
  /** Holds the next model response open until released, so the turn keeps streaming. */
  holdNextResponse(): () => void;
  installSkill(name: string, body: string): Promise<void>;
}

type FixtureOptions = { extraExtension?: (pi: ExtensionAPI) => void };
type RuntimeFixture = Omit<Fixture, "handle" | "events"> & { root: string; runtime: PiSdkRuntime };

async function runtimeFixture(options: FixtureOptions = {}): Promise<RuntimeFixture> {
  const root = await mkdtemp(join(tmpdir(), "picky-plugin-reload-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const agentDir = join(root, "home/.pi/agent");
  await mkdir(join(agentDir, "skills"), { recursive: true });
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");
  const requests: string[] = [];
  let gate: Promise<void> | undefined;
  const runtime = new PiSdkRuntime({
    agentDir,
    modelPattern: "reload-offline/finite",
    createServices: (options) => createAgentSessionServices({ ...options, settingsManager: SettingsManager.inMemory({ packages: [], retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 100 } }) }),
    createSessionFromServices: async (options) => createAgentSessionFromServices({ ...options, noTools: "builtin" }),
    resourceLoaderOptions: { noExtensions: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [(pi) => {
      pi.registerProvider("reload-offline", { baseUrl: "http://127.0.0.1:1", apiKey: "offline", api: "reload-offline", models: [{ id: "finite", name: "Finite", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 }], streamSimple(model, context) {
        const last = context.messages.at(-1);
        const content = last && "content" in last ? last.content : "";
        requests.push(typeof content === "string" ? content : content.map((part) => ("text" in part ? part.text : "")).join("\n"));
        const stream = createAssistantMessageEventStream();
        const message: AssistantMessage = { role: "assistant", content: [{ type: "text", text: "Finite reply" }], api: model.api, provider: model.provider, model: model.id, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
        const held = gate;
        gate = undefined;
        void (async () => {
          stream.push({ type: "start", partial: message });
          await held;
          stream.push({ type: "done", reason: "stop", message });
          stream.end();
        })();
        return stream;
      } });
    }, ...(options.extraExtension ? [options.extraExtension] : [])] },
  });
  return {
    root,
    runtime,
    agentDir,
    requests,
    holdNextResponse() {
      let release!: () => void;
      gate = new Promise<void>((resolve) => { release = resolve; });
      cleanups.push(async () => release()); // A failed test must not leave the turn open for the dispose.
      return release;
    },
    async installSkill(name, body) {
      await mkdir(join(agentDir, "skills", name), { recursive: true });
      await writeFile(join(agentDir, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: Fixture skill installed while Picky runs\n---\n\n${body}\n`);
    },
  };
}

async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  const base = await runtimeFixture(options);
  const handle = await base.runtime.prewarm({ cwd: base.root, sessionId: "picky" });
  cleanups.push(async () => { await handle.dispose?.(); });
  const events: RuntimeEvent[] = [];
  handle.subscribe((event) => events.push(event));
  return { ...base, handle, events };
}

const terminalStatuses = (events: RuntimeEvent[]) => events.filter((event) => event.type === "status" && ["completed", "failed", "cancelled"].includes(event.status) && !event.noTurnRan);

it("delivers a follow-up queued during a response after the plugin reload, so a new skill expands", async () => {
  const f = await fixture();
  const release = f.holdNextResponse();
  await f.handle.followUp({ text: "first task", imagePaths: [] });
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  expect(f.handle.isStreaming).toBe(true);

  await f.installSkill("fresh-skill", "FRESH SKILL BODY");
  await expect(f.handle.requestResourceReload!()).resolves.toBe("deferred");
  await f.handle.followUp({ text: "/skill:fresh-skill do the thing", imagePaths: [] });

  // The held follow-up stays visible as queued input while the first response continues.
  expect(f.handle.getFollowUpMessages()).toEqual(["/skill:fresh-skill do the thing"]);
  release();

  await vi.waitFor(() => expect(f.requests).toHaveLength(2));
  expect(f.requests[1]).toContain("FRESH SKILL BODY");
  expect(f.requests[1]).not.toContain("/skill:fresh-skill");
  await vi.waitFor(() => expect(f.handle.isStreaming).toBe(false));
  expect(f.handle.hasPendingResourceReload).toBe(false);
  // Nothing was aborted, and the first response did not end the run while input was held.
  expect(f.events.some((event) => event.type === "status" && event.status === "cancelled")).toBe(false);
  const reloadedAt = f.events.findIndex((event) => event.type === "resources_reloaded");
  expect(reloadedAt).toBeGreaterThan(0);
  expect(terminalStatuses(f.events.slice(0, reloadedAt))).toEqual([]);
  expect(f.events.slice(0, reloadedAt)).toContainEqual(expect.objectContaining({ type: "status", status: "running", summary: "Queued input pending" }));
});

it("reloads an idle session silently so the next message sees a new skill", async () => {
  const f = await fixture();
  await f.installSkill("idle-skill", "IDLE SKILL BODY");

  await expect(f.handle.requestResourceReload!()).resolves.toBe("reloaded");
  // No visible turn: the card must not flash running/completed for a background reload.
  expect(f.events.filter((event) => event.type === "status")).toEqual([]);

  await f.handle.followUp({ text: "/skill:idle-skill go", imagePaths: [] });
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  expect(f.requests[0]).toContain("IDLE SKILL BODY");
});

it("keeps steering in the current turn while a plugin reload is pending", async () => {
  const f = await fixture();
  const release = f.holdNextResponse();
  await f.handle.followUp({ text: "first task", imagePaths: [] });
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));

  await f.installSkill("late-skill", "LATE SKILL BODY");
  await f.handle.requestResourceReload!();
  await f.handle.steer({ text: "focus on the tests", imagePaths: [] });

  // Steering went to Pi right away, not to the held follow-up queue.
  expect(f.handle.getSteeringMessages()).toEqual(["focus on the tests"]);
  expect(f.handle.getFollowUpMessages()).toEqual([]);
  release();
  await vi.waitFor(() => expect(f.requests).toHaveLength(2));
  expect(f.requests[1]).toContain("focus on the tests");
  await vi.waitFor(() => expect(f.handle.hasPendingResourceReload).toBe(false));
});

it("drops held follow-ups on a full abort, as the main agent's push-to-talk abort does", async () => {
  const f = await fixture();
  const release = f.holdNextResponse();
  await f.handle.followUp({ text: "first task", imagePaths: [] });
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  await f.installSkill("cancel-skill", "CANCEL SKILL BODY");
  await f.handle.requestResourceReload!();
  await f.handle.followUp({ text: "/skill:cancel-skill never", imagePaths: [] });
  expect(f.handle.getFollowUpMessages()).toEqual(["/skill:cancel-skill never"]);

  // Pi's abort waits for the in-flight stream to end, so release the held response after it starts.
  const aborted = f.handle.abort();
  release();
  await aborted;

  await vi.waitFor(() => expect(f.handle.hasPendingResourceReload).toBe(false));
  expect(f.handle.getFollowUpMessages()).toEqual([]);
  expect(f.requests).toHaveLength(1);
});

it("keeps extension greetings out of the transcript during a background plugin reload", async () => {
  const f = await fixture({ extraExtension: (pi) => {
    pi.on("session_start", async (_event, ctx) => {
      ctx.ui.notify("[greeter] loaded 5 hook(s)", "info");
      ctx.ui.notify("[greeter] settings could not be parsed", "warning");
    });
  } });
  const notifications = () => f.events.flatMap((event) => (
    event.type === "extension_ui" && event.request.method === "notify" ? [event.request.prompt] : []
  ));
  f.events.length = 0;

  await expect(f.handle.requestResourceReload!()).resolves.toBe("reloaded");
  // The background reload drops the greeting but still reports the problem.
  expect(notifications()).toEqual(["[greeter] settings could not be parsed"]);

  f.events.length = 0;
  await f.handle.followUp({ text: "/reload", imagePaths: [] });
  // A reload the user typed shows everything the extension says.
  await vi.waitFor(() => expect(notifications()).toEqual([
    "[greeter] loaded 5 hook(s)",
    "[greeter] settings could not be parsed",
  ]));
});

it("shows an extension message whose text matches a queued follow-up the user removed", async () => {
  let extensionApi: ExtensionAPI | undefined;
  const f = await fixture({ extraExtension: (pi) => { extensionApi = pi; } });
  const release = f.holdNextResponse();
  await f.handle.followUp({ text: "first task", imagePaths: [] });
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  await f.handle.followUp({ text: "check the deploy logs", imagePaths: [] });
  expect(f.handle.getFollowUpMessages()).toEqual(["check the deploy logs"]);

  // The user deletes the queued follow-up, then schedules the same words for later.
  expect(f.handle.removeQueuedMessage!("followUp", 0)).toBe(true);
  release();
  await vi.waitFor(() => expect(f.handle.isStreaming).toBe(false));
  f.events.length = 0;

  // delayed-action fires and submits the text as an extension user message.
  await extensionApi!.sendUserMessage("check the deploy logs");
  await vi.waitFor(() => expect(f.events).toContainEqual(expect.objectContaining({
    type: "input_message", role: "user", text: "check the deploy logs", originatedBy: "pi_extension",
  })));
  expect(f.events).not.toContainEqual(expect.objectContaining({ type: "input_delivery", text: "check the deploy logs" }));
});

/** A response is running, a plugin reload waits for it, and `texts` were queued meanwhile. */
async function heldDuringResponse(f: Fixture, ...texts: string[]): Promise<() => void> {
  const release = f.holdNextResponse();
  await f.handle.followUp({ text: "first task", imagePaths: [] });
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  await expect(f.handle.requestResourceReload!()).resolves.toBe("deferred");
  for (const text of texts) await f.handle.followUp({ text, imagePaths: [] });
  expect(f.handle.getFollowUpMessages()).toEqual(texts);
  return release;
}

const settled = (f: Fixture) => vi.waitFor(() => {
  expect(f.handle.isStreaming).toBe(false);
  expect(f.handle.hasPendingResourceReload).toBe(false);
  expect(f.handle.getFollowUpMessages()).toEqual([]);
});

it("does not send a follow-up deleted while it waits for a plugin reload", async () => {
  const f = await fixture();
  const release = await heldDuringResponse(f, "same words", "keep me", "same words");

  expect(f.handle.removeQueuedMessage!("followUp", 2)).toBe(true);
  expect(f.handle.getFollowUpMessages()).toEqual(["same words", "keep me"]);
  expect(f.handle.removeQueuedMessage!("followUp", 0)).toBe(true);
  expect(f.handle.removeQueuedMessage!("followUp", 1)).toBe(false);

  release();
  await settled(f);
  expect(f.requests).toEqual(["first task", "keep me"]);
});

it("sends the edited words of a follow-up that waits for a plugin reload", async () => {
  const f = await fixture();
  const release = await heldDuringResponse(f, "first draft", "second draft");

  expect(f.handle.replaceQueuedFollowUpText!(1, "second, edited")).toBe(true);
  expect(f.handle.getFollowUpMessages()).toEqual(["first draft", "second, edited"]);

  release();
  await settled(f);
  expect(f.requests).toEqual(["first task", "first draft", "second, edited"]);
});

it("sends a waiting follow-up into the current turn, ahead of the reload, when asked to send it now", async () => {
  const f = await fixture();
  const release = await heldDuringResponse(f, "wait for the reload", "go now");

  expect(f.handle.moveFollowUpToSteering!(1)).toBe(true);
  expect(f.handle.getSteeringMessages()).toEqual(["go now"]);
  expect(f.handle.getFollowUpMessages()).toEqual(["wait for the reload"]);
  // The hand-over to Pi finishes while the response still runs.
  await vi.waitFor(() => expect(f.handle.queuedMessageHandoff!("steering", 0)).toBeUndefined());

  release();
  await settled(f);
  expect(f.requests).toEqual(["first task", "go now", "wait for the reload"]);
  const reloadedAt = f.events.findIndex((event) => event.type === "resources_reloaded");
  const deliveredAt = (text: string) => f.events.findIndex((event) => event.type === "input_delivery" && event.text === text);
  expect(deliveredAt("go now")).toBeLessThan(reloadedAt);
  expect(deliveredAt("wait for the reload")).toBeGreaterThan(reloadedAt);
});

/** The same, through the supervisor: `ids` are the queue rows a client sees. */
async function supervisedHeldQueue(options: FixtureOptions, texts: string[]) {
  const f = await runtimeFixture(options);
  const supervisor = new SessionSupervisor(f.runtime, new SessionStore(f.root));
  const context = (text: string) => ({ id: `context-${text}`, source: "text" as const, capturedAt: "2026-05-01T00:00:00.000Z", transcript: text, cwd: f.root, screenshots: [], inkMarks: [], warnings: [] });
  const release = f.holdNextResponse();
  const { id } = await supervisor.createPickleFromHandoff(context("first task"), { title: "Held queue", instructions: "first task" });
  cleanups.push(async () => { await supervisor.abort(id).catch(() => undefined); });
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  expect((await supervisor.reloadPlugins()).pickleDeferredCount).toBe(1);
  for (const [index, text] of texts.entries()) {
    await supervisor.followUp(id, text);
    await vi.waitFor(() => expect(supervisor.get(id)!.queuedFollowUps).toHaveLength(index + 1));
  }
  const ids = supervisor.get(id)!.queuedFollowUps!.map((item) => item.id!);
  /** Every queue the clients were shown from now on, as row ids. */
  const shown: string[][] = [];
  supervisor.on("queueUpdated", (_id, steers, followUps) => shown.push([...steers, ...followUps].map((item) => item.id!)));
  const bubbles = () => (supervisor.get(id)!.messages ?? []).filter((message) => message.kind === "user_text").map((message) => message.text);
  const rows = () => supervisor.get(id)!.queuedFollowUps!.map((item) => item.id);
  return { ...f, supervisor, id, ids, shown, rows, bubbles, release };
}

it("keeps each waiting message's row until the model takes it, and shows it once as sent", async () => {
  const s = await supervisedHeldQueue({}, ["ALPHA", "BRAVO", "CHARLIE"]);
  s.release();
  await vi.waitFor(() => expect(s.requests).toHaveLength(4));
  await vi.waitFor(() => expect(s.shown.at(-1)).toEqual([]));

  expect(s.requests.slice(1)).toEqual(["ALPHA", "BRAVO", "CHARLIE"].map((text) => expect.stringContaining(text!) as string));
  // Rows only leave from the front: none disappears early or comes back under a new id.
  expect(s.shown).toEqual([s.ids.slice(1), s.ids.slice(2), []]);
  expect(s.bubbles().slice(-3)).toEqual(["ALPHA", "BRAVO", "CHARLIE"]);
  expect(s.bubbles().filter((text) => /^(ALPHA|BRAVO|CHARLIE)$/.test(text ?? ""))).toHaveLength(3);
});

// The app and the phone's gateway save a file added in an edit as its path in the text (`PickyComposerPolicy.submissionText`).
it("gives the model an edited waiting message once, with the path of the file added to it", async () => {
  const s = await supervisedHeldQueue({}, ["ALPHA", "BRAVO"]);
  const edited = "ALPHA\n/tmp/uploads/added shot.png";
  await s.supervisor.editQueuedFollowUp(s.id, s.ids[0]!, edited);
  expect(s.rows()).toEqual(s.ids);
  s.release();
  await vi.waitFor(() => expect(s.requests).toHaveLength(3));
  await vi.waitFor(() => expect(s.shown.at(-1)).toEqual([]));

  expect(s.requests.slice(1)).toEqual([expect.stringContaining(edited), expect.stringContaining("BRAVO")]);
  expect(s.bubbles().slice(-2)).toEqual([edited, "BRAVO"]);
});

it("gives the model a held message edited after a stop once, with the path of the file added to it", async () => {
  const s = await supervisedHeldQueue({}, ["ALPHA"]);
  const aborted = s.supervisor.abort(s.id);
  s.release();
  await aborted;
  const held = s.supervisor.get(s.id)!.heldInputs!;
  expect(held.map((item) => item.text)).toEqual(["ALPHA"]);
  const before = s.requests.length;
  const edited = "/tmp/uploads/added shot.png";
  await s.supervisor.editQueuedFollowUp(s.id, held[0]!.id, edited);
  await s.supervisor.sendQueuedFollowUpNow(s.id, held[0]!.id);

  await vi.waitFor(() => expect(s.requests).toHaveLength(before + 1));
  expect(s.requests.at(-1)).toContain(edited);
  expect(s.requests.at(-1)).not.toContain("ALPHA");
  await vi.waitFor(() => expect(s.supervisor.get(s.id)!.messages!.at(-1)).toMatchObject({ kind: "agent_text", text: "Finite reply" }));
  expect(s.requests).toHaveLength(before + 1);
  expect(s.supervisor.get(s.id)!.heldInputs ?? []).toEqual([]);
});

it("keeps the row of the second of two identical waiting messages while the first is answered", async () => {
  const s = await supervisedHeldQueue({}, ["ALPHA", "ALPHA"]);
  const releaseFirst = s.holdNextResponse();
  s.release();
  await vi.waitFor(() => expect(s.requests).toHaveLength(2));
  await s.supervisor.followUp(s.id, "BRAVO");
  await vi.waitFor(() => expect(s.rows()).toHaveLength(2));

  expect(s.rows()[0]).toBe(s.ids[1]);
  await s.supervisor.removeQueuedInput(s.id, s.ids[1]!);
  releaseFirst();
  await vi.waitFor(() => expect(s.supervisor.get(s.id)!.status).toBe("completed"));
  expect(s.requests).toHaveLength(3);
  expect(s.bubbles().slice(-2)).toEqual(["ALPHA", "BRAVO"]);
});

it("deletes a message that is being handed to the model, or reports that it was already sent", async () => {
  // An input hook keeps each hand-over open until the test lets it go.
  const gates = new Map<string, () => void>();
  const s = await supervisedHeldQueue({ extraExtension: (pi) => {
    pi.on("input", async (event) => {
      const name = ["ALPHA", "BRAVO"].find((text) => event.text.includes(text));
      if (name) await new Promise<void>((resolve) => { gates.set(name, resolve); });
      return { action: "continue" };
    });
  } }, ["ALPHA", "BRAVO"]);
  s.release();

  // "ALPHA" starts the next turn. It can no longer be taken back, and its row is gone.
  await vi.waitFor(() => expect(gates.has("ALPHA")).toBe(true));
  await vi.waitFor(() => expect(s.rows()).toEqual([s.ids[1]]));
  await expect(s.supervisor.removeQueuedInput(s.id, s.ids[0]!)).rejects.toMatchObject({ code: "queueItemNotFound" });
  const releaseOne = s.holdNextResponse();
  gates.get("ALPHA")!();

  // "BRAVO" is on its way into Pi's queue while "ALPHA" is answered: the deletion waits for it and takes it out.
  await vi.waitFor(() => expect(gates.has("BRAVO")).toBe(true));
  expect(s.rows()).toEqual([s.ids[1]]);
  const removed = s.supervisor.removeQueuedInput(s.id, s.ids[1]!);
  gates.get("BRAVO")!();
  await expect(removed).resolves.toBeUndefined();
  expect(s.supervisor.get(s.id)!.queuedFollowUps).toEqual([]);

  releaseOne();
  await vi.waitFor(() => expect(s.supervisor.get(s.id)!.status).toBe("completed"));
  expect(s.requests).toHaveLength(2);
  expect(s.bubbles()).not.toContain("BRAVO");
});

it("holds a message for the user, and does not send it, when a stop lands while it is handed over", async () => {
  let openGate: (() => void) | undefined;
  const s = await supervisedHeldQueue({ extraExtension: (pi) => {
    pi.on("input", async (event) => {
      if (event.text.includes("BRAVO")) await new Promise<void>((resolve) => { openGate = resolve; });
      return { action: "continue" };
    });
  } }, ["ALPHA", "BRAVO"]);
  const releaseOne = s.holdNextResponse();
  s.release();
  await vi.waitFor(() => expect(openGate).toBeDefined());

  const stopped = s.supervisor.abort(s.id);
  await vi.waitFor(() => expect(s.supervisor.get(s.id)!.heldInputs?.map((held) => held.text)).toEqual(["BRAVO"]));
  openGate!();
  releaseOne();
  await stopped;
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(s.requests).toHaveLength(2);
  expect(s.supervisor.get(s.id)!.queuedFollowUps).toEqual([]);
  expect(s.supervisor.get(s.id)!.heldInputs?.map((held) => held.text)).toEqual(["BRAVO"]);
});

/** An input hook that keeps the hand-over of each named message open until `open(name)`. */
function gatedInput(names: string[], result: { action: "continue" } | { action: "handled" } = { action: "continue" }) {
  const gates = new Map<string, () => void>();
  return {
    reached: (name: string) => vi.waitFor(() => expect(gates.has(name)).toBe(true)),
    open: (name: string) => gates.get(name)!(),
    extension: (pi: ExtensionAPI) => {
      pi.on("input", async (event) => {
        const name = names.find((text) => event.text.includes(text));
        if (!name) return { action: "continue" };
        await new Promise<void>((resolve) => { gates.set(name, resolve); });
        return result;
      });
    },
  };
}

/** Keeps the next plugin reload running until released. */
function gatedReload() {
  let armed = false;
  let release: (() => void) | undefined;
  return {
    arm: () => { armed = true; },
    reached: () => vi.waitFor(() => expect(release).toBeDefined()),
    release: () => release!(),
    extension: (pi: ExtensionAPI) => {
      pi.on("session_start", async () => { if (armed) await new Promise<void>((resolve) => { armed = false; release = resolve; }); });
    },
  };
}

const completed = (s: { supervisor: SessionSupervisor; id: string }) => vi.waitFor(() => expect(s.supervisor.get(s.id)!.status).toBe("completed"));

it("does not send a message stopped while \"send now\" hands it over", async () => {
  const input = gatedInput(["ALPHA"]);
  const s = await supervisedHeldQueue({ extraExtension: input.extension }, ["ALPHA"]);
  await s.supervisor.sendQueuedFollowUpNow(s.id, s.ids[0]!);
  await input.reached("ALPHA");

  const stopped = s.supervisor.abort(s.id);
  s.release();
  await stopped;
  input.open("ALPHA");
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(s.requests).toHaveLength(1);
  expect(s.supervisor.get(s.id)!.status).toBe("cancelled");
  expect(s.supervisor.get(s.id)!.heldInputs?.map((held) => held.text)).toEqual(["ALPHA"]);
  expect([...s.supervisor.get(s.id)!.queuedSteers!, ...s.supervisor.get(s.id)!.queuedFollowUps!]).toEqual([]);
});

it("sends a message whose hand-over outlasts the turn it was meant for", async () => {
  const input = gatedInput(["BRAVO"]);
  const s = await supervisedHeldQueue({ extraExtension: input.extension }, ["ALPHA", "BRAVO"]);
  const releaseAlpha = s.holdNextResponse();
  s.release();
  await input.reached("BRAVO");
  releaseAlpha();
  await new Promise((resolve) => setTimeout(resolve, 50));
  input.open("BRAVO");

  // The hook runs once more for the turn the message now starts.
  await new Promise((resolve) => setTimeout(resolve, 50));
  input.open("BRAVO");
  await vi.waitFor(() => expect(s.requests).toHaveLength(3));
  await completed(s);
  expect(s.requests[2]).toContain("BRAVO");
  expect(s.rows()).toEqual([]);
  expect(s.bubbles().filter((text) => text === "BRAVO")).toHaveLength(1);
});

it("completes the Pickle when an input hook takes the last waiting message after the turn ended", async () => {
  const input = gatedInput(["BRAVO"], { action: "handled" });
  const s = await supervisedHeldQueue({ extraExtension: input.extension }, ["ALPHA", "BRAVO"]);
  const releaseAlpha = s.holdNextResponse();
  s.release();
  await input.reached("BRAVO");
  releaseAlpha();
  await new Promise((resolve) => setTimeout(resolve, 50));
  input.open("BRAVO");
  await completed(s);
  expect(s.rows()).toEqual([]);
});

it("completes the Pickle with its answer when the only waiting message is deleted after the response", async () => {
  const reload = gatedReload();
  const s = await supervisedHeldQueue({ extraExtension: reload.extension }, ["ALPHA"]);
  reload.arm();
  s.release();
  await reload.reached();
  expect(s.supervisor.get(s.id)!.status).toBe("running");

  await s.supervisor.removeQueuedInput(s.id, s.ids[0]!);
  await completed(s);
  expect(s.supervisor.get(s.id)!.finalAnswer).toBe("Finite reply");
  expect((s.supervisor.get(s.id)!.messages ?? []).filter((message) => message.kind === "agent_text")).toHaveLength(1);
  reload.release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(s.requests).toHaveLength(1);
});

it("keeps a follow-up's row while a steer sent during the same reload is answered", async () => {
  const reload = gatedReload();
  const s = await supervisedHeldQueue({ extraExtension: reload.extension }, []);
  reload.arm();
  s.release();
  await reload.reached();
  await completed(s);
  await s.supervisor.steer(s.id, "ALPHA");
  await s.supervisor.followUp(s.id, "BRAVO");
  await vi.waitFor(() => expect(s.rows()).toHaveLength(1), 5_000);
  const [bravo] = s.rows();
  const releaseAlpha = s.holdNextResponse();
  reload.release();
  await vi.waitFor(() => expect(s.requests).toHaveLength(2));
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(s.rows()).toEqual([bravo]);
  expect(s.bubbles()).not.toContain("BRAVO");
  await s.supervisor.removeQueuedInput(s.id, bravo!);
  releaseAlpha();
  await completed(s);
  expect(s.requests).toHaveLength(2);
}, 15_000);

it.each([false, true])("delivers the message a turn was stopped for first, then the follow-ups that waited (reload still running: %s)", async (slowReload) => {
  const reload = gatedReload();
  const s = await supervisedHeldQueue({ extraExtension: reload.extension }, ["ALPHA"]);
  if (slowReload) reload.arm();
  const stopped = s.supervisor.abortResponse(s.id, "input");
  s.release();
  await stopped;
  // The reload that was waiting for the turn runs before the newer message arrives.
  if (slowReload) await reload.reached();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const releaseAnswer = s.holdNextResponse();
  await s.supervisor.steer(s.id, "BRAVO");
  if (slowReload) reload.release();
  await vi.waitFor(() => expect(s.requests).toHaveLength(2));
  expect(s.requests[1]).toContain("BRAVO");
  releaseAnswer();
  await vi.waitFor(() => expect(s.requests).toHaveLength(3));
  await completed(s);
  expect(s.requests[2]).toContain("ALPHA");
  expect(s.bubbles().slice(-2)).toEqual(["BRAVO", "ALPHA"]);
}, 15_000);

const interrupting = (supervisor: SessionSupervisor) => new PickleInputRouter(pickleInputRouterPort(supervisor), { suggest: async () => ({ route: "interrupt" }) });

it("sends the waiting follow-ups when the message a turn was stopped for starts no turn", async () => {
  const s = await supervisedHeldQueue({ extraExtension: (pi) => {
    pi.on("input", async (event) => (event.text.includes("BRAVO") ? { action: "handled" } : { action: "continue" }));
  } }, ["ALPHA"]);
  const sent = interrupting(s.supervisor).submit(s.id, "BRAVO");
  s.release();
  await sent;
  await vi.waitFor(() => expect(s.requests).toHaveLength(2));
  expect(s.requests[1]).toContain("ALPHA");
  await completed(s);
  expect(s.rows()).toEqual([]);
});

it("delivers the message a turn was stopped for first when the stop lands during a hand-over", async () => {
  // Only the first hand-over is slow, so a second one would start its turn at once.
  let openGate: (() => void) | undefined;
  const s = await supervisedHeldQueue({ extraExtension: (pi) => {
    pi.on("input", async (event) => {
      if (event.text.includes("BRAVO") && !openGate) await new Promise<void>((resolve) => { openGate = resolve; });
      return { action: "continue" };
    });
  } }, ["ALPHA", "BRAVO"]);
  const releaseAlpha = s.holdNextResponse();
  s.release();
  await vi.waitFor(() => expect(openGate).toBeDefined());
  const stopped = s.supervisor.abortResponse(s.id, "input");
  releaseAlpha();
  await stopped;
  openGate!();
  await new Promise((resolve) => setTimeout(resolve, 50));
  // Back in the queue under its own row, not started ahead of the newer message.
  expect(s.requests).toHaveLength(2);
  expect(s.rows()).toEqual([s.ids[1]]);

  const releaseCharlie = s.holdNextResponse();
  await s.supervisor.steer(s.id, "CHARLIE");
  await vi.waitFor(() => expect(s.requests).toHaveLength(3));
  expect(s.requests[2]).toContain("CHARLIE");
  releaseCharlie();
  await vi.waitFor(() => expect(s.requests).toHaveLength(4));
  expect(s.requests[3]).toContain("BRAVO");
  await completed(s);
});

it("completes the Pickle when the whole waiting queue is cleared after the response", async () => {
  const reload = gatedReload();
  const s = await supervisedHeldQueue({ extraExtension: reload.extension }, ["ALPHA"]);
  reload.arm();
  s.release();
  await reload.reached();
  await s.supervisor.clearQueue(s.id, "all");
  await completed(s);
  reload.release();
  expect(s.requests).toHaveLength(1);
});

it("sends a message once when its hand-over ends while the turn's settled hooks still run", async () => {
  const input = gatedInput(["BRAVO"]);
  const hooks: Array<() => void> = [];
  let gateSettled = false;
  const s = await supervisedHeldQueue({ extraExtension: (pi) => {
    input.extension(pi);
    pi.on("agent_settled", async () => { if (gateSettled) await new Promise<void>((resolve) => { gateSettled = false; hooks.push(resolve); }); });
  } }, ["ALPHA", "BRAVO"]);
  const releaseAlpha = s.holdNextResponse();
  s.release();
  await input.reached("BRAVO");
  gateSettled = true;
  releaseAlpha();
  await vi.waitFor(() => expect(hooks).toHaveLength(1));
  input.open("BRAVO");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(s.rows()).toEqual([s.ids[1]]);
  expect(s.supervisor.get(s.id)!.status).toBe("running");

  hooks[0]!();
  await new Promise((resolve) => setTimeout(resolve, 50));
  input.open("BRAVO");
  await vi.waitFor(() => expect(s.requests).toHaveLength(3));
  await completed(s);
  expect(s.bubbles().filter((text) => text === "BRAVO")).toHaveLength(1);
});

it.each([0, 3, 8, 15, 25])("never renames a waiting row when others are deleted during the hand-overs (%i ms in)", async (delay) => {
  const texts = ["ALPHA", "BRAVO", "CHARLIE", "DELTA", "ECHO"];
  const s = await supervisedHeldQueue({ extraExtension: (pi) => {
    pi.on("input", async () => { await new Promise((resolve) => setTimeout(resolve, 5)); return { action: "continue" }; });
  } }, texts);
  s.release();
  await new Promise((resolve) => setTimeout(resolve, delay));
  const deleted: string[] = [];
  for (const index of [4, 3]) {
    await s.supervisor.removeQueuedInput(s.id, s.ids[index]!).then(() => deleted.push(texts[index]!), (error: { code?: string }) => expect(error.code).toBe("queueItemNotFound"));
  }
  await completed(s);

  expect(s.shown.flat().filter((id) => !s.ids.includes(id))).toEqual([]);
  const sent = texts.filter((text) => s.requests.some((request) => request.includes(text)));
  expect(sent).toEqual(texts.filter((text) => !deleted.includes(text)));
  expect(s.bubbles().filter((text) => texts.includes(text ?? ""))).toEqual(sent);
});
