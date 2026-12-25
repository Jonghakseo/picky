import { describe, expect, it } from "vitest";
import { CombinedAutocompleteProvider, type AutocompleteProvider } from "@earendil-works/pi-tui";
import { ExtensionUiBridge, PickyOverlayUnsupportedError } from "./runtime/extension-ui-bridge.js";

describe("ExtensionUiBridge", () => {
  it("resolves confirm requests from app answers", async () => {
    const bridge = new ExtensionUiBridge("session-1");
    const context = bridge.createContext();
    const requestPromise = nextRequest(bridge);
    const promise = context.confirm("Allow?", "Proceed?");
    const request = await requestPromise;

    expect(request.method).toBe("confirm");
    expect(request.sessionId).toBe("session-1");
    bridge.answer(request.id, { confirmed: true });
    await expect(promise).resolves.toBe(true);
  });

  it("keeps extension toasts out of the conversation while Picky drives the extension itself", async () => {
    const bridge = new ExtensionUiBridge("session-silent");
    const context = bridge.createContext();
    const methods: string[] = [];
    bridge.on("request", (request: { method: string }) => methods.push(request.method));

    await bridge.withSuppressedNotifications(async () => {
      context.notify("\u2713 delay-1 scheduled", "info");
      context.setStatus("delay", "1 pending");
    });
    context.notify("extension spoke on its own", "info");

    // Status still flows: only the user-visible toast of Picky's own call is dropped.
    expect(methods).toEqual(["setStatus", "notify"]);
  });

  it("reports a pending dialog from the moment it is asked until it is answered, queued ones included", async () => {
    const bridge = new ExtensionUiBridge("session-pending");
    const context = bridge.createContext();
    expect(bridge.hasPendingDialog).toBe(false);

    const requests: Array<{ id: string }> = [];
    bridge.on("request", (request, waitsForInput) => { if (waitsForInput) requests.push(request); });
    const first = context.confirm("First?", "first");
    const second = context.confirm("Second?", "second");
    expect(bridge.hasPendingDialog).toBe(true);

    bridge.answer(requests[0].id, { confirmed: true });
    await first;
    expect(bridge.hasPendingDialog).toBe(true);
    bridge.answer(requests[1].id, { confirmed: true });
    await second;
    expect(bridge.hasPendingDialog).toBe(false);
  });

  // parity: P01-164
  it("says that the question is cancelled when the answer is a cancel, and only then", async () => {
    const bridge = new ExtensionUiBridge("session-1");
    const context = bridge.createContext();
    const cancelled: string[] = [];
    bridge.on("cancelled", (id) => { cancelled.push(id); });
    for (const answer of [{ cancelled: true }, { confirmed: true }]) {
      const request = nextRequest(bridge);
      const confirm = context.confirm("Allow?", "Proceed?");
      const { id } = await request;
      bridge.answer(id, answer);
      await confirm;
      expect(cancelled.includes(id)).toBe(answer.cancelled === true);
    }
  });

  // parity: P21-167
  it("maps cancelled confirm to false and cancelled input to undefined", async () => {
    const bridge = new ExtensionUiBridge("session-1");
    const context = bridge.createContext();

    const confirmRequest = nextRequest(bridge);
    const confirm = context.confirm("Allow?", "Proceed?");
    bridge.answer((await confirmRequest).id, { cancelled: true });
    await expect(confirm).resolves.toBe(false);

    const inputRequest = nextRequest(bridge);
    const input = context.input("Name", "placeholder");
    bridge.answer((await inputRequest).id, { cancelled: true });
    await expect(input).resolves.toBeUndefined();
  });

  it("serializes concurrent blocking dialogs so each request remains answerable", async () => {
    const bridge = new ExtensionUiBridge("session-serial");
    const context = bridge.createContext();
    const requests: Array<{ id: string; prompt?: string }> = [];
    bridge.on("request", (request, waitsForInput) => {
      if (waitsForInput) requests.push(request);
    });

    const first = context.confirm("Delete first?", "first");
    const second = context.confirm("Delete second?", "second");
    const third = context.confirm("Delete third?", "third");

    expect(requests.map((request) => request.prompt)).toEqual(["first"]);
    bridge.answer(requests[0].id, { confirmed: true });
    await expect(first).resolves.toBe(true);
    expect(requests.map((request) => request.prompt)).toEqual(["first", "second"]);

    bridge.answer(requests[1].id, { confirmed: false });
    await expect(second).resolves.toBe(false);
    expect(requests.map((request) => request.prompt)).toEqual(["first", "second", "third"]);

    bridge.answer(requests[2].id, { confirmed: true });
    await expect(third).resolves.toBe(true);
  });

  it("cancels the active and queued dialogs without presenting queued requests", async () => {
    const bridge = new ExtensionUiBridge("session-cancel-all");
    const context = bridge.createContext();
    const requests: Array<{ id: string }> = [];
    const cancelled: string[] = [];
    bridge.on("request", (request, waitsForInput) => {
      if (waitsForInput) requests.push(request);
    });
    bridge.on("cancelled", (requestId) => cancelled.push(requestId));

    const first = context.confirm("Delete first?", "first");
    const second = context.confirm("Delete second?", "second");
    const input = context.input("Name", "placeholder");

    expect(requests).toHaveLength(1);
    expect(bridge.cancelAll()).toBe(3);
    await expect(Promise.all([first, second, input])).resolves.toEqual([false, false, undefined]);
    expect(requests).toHaveLength(1);
    expect(cancelled).toEqual([requests[0].id]);
    expect(bridge.cancelAll()).toBe(0);
  });

  it("permits only askUserQuestion while main-runtime blocking dialogs are disabled", async () => {
    const bridge = new ExtensionUiBridge("picky-main", {
      disableBlockingDialogs: true,
      allowedBlockingDialogMethods: ["askUserQuestion"],
    });
    const context = bridge.createContext() as ReturnType<ExtensionUiBridge["createContext"]> & {
      askUserQuestion: (request: unknown) => Promise<Record<string, unknown> | undefined>;
    };
    const requestPromise = nextRequest(bridge);
    const question = context.askUserQuestion({ questions: [{ id: "choice", type: "radio", options: ["continue"] }] });
    const request = await requestPromise;

    expect(request.method).toBe("askUserQuestion");
    bridge.answer(request.id, { value: { choice: "continue" } });
    await expect(question).resolves.toEqual({ choice: "continue" });
    await expect(context.confirm("Continue?", "Proceed?")).rejects.toThrow("Interactive user dialogs (confirm) are not available for Picky");
  });

  it("resolves askUserQuestion form requests with radio checkbox and text answers", async () => {    const bridge = new ExtensionUiBridge("session-1");
    const context = bridge.createContext() as ReturnType<ExtensionUiBridge["createContext"]> & { askUserQuestion: (request: unknown) => Promise<Record<string, unknown> | undefined> };
    const requestPromise = nextRequest(bridge);
    const promise = context.askUserQuestion({
      title: "Confirm memory changes",
      questions: [
        { id: "scope", type: "radio", prompt: "Scope?", options: ["user", { value: "project", label: "Project" }], default: "project" },
        { id: "items", type: "checkbox", prompt: "Items?", options: ["a", "b"], default: ["a"], allowOther: true },
        { id: "note", type: "text", prompt: "Note", placeholder: "optional", required: false },
      ],
    });
    const request = await requestPromise;

    expect(request.method).toBe("askUserQuestion");
    expect(request.questions?.map((question) => question.id)).toEqual(["scope", "items", "note"]);
    expect(request.questions?.[0].options).toEqual([{ value: "user", label: "user" }, { value: "project", label: "Project" }]);
    bridge.answer(request.id, { value: { scope: "project", items: ["a", "custom"], note: "ship it" } });
    await expect(promise).resolves.toEqual({ scope: "project", items: ["a", "custom"], note: "ship it" });
  });

  it("carries a confirmation presentation code on the request and drops one it cannot read", async () => {
    const bridge = new ExtensionUiBridge("session-1");
    const context = bridge.createContext() as ReturnType<ExtensionUiBridge["createContext"]> & { askUserQuestion: (request: unknown) => Promise<Record<string, unknown> | undefined> };
    const questions = [{ id: "allow", type: "radio", options: ["allow", "deny"] }];

    const firstPromise = nextRequest(bridge);
    const first = context.askUserQuestion({ title: "Let Picky search your Gmail?", presentation: { code: "connectorGmailSearch", params: { query: "from:boss" } }, questions });
    const known = await firstPromise;
    expect(known.presentation).toEqual({ code: "connectorGmailSearch", params: { query: "from:boss" } });
    bridge.answer(known.id, { value: { allow: "allow" } });
    await first;

    const secondPromise = nextRequest(bridge);
    const second = context.askUserQuestion({ title: "Other", presentation: { code: "somethingNew" }, questions });
    const unknown = await secondPromise;
    expect(unknown.presentation).toBeUndefined();
    expect(unknown.title).toBe("Other");
    bridge.answer(unknown.id, { cancelled: true });
    await second;
  });

  it("emits fire-and-forget requests without blocking", async () => {
    const bridge = new ExtensionUiBridge("session-1");
    const requestPromise = nextRequest(bridge);
    bridge.createContext().notify("Saved", "warning");
    const request = await requestPromise;
    expect(request.method).toBe("notify");
    expect(request.prompt).toBe("Saved");
    expect(request.notifyType).toBe("warning");
  });

  it("mirrors editor text updates into set_editor_text requests", async () => {
    const bridge = new ExtensionUiBridge("session-1");
    const context = bridge.createContext();

    const setRequestPromise = nextRequest(bridge);
    context.setEditorText("review comments");
    const setRequest = await setRequestPromise;
    expect(setRequest.method).toBe("set_editor_text");
    expect(setRequest.text).toBe("review comments");
    expect(context.getEditorText()).toBe("review comments");

    const pasteRequestPromise = nextRequest(bridge);
    context.pasteToEditor("\nmore");
    const pasteRequest = await pasteRequestPromise;
    expect(pasteRequest.method).toBe("set_editor_text");
    expect(pasteRequest.text).toBe("review comments\nmore");
    expect(context.getEditorText()).toBe("review comments\nmore");
  });

  it("composes extension autocomplete providers over the host slash and path provider", async () => {
    const baseProvider = autocompleteProvider({
      prefix: "/he",
      items: [{ value: "help", label: "help", description: "Built-in help" }],
    });
    const bridge = new ExtensionUiBridge("session-autocomplete", {
      autocompleteGeneration: 7,
      createBaseAutocompleteProvider: () => baseProvider,
    });
    const context = bridge.createContext();
    context.addAutocompleteProvider((current) => ({
      triggerCharacters: [">"],
      async getSuggestions(lines, line, col, options) {
        const beforeCursor = (lines[line] ?? "").slice(0, col);
        if (!beforeCursor.startsWith(">")) return current.getSuggestions(lines, line, col, options);
        return {
          prefix: beforeCursor,
          items: [{ value: ">worker", label: ">worker", description: "Delegate to worker" }],
        };
      },
      applyCompletion(lines, line, col, item, prefix) {
        if (prefix.startsWith(">")) {
          const next = [...lines];
          next[line] = `${item.value} `;
          return { lines: next, cursorLine: line, cursorCol: item.value.length + 1 };
        }
        return current.applyCompletion(lines, line, col, item, prefix);
      },
    }));

    expect(bridge.autocompleteCapabilities()).toEqual({ generation: 7, triggerCharacters: [">"] });
    const signal = new AbortController().signal;
    await expect(bridge.getAutocompleteSuggestions({ lines: [">w"], cursorLine: 0, cursorCol: 2, signal })).resolves.toEqual({
      prefix: ">w",
      items: [{ value: ">worker", label: ">worker", description: "Delegate to worker" }],
    });
    await expect(bridge.getAutocompleteSuggestions({ lines: ["/he"], cursorLine: 0, cursorCol: 3, signal })).resolves.toEqual({
      prefix: "/he",
      items: [{ value: "help", label: "help", description: "Built-in help" }],
    });
    expect(bridge.applyAutocompleteCompletion([">w"], 0, 2, { value: ">worker", label: ">worker" }, ">w")).toEqual({
      lines: [">worker "],
      cursorLine: 0,
      cursorCol: 8,
    });
  });

  it("leaves the @ of a file search out of the applied text, as Pi's editor does, while a folder keeps it", async () => {
    // Pi marks the `@` of its file items as their trigger; the composers send the item back without it.
    const pi = new CombinedAutocompleteProvider([], process.cwd(), null);
    const items = [
      { value: "@src/app.ts", label: "app.ts", trigger: "@" },
      { value: "@\"src/my notes.md\"", label: "my notes.md", trigger: "@" },
      { value: "@src/lib/", label: "lib/", trigger: "@" },
    ];
    const bridge = new ExtensionUiBridge("session-autocomplete-at", {
      createBaseAutocompleteProvider: () => ({
        triggerCharacters: ["@"],
        getSuggestions: async () => ({ prefix: "@src/", items }),
        applyCompletion: (lines, line, col, item, prefix) => pi.applyCompletion(lines, line, col, item, prefix),
      }),
    });
    await bridge.getAutocompleteSuggestions({ lines: ["read @src/ now"], cursorLine: 0, cursorCol: 10, signal: new AbortController().signal });
    const apply = (value: string, label: string) => bridge.applyAutocompleteCompletion(["read @src/ now"], 0, 10, { value, label }, "@src/");

    expect(apply("@src/app.ts", "app.ts")).toEqual({ lines: ["read src/app.ts  now"], cursorLine: 0, cursorCol: 16 });
    expect(apply("@\"src/my notes.md\"", "my notes.md")).toEqual({ lines: ["read \"src/my notes.md\"  now"], cursorLine: 0, cursorCol: 23 });
    expect(apply("@src/lib/", "lib/")).toEqual({ lines: ["read @src/lib/ now"], cursorLine: 0, cursorCol: 14 });
  });

  it("keeps a leading @ that is part of an extension's own completion", async () => {
    const bridge = new ExtensionUiBridge("session-autocomplete-mention", {
      createBaseAutocompleteProvider: () => autocompleteProvider({ prefix: "@wo", items: [{ value: "@worker", label: "worker" }] }, ["@"]),
    });
    await bridge.getAutocompleteSuggestions({ lines: ["ask @wo"], cursorLine: 0, cursorCol: 7, signal: new AbortController().signal });

    expect(bridge.applyAutocompleteCompletion(["ask @wo"], 0, 7, { value: "@worker", label: "worker" }, "@wo").lines).toEqual(["ask @worker"]);
  });

  it("deduplicates trigger characters across stacked autocomplete wrappers", () => {
    const bridge = new ExtensionUiBridge("session-autocomplete-triggers", {
      createBaseAutocompleteProvider: () => autocompleteProvider(null, ["$"]),
    });
    const context = bridge.createContext();
    context.addAutocompleteProvider((current) => ({ ...current, triggerCharacters: ["$", ">"] }));
    context.addAutocompleteProvider((current) => ({ ...current, triggerCharacters: [">", "#"] }));

    expect(bridge.autocompleteCapabilities().triggerCharacters).toEqual(["$", ">", "#"]);
  });

  it("ignores setWidget because Picky has no TUI widget surface", async () => {
    const bridge = new ExtensionUiBridge("session-1");
    const requests: unknown[] = [];
    bridge.on("request", (request) => requests.push(request));

    bridge.createContext().setWidget("spinner", ["tick"]);
    bridge.createContext().setWidget("spinner", undefined);
    await delay(20);

    expect(requests).toEqual([]);
  });

  it("cancels a dialog immediately when its AbortSignal is already aborted", async () => {
    const bridge = new ExtensionUiBridge("session-1");
    const controller = new AbortController();
    controller.abort();

    const input = bridge.createContext().input("Name", "placeholder", { signal: controller.signal });

    await expect(Promise.race([input, delay(20).then(() => "timed-out")])).resolves.toBeUndefined();
  });

  it("rejects ctx.ui.custom with PickyOverlayUnsupportedError tagged with the session id", async () => {
    const bridge = new ExtensionUiBridge("session-overlay-fail");
    const context = bridge.createContext();
    await expect(context.custom(() => ({}) as never)).rejects.toMatchObject({
      name: "PickyOverlayUnsupportedError",
      sessionId: "session-overlay-fail",
    });
    await expect(context.custom(() => ({}) as never)).rejects.toBeInstanceOf(PickyOverlayUnsupportedError);
  });

  it("does not throw later when an answered dialog AbortSignal is aborted", async () => {
    const bridge = new ExtensionUiBridge("session-1");
    const controller = new AbortController();
    const requestPromise = nextRequest(bridge);
    const input = bridge.createContext().input("Name", "placeholder", { signal: controller.signal });
    const request = await requestPromise;

    bridge.answer(request.id, { value: "Alice" });
    await expect(input).resolves.toBe("Alice");
    await expectNoUncaughtException(() => controller.abort());
  });

  it("returns true for live dialogs and false for unknown ids so callers can decide whether stale cleanup is fatal", async () => {
    // Regression: supervisor.cancelPendingExtensionUiForUserInput used to throw
    // "Unknown extension UI request: ..." when the bridge had already discarded
    // the dialog (turn completed, runtime resume, etc.). The exception
    // propagated out of supervisor.followUp and the user's next chat message
    // looked like it had been silently dropped. The bridge now reports the
    // outcome and lets each caller decide.
    const bridge = new ExtensionUiBridge("session-stale");
    const requestPromise = nextRequest(bridge);
    const dialog = bridge.createContext().confirm("Allow?", "Proceed?");
    const request = await requestPromise;

    expect(bridge.answer(request.id, { confirmed: true })).toBe(true);
    await expect(dialog).resolves.toBe(true);

    expect(bridge.answer(request.id, { confirmed: true })).toBe(false);
    expect(bridge.answer("ext-ui-never-issued", { cancelled: true })).toBe(false);
  });
});

