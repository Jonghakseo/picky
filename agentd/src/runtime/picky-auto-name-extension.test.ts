import { describe, expect, it, vi } from "vitest";
import type { PickleTitleSource, PickleTitleSuggestion } from "../domain/pickle-title.js";
import { createPickyAutoNameExtension } from "./picky-auto-name-extension.js";
import { isReplacedExtensionPath, withoutReplacedExtensions } from "./replaced-extensions.js";

type Handler = (event: Record<string, unknown>) => unknown;

/** The slice of Pi's extension API the extension uses, with a session name like Pi's. */
function fakePi(initialName?: string) {
  let name = initialName;
  const handlers = new Map<string, Handler>();
  const pi = {
    on: (event: string, handler: Handler) => { handlers.set(event, handler); },
    getSessionName: () => name,
    setSessionName: (next: string) => { name = next; },
  };
  return {
    pi,
    name: () => name,
    rename: (next: string) => { name = next; },
    startTurn: (prompt: string) => handlers.get("before_agent_start")!({ type: "before_agent_start", messageType: "user", prompt }),
    startCustomTurn: () => handlers.get("before_agent_start")!({ type: "before_agent_start", messageType: "custom", message: {} }),
  };
}

function load(source: PickleTitleSource, initialName?: string) {
  const session = fakePi(initialName);
  const extension = createPickyAutoNameExtension(source, "session-1");
  if (typeof extension === "function") throw new Error("expected a named inline extension");
  void extension.factory(session.pi as never);
  return session;
}

function source(answers: Array<PickleTitleSuggestion | Error>) {
  const asked: string[] = [];
  const context: Array<readonly string[]> = [];
  return {
    asked,
    context,
    suggest: vi.fn(async (message: string, _signal?: AbortSignal, earlier: readonly string[] = []) => {
      asked.push(message);
      context.push(earlier);
      const next = answers.shift() ?? { skipped: "disabled" as const };
      if (next instanceof Error) throw next;
      return next;
    }),
  };
}

describe("Picky's own Pickle naming", () => {
  it("names an unnamed Pickle from the message that starts its first turn, without holding the turn", async () => {
    const titles = source([{ title: "Login redirect fix" }]);
    const session = load(titles);

    expect(session.startTurn("  Login lands on a blank page. Fix it  ")).toBeUndefined();
    await vi.waitFor(() => expect(session.name()).toBe("Login redirect fix"));
    expect(titles.asked).toEqual(["Login lands on a blank page. Fix it"]);

    session.startTurn("And add a test");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(titles.suggest).toHaveBeenCalledTimes(1);
  });

  it("never asks about a Pickle that already has a name, or for a turn the user did not start", async () => {
    const titles = source([{ title: "Unused" }]);
    load(titles, "Handoff title").startTurn("continue");
    load(titles).startCustomTurn();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(titles.suggest).not.toHaveBeenCalled();
  });

  // parity: P20-027
  it("keeps a name given while the model was still writing", async () => {
    let answer!: (value: PickleTitleSuggestion) => void;
    const session = load({ suggest: () => new Promise((resolve) => { answer = resolve; }) });
    session.startTurn("Refactor the dock");
    session.rename("My dock work");
    answer({ title: "Dock refactor" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.name()).toBe("My dock work");
  });

  it("tries again on the next turn after a failure, and leaves the Pickle alone while naming is off", async () => {
    const titles = source([new Error("primary not reachable"), { skipped: "disabled" }, { title: "Release notes" }]);
    const session = load(titles);
    session.startTurn("Write the release notes");
    // A turn that starts while the first answer is still out does not ask twice; one after it does.
    await vi.waitFor(() => {
      session.startTurn("for 0.20.17");
      expect(titles.suggest).toHaveBeenCalledTimes(2);
    });
    expect(session.name()).toBeUndefined();
    await vi.waitFor(() => {
      session.startTurn("in Korean");
      expect(session.name()).toBe("Release notes");
    });
    expect(titles.suggest).toHaveBeenCalledTimes(3);
  });
});

describe("a first message that does not say the work yet", () => {
  it("asks again on the next turn with the earlier messages, and names the Pickle from them", async () => {
    const titles = source([{ skipped: "unclear" }, { title: "Telegram adapter review" }]);
    const session = load(titles);

    session.startTurn("You know the Hermes agent?");
    await vi.waitFor(() => expect(titles.suggest).toHaveBeenCalledTimes(1));
    expect(session.name()).toBeUndefined();

    await vi.waitFor(() => {
      session.startTurn("Review adding a Telegram adapter like it");
      expect(session.name()).toBe("Telegram adapter review");
    });
    expect(titles.context.at(-1)).toEqual(["You know the Hermes agent?"]);
  });
});

describe("Pi packages Picky replaced", () => {
  const extension = (path: string) => ({ path, resolvedPath: path }) as never;

  it("leaves the user's auto-name and memory-layer packages out of Picky's sessions and keeps every other extension", () => {
    const autoName = "/Users/me/.pi/agent/npm/node_modules/@ryan_nookpi/pi-extension-auto-name/index.ts";
    const memory = "/Users/me/.pi/agent/npm/node_modules/@ryan_nookpi/pi-extension-memory-layer/index.ts";
    const webAccess = "/Users/me/.pi/agent/npm/node_modules/@ryan_nookpi/pi-extension-web-access/index.ts";
    const earlier = vi.fn((base: { extensions: unknown[]; errors: unknown[] }) => ({ ...base, extensions: [...base.extensions, extension("/tmp/added.ts")] }));
    const options = withoutReplacedExtensions({ extensionsOverride: earlier as never });

    const result = options.extensionsOverride!({ extensions: [extension(autoName), extension(memory), extension(webAccess)], errors: [] } as never);

    expect(result.extensions.map((entry) => entry.path)).toEqual([webAccess, "/tmp/added.ts"]);
    expect(isReplacedExtensionPath("/src/my-pi-extension-auto-name-fork/index.ts")).toBe(false);
  });
});
