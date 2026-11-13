import { randomUUID } from "node:crypto";
import type { LogField } from "../local-log.js";
import {
  applyVaultDraftDefaults,
  VaultRequestError,
  type VaultAgentErrorCode,
  type VaultApprovalBasis,
  type VaultDecision,
  type VaultGrant,
  type VaultHttpAction,
  type VaultItem,
  type VaultItemDraft,
  type VaultItemPatch,
  type VaultListedItem,
  type VaultNotice,
  type VaultOutcome,
  type VaultRequester,
  type VaultScope,
  type VaultUse,
  type VaultUseOutcome,
} from "../domain/vault.js";
import { sendVaultHttpRequest, VaultHttpError, type VaultHttpOptions } from "./vault-http.js";
import {
  applicationNeedsUser,
  checkNoticeFire,
  checkStillAllowed,
  checkVaultUse,
  decideVaultApplication,
  describeVaultTarget,
  itemUsableBy,
  requesterKindOf,
  vaultErrorMessage,
  vaultRequestShapeProblem,
} from "./vault-policy.js";
import type { VaultErrorCode } from "./vault-protocol.js";
import type { VaultStore } from "./vault-store.js";

/** A refusal of a command from the app's Hub page (`VaultErrorCode`). Agents' refusals are `VaultRequestError`. */
export class VaultError extends Error {
  constructor(readonly code: VaultErrorCode, message: string) {
    super(message);
  }
}

export interface VaultSnapshot {
  revision: number;
  items: VaultItem[];
  grants: VaultGrant[];
  notices: VaultNotice[];
}

/** One session connection that registered `vault`. `desktop` is false for a phone's gateway connection, which cannot show a notice to the user at the Mac. */
export interface VaultClient {
  sendVaultSnapshot(snapshot: VaultSnapshot): void;
}

/** The connection that registered `vaultValues`: the app, which reads values from the Keychain. */
export interface VaultValueProvider {
  requestVaultValue(requestId: string, itemId: string): void;
}