function autocompleteProvider(
  suggestions: Awaited<ReturnType<AutocompleteProvider["getSuggestions"]>>,
  triggerCharacters?: string[],
): AutocompleteProvider {
  return {
    triggerCharacters,
    async getSuggestions() {
      return suggestions;
    },
    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      const currentLine = lines[cursorLine] ?? "";
      const prefixStart = cursorCol - prefix.length;
      const next = [...lines];
      next[cursorLine] = `${currentLine.slice(0, prefixStart)}${item.value}${currentLine.slice(cursorCol)}`;
      return { lines: next, cursorLine, cursorCol: prefixStart + item.value.length };
    },
  };
}

function nextRequest(bridge: ExtensionUiBridge): Promise<{ id: string; sessionId: string; method: string; prompt?: string; text?: string; notifyType?: string; title?: string; presentation?: unknown; questions?: Array<{ id?: string; options?: Array<{ value: string; label: string }> }> }> {
  return new Promise((resolve) => bridge.once("request", (request) => resolve(request)));
}

async function expectNoUncaughtException(action: () => void): Promise<void> {
  let handler: ((error: Error) => void) | undefined;
  const uncaught = new Promise<string>((resolve) => {
    handler = (error) => resolve(error.message);
    process.once("uncaughtException", handler);
  });
  action();
  const result = await Promise.race([uncaught, delay(20).then(() => undefined)]);
  if (handler) process.off("uncaughtException", handler);
  expect(result).toBeUndefined();
}

async function delay(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}
