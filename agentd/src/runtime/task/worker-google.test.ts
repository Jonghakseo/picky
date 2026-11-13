import { describe, expect, it } from "vitest";
import type { ConnectorsAccess } from "../../features/connectors/access.js";
import type { GoogleService } from "../../features/connectors/schema.js";
import { registerWorkerGoogleTools } from "./worker-google.js";

type Tool = { name: string; execute(id: string, params: unknown, signal: AbortSignal | undefined, onUpdate: undefined, ctx: unknown): Promise<{ content: Array<{ text: string }> }> };

function setup(initial: GoogleService[]) {
  const state = { granted: initial };
  const access: ConnectorsAccess = {
    grantedGoogleServices: async () => state.granted,
    googleAccess: async () => ({ grantedServices: state.granted, confirmGmail: false }),
    googleAccessToken: async () => "token-1",
  };
  const tools = new Map<string, Tool>();
  const handlers = new Map<string, () => Promise<unknown>>();
  const pi = {
    registerTool: (tool: Tool) => { tools.set(tool.name, tool); },
    on: (event: string, handler: () => Promise<unknown>) => { handlers.set(event, handler); },
  };
  const calls: Array<{ url: string; method: string; authorization: string | null }> = [];
  const fakeFetch = (async (input: URL | string, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", authorization: new Headers(init?.headers).get("authorization") });
    return new Response(JSON.stringify({ title: "Pricing plan", body: { content: [{ paragraph: { elements: [{ textRun: { content: "Annual plans go up 12%.\n" } }] } }] } }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { state, tools, handlers, calls, load: () => registerWorkerGoogleTools(pi as never, access, { fetch: fakeFetch }) };
}

describe("a Task worker's Google tools", () => {
  it("are the ones that only read, and never Gmail, whatever the user connected", async () => {
    const { tools, load } = setup(["calendar", "docs", "drive", "gmail"]);
    await load();
    expect([...tools.keys()].sort()).toEqual([
      "google_calendar_list_calendars", "google_calendar_list_events", "google_docs_read", "google_drive_list_app_files", "google_sheets_read_range",
    ]);
  });

  it("read a document with the token the primary gave, from the link as the user wrote it", async () => {
    const { tools, calls, load } = setup(["docs"]);
    await load();
    const result = await tools.get("google_docs_read")!.execute("call-1", { document: "https://docs.google.com/document/d/1QxAbCdEfGhIjKlMnOpQrStUv/edit?tab=t.0" }, undefined, undefined, { hasUI: false, ui: {} });
    expect(result.content[0]!.text).toContain("Annual plans go up 12%.");
    expect(calls).toEqual([{ url: expect.stringContaining("/documents/1QxAbCdEfGhIjKlMnOpQrStUv"), method: "GET", authorization: "Bearer token-1" }]);
  });

  it("are none while Google is not connected, and appear on the next turn after it is", async () => {
    const { tools, state, handlers, load } = setup([]);
    await load();
    expect(tools.size).toBe(0);
    state.granted = ["docs"];
    await handlers.get("before_agent_start")!();
    expect([...tools.keys()].sort()).toEqual(["google_docs_read", "google_sheets_read_range"]);
  });
});
