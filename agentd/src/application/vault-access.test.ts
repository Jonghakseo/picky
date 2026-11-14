import { describe, expect, it, vi } from "vitest";
import { VAULT_BROWSER_TIMED_OUT, VaultRequestError, type VaultAgentOperation, type VaultAgentResult, type VaultHttpAction } from "../domain/vault.js";
import { DaemonVaultAccess, VAULT_BROWSER_REQUEST_TIMEOUT_MS, VaultRequestHolder } from "./vault-access.js";

const ACTION: VaultHttpAction = { route: "http", item: "Sentry API", method: "GET", url: "https://sentry.io/api/0/", callId: "call-1" };

function access(options: { external?: boolean; fail?: Error } = {}) {
  const sent: Array<[string, VaultAgentOperation]> = [];
  const vault = new DaemonVaultAccess({
    request: async (sessionId, operation): Promise<VaultAgentResult> => {
      sent.push([sessionId, operation]);
      if (options.fail) throw options.fail;
      return { outcome: { status: "denied", reason: "user" }, items: [] };
    },
    sessionLabel: (sessionId) => (sessionId === "picky" ? "Picky" : undefined),
    isExternalTurn: (sessionId) => options.external === true && sessionId === "picky",
  });
  return { vault, sent };
}

describe("DaemonVaultAccess", () => {
  it("adds the session's name and whether its turn began outside, which only this daemon knows", async () => {
    const { vault, sent } = access({ external: true });
    await vault.begin("picky", { hasUI: true, action: ACTION });
    await vault.begin("session-42", { hasUI: false, action: ACTION });

    expect(sent).toEqual([
      ["picky", { op: "begin", requester: { label: "Picky", externalTurn: true, hasUI: true }, action: ACTION }],
      ["session-42", { op: "begin", requester: { externalTurn: false, hasUI: false }, action: ACTION }],
    ]);
  });

  it("adds the title of the main agent's Task the calls are made for, cut to what the Host takes", async () => {
    const sent: VaultAgentOperation[] = [];
    const vault = new DaemonVaultAccess({
      request: async (_sessionId, operation): Promise<VaultAgentResult> => { sent.push(operation); return { outcome: { status: "denied", reason: "user" } }; },
      sessionLabel: () => "Picky",
      isExternalTurn: () => true,
      task: () => `  ${"가".repeat(300)}`,
    });
    await vault.begin("picky", { hasUI: true, action: ACTION });
    expect(sent).toEqual([{ op: "begin", requester: { label: "Picky", externalTurn: true, hasUI: true, task: "가".repeat(200) }, action: ACTION }]);
  });

  it("sends the ticket and the answer of a resolve, and a list", async () => {
    const { vault, sent } = access();
    await vault.resolve("session-42", "ticket-5", "session");
    await expect(vault.list("session-42")).resolves.toEqual([]);
    expect(sent).toEqual([["session-42", { op: "resolve", ticketId: "ticket-5", decision: "session" }], ["session-42", { op: "list" }]]);
  });

  it("sends a cancel for a call, and the Host's empty answer is not an error", async () => {
    const { vault, sent } = access();
    await expect(vault.cancel("session-42", "call-1")).resolves.toBeUndefined();
    expect(sent).toEqual([["session-42", { op: "cancel", callId: "call-1" }]]);
  });

  it("lets the Host's refusal through, and turns a dropped link or a timeout into vaultUnavailable", async () => {
    await expect(access({ fail: new VaultRequestError("vaultChanged", "x") }).vault.list("picky")).rejects.toMatchObject({ code: "vaultChanged" });
    await expect(access({ fail: new Error("The Vault did not answer in time") }).vault.list("picky")).rejects.toMatchObject({ code: "vaultUnavailable", message: "The Vault did not answer in time" });
  });

  describe("a browser route", () => {
    const BROWSER = { route: "browser", callId: "call-7", item: "GitHub", pageId: "3", fields: { password: "1_6" } } as const;
    const ENROLL = { route: "otpEnroll", callId: "call-8", item: "GitHub", pageId: "3" } as const;

    function timing(failBegin: Error | undefined) {
      const asked: Array<{ operation: VaultAgentOperation; timeoutMs: number | undefined }> = [];
      const vault = new DaemonVaultAccess({
        request: async (_sessionId, operation, timeoutMs): Promise<VaultAgentResult> => {
          asked.push({ operation, timeoutMs });
          if (failBegin && operation.op !== "cancel") throw failBegin;
          return { outcome: { status: "denied", reason: "user" } };
        },
        sessionLabel: () => undefined,
        isExternalTurn: () => false,
      });
      return { vault, asked };
    }

    it("waits longer than a request does, for begin and for the answer to a ticket, and a request keeps its own limit", async () => {
      const { vault, asked } = timing(undefined);
      await vault.begin("picky", { hasUI: true, action: BROWSER });
      await vault.begin("picky", { hasUI: true, action: ENROLL });
      await vault.resolve("picky", "t-1", "once", { route: "browser", callId: "call-7" });
      await vault.begin("picky", { hasUI: true, action: ACTION });
      await vault.resolve("picky", "t-2", "once", { route: "http", callId: "call-1" });

      expect(asked.map((entry) => entry.timeoutMs)).toEqual([VAULT_BROWSER_REQUEST_TIMEOUT_MS, VAULT_BROWSER_REQUEST_TIMEOUT_MS, VAULT_BROWSER_REQUEST_TIMEOUT_MS, undefined, undefined]);
    });

    it("tells the Host to stop, once, when it gives up, and tells the agent the Host may have been typing", async () => {
      const { vault, asked } = timing(new Error("The Vault did not answer in time"));
      await expect(vault.begin("picky", { hasUI: true, action: BROWSER })).rejects.toMatchObject({ code: "vaultUnavailable", message: VAULT_BROWSER_TIMED_OUT });
      await vi.waitFor(() => expect(asked.filter((entry) => entry.operation.op === "cancel")).toHaveLength(1));
      expect(asked.find((entry) => entry.operation.op === "cancel")?.operation).toEqual({ op: "cancel", callId: "call-7" });
    });

    it("does not send a cancel when the link was simply not there, and a request that times out is the plain unavailable", async () => {
      const gone = timing(new Error("The Host that keeps the Vault is not connected"));
      await expect(gone.vault.begin("picky", { hasUI: true, action: BROWSER })).rejects.toMatchObject({ code: "vaultUnavailable", message: "The Host that keeps the Vault is not connected" });
      expect(gone.asked.map((entry) => entry.operation.op)).toEqual(["begin"]);

      const http = timing(new Error("The Vault did not answer in time"));
      await expect(http.vault.begin("picky", { hasUI: true, action: ACTION })).rejects.toMatchObject({ message: "The Vault did not answer in time" });
      expect(http.asked.map((entry) => entry.operation.op)).toEqual(["begin"]);
    });
  });

  it("refuses an answer without an outcome", async () => {
    const vault = new DaemonVaultAccess({ request: async () => ({}), sessionLabel: () => undefined, isExternalTurn: () => false });
    await expect(vault.resolve("picky", "t", "once")).rejects.toMatchObject({ code: "vaultRequestFailed" });
  });
});

