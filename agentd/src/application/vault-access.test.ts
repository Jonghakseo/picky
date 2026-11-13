import { describe, expect, it, vi } from "vitest";
import { VaultRequestError, type VaultAgentOperation, type VaultAgentResult, type VaultHttpAction } from "../domain/vault.js";
import { DaemonVaultAccess, VaultRequestHolder } from "./vault-access.js";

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