export interface VaultServiceOptions {
  store: VaultStore;
  fetch?: typeof fetch;
  http?: Pick<VaultHttpOptions, "timeoutMs" | "maxBodyBytes">;
  now?: () => number;
  /** Runs `callback` once after `ms` and returns what cancels it. Tests drive it by hand. */
  schedule?: (callback: () => void, ms: number) => () => void;
  idFactory?: (kind: "ticket" | "notice" | "value") => string;
  valueTimeoutMs?: number;
  sweepIntervalMs?: number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

/** How long the app has to read a value from the Keychain and answer. */
export const VAULT_VALUE_TIMEOUT_MS = 20_000;
/** How often the service drops approval tickets that ran out. */
export const VAULT_SWEEP_INTERVAL_MS = 5_000;
/**
 * A ticket with a time limit is swept this long after it, not at it: the dialog's own timeout dismisses it at the limit, and that answer
 * (`dismissed`) still finds the ticket and is recorded as a timeout.
 */
export const VAULT_TICKET_SWEEP_GRACE_MS = 30_000;
/** Tickets waiting for an answer at once; past it the oldest is dropped as expired. A tool that never answers must not grow the table without end. */
export const VAULT_MAX_TICKETS = 200;

const defaultSchedule = (callback: () => void, ms: number): (() => void) => {
  const timer = setTimeout(callback, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
};

interface Ticket {
  id: string;
  itemId: string;
  who: VaultRequester;
  method: string;
  url: string;
  headers?: Record<string, string> | undefined;
  body?: string | undefined;
  scopes: VaultScope[];
  /** The tool call that asked (`VaultHttpAction.callId`); `cancel` finds the ticket by it. */
  callId: string;
  /** The turn began from text that came in from outside: the answer is the only way through, whatever the item says. */
  externalTurn: boolean;
  /** Epoch ms. Absent: the ticket waits for as long as the dialog does. */
  expiresAt?: number;
}

/** Why a request that was waiting ended without the user deciding: its turn was stopped, or the daemon link it came in on closed. */
type StopReason = "turnStopped" | "linkClosed";

type NoticeEnd = { kind: "fired" } | { kind: "cancelled"; detail?: StopReason } | { kind: "refused"; code: VaultAgentErrorCode } | { kind: "stopped" };

interface PendingNotice {
  notice: VaultNotice;
  who: VaultRequester;
  method: string;
  url: string;
  externalTurn: boolean;
  callId: string;
  linkId: string | undefined;
  cancelTimer: () => void;
  settle: (end: NoticeEnd) => void;
}

/** A use past its value request and not yet sent. `stop` is set by whatever ends it meanwhile. */
interface Execution {
  sessionId: string;
  callId: string;
  linkId: string | undefined;
  stop?: StopReason | "sessionRemoved";
}

interface PendingValue {
  provider: VaultValueProvider;
  resolve: (value: string) => void;
  reject: (error: VaultRequestError) => void;
  cancelTimer: () => void;
}

/** What `execute` needs to carry out one use. */
interface UseCall {
  item: VaultItem;
  who: VaultRequester;
  method: string;
  url: string;
  headers?: Record<string, string> | undefined;
  body?: string | undefined;
  basis: VaultApprovalBasis;
  target: string;
  externalTurn: boolean;
  callId: string;
  /** The daemon link the request came in on; absent when the caller does not track links. */
  linkId?: string | undefined;
}

const grantKey = (itemId: string, sessionId: string): string => `${itemId}\u0000${sessionId}`;
const basisOf = (item: VaultItem): VaultApprovalBasis => (item.approval === "direct" ? "direct" : item.approval === "notify" ? "notified" : "asked");

/**
 * The Vault's state machine (docs/vault-implementation.md 5): the Host's one keeper of the items, the approval tickets, the waiting
 * notices, and the "until this Pickle ends" grants. It decides nothing itself. Every judgment is a pure function in `vault-policy.ts`;
 * this class orders the calls and applies their effects. Each public method looks and changes state in one synchronous stretch, and
 * after every `await` it looks again (the item, the grant, the session) before it goes on.
 *
 * Grants, tickets, and notices live in memory only. A Host that restarts forgets them and asks again.
 */
export class VaultService {
  private readonly clients = new Map<VaultClient, { desktop: boolean }>();
  private providers: VaultValueProvider[] = [];
  private readonly tickets = new Map<string, Ticket>();
  private readonly notices = new Map<string, PendingNotice>();
  private readonly grants = new Map<string, VaultGrant>();
  private readonly valueRequests = new Map<string, PendingValue>();
  /** Uses past their value request and not yet sent; a session that is removed, a stopped turn, or a closed link marks its own. */
  private readonly executions = new Set<Execution>();
  private revision = 0;
  private cancelSweep: (() => void) | undefined;
  private stopped = false;
  private readonly now: () => number;
  private readonly schedule: (callback: () => void, ms: number) => () => void;
  private readonly idFactory: (kind: "ticket" | "notice" | "value") => string;

  constructor(private readonly options: VaultServiceOptions) {
    this.now = options.now ?? Date.now;
    this.schedule = options.schedule ?? defaultSchedule;
    this.idFactory = options.idFactory ?? ((kind) => `${kind}-${randomUUID().slice(0, 12)}`);
  }

  /** Starts the sweep of tickets that ran out. */
  start(): void {
    this.stopped = false;
    this.scheduleSweep();
  }

  /** Ends everything that waits: timers, notices, value requests. Nothing is applied and nothing is sent after it. */
  stop(): void {
    this.stopped = true;
    this.cancelSweep?.();
    this.cancelSweep = undefined;
    for (const pending of [...this.notices.values()]) this.endNotice(pending, { kind: "stopped" }, false);
    for (const [requestId, pending] of [...this.valueRequests]) {
      this.valueRequests.delete(requestId);
      pending.cancelTimer();
      pending.reject(new VaultRequestError("vaultUnavailable", vaultErrorMessage("vaultUnavailable")));
    }
    this.tickets.clear();
    this.clients.clear();
    this.providers = [];
  }

  // MARK: Clients

  attach(client: VaultClient, info: { desktop: boolean }): void {
    this.clients.set(client, info);
    client.sendVaultSnapshot(this.snapshot());
  }

  detach(client: VaultClient): void {
    this.clients.delete(client);
  }

  /** Whether some desktop client registered `vault`: the notice of "notify" has someone to show it to. */
  get desktopClients(): number {
    let count = 0;
    for (const info of this.clients.values()) if (info.desktop) count += 1;
    return count;
  }

  /** The provider that attached last is asked for values. Registering again keeps a provider's place. */
  attachValueProvider(provider: VaultValueProvider): void {
    if (!this.providers.includes(provider)) this.providers = [...this.providers, provider];
  }

  detachValueProvider(provider: VaultValueProvider): void {
    this.providers = this.providers.filter((existing) => existing !== provider);
    for (const [requestId, pending] of [...this.valueRequests]) {
      if (pending.provider !== provider) continue;
      this.valueRequests.delete(requestId);
      pending.cancelTimer();
      pending.reject(new VaultRequestError("vaultAppUnavailable", vaultErrorMessage("vaultAppUnavailable")));
    }
  }

  /** The answer of the app to `vaultValueRequested`. Only the provider that was asked counts; anything else changes nothing and returns false. */
  completeValueRequest(provider: VaultValueProvider, answer: { requestId: string; value?: string | undefined; errorCode?: "vaultValueMissing" | "vaultKeychainFailed" | undefined }): boolean {
    const pending = this.valueRequests.get(answer.requestId);
    if (!pending || pending.provider !== provider) return false;
    this.valueRequests.delete(answer.requestId);
    pending.cancelTimer();
    if (answer.errorCode === "vaultKeychainFailed") pending.reject(new VaultRequestError("vaultValueMissing", "The credential could not be read from the Mac's Keychain."));
    else if (answer.errorCode !== undefined || answer.value === undefined || answer.value === "") pending.reject(new VaultRequestError("vaultValueMissing", vaultErrorMessage("vaultValueMissing")));
    else pending.resolve(answer.value);
    return true;
  }

  snapshot(): VaultSnapshot {
    return {
      revision: this.revision,
      items: this.options.store.list(),
      grants: [...this.grants.values()],
      notices: [...this.notices.values()].map((pending) => pending.notice),
    };
  }

  // MARK: Management commands (the Hub page)

  createItem(draft: VaultItemDraft): VaultItem {
    const { store } = this.options;
    if (store.get(draft.id)) throw new VaultError("vaultInvalid", "An item with that id already exists.");
    if (store.getByName(draft.name)) throw new VaultError("vaultNameTaken", "An item with that name already exists.");
    const item = applyVaultDraftDefaults(draft, new Date(this.now()).toISOString());
    try {
      store.insert(item);
    } catch (error) {
      throw new VaultError("vaultWriteFailed", error instanceof Error ? error.message : String(error));
    }
    this.publish();
    return item;
  }

  updateItem(itemId: string, patch: VaultItemPatch): VaultItem {
    const { store } = this.options;
    const current = store.get(itemId);
    if (!current) throw new VaultError("vaultNotFound", "There is no such item.");
    if (patch.name !== undefined) {
      const owner = store.getByName(patch.name);
      if (owner && owner.id !== itemId) throw new VaultError("vaultNameTaken", "An item with that name already exists.");
    }
    const next: VaultItem = {
      ...current,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.target !== undefined ? { target: patch.target } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.subject !== undefined ? { subject: patch.subject } : {}),
      ...(patch.approval !== undefined ? { approval: patch.approval } : {}),
      ...(patch.notifySeconds !== undefined ? { notifySeconds: patch.notifySeconds } : {}),
      updatedAt: new Date(this.now()).toISOString(),
    };
    // `null` removes the limit; absent keeps it.
    if (patch.askTimeoutSeconds === null) delete next.askTimeoutSeconds;
    else if (patch.askTimeoutSeconds !== undefined) next.askTimeoutSeconds = patch.askTimeoutSeconds;
    try {
      store.update(next);
    } catch (error) {
      throw new VaultError("vaultWriteFailed", error instanceof Error ? error.message : String(error));
    }
    this.applyItemChange(current, next);
    this.publish();
    return next;
  }

  removeItem(itemId: string): void {
    const item = this.options.store.get(itemId);
    if (!item) throw new VaultError("vaultNotFound", "There is no such item.");
    try {
      this.options.store.remove(itemId);
    } catch (error) {
      throw new VaultError("vaultWriteFailed", error instanceof Error ? error.message : String(error));
    }
    this.dropGrantsOf(itemId);
    for (const [ticketId, ticket] of [...this.tickets]) if (ticket.itemId === itemId) this.tickets.delete(ticketId);
    this.endNoticesOf(itemId);
    this.publish();
  }

  listUses(query: { itemId?: string | undefined; limit?: number | undefined }): VaultUse[] {
    return this.options.store.listUses({ ...(query.itemId !== undefined ? { itemId: query.itemId } : {}), limit: query.limit ?? 50 });
  }

  revokeGrant(itemId: string, sessionId: string): void {
    if (!this.grants.delete(grantKey(itemId, sessionId))) throw new VaultError("vaultNotFound", "There is no such grant.");
    this.publish();
  }

  /** The user's answer on a waiting notice: cancel it, or use now (the same look as when its time comes). */
  resolveNotice(noticeId: string, action: "cancel" | "useNow"): void {
    const pending = this.notices.get(noticeId);
    if (!pending) throw new VaultError("vaultNotFound", "That notice is no longer waiting.");
    if (action === "cancel") this.endNotice(pending, { kind: "cancelled" });
    else this.fireNotice(pending);
  }

  /** The session is gone for good: what it was granted, asked, and waiting for goes with it. */
  sessionRemoved(sessionId: string): void {
    let changed = false;
    for (const [key, grant] of [...this.grants]) {
      if (grant.sessionId !== sessionId) continue;
      this.grants.delete(key);
      changed = true;
    }
    for (const [ticketId, ticket] of [...this.tickets]) if (ticket.who.sessionId === sessionId) this.tickets.delete(ticketId);
    for (const pending of [...this.notices.values()]) {
      if (pending.who.sessionId !== sessionId) continue;
      this.endNotice(pending, { kind: "refused", code: "vaultChanged" }, false);
      changed = true;
    }
    for (const execution of this.executions) if (execution.sessionId === sessionId) execution.stop = "sessionRemoved";
    if (changed) this.publish();
  }

  /**
   * The user stopped the turn of tool call `callId` (5.7). Its ticket goes, its waiting notice ends, and a use that is only waiting for
   * the value is not sent when the value comes. A request that was already sent is not undone. An unknown call is not an error.
   */
  cancel(sessionId: string, callId: string): void {
    for (const [ticketId, ticket] of [...this.tickets]) {
      if (ticket.who.sessionId !== sessionId || ticket.callId !== callId) continue;
      this.tickets.delete(ticketId);
      this.recordTicket(ticket, "cancelled", "turnStopped");
    }
    for (const pending of [...this.notices.values()]) {
      if (pending.who.sessionId === sessionId && pending.callId === callId) this.endNotice(pending, { kind: "cancelled", detail: "turnStopped" });
    }
    for (const execution of this.executions) if (execution.sessionId === sessionId && execution.callId === callId) execution.stop ??= "turnStopped";
  }

  /**
   * The daemon link that carried requests closed (a crash, a restart, an idle sleep): nobody is left to receive the answer. Notices and
   * uses waiting for a value that came in on it end. An approval ticket stays: nothing comes of it without a new answer, and the same
   * dialog can answer it once the link is back.
   */
  linkClosed(linkId: string): void {
    for (const pending of [...this.notices.values()]) if (pending.linkId === linkId) this.endNotice(pending, { kind: "cancelled", detail: "linkClosed" });
    for (const execution of this.executions) if (execution.linkId === linkId) execution.stop ??= "linkClosed";
  }

  /** Drops the tickets that ran out (past their limit and the grace), recording each as a timeout. */
  sweepExpired(): void {
    const now = this.now();
    for (const [ticketId, ticket] of [...this.tickets]) {
      if (ticket.expiresAt === undefined || now < ticket.expiresAt + VAULT_TICKET_SWEEP_GRACE_MS) continue;
      this.tickets.delete(ticketId);
      this.recordTicket(ticket, "timeout", "expired");
    }
  }

  // MARK: Agent requests (the daemon's link)

  list(sessionId: string): VaultListedItem[] {
    const kind = requesterKindOf(sessionId);
    return this.options.store.list().filter((item) => itemUsableBy(item, kind)).map((item) => ({ name: item.name, kind: item.kind, hosts: item.target.hosts, approval: item.approval }));
  }

  /** 5.1: the rules, then direct use, a waiting notice, or an approval ticket. */
  async begin(sessionId: string, requester: { label?: string | undefined; externalTurn: boolean; hasUI: boolean }, action: VaultHttpAction, linkId?: string): Promise<VaultOutcome> {
    const kind = requesterKindOf(sessionId);
    const who: VaultRequester = { kind, sessionId, ...(requester.label ? { label: requester.label } : {}) };
    const item = this.options.store.getByName(action.item);
    // A name that no item has leaves no record: there is nothing to attach it to.
    if (!item) throw this.requestError("vaultItemUnavailable");
    const target = describeVaultTarget(action.method, action.url);
    const verdict = checkVaultUse(item, kind, action.method, action.url);
    if (!verdict.ok) throw this.refuse(item, who, target, basisOf(item), verdict.code);
    const problem = vaultRequestShapeProblem(verdict.method, action.headers, action.body);
    if (problem) throw this.refuse(item, who, target, basisOf(item), "vaultInvalid", problem);
    const application = decideVaultApplication({ item, kind, externalTurn: requester.externalTurn, hasGrant: this.grants.has(grantKey(item.id, sessionId)) });
    if (applicationNeedsUser(application, { hasUI: requester.hasUI, desktopClients: this.desktopClients })) throw this.refuse(item, who, target, basisOf(item), "vaultNeedsUser");
    const call = { item, who, method: verdict.method, url: verdict.url.href, headers: action.headers, body: action.body, target, externalTurn: requester.externalTurn, callId: action.callId, linkId };
    switch (application.mode) {
      case "direct": return this.execute({ ...call, basis: application.basis });
      case "ask": return this.openTicket(call, application.scopes, application.timeoutSeconds);
      case "notify": return this.awaitNotice(call);
    }
  }

  /** 5.2: the user's answer on a ticket. */
  async resolve(sessionId: string, ticketId: string, decision: VaultDecision, linkId?: string): Promise<VaultOutcome> {
    const ticket = this.tickets.get(ticketId);
    // Another session's ticket is not touched: asking about it must not use it up.
    if (!ticket || ticket.who.sessionId !== sessionId) throw this.requestError("vaultApprovalExpired");
    this.tickets.delete(ticketId);
    if (ticket.expiresAt !== undefined && this.now() >= ticket.expiresAt) return this.deny(ticket, "timeout");
    if (decision === "deny" || decision === "dismissed") return this.deny(ticket, "user");
    const item = this.options.store.get(ticket.itemId);
    const target = describeVaultTarget(ticket.method, ticket.url);
    if (!ticket.scopes.includes(decision)) throw this.refuse(item, ticket.who, target, "asked", "vaultInvalid", "That answer was not offered.");
    const still = checkStillAllowed({
      item,
      kind: ticket.who.kind,
      method: ticket.method,
      url: ticket.url,
      basis: "asked",
      externalTurn: ticket.externalTurn,
      hasGrant: this.grants.has(grantKey(ticket.itemId, sessionId)),
    });
    if (!still.ok || !item) throw this.refuse(item, ticket.who, target, "asked", still.ok ? "vaultChanged" : still.code);
    if (decision === "session") this.addGrant(item, ticket.who);
    else if (decision === "always") this.updateItem(item.id, { approval: "direct" });
    return this.execute({ item, who: ticket.who, method: ticket.method, url: ticket.url, headers: ticket.headers, body: ticket.body, basis: "asked", target, externalTurn: ticket.externalTurn, callId: ticket.callId, linkId });
  }

  // MARK: Tickets and notices

  private openTicket(call: Omit<UseCall, "basis">, scopes: VaultScope[], timeoutSeconds: number | undefined): VaultOutcome {
    if (this.tickets.size >= VAULT_MAX_TICKETS) {
      const [oldestId, oldest] = this.tickets.entries().next().value as [string, Ticket];
      this.tickets.delete(oldestId);
      this.recordTicket(oldest, "timeout", "expired");
    }
    const ticket: Ticket = {
      id: this.idFactory("ticket"),
      itemId: call.item.id,
      who: call.who,
      method: call.method,
      url: call.url,
      headers: call.headers,
      body: call.body,
      scopes,
      callId: call.callId,
      externalTurn: call.externalTurn,
      ...(timeoutSeconds !== undefined ? { expiresAt: this.now() + timeoutSeconds * 1000 } : {}),
    };
    this.tickets.set(ticket.id, ticket);
    return {
      status: "needsApproval",
      ticketId: ticket.id,
      prompt: { itemName: call.item.name, requester: call.who, target: call.target, scopes, ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}) },
    };
  }

  private deny(ticket: Ticket, reason: "user" | "timeout"): VaultOutcome {
    this.recordTicket(ticket, reason === "timeout" ? "timeout" : "denied");
    return { status: "denied", reason };
  }

  private async awaitNotice(call: Omit<UseCall, "basis">): Promise<VaultOutcome> {
    const startedAt = this.now();
    const end = await new Promise<NoticeEnd>((settle) => {
      const id = this.idFactory("notice");
      const firesAt = startedAt + call.item.notifySeconds * 1000;
      const pending: PendingNotice = {
        notice: {
          id,
          itemId: call.item.id,
          itemName: call.item.name,
          requester: call.who,
          target: call.target,
          startedAt: new Date(startedAt).toISOString(),
          firesAt: new Date(firesAt).toISOString(),
        },
        who: call.who,
        method: call.method,
        url: call.url,
        externalTurn: call.externalTurn,
        callId: call.callId,
        linkId: call.linkId,
        cancelTimer: this.schedule(() => this.fireNotice(pending), call.item.notifySeconds * 1000),
        settle,
      };
      this.notices.set(id, pending);
      this.publish();
    });
    const useCall: UseCall = { ...call, basis: "notified" };
    switch (end.kind) {
      case "cancelled":
        this.record(useCall, "cancelled", end.detail);
        return { status: "denied", reason: "cancelled" };
      case "refused":
        throw this.refuse(this.options.store.get(call.item.id), call.who, call.target, "notified", end.code);
      case "stopped":
        throw this.requestError("vaultUnavailable");
      case "fired":
        return this.execute(useCall);
    }
  }

  /** 5.3: the time came, or the user chose "use now". Looks at the item as it is now. */
  private fireNotice(pending: PendingNotice): void {
    if (!this.notices.has(pending.notice.id)) return;
    const verdict = checkNoticeFire({
      item: this.options.store.get(pending.notice.itemId),
      kind: pending.who.kind,
      method: pending.method,
      url: pending.url,
      externalTurn: pending.externalTurn,
      hasGrant: this.grants.has(grantKey(pending.notice.itemId, pending.who.sessionId)),
      desktopClients: this.desktopClients,
    });
    this.endNotice(pending, verdict.ok ? { kind: "fired" } : { kind: "refused", code: verdict.code });
  }

  private endNotice(pending: PendingNotice, end: NoticeEnd, publish = true): void {
    if (!this.notices.delete(pending.notice.id)) return;
    pending.cancelTimer();
    if (publish) this.publish();
    pending.settle(end);
  }

  private endNoticesOf(itemId: string): void {
    for (const pending of [...this.notices.values()]) if (pending.notice.itemId === itemId) this.endNotice(pending, { kind: "refused", code: "vaultChanged" }, false);
  }

  // MARK: Execution (5.4)

  private async execute(call: UseCall): Promise<VaultOutcome> {
    const execution: Execution = { sessionId: call.who.sessionId, callId: call.callId, linkId: call.linkId };
    this.executions.add(execution);
    try {
      const value = await this.requestValue(call);
      const item = this.options.store.get(call.item.id);
      // A turn that was stopped or a daemon that is gone has nobody to use the answer: nothing is sent.
      if (execution.stop === "turnStopped" || execution.stop === "linkClosed") {
        this.record(call, "cancelled", execution.stop);
        throw this.requestError("vaultChanged");
      }
      const still = checkStillAllowed({
        item,
        kind: call.who.kind,
        method: call.method,
        url: call.url,
        basis: call.basis,
        externalTurn: call.externalTurn,
        hasGrant: this.grants.has(grantKey(call.item.id, call.who.sessionId)),
      });
      if (!still.ok || !item || execution.stop === "sessionRemoved") throw this.refuse(item, call.who, call.target, call.basis, "vaultChanged");
      // From here the request is on its way and is not taken back.
      this.executions.delete(execution);
      return await this.send(call, item, value);
    } finally {
      this.executions.delete(execution);
    }
  }

  private async send(call: UseCall, item: VaultItem, value: string): Promise<VaultOutcome> {
    let response;
    try {
      response = await sendVaultHttpRequest(
        { method: call.method, url: new URL(call.url), headers: call.headers, body: call.body, target: item.target, value },
        { fetch: this.options.fetch ?? fetch, ...this.options.http },
      );
    } catch (error) {
      const code = error instanceof VaultHttpError ? error.code : "vaultRequestFailed";
      const message = error instanceof VaultHttpError ? error.message : vaultErrorMessage("vaultRequestFailed");
      this.record({ ...call, item }, "failed", code === "vaultValueMissing" ? code : message);
      throw new VaultRequestError(code, message);
    }
    this.record({ ...call, item }, "used");
    try {
      this.options.store.touchUsed(item.id, this.now());
    } catch (error) {
      this.options.log?.("vault last-use time not written", { error: error instanceof Error ? error.message : String(error) });
    }
    this.publish();
    return { status: "done", response };
  }

  /** Asks the app for the value. It reaches this call only, and is not kept anywhere else. */
  private requestValue(call: UseCall): Promise<string> {
    const provider = this.providers.at(-1);
    if (!provider) {
      this.record(call, "failed", "vaultAppUnavailable");
      return Promise.reject(this.requestError("vaultAppUnavailable"));
    }
    const requestId = this.idFactory("value");
    return new Promise<string>((resolve, reject) => {
      const fail = (error: VaultRequestError): void => {
        this.record(call, "failed", error.code);
        reject(error);
      };
      const pending: PendingValue = {
        provider,
        resolve,
        reject: fail,
        cancelTimer: this.schedule(() => {
          this.valueRequests.delete(requestId);
          fail(this.requestError("vaultAppUnavailable"));
        }, this.options.valueTimeoutMs ?? VAULT_VALUE_TIMEOUT_MS),
      };
      this.valueRequests.set(requestId, pending);
      try {
        provider.requestVaultValue(requestId, call.item.id);
      } catch {
        this.valueRequests.delete(requestId);
        pending.cancelTimer();
        fail(this.requestError("vaultAppUnavailable"));
      }
    });
  }

  // MARK: Changes of an item (5.5)

  /** What an item's change does to what waits on it. A ticket looks again when answered and a notice when it fires, so only grants and notices of an item turned off are touched here. */
  private applyItemChange(before: VaultItem, after: VaultItem): void {
    const settingsChanged = JSON.stringify(before.target) !== JSON.stringify(after.target)
      || before.subject !== after.subject || before.approval !== after.approval
      || before.notifySeconds !== after.notifySeconds || before.askTimeoutSeconds !== after.askTimeoutSeconds;
    if (settingsChanged || (before.enabled && !after.enabled)) this.dropGrantsOf(after.id);
    if (before.enabled && !after.enabled) this.endNoticesOf(after.id);
  }

  private dropGrantsOf(itemId: string): void {
    for (const [key, grant] of [...this.grants]) if (grant.itemId === itemId) this.grants.delete(key);
  }

  private addGrant(item: VaultItem, who: VaultRequester): void {
    this.grants.set(grantKey(item.id, who.sessionId), {
      itemId: item.id,
      sessionId: who.sessionId,
      ...(who.label ? { sessionLabel: who.label } : {}),
      createdAt: new Date(this.now()).toISOString(),
    });
    this.publish();
  }

  // MARK: Records, errors, snapshots

  private requestError(code: VaultAgentErrorCode, message?: string): VaultRequestError {
    return new VaultRequestError(code, message ?? vaultErrorMessage(code));
  }

  /** Records a refusal (when the item exists) and returns the error to throw. */
  private refuse(item: VaultItem | undefined, who: VaultRequester, target: string, basis: VaultApprovalBasis, code: VaultAgentErrorCode, message?: string): VaultRequestError {
    if (item) this.writeUse({ itemId: item.id, itemName: item.name, who, target, basis, outcome: "refused", detail: code });
    return this.requestError(code, message);
  }

  private record(call: UseCall, outcome: VaultUseOutcome, detail?: string): void {
    this.writeUse({ itemId: call.item.id, itemName: call.item.name, who: call.who, target: call.target, basis: call.basis, outcome, ...(detail !== undefined ? { detail } : {}) });
  }

  private recordTicket(ticket: Ticket, outcome: VaultUseOutcome, detail?: string): void {
    const item = this.options.store.get(ticket.itemId);
    this.writeUse({
      itemId: ticket.itemId,
      itemName: item?.name ?? "",
      who: ticket.who,
      target: describeVaultTarget(ticket.method, ticket.url),
      basis: "asked",
      outcome,
      ...(detail !== undefined ? { detail } : {}),
    });
  }

  /** A use record that cannot be written is logged and skipped: the request it describes has already been decided. */
  private writeUse(use: { itemId: string; itemName: string; who: VaultRequester; target: string; basis: VaultApprovalBasis; outcome: VaultUseOutcome; detail?: string }): void {
    try {
      this.options.store.recordUse(
        { itemId: use.itemId, itemName: use.itemName, requester: use.who, target: use.target, approval: use.basis, outcome: use.outcome, ...(use.detail !== undefined ? { detail: use.detail } : {}) },
        this.now(),
      );
    } catch (error) {
      this.options.log?.("vault use not recorded", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  private publish(): void {
    if (this.stopped) return;
    this.revision += 1;
    const snapshot = this.snapshot();
    for (const client of this.clients.keys()) client.sendVaultSnapshot(snapshot);
  }

  private scheduleSweep(): void {
    this.cancelSweep = this.schedule(() => {
      this.sweepExpired();
      if (!this.stopped) this.scheduleSweep();
    }, this.options.sweepIntervalMs ?? VAULT_SWEEP_INTERVAL_MS);
  }
}