describe("VaultRequestHolder", () => {
  function holderWith() {
    const socket = { name: "host-link" };
    const sent: unknown[] = [];
    const holder = new VaultRequestHolder<typeof socket>(() => socket, (_to, event) => { sent.push(event); });
    return { holder, socket, sent };
  }

  it("sends the request to the Host's link and settles it with the Host's answer", async () => {
    const { holder, socket, sent } = holderWith();
    const pending = holder.request("session-42", { op: "list" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const { requestId } = sent[0] as { requestId: string; type: string; sessionId: string };
    expect(sent[0]).toMatchObject({ type: "vaultRequested", sessionId: "session-42", operation: { op: "list" } });

    holder.complete(socket, { requestId, result: { items: [] } });
    await expect(pending).resolves.toEqual({ items: [] });
  });

  it("settles with the Host's refusal as a VaultRequestError with its code, and an unknown code as vaultRequestFailed", async () => {
    const { holder, socket, sent } = holderWith();
    const first = holder.request("picky", { op: "list" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    holder.complete(socket, { requestId: (sent[0] as { requestId: string }).requestId, errorCode: "vaultNeedsUser", errorMessage: "ask the user" });
    await expect(first).rejects.toMatchObject({ code: "vaultNeedsUser", message: "ask the user" });

    const second = holder.request("picky", { op: "list" });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    holder.complete(socket, { requestId: (sent[1] as { requestId: string }).requestId, errorCode: "somethingNew", errorMessage: "x" });
    await expect(second).rejects.toMatchObject({ code: "vaultRequestFailed" });
  });

  it("takes an answer only from the link that was asked", async () => {
    const { holder, sent } = holderWith();
    const pending = holder.request("picky", { op: "list" });
    pending.catch(() => undefined);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(() => holder.complete({ name: "someone-else" }, { requestId: (sent[0] as { requestId: string }).requestId, result: {} })).toThrow();
    holder.stop();
  });
});
