/**
 * Where a finished Pickle's completion goes, and that it goes there once (docs/multi-platform-plan.md 6.7, step 2g).
 * The Host's memory is what makes a completion that a daemon reports twice, or two daemons report at once, one delivery.
 */
import { describe, expect, it } from "vitest";
import { CompletionRouter, completionChannels, type PickleCompletion, type PickleCompletionNotice } from "./completion-router.js";

function completion(overrides: Partial<PickleCompletion> = {}): PickleCompletion {
  return { sessionId: "s1", prompt: "Pickle finished.", completionId: "s1:4", title: "Audit", status: "completed", summary: "All good", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true, ...overrides };
}

function setup(options: { desktops?: number; main?: () => Promise<void> } = {}) {
  const delivered: PickleCompletion[] = [];
  const notices: PickleCompletionNotice[] = [];
  const state = { desktops: options.desktops ?? 1 };
  const router = new CompletionRouter({
    deliverMain: async (request) => { delivered.push(request); await options.main?.(); },
    notifyDesktops: (notice) => { notices.push(notice); return state.desktops; },
  });
  return { router, delivered, notices, state };
}

describe("the channels a completion asks for", () => {
  it.each([
    [true, true, { main: true, macOS: true }],
    [true, false, { main: true, macOS: false }],
    [false, true, { main: false, macOS: true }],
    [false, false, { main: false, macOS: false }],
  ])("follows each flag on its own (main %s, macOS %s)", (notifyMainOnCompletion, notifyMacOSOnCompletion, expected) => {
    expect(completionChannels({ status: "completed", notifyMainOnCompletion, notifyMacOSOnCompletion })).toEqual(expected);
  });

  it("announces only a completed Pickle", () => {
    expect(completionChannels({ status: "failed" as "completed", notifyMainOnCompletion: true, notifyMacOSOnCompletion: true })).toEqual({ main: false, macOS: false });
  });
});

describe("routing a completion", () => {
  it("gives the main agent the prompt and the desktop clients a notice, each once", async () => {
    const { router, delivered, notices } = setup();

    await router.route(completion());

    expect(delivered).toMatchObject([{ sessionId: "s1", completionId: "s1:4", prompt: "Pickle finished." }]);
    expect(notices).toEqual([{ completionId: "s1:4", sessionId: "s1", title: "Audit", status: "completed", summary: "All good" }]);
  });

  it("sends nothing for a channel that is off, and nothing at all when both are", async () => {
    const mainOnly = setup();
    await mainOnly.router.route(completion({ notifyMacOSOnCompletion: false }));
    expect([mainOnly.delivered.length, mainOnly.notices.length]).toEqual([1, 0]);

    const macOnly = setup();
    await macOnly.router.route(completion({ notifyMainOnCompletion: false }));
    expect([macOnly.delivered.length, macOnly.notices.length]).toEqual([0, 1]);

    const none = setup();
    await none.router.route(completion({ notifyMainOnCompletion: false, notifyMacOSOnCompletion: false }));
    expect([none.delivered.length, none.notices.length]).toEqual([0, 0]);
  });

  it("delivers a completion that is reported again nothing new, and a later completion of the same Pickle as its own", async () => {
    const { router, delivered, notices } = setup();

    await router.route(completion());
    await router.route(completion());
    await router.route(completion({ completionId: "s1:5" }));

    expect(delivered.map((request) => request.completionId)).toEqual(["s1:4", "s1:5"]);
    expect(notices.map((notice) => notice.completionId)).toEqual(["s1:4", "s1:5"]);
  });

  it("makes two reports that arrive together one main delivery, and both callers see its outcome", async () => {
    let release!: () => void;
    const { router, delivered } = setup({ main: () => new Promise<void>((resolve) => { release = resolve; }) });

    const first = router.route(completion());
    const second = router.route(completion());
    await Promise.resolve();
    release();

    await expect(Promise.all([first, second])).resolves.toBeDefined();
    expect(delivered).toHaveLength(1);
  });

  it("does not remember a main delivery the primary refused: the same completion reported again tries again, and the banner is not repeated", async () => {
    let refuse = true;
    const { router, delivered, notices } = setup({ main: async () => { if (refuse) throw new Error("Main runtime is not configured for Pickle completion delivery"); } });

    await expect(router.route(completion())).rejects.toThrow("Main runtime is not configured");
    refuse = false;
    await router.route(completion());

    expect(delivered).toHaveLength(2);
    expect(notices).toHaveLength(1);
  });

  it("does not let a refused main delivery take the banner away, and answers with the refusal", async () => {
    const { router, notices } = setup({ main: async () => { throw new Error("no main runtime"); } });

    await expect(router.route(completion())).rejects.toThrow("no main runtime");

    expect(notices).toHaveLength(1);
  });

  it("does not count a banner nobody received: a desktop client that connects later gets it when the completion is reported again", async () => {
    const { router, notices, state } = setup({ desktops: 0 });

    await router.route(completion({ notifyMainOnCompletion: false }));
    state.desktops = 1;
    await router.route(completion({ notifyMainOnCompletion: false }));
    await router.route(completion({ notifyMainOnCompletion: false }));

    expect(notices).toHaveLength(2);
  });
});
